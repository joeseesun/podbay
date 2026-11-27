//! [INPUT]: 依赖 podcast_core（能量包络、混音、模型、时间线、WAV）与本地 player/recorder/retro/settings/store/tasks
//! [OUTPUT]: 导出 AppState、Loaded 与 ProjectView，维护项目缓存、音频 Asset 池、回溯缓冲与录音/播放会话
//! [POS]: src-tauri 的共享状态中枢；所有 IPC 命令与后台任务通过它原子修改项目并推送 project 事件
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use anyhow::Context;
use podcast_core::energy::EnergyEnvelope;
use podcast_core::mixer::Mixer;
use podcast_core::model::Project;
use podcast_core::timeline::{self, Timeline};
use podcast_core::wav::AudioAsset;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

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

pub struct Loaded {
    pub project: Project,
    pub dir: PathBuf,
    pub timeline: Timeline,
    pub energy: Option<Arc<EnergyEnvelope>>,
    energy_key: String,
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
    pub tasks: Tasks,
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
            tasks: Tasks::default(),
        })
    }

    pub fn settings(&self) -> Settings {
        self.settings.lock().unwrap().clone()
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
        podcast_core::ffmpeg::find_ffmpeg().context("未找到 ffmpeg。请先安装：brew install ffmpeg")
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
            let path = store::assets_dir(dir).join(name);
            self.asset(&path)
                .map_err(|error| eprintln!("asset {}: {error:#}", path.display()))
                .ok()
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
                },
            );
            let loaded = projects.get_mut(id).unwrap();
            self.refresh(loaded);
        }
        Ok(projects.get_mut(id).unwrap())
    }

    pub fn open(&self, id: &str) -> anyhow::Result<ProjectView> {
        let mut projects = self.projects.lock().unwrap();
        let loaded = self.load(&mut projects, id)?;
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

    pub fn build_mixer(&self, id: &str) -> anyhow::Result<Mixer> {
        let mut projects = self.projects.lock().unwrap();
        let loaded = self.load(&mut projects, id)?;
        Ok(self.mixer_for(loaded))
    }

    pub fn mixer_for(&self, loaded: &Loaded) -> Mixer {
        Mixer::build(&loaded.project, &loaded.timeline, &self.lookup(&loaded.dir))
    }

    fn refresh(&self, loaded: &mut Loaded) {
        let key: String = loaded
            .project
            .voice_tracks()
            .filter_map(|track| Some(format!("{}@{:.4};", track.active_asset()?, track.offset)))
            .collect();
        if key != loaded.energy_key {
            let lookup = self.lookup(&loaded.dir);
            let assets: Vec<(Arc<AudioAsset>, f64)> = loaded
                .project
                .voice_tracks()
                .filter_map(|track| Some((lookup(track.active_asset()?)?, track.offset)))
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
