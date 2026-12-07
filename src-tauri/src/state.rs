/**
 * [INPUT]: 依赖 store 的 load/save/now；依赖 podcast_core 的 Project、Timeline、Mixer、AudioAsset、EnergyEnvelope；依赖本地 player/recorder/retro/settings/store/tasks 与 tauri 的 AppHandle
 * [OUTPUT]: 导出 AppState、Loaded 与 ProjectView，维护项目缓存、音频资产池、回溯缓冲 Retro、录音/播放会话、试听模式 Monitor 及本机助手模型持久化方法（remember_agent_model / sync_working_agent_model）
 * [POS]: 已打开节目的内存真相。update / mutate 都经 commit 落盘；commit 是回写 Project 的唯一入口，
 *        收到空 show_id 或空 cover_copy 时沿用既有值（keep_show_id / keep_cover_copy），前端撤销或局部提交不会丢失归属或 AI 文案缓存；
 *        另持有进行中的流式视频导出槽位 video_exports。试听模式（成片/原声/被拿掉的声音）只进播放器的混音器；导出走 build_mixer，固定听成片
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use anyhow::Context;
use podcast_core::energy::EnergyEnvelope;
use podcast_core::mixer::{Mixer, Monitor};
use podcast_core::model::{Project, Track};
use podcast_core::timeline::{self, Timeline};
use podcast_core::wav::AudioAsset;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ProjectPatch {
    /// `(takeIndex, wordIndex, deleted)` 批量改字删除态
    WordsDeleted { changes: Vec<(usize, usize, bool)> },
    /// 仅音轨列表变化（音量/静音/倍速/片段裁剪等），跳过全部逐字稿序列化
    Tracks { tracks: Vec<Track> },
}

use crate::player::Player;
use crate::recorder;
use crate::retro::Retro;
use crate::settings::{self, Settings};
use crate::store;
use crate::tasks::Tasks;

#[derive(Clone, Debug, Serialize)]
pub struct ProjectView {
    pub project: Project,
    pub timeline: Timeline,
}

impl ProjectView {
    fn of(loaded: &Loaded) -> Self {
        Self {
            project: loaded.project.clone(),
            timeline: loaded.timeline.clone(),
        }
    }
}

/// 非打开（后台/CLI/声纹）节目最多常驻内存数，超出按 LRU 淘汰并释放 mmap 音频资产
const MAX_BACKGROUND_PROJECTS: usize = 2;

pub struct Loaded {
    pub project: Project,
    pub dir: PathBuf,
    pub timeline: Timeline,
    pub energy: Option<Arc<EnergyEnvelope>>,
    energy_key: String,
    pinned: bool,
    last_used: Instant,
}

pub struct AppState {
    pub data_dir: PathBuf,
    pub settings: Mutex<Settings>,
    pub projects: Mutex<HashMap<String, Loaded>>,
    assets: Mutex<HashMap<PathBuf, Arc<AudioAsset>>>,
    pub player: Player,
    pub recorder: Mutex<Option<recorder::Session>>,
    pub tap: Arc<recorder::Tap>,
    pub retro: Arc<Retro>,
    pub follower: Mutex<Option<crate::follower::Follower>>,
    /// 正在进行的「和 AI 对谈」
    pub dialog: Mutex<Option<crate::dialog::Handle>>,
    pub tasks: Tasks,
    /// 进行中的流式视频导出会话
    pub video_exports: Mutex<HashMap<String, crate::video_export::ActiveExport>>,
    /// 进行中的极速视频合成会话
    pub turbo_exports: Mutex<HashMap<String, crate::video_turbo::TurboJob>>,
    speed_lock: Mutex<()>,
    /// 播放器当前的试听模式。不落盘：重开节目回到成片
    monitor: Mutex<Monitor>,
}

impl AppState {
    pub fn new(app: &AppHandle) -> anyhow::Result<Self> {
        let data_dir = app.path().app_data_dir()?;
        std::fs::create_dir_all(&data_dir)?;
        let settings = settings::load(&data_dir);
        Ok(Self {
            data_dir,
            settings: Mutex::new(settings),
            projects: Mutex::new(HashMap::new()),
            assets: Mutex::new(HashMap::new()),
            player: Player::default(),
            recorder: Mutex::new(None),
            tap: Arc::new(recorder::Tap::default()),
            retro: Arc::new(Retro::default()),
            follower: Mutex::new(None),
            dialog: Mutex::new(None),
            tasks: Tasks::default(),
            video_exports: Mutex::new(HashMap::new()),
            turbo_exports: Mutex::new(HashMap::new()),
            speed_lock: Mutex::new(()),
            monitor: Mutex::new(Monitor::Product),
        })
    }

    pub fn settings(&self) -> Settings {
        self.settings.lock().unwrap().clone()
    }

    /// 把本机助手调通的实际模型与最新模型列表写回 settings.json，避免重启后再从报错模型开始试
    pub fn remember_agent_model(
        &self,
        agent_id: &str,
        model: &str,
        models: Option<Vec<crate::settings::AgentModel>>,
    ) {
        let mut guard = self.settings.lock().unwrap();
        let Some(conn) = guard.agents.iter_mut().find(|c| c.id == agent_id) else {
            return;
        };
        let mut changed = false;
        if let Some(list) = models
            && !list.is_empty()
            && conn.models != list
        {
            conn.models = list;
            changed = true;
        }
        if !model.is_empty()
            && conn.model != model
            && (conn.models.is_empty() || conn.models.iter().any(|m| m.id == model))
        {
            conn.model = model.to_string();
            changed = true;
        }
        if changed {
            let _ = settings::save(&self.data_dir, &guard);
        }
    }

    /// 若当前默认模型指向本机助手且运行中曾自动切到新模型，同步持久化到 settings.json
    pub fn sync_working_agent_model(&self, settings: &Settings) {
        if let Some(crate::llm::Target::Agent { agent, .. }) = crate::llm::target(settings)
            && let Some(working) = crate::llm::working_model(agent)
            && !working.is_empty()
        {
            self.remember_agent_model(agent, &working, None);
        }
    }

    pub fn root(&self) -> PathBuf {
        self.settings()
            .projects_dir
            .filter(|dir| !dir.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(store::default_root)
    }

    pub fn project_dir(&self, id: &str) -> anyhow::Result<PathBuf> {
        if let Some(loaded) = self.projects.lock().unwrap().get(id) {
            return Ok(loaded.dir.clone());
        }
        let dir = self.root().join(id);
        anyhow::ensure!(dir.join(store::PROJECT_FILE).is_file(), "找不到项目 {id}");
        Ok(dir)
    }

    pub fn ffmpeg(&self) -> anyhow::Result<PathBuf> {
        let custom = self.settings().ffmpeg_path;
        crate::ffmpeg_mgr::resolve(&self.data_dir, custom.as_deref())
            .context("未找到 FFmpeg。请到「设置 › 存储」一键安装 FFmpeg")
    }

    pub fn asset(&self, path: &Path) -> anyhow::Result<Arc<AudioAsset>> {
        if let Some(asset) = self.assets.lock().unwrap().get(path) {
            return Ok(asset.clone());
        }
        let asset = Arc::new(AudioAsset::open(path)?);
        self.assets
            .lock()
            .unwrap()
            .insert(path.to_path_buf(), asset.clone());
        Ok(asset)
    }

    pub fn forget_assets_under(&self, dir: &Path) {
        self.assets
            .lock()
            .unwrap()
            .retain(|path, _| !path.starts_with(dir));
    }

    fn lookup<'a>(&'a self, dir: &'a Path) -> impl Fn(&str) -> Option<Arc<AudioAsset>> + 'a {
        move |name: &str| {
            if let Some((pct, base)) = podcast_core::speed::parse_cache_key(name) {
                let path = store::cache_dir(dir)
                    .join("speed")
                    .join(format!("{pct}x-{base}"));
                if !path.is_file() {
                    return None;
                }
                return self.asset(&path).ok();
            }
            let path = store::assets_dir(dir).join(name);
            self.asset(&path)
                .map_err(|error| eprintln!("asset {}: {error:#}", path.display()))
                .ok()
        }
    }

    /// 为需要倍速播放/导出的音轨预渲染并缓存变速不变调 WAV（放入 cache/speed/）
    pub fn ensure_speed_assets(
        &self,
        project: &Project,
        dir: &Path,
        track_filter: Option<&str>,
    ) -> anyhow::Result<usize> {
        use std::collections::HashSet;
        let _guard = self.speed_lock.lock().unwrap();
        let ffmpeg = self.ffmpeg().ok();
        let speed_dir = store::cache_dir(dir).join("speed");
        let assets_dir = store::assets_dir(dir);
        let mut jobs: Vec<(String, f32)> = Vec::new();
        let mut seen: HashSet<(String, u32)> = HashSet::new();

        for track in &project.tracks {
            if track_filter.is_some_and(|id| id != track.id) {
                continue;
            }
            let norm = podcast_core::speed::normalize_speed(track.speed);
            if podcast_core::speed::is_normal_speed(norm) {
                continue;
            }
            let pct = (norm * 100.0).round() as u32;
            let mut push = |name: &str| {
                if !name.is_empty() && seen.insert((name.to_string(), pct)) {
                    jobs.push((name.to_string(), norm));
                }
            };
            for vc in &track.voice_clips {
                if let Some(take) = project.take(&vc.take) {
                    push(&take.asset);
                    if let Some(fx) = take.enhanced_asset.as_deref() {
                        push(fx);
                    }
                    if let Some(rep) = take.repaired_asset.as_deref() {
                        push(rep);
                    }
                }
            }
            for mc in &track.clips {
                push(&mc.asset);
            }
        }

        let mut rendered = 0usize;
        for (asset, speed) in jobs {
            let src = assets_dir.join(&asset);
            let dst = speed_dir.join(podcast_core::speed::cache_filename(&asset, speed));
            if src.is_file() && !dst.is_file() {
                podcast_core::speed::render_speed_wav(ffmpeg.as_deref(), &src, &dst, speed)?;
                self.assets.lock().unwrap().remove(&dst);
                rendered += 1;
            }
        }
        Ok(rendered)
    }

    pub fn refresh_player(&self, id: &str) {
        let mut projects = self.projects.lock().unwrap();
        if let Some(loaded) = projects.get_mut(id) {
            self.player.update(id, Arc::new(self.mixer_for(loaded)));
        }
    }

    fn evict_background(&self, projects: &mut HashMap<String, Loaded>, keep_id: &str) {
        let mut candidates: Vec<(String, Instant)> = projects
            .iter()
            .filter(|(id, item)| !item.pinned && id.as_str() != keep_id)
            .map(|(id, item)| (id.clone(), item.last_used))
            .collect();
        if candidates.len() <= MAX_BACKGROUND_PROJECTS {
            return;
        }
        candidates.sort_by_key(|(_, used)| *used);
        let to_drop = candidates.len() - MAX_BACKGROUND_PROJECTS;
        for (id, _) in candidates.into_iter().take(to_drop) {
            if let Some(evicted) = projects.remove(&id) {
                self.forget_assets_under(&evicted.dir);
            }
        }
    }

    fn load<'a>(
        &self,
        projects: &'a mut HashMap<String, Loaded>,
        id: &str,
    ) -> anyhow::Result<&'a mut Loaded> {
        if !projects.contains_key(id) {
            let dir = self.root().join(id);
            let mut project = store::load(&dir)?;
            project.id = id.to_string();
            projects.insert(
                id.to_string(),
                Loaded {
                    project,
                    dir,
                    timeline: Timeline::default(),
                    energy: None,
                    energy_key: String::from("\0"),
                    pinned: false,
                    last_used: Instant::now(),
                },
            );
            let loaded = projects.get_mut(id).unwrap();
            self.refresh(loaded);
            self.evict_background(projects, id);
        }
        let loaded = projects.get_mut(id).unwrap();
        loaded.last_used = Instant::now();
        Ok(loaded)
    }

    pub fn open(&self, id: &str) -> anyhow::Result<ProjectView> {
        let mut projects = self.projects.lock().unwrap();
        let loaded = self.load(&mut projects, id)?;
        loaded.pinned = true;
        *self.monitor.lock().unwrap() = Monitor::Product;
        self.player.attach(id, Arc::new(self.mixer_for(loaded)));
        Ok(ProjectView::of(loaded))
    }

    pub fn close(&self, id: &str) {
        if let Some(loaded) = self.projects.lock().unwrap().remove(id) {
            self.forget_assets_under(&loaded.dir);
        }
        self.player.detach(id);
    }

    fn commit(&self, loaded: &mut Loaded, mut project: Project) -> anyhow::Result<()> {
        project.id = loaded.project.id.clone();
        keep_show_id(&mut project, &loaded.project, &loaded.dir);
        keep_cover_copy(&mut project, &loaded.project);
        project.updated_at = store::now();
        store::save(&loaded.dir, &project)?;
        loaded.project = project;
        self.refresh(loaded);
        self.player
            .update(&loaded.project.id, Arc::new(self.mixer_for(loaded)));
        Ok(())
    }

    pub fn update(&self, project: Project) -> anyhow::Result<Timeline> {
        let mut projects = self.projects.lock().unwrap();
        let loaded = projects.get_mut(&project.id).context("项目尚未打开")?;
        self.commit(loaded, project)?;
        Ok(loaded.timeline.clone())
    }

    /// 细粒度增量更新：只传变动的字词删除态或音轨属性，避免超长节目每次编辑序列化整份逐字稿
    pub fn patch(&self, id: &str, patch: ProjectPatch) -> anyhow::Result<Timeline> {
        let mut projects = self.projects.lock().unwrap();
        let loaded = projects.get_mut(id).context("项目尚未打开")?;
        let mut next = loaded.project.clone();
        match patch {
            ProjectPatch::WordsDeleted { changes } => {
                for (take_idx, word_idx, deleted) in changes {
                    if let Some(word) = next
                        .takes
                        .get_mut(take_idx)
                        .and_then(|take| take.words.get_mut(word_idx))
                    {
                        word.deleted = deleted;
                    }
                }
            }
            ProjectPatch::Tracks { tracks } => {
                next.tracks = tracks;
            }
        }
        self.commit(loaded, next)?;
        Ok(loaded.timeline.clone())
    }

    /// Applies a backend-side change to the latest saved project and tells the
    /// window, so edits made while a task ran are kept.
    pub fn mutate<R>(
        &self,
        app: &AppHandle,
        id: &str,
        change: impl FnOnce(&mut Project) -> anyhow::Result<R>,
    ) -> anyhow::Result<(R, ProjectView)> {
        let mut projects = self.projects.lock().unwrap();
        let loaded = self.load(&mut projects, id)?;
        let mut project = loaded.project.clone();
        let result = change(&mut project)?;
        self.commit(loaded, project)?;
        let view = ProjectView::of(loaded);
        drop(projects);
        let _ = app.emit("project", &view);
        Ok((result, view))
    }

    pub fn snapshot(&self, id: &str) -> anyhow::Result<(Project, Timeline, PathBuf)> {
        let mut projects = self.projects.lock().unwrap();
        let loaded = self.load(&mut projects, id)?;
        Ok((
            loaded.project.clone(),
            loaded.timeline.clone(),
            loaded.dir.clone(),
        ))
    }

    /// 导出用的混音器：永远是成片，不受试听模式影响；构建前先同步补齐变速缓存
    pub fn build_mixer(&self, id: &str) -> anyhow::Result<Mixer> {
        let (project, dir) = {
            let mut projects = self.projects.lock().unwrap();
            let loaded = self.load(&mut projects, id)?;
            (loaded.project.clone(), loaded.dir.clone())
        };
        let _ = self.ensure_speed_assets(&project, &dir, None)?;
        let mut projects = self.projects.lock().unwrap();
        let loaded = self.load(&mut projects, id)?;
        Ok(Mixer::build(
            &loaded.project,
            &loaded.timeline,
            &self.lookup(&loaded.dir),
        ))
    }

    /// 播放器用的混音器：按当前试听模式
    fn mixer_for(&self, loaded: &Loaded) -> Mixer {
        let monitor = *self.monitor.lock().unwrap();
        Mixer::build_monitor(
            &loaded.project,
            &loaded.timeline,
            &self.lookup(&loaded.dir),
            monitor,
        )
    }

    /// 切换试听模式并立刻换上新混音器，播放不中断
    pub fn set_monitor(&self, id: &str, monitor: Monitor) -> anyhow::Result<()> {
        let mut projects = self.projects.lock().unwrap();
        let loaded = self.load(&mut projects, id)?;
        *self.monitor.lock().unwrap() = monitor;
        self.player.update(id, Arc::new(self.mixer_for(loaded)));
        Ok(())
    }

    fn refresh(&self, loaded: &mut Loaded) {
        // 能量包络按原始录音算：静音判断不随美化结果变化
        let placed = loaded.project.placed_takes();
        let key: String = placed
            .iter()
            .map(|(take, _, shift)| format!("{}@{:.4};", take.asset, shift))
            .collect();
        if key != loaded.energy_key {
            let lookup = self.lookup(&loaded.dir);
            let assets: Vec<(Arc<AudioAsset>, f64)> = placed
                .iter()
                .filter_map(|(take, _, shift)| Some((lookup(&take.asset)?, *shift)))
                .collect();
            let refs: Vec<(&AudioAsset, f64)> = assets
                .iter()
                .map(|(asset, offset)| (asset.as_ref(), *offset))
                .collect();
            loaded.energy = (!refs.is_empty()).then(|| {
                Arc::new(EnergyEnvelope::from_tracks(
                    &refs,
                    loaded.project.session_duration(),
                ))
            });
            loaded.energy_key = key;
        }
        loaded.timeline = timeline::compute(&loaded.project, loaded.energy.as_deref());
    }
}

/// 回写的 Project 没带 show_id（旧前端、手工拼的对象）时，沿用原归属：
/// 先取内存里的，内存也为空（迁移前就已缓存）再读磁盘。都为空才保持空串，交给下次迁移
fn keep_show_id(incoming: &mut Project, cached: &Project, dir: &Path) {
    if !incoming.show_id.is_empty() {
        return;
    }
    incoming.show_id = if cached.show_id.is_empty() {
        store::load(dir).map(|disk| disk.show_id).unwrap_or_default()
    } else {
        cached.show_id.clone()
    };
}

/// 回写的 Project 未携带 cover_copy（如撤销/部分更新）时，沿用已生成的封面文案缓存
fn keep_cover_copy(incoming: &mut Project, cached: &Project) {
    if incoming.cover_copy.is_none() {
        incoming.cover_copy = cached.cover_copy.clone();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_show_id_keeps_existing_owner() {
        let root = std::env::temp_dir().join(format!("podbay-keep-{}", store::new_id()));
        std::fs::create_dir_all(&root).unwrap();
        let (on_disk, dir) = store::create(&root, "一期", "talk").unwrap();

        // 内存有归属：直接沿用
        let mut incoming = Project { show_id: String::new(), ..on_disk.clone() };
        keep_show_id(&mut incoming, &on_disk, &dir);
        assert_eq!(incoming.show_id, "talk");

        // 内存为空（迁移前缓存）：回落到磁盘
        let stale = Project { show_id: String::new(), ..on_disk.clone() };
        let mut incoming = stale.clone();
        keep_show_id(&mut incoming, &stale, &dir);
        assert_eq!(incoming.show_id, "talk");

        // 显式给出的归属不被改写
        let mut moved = Project { show_id: "other".into(), ..on_disk.clone() };
        keep_show_id(&mut moved, &on_disk, &dir);
        assert_eq!(moved.show_id, "other");
        std::fs::remove_dir_all(root).unwrap();
    }
}
