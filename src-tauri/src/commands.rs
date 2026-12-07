/**
 * [INPUT]: 依赖 AppState、store、show、media、clap_align、recorder、asr、ai、llm、models、settings、tasks 等后端模块；依赖 podcast_core 的模型、音频算法、口头指令与 voiceprint 特征提取
 * [OUTPUT]: 导出项目管理（含改名 rename_project）、音频导入（含拍手自动对齐；人声可插入指定行的播放头处）、ASR 转写（一个录音文件一个任务，含串音剔除与口头指令识别）、声纹画、声音美化（按行处理，只重做过期的录音）、试听模式（set_monitor）、AI 文案与导出 IPC 命令；另以 pub(crate) 导出 Job、jobs、transcribe_whisper、transcribe_cloud、is_local_engine、remark_fillers、enhance_voice 供流水线与测试复用
 * [POS]: src-tauri 核心工作台 IPC 命令层；录制台与崩溃恢复命令拆至 record_commands.rs，节目命令在 show_commands.rs；list_projects / open_project 在这里触发旧节目迁移
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::path::PathBuf;
use std::sync::Arc;

use anyhow::Context;
use podcast_core::bleed::{self, Source};
use podcast_core::enhance::{self, EnhanceOptions};
use podcast_core::ffmpeg;
use podcast_core::fillers;
use podcast_core::model::{Clip, Project, Take, Track, TrackKind, Word};
use podcast_core::spoken::{self, SPOKEN_ID_PREFIX};
use podcast_core::timeline::Timeline;
use podcast_core::transcript;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, State};

use crate::ai;
use crate::asr::{self, align, cloud, qwen, whisper};
use podcast_core::snap::{Loudness, SNAP, snap_to_pauses};
use crate::clap_align;
use crate::ffmpeg_mgr::{self, FfmpegStatus};
use crate::llm;
use crate::media::{self, ExportOptions};
use crate::models::{self, ModelInfo};
use crate::player::PlaybackStatus;
use crate::settings::{self, Settings};
use crate::show;
use crate::state::{AppState, ProjectView};
use crate::store::{self, ProjectSummary};
use crate::tasks::{self, TaskCtx};

pub(crate) type CmdResult<T> = Result<T, String>;

fn fail(error: anyhow::Error) -> String {
    format!("{error:#}")
}

pub(crate) trait OrFail<T> {
    fn or_fail(self) -> CmdResult<T>;
}

impl<T> OrFail<T> for anyhow::Result<T> {
    fn or_fail(self) -> CmdResult<T> {
        self.map_err(fail)
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    version: String,
    ffmpeg: Option<String>,
    ffmpeg_info: FfmpegStatus,
    data_dir: String,
    projects_dir: String,
    os_arch: String,
}

#[tauri::command]
pub fn app_info(state: State<'_, AppState>) -> AppInfo {
    let custom = state.settings().ffmpeg_path;
    let ffmpeg_info = ffmpeg_mgr::status(&state.data_dir, custom.as_deref());
    AppInfo {
        version: env!("CARGO_PKG_VERSION").into(),
        ffmpeg: ffmpeg_info.path.clone(),
        ffmpeg_info,
        data_dir: state.data_dir.to_string_lossy().into_owned(),
        projects_dir: state.root().to_string_lossy().into_owned(),
        os_arch: format!("{} / {}", std::env::consts::OS, std::env::consts::ARCH),
    }
}

/// 刷新并返回最新的 FFmpeg 探测与体检状态
#[tauri::command(async)]
pub fn ffmpeg_status(state: State<'_, AppState>) -> FfmpegStatus {
    ffmpeg_mgr::clear_cache();
    let custom = state.settings().ffmpeg_path;
    ffmpeg_mgr::status(&state.data_dir, custom.as_deref())
}

/// 一键下载并安装/更新泊声托管版 FFmpeg（带进度与取消支持；装完自动清掉旧的自定义路径以立即生效）
#[tauri::command]
pub fn install_ffmpeg(app: AppHandle) -> CmdResult<String> {
    let state = app.state::<AppState>();
    let data_dir = state.data_dir.clone();
    Ok(tasks::spawn_async(
        &app,
        "ffmpeg",
        "",
        None,
        move |ctx| async move {
            let info = ffmpeg_mgr::install(&data_dir, &ctx).await?;
            // 若此前手动指定过无效自定义路径，安装托管版后自动切回托管优先
            let state = ctx.app().state::<AppState>();
            let mut next = state.settings();
            if next.ffmpeg_path.is_some() {
                next.ffmpeg_path = None;
                let _ = settings::save(&state.data_dir, &next);
                *state.settings.lock().unwrap() = next;
            }
            Ok(json!({ "ffmpegInfo": info }))
        },
    ))
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Settings {
    state.settings()
}

#[tauri::command]
pub fn save_settings(app: AppHandle, mut settings: Settings) -> CmdResult<Settings> {
    let state = app.state::<AppState>();
    // 助手连接只由 ai_commands 写，命令行卸载偏好只由 cli::uninstall/install 写
    {
        let current = state.settings.lock().unwrap();
        settings.agents = current.agents.clone();
        settings.agents_disconnected = current.agents_disconnected.clone();
        settings.cli_link_opt_out = current.cli_link_opt_out;
    }
    settings::save(&state.data_dir, &settings).or_fail()?;
    *state.settings.lock().unwrap() = settings.clone();
    if let Some(cli) = app.try_state::<crate::cli::CliServer>() {
        cli.sync_enabled(&app, settings.cli_enabled);
    }
    Ok(settings)
}

#[tauri::command(async)]
pub fn list_projects(state: State<'_, AppState>) -> CmdResult<Vec<ProjectSummary>> {
    let root = state.root();
    std::fs::create_dir_all(&root).map_err(|error| error.to_string())?;
    // 旧节目没有所属节目：列表前先归入默认节目。迁移失败不挡列表
    if let Err(error) = show::migrate(&root) {
        eprintln!("节目迁移失败: {error:#}");
    }
    Ok(store::list(&root))
}

#[tauri::command(async)]
pub fn create_project(state: State<'_, AppState>, name: String) -> CmdResult<ProjectView> {
    let root = state.root();
    std::fs::create_dir_all(&root).map_err(|error| error.to_string())?;
    let current = show::library(&root).or_fail()?.current_id;
    let (project, _) = store::create(&root, &name, &current).or_fail()?;
    state.open(&project.id).or_fail()
}

#[tauri::command(async)]
pub fn open_project(state: State<'_, AppState>, id: String) -> CmdResult<ProjectView> {
    // 深链或崩溃恢复可能绕过列表直接打开，这里再迁一次，保证旧节目打开即归入默认节目
    let dir = state.project_dir(&id).or_fail()?;
    show::adopt(&state.root(), &dir).or_fail()?;
    state.open(&id).or_fail()
}

#[tauri::command]
pub fn close_project(state: State<'_, AppState>, id: String) {
    state.close(&id);
}

#[tauri::command(async)]
pub fn update_project(state: State<'_, AppState>, project: Project) -> CmdResult<Timeline> {
    state.update(project).or_fail()
}

#[tauri::command(async)]
pub fn patch_project(
    state: State<'_, AppState>,
    id: String,
    patch: crate::state::ProjectPatch,
) -> CmdResult<Timeline> {
    state.patch(&id, patch).or_fail()
}

/// 改节目名。节目开着就经 mutate 落盘并通知窗口，没开就直接改磁盘上的 project.json
#[tauri::command(async)]
pub fn rename_project(app: AppHandle, id: String, name: String) -> CmdResult<()> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err("名字不能为空".into());
    }
    let state = app.state::<AppState>();
    let open = state.projects.lock().unwrap().contains_key(&id);
    (|| {
        if open {
            state.mutate(&app, &id, |project| {
                project.name = name.clone();
                Ok(())
            })?;
        } else {
            let dir = state.project_dir(&id)?;
            let mut project = store::load(&dir)?;
            project.name = name.clone();
            store::save(&dir, &project)?;
        }
        Ok(())
    })()
    .or_fail()
}

#[tauri::command(async)]
pub fn project_dir(state: State<'_, AppState>, id: String) -> CmdResult<String> {
    Ok(state
        .project_dir(&id)
        .or_fail()?
        .to_string_lossy()
        .into_owned())
}

fn valid_asset(name: &str) -> anyhow::Result<()> {
    anyhow::ensure!(
        !name.is_empty() && !name.contains(['/', '\\']) && !name.contains(".."),
        "无效的素材名"
    );
    Ok(())
}

/// Waveform overview as raw bytes (signed min/max pairs, 200 per second),
/// cached next to the project.
#[tauri::command(async)]
pub fn asset_peaks(
    state: State<'_, AppState>,
    project_id: String,
    asset: String,
) -> CmdResult<tauri::ipc::Response> {
    (|| {
        valid_asset(&asset)?;
        let dir = state.project_dir(&project_id)?;
        let source = store::assets_dir(&dir).join(&asset);
        let cache = store::cache_dir(&dir).join(format!("{asset}.peaks"));
        let fresh = match (std::fs::metadata(&cache), std::fs::metadata(&source)) {
            (Ok(cached), Ok(original)) => cached.modified()? >= original.modified()?,
            _ => false,
        };
        if fresh {
            return Ok(tauri::ipc::Response::new(std::fs::read(&cache)?));
        }
        let peaks = podcast_core::peaks::compute_peaks(&*state.asset(&source)?);
        std::fs::create_dir_all(store::cache_dir(&dir))?;
        std::fs::write(&cache, &peaks)?;
        Ok(tauri::ipc::Response::new(peaks))
    })()
    .or_fail()
}

/// 声纹画特征（PRODUCT.md §8.2）。从磁盘上的 project.json 读节目，不打开节目；
/// 结果缓存在 cache/voiceprint.json，project.json 更新后失效。没有声音时返回 None
#[tauri::command(async)]
pub fn voiceprint(
    state: State<'_, AppState>,
    project_id: String,
) -> CmdResult<Option<podcast_core::voiceprint::Voiceprint>> {
    use podcast_core::voiceprint::{VoiceSource, analyze};
    (|| {
        let dir = state.project_dir(&project_id)?;
        let cache = store::cache_dir(&dir).join("voiceprint.json");
        let fresh = match (std::fs::metadata(&cache), std::fs::metadata(dir.join(store::PROJECT_FILE))) {
            (Ok(cached), Ok(project)) => cached.modified()? >= project.modified()?,
            _ => false,
        };
        if fresh && let Ok(bytes) = std::fs::read(&cache) {
            return Ok(serde_json::from_slice(&bytes).ok());
        }
        let project = store::load(&dir)?;
        let duration = project.session_duration();
        let mut assets = Vec::new();
        for (take, _, shift) in project.placed_takes() {
            valid_asset(&take.asset)?;
            assets.push((state.asset(&store::assets_dir(&dir).join(&take.asset))?, take, shift));
        }
        let print = (duration > 0.0 && !assets.is_empty()).then(|| {
            let sources: Vec<VoiceSource> = assets
                .iter()
                .map(|(asset, take, shift)| VoiceSource { asset, offset: *shift, words: &take.words })
                .collect();
            analyze(&sources, duration)
        });
        std::fs::create_dir_all(store::cache_dir(&dir))?;
        std::fs::write(&cache, serde_json::to_vec(&print)?)?;
        Ok(print)
    })()
    .or_fail()
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportRequest {
    pub(crate) project_id: String,
    pub(crate) paths: Vec<String>,
    pub(crate) kind: TrackKind,
    pub(crate) track_id: Option<String>,
    pub(crate) at: Option<f64>,
    #[serde(default)]
    pub(crate) split_channels: bool,
}

#[tauri::command]
pub fn import_audio(app: AppHandle, request: ImportRequest) -> CmdResult<String> {
    let state = app.state::<AppState>();
    let dir = state.project_dir(&request.project_id).or_fail()?;
    let ffmpeg_path = state.ffmpeg().or_fail()?;
    let project_id = request.project_id.clone();
    Ok(tasks::spawn_blocking(
        &app,
        "import",
        &request.project_id,
        request.track_id.clone(),
        move |ctx| {
            let assets = store::assets_dir(&dir);
            std::fs::create_dir_all(&assets)?;
            let count = request.paths.len().max(1);
            let mut voices = Vec::new();
            let mut music = Vec::new();
            for (index, path) in request.paths.iter().enumerate() {
                anyhow::ensure!(!ctx.cancelled(), "已取消");
                let path = PathBuf::from(path);
                let label = path
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned())
                    .unwrap_or_default();
                ctx.progress(index as f32 / count as f32, &format!("解码 {label}"));
                match request.kind {
                    TrackKind::Voice => voices.extend(media::import_voice(
                        &ffmpeg_path,
                        &path,
                        &assets,
                        request.split_channels,
                    )?),
                    TrackKind::Music => {
                        music.push(media::import_music(&ffmpeg_path, &path, &assets)?)
                    }
                }
            }
            let at = request.at.unwrap_or(0.0).max(0.0);
            let state = ctx.app().state::<AppState>();
            // 人声按录音时间放；`at` 是成片时间（播放头）
            let (_, timeline, _) = state.snapshot(&project_id)?;
            let voice_at = timeline.output_to_session(at);
            let template = state.settings().defaults.row_template();
            let into_row = request
                .track_id
                .clone()
                .filter(|_| request.kind == TrackKind::Voice);
            let ((added, aligned), view) = state.mutate(ctx.app(), &project_id, |project| {
                let mut added = Vec::new();
                // 指定了行：依次接在播放头处；没指定：每个文件一行，都从 at 开始（多机位素材靠拍手对齐）
                let mut cursor = request.at.map(|_| voice_at);
                for item in voices {
                    let take = Take {
                        id: store::new_id(),
                        name: item.name,
                        asset: item.file,
                        duration: item.duration,
                        ..Take::default()
                    };
                    let length = take.duration;
                    let row = match &into_row {
                        Some(row) => {
                            let placed = project.place_take(take, Some(row), cursor, &template, &mut store::new_id);
                            cursor = cursor.map(|start| start + length);
                            placed
                        }
                        None => {
                            // 每个文件单独一行：先建行再放
                            let name = project.unique_track_name(&take.name);
                            let row = store::new_id();
                            project.tracks.push(Track {
                                id: row.clone(),
                                name,
                                ..template.clone()
                            });
                            project.place_take(take, Some(&row), Some(voice_at), &template, &mut store::new_id)
                        }
                    };
                    if !added.contains(&row) {
                        added.push(row);
                    }
                }
                let aligned = if request.kind == TrackKind::Voice
                    && into_row.is_none()
                    && at == 0.0
                    && !(request.split_channels && request.paths.len() == 1)
                    && project.voice_tracks().count() >= 2
                {
                    ctx.progress(0.95, "拍手互相关对齐");
                    clap_align::align_tracks(project, &assets, Some(&added))?
                        .results
                        .into_iter()
                        .filter(|item| item.applied)
                        .collect()
                } else {
                    Vec::new()
                };
                if !music.is_empty() {
                    let mut cursor = at;
                    let clips: Vec<Clip> = music
                        .into_iter()
                        .map(|item| {
                            let clip = Clip {
                                id: store::new_id(),
                                name: item.name,
                                asset: item.file,
                                asset_duration: item.duration,
                                source_in: 0.0,
                                source_out: item.duration,
                                start: cursor,
                                ..Clip::default()
                            };
                            cursor += item.duration;
                            clip
                        })
                        .collect();
                    let existing = request.track_id.as_ref().and_then(|id| {
                        project
                            .tracks
                            .iter_mut()
                            .find(|track| &track.id == id)
                    });
                    match existing {
                        Some(track) => {
                            added.push(track.id.clone());
                            track.clips.extend(clips);
                        }
                        None => {
                            let id = store::new_id();
                            added.push(id.clone());
                            project.tracks.push(Track {
                                id,
                                name: "音乐".into(),
                                kind: TrackKind::Music,
                                gain_db: -6.0,
                                clips,
                                ..Track::default()
                            });
                        }
                    }
                }
                Ok((added, aligned))
            })?;
            Ok(json!({ "added": added, "view": view, "aligned": aligned }))
        },
    ))
}

#[tauri::command(async)]
pub fn save_poster_png(path: String, png_base64: String) -> CmdResult<String> {
    (|| {
        let bytes = media::decode_png_base64(&png_base64)?;
        std::fs::write(&path, bytes).with_context(|| format!("保存海报失败: {path}"))?;
        Ok(path)
    })()
    .or_fail()
}

#[tauri::command(async)]
pub fn play(app: AppHandle, from: Option<f64>) -> CmdResult<()> {
    let state = app.state::<AppState>();
    state.player.ensure_started(&app).or_fail()?;
    state.player.play(from);
    Ok(())
}

#[tauri::command]
pub fn pause_playback(state: State<'_, AppState>) {
    state.player.pause();
}

#[tauri::command]
pub fn seek(state: State<'_, AppState>, time: f64) {
    state.player.seek(time);
}

/// 试听模式："product" 成片 / "original" 同响度原声 / "removed" 被拿掉的声音
#[tauri::command]
pub fn set_monitor(state: State<'_, AppState>, project_id: String, mode: String) -> CmdResult<()> {
    use podcast_core::mixer::Monitor;
    let monitor = match mode.as_str() {
        "original" => Monitor::Original,
        "removed" => Monitor::Removed,
        _ => Monitor::Product,
    };
    state.set_monitor(&project_id, monitor).or_fail()
}

#[tauri::command]
pub fn set_playback_speed(state: State<'_, AppState>, speed: f32) -> f32 {
    state.player.set_speed(speed)
}

/// 后台渲染整轨倍速所需的不变调 WAV 缓存并热刷新播放器
#[tauri::command]
pub fn prepare_track_speed(
    app: AppHandle,
    project_id: String,
    track_id: Option<String>,
) -> CmdResult<String> {
    let state = app.state::<AppState>();
    let _ = state.snapshot(&project_id).or_fail()?;
    let pid = project_id.clone();
    let tid = track_id.clone();
    Ok(tasks::spawn_blocking(
        &app,
        "speed",
        &project_id,
        track_id,
        move |ctx| {
            let st = ctx.app().state::<AppState>();
            let (project, _, dir) = st.snapshot(&pid)?;
            ctx.progress(0.15, "渲染整轨倍速缓存");
            let count = st.ensure_speed_assets(&project, &dir, tid.as_deref())?;
            st.refresh_player(&pid);
            ctx.progress(1.0, "完成");
            Ok(json!({ "rendered": count }))
        },
    ))
}

#[tauri::command]
pub fn playback_status(state: State<'_, AppState>) -> PlaybackStatus {
    state.player.status()
}

#[tauri::command]
pub fn cancel_task(state: State<'_, AppState>, id: String) {
    state.tasks.cancel(&id);
}

pub(crate) fn remark_fillers(words: &mut [Word], fillers: &[String]) -> usize {
    for word in words.iter_mut() {
        if word.filler.as_deref() != Some("ai") {
            word.filler = None;
        }
    }
    let hits = fillers::detect(words, fillers);
    for hit in &hits {
        for word in &mut words[hit.start..hit.end] {
            if word.filler.is_none() {
                word.filler = Some(hit.kind.clone());
            }
        }
    }
    hits.len()
}

#[tauri::command(async)]
pub fn detect_fillers(app: AppHandle, project_id: String) -> CmdResult<ProjectView> {
    let state = app.state::<AppState>();
    let fillers = state.settings().fillers;
    let (_, view) = state
        .mutate(&app, &project_id, |project| {
            for take in &mut project.takes {
                remark_fillers(&mut take.words, &fillers);
            }
            Ok(())
        })
        .or_fail()?;
    Ok(view)
}

pub(crate) struct Job {
    pub(crate) id: String,
    name: String,
    path: PathBuf,
}

/// 转写任务：一个录音文件一个。`ids` 可以是行 id（转写这一行的全部录音）或录音 id；为空 = 时间线上的全部录音
pub(crate) fn jobs(state: &AppState, project_id: &str, ids: &[String]) -> anyhow::Result<Vec<Job>> {
    let (project, _, dir) = state.snapshot(project_id)?;
    let jobs: Vec<Job> = project
        .placed_takes()
        .into_iter()
        .filter(|(take, track, _)| ids.is_empty() || ids.contains(&take.id) || ids.contains(&track.id))
        .map(|(take, track, _)| Job {
            id: take.id.clone(),
            name: track.name.clone(),
            path: store::assets_dir(&dir).join(&take.asset),
        })
        .collect();
    anyhow::ensure!(!jobs.is_empty(), "没有可转写的人声");
    Ok(jobs)
}

fn store_words(
    app: &AppHandle,
    project_id: &str,
    take_id: &str,
    mut words: Vec<Word>,
    language: String,
) -> anyhow::Result<usize> {
    let state = app.state::<AppState>();
    remark_fillers(&mut words, &state.settings().fillers);
    let (count, _) = state.mutate(app, project_id, |project| {
        let take = project
            .takes
            .iter_mut()
            .find(|take| take.id == take_id)
            .context("这段录音已被删除")?;
        take.words = words;
        take.language = Some(language);
        Ok(take.words.len())
    })?;
    Ok(count)
}

/// 同一时刻另一支麦录得更响的字，是串音，删掉。按录音文件比较（每个文件整体放在录音时间轴上）
fn remove_crosstalk(app: &AppHandle, project_id: &str) -> anyhow::Result<usize> {
    let state = app.state::<AppState>();
    let (project, _, dir) = state.snapshot(project_id)?;
    let placed: Vec<_> = project
        .placed_takes()
        .into_iter()
        .filter(|(take, _, _)| !take.words.is_empty())
        .collect();
    if placed.len() < 2 {
        return Ok(0);
    }
    let assets = placed
        .iter()
        .map(|(take, _, _)| state.asset(&store::assets_dir(&dir).join(&take.asset)))
        .collect::<anyhow::Result<Vec<_>>>()?;
    let sources: Vec<Source<'_>> = placed
        .iter()
        .zip(&assets)
        .map(|((take, _, shift), asset)| Source {
            words: &take.words,
            asset,
            offset: *shift,
        })
        .collect();
    let drops = bleed::crosstalk(&sources, 6.0);
    let plan: Vec<(String, usize, Vec<usize>)> = placed
        .iter()
        .zip(drops)
        .filter(|(_, drops)| !drops.is_empty())
        .map(|((take, _, _), drops)| (take.id.clone(), take.words.len(), drops))
        .collect();
    if plan.is_empty() {
        return Ok(0);
    }
    let (removed, _) = state.mutate(app, project_id, |project| {
        let mut removed = 0;
        for (id, len, drops) in &plan {
            let Some(take) = project.takes.iter_mut().find(|take| &take.id == id) else {
                continue;
            };
            if take.words.len() != *len {
                continue;
            }
            for index in drops.iter().rev() {
                take.words.remove(*index);
                removed += 1;
            }
        }
        Ok(removed)
    })?;
    Ok(removed)
}

/// 在去除串音后的文稿上识别口头指令（「这段重来」「这里剪掉」「标个重点」），
/// 将指令词标为已删并把生成的标记合并进项目（重转写时按录音前缀去重）。`take_ids` 是录音 id
pub(crate) fn apply_spoken_to_project(project: &mut Project, take_ids: &[String]) -> usize {
    let mut total = 0usize;
    for id in take_ids {
        let prefix = format!("{SPOKEN_ID_PREFIX}-{id}-");
        project.markers.retain(|m| !m.id.starts_with(&prefix));
        let Some(shift) = project.take_shift(id) else {
            continue;
        };
        let Some(take) = project.takes.iter_mut().find(|t| &t.id == id) else {
            continue;
        };
        let markers = spoken::apply_spoken_commands(&mut take.words, shift, id);
        total += markers.len();
        project.markers.extend(markers);
    }
    project.markers.sort_by(|a, b| a.time.total_cmp(&b.time));
    total
}

fn apply_spoken_to_tracks(
    app: &AppHandle,
    project_id: &str,
    track_ids: &[String],
) -> anyhow::Result<usize> {
    if track_ids.is_empty() {
        return Ok(0);
    }
    let state = app.state::<AppState>();
    let (count, _) = state.mutate(app, project_id, |project| {
        Ok(apply_spoken_to_project(project, track_ids))
    })?;
    Ok(count)
}

pub(crate) fn transcribe_whisper(
    ctx: Arc<TaskCtx>,
    project_id: String,
    jobs: Vec<Job>,
) -> anyhow::Result<Value> {
    let app = ctx.app().clone();
    let state = app.state::<AppState>();
    let settings = state.settings();
    let model = models::resolve(&state.data_dir, settings.whisper_model.as_deref())?;
    // Qwen3-ASR 出文字、最快的 Whisper 出逐字时间；识别程序复用本机已有的
    let qwen = if models::is_qwen(&model) {
        let bin = qwen::find_crispasr(&state.data_dir).context("缺少 Qwen3-ASR 识别程序，请在设置 › 转写里下载 Qwen3-ASR")?;
        Some((bin, models::resolve_fast(&state.data_dir).ok()))
    } else {
        None
    };
    let scratch = state.data_dir.join("tmp");
    let ffmpeg_path = state.ffmpeg()?;
    let count = jobs.len();
    let mut words = 0;
    let mut done_ids = Vec::with_capacity(count);
    for (index, job) in jobs.iter().enumerate() {
        anyhow::ensure!(!ctx.cancelled(), "已取消");
        let base = index as f32 / count as f32;
        ctx.progress(base, &format!("解码「{}」", job.name));
        let samples = ffmpeg::decode_f32(&ffmpeg_path, &job.path, whisper::RATE)?;
        let reporter = ctx.clone();
        let label = job.name.clone();
        let options = whisper::Options {
            language: &settings.language,
            hints: &settings.hints,
            verbatim: settings.verbatim,
        };
        let report = move |percent: i32| {
            reporter.progress(
                base + percent as f32 / 100.0 / count as f32,
                &format!("识别「{label}」{percent}%"),
            );
        };
        let (result, language) = match &qwen {
            Some((bin, timing)) => qwen::transcribe(bin, &model, timing.as_deref(), &scratch, &samples, options, report, &ctx.cancel)?,
            None => whisper::transcribe(&model, &samples, options, report, &ctx.cancel)?,
        };
        words += store_words(&app, &project_id, &job.id, result, language)?;
        done_ids.push(job.id.clone());
    }
    ctx.progress(0.98, "去除串音");
    let crosstalk = remove_crosstalk(&app, &project_id)?;
    let spoken = apply_spoken_to_tracks(&app, &project_id, &done_ids)?;
    Ok(json!({ "words": words, "crosstalk": crosstalk, "spoken": spoken }))
}

/// 云端转写：豆包直接给逐字时间；其他服务给文字段，再用本机最快的 Whisper 出时间、按字对齐。
/// 没有本机 Whisper 时段内按字数均分（剪辑仍可用，只是时间粗一些）
pub(crate) async fn transcribe_cloud(
    ctx: Arc<TaskCtx>,
    project_id: String,
    jobs: Vec<Job>,
    service_id: String,
) -> anyhow::Result<Value> {
    let app = ctx.app().clone();
    let state = app.state::<AppState>();
    let settings = state.settings();
    let service = cloud::service(&service_id).with_context(|| format!("不认识的转写服务 {service_id}"))?;
    let endpoint = settings.asr_services.endpoint(service.id).cloned().unwrap_or_else(|| settings::Endpoint {
        base_url: service.base_url.into(),
        model: service.models.first().copied().unwrap_or_default().into(),
    });
    let key = cloud::key_for(&settings, service).to_string();
    let timing = if service.word_times { None } else { models::resolve_fast(&state.data_dir).ok() };
    let language = if settings.language == "auto" { "zh".to_string() } else { settings.language.clone() };
    let ffmpeg_path = state.ffmpeg()?;
    let count = jobs.len();
    let mut words = 0;
    let mut done_ids = Vec::with_capacity(count);
    for (index, job) in jobs.into_iter().enumerate() {
        anyhow::ensure!(!ctx.cancelled(), "已取消");
        let base = index as f32 / count as f32;
        let share = 1.0 / count as f32;
        ctx.progress(base, &format!("解码「{}」", job.name));
        let path = job.path.clone();
        let decoder = ffmpeg_path.clone();
        let samples = tauri::async_runtime::spawn_blocking(move || ffmpeg::decode_f32(&decoder, &path, 16_000))
            .await
            .context("解码任务异常退出")??;
        let reporter = ctx.clone();
        let watcher = ctx.clone();
        let label = job.name.clone();
        let name = service.name;
        let upload_share = if timing.is_some() { 0.7 } else { 1.0 };
        let report = move |fraction: f32| reporter.progress(base + fraction * share * upload_share, &format!("{name}识别「{label}」"));
        let result = if service.word_times {
            asr::doubao::transcribe(&endpoint.base_url, &key, &endpoint.model, &settings.hints, samples, report, move || watcher.cancelled()).await?
        } else {
            let samples = Arc::new(samples);
            let segments = cloud::recognize_segments(service, endpoint.clone(), key.clone(), &settings.hints, samples.clone(), report, move || watcher.cancelled()).await?;
            let timing = timing.clone();
            let options_language = settings.language.clone();
            let hints = settings.hints.clone();
            let task = ctx.clone();
            let label = job.name.clone();
            tauri::async_runtime::spawn_blocking(move || -> anyhow::Result<Vec<Word>> {
                let reference = match &timing {
                    Some(model) => {
                        let reporter = task.clone();
                        whisper::transcribe(
                            model,
                            &samples,
                            whisper::Options { language: &options_language, hints: &hints, verbatim: true },
                            move |p| reporter.progress(base + share * (0.7 + p as f32 / 100.0 * 0.3), &format!("对齐时间「{label}」")),
                            &task.cancel,
                        )?
                        .0
                    }
                    None => Vec::new(),
                };
                let mut words = align::segments_to_words(&segments, &reference);
                snap_to_pauses(&mut words, &Loudness::new(&samples, whisper::RATE), SNAP);
                Ok(words)
            })
            .await
            .context("对齐任务异常退出")??
        };
        words += store_words(&app, &project_id, &job.id, result, language.clone())?;
        done_ids.push(job.id);
    }
    ctx.progress(0.98, "去除串音");
    let crosstalk = remove_crosstalk(&app, &project_id)?;
    let spoken = apply_spoken_to_tracks(&app, &project_id, &done_ids)?;
    Ok(json!({ "words": words, "crosstalk": crosstalk, "spoken": spoken }))
}

/// 本机引擎的名字；旧前端可能还传 whisper
pub(crate) fn is_local_engine(engine: &str) -> bool {
    matches!(engine, "local" | "whisper" | "")
}

#[tauri::command]
pub fn transcribe(
    app: AppHandle,
    project_id: String,
    track_ids: Vec<String>,
    engine: Option<String>,
) -> CmdResult<String> {
    let state = app.state::<AppState>();
    let jobs = jobs(&state, &project_id, &track_ids).or_fail()?;
    let engine = engine.unwrap_or_else(|| state.settings().asr_engine);
    let id = project_id.clone();
    Ok(if !is_local_engine(&engine) {
        tasks::spawn_async(&app, "transcribe", &project_id, None, move |ctx| {
            transcribe_cloud(ctx, id, jobs, engine)
        })
    } else {
        tasks::spawn_blocking(&app, "transcribe", &project_id, None, move |ctx| {
            transcribe_whisper(ctx, id, jobs)
        })
    })
}

#[tauri::command]
pub fn ai_review(app: AppHandle, project_id: String, track_ids: Vec<String>) -> CmdResult<String> {
    let state = app.state::<AppState>();
    let settings = state.settings();
    if llm::target(&settings).is_none() {
        return Err("请先在 设置 › AI 里添加一个大模型，或连接本机 AI 助手".into());
    }
    let id = project_id.clone();
    Ok(tasks::spawn_async(
        &app,
        "review",
        &project_id,
        None,
        move |ctx| async move {
            let app = ctx.app().clone();
            let state = app.state::<AppState>();
            let (project, _, _) = state.snapshot(&id)?;
            let tracks: Vec<(String, Vec<Word>)> = project
                .placed_takes()
                .into_iter()
                .filter(|(take, _, _)| !take.words.is_empty())
                .filter(|(take, track, _)| {
                    track_ids.is_empty() || track_ids.contains(&take.id) || track_ids.contains(&track.id)
                })
                .map(|(take, _, _)| (take.id.clone(), take.words.clone()))
                .collect();
            anyhow::ensure!(!tracks.is_empty(), "请先转写");
            let count = tracks.len();
            let mut hidden = 0;
            let mut rewritten = 0;
            for (index, (track_id, words)) in tracks.into_iter().enumerate() {
                let share = 1.0 / count as f32;
                let changes = ai::review(
                    settings.clone(),
                    words,
                    ctx.clone(),
                    index as f32 * share,
                    share,
                )
                .await?;
                state.sync_working_agent_model(&settings);
                let (applied, _) = state.mutate(&app, &id, |project| {
                    Ok(project
                        .takes
                        .iter_mut()
                        .find(|take| take.id == track_id)
                        .map(|take| ai::apply(&mut take.words, &changes))
                        .unwrap_or_default())
                })?;
                hidden += applied.hidden;
                rewritten += applied.rewritten;
            }
            Ok(json!({ "hidden": hidden, "rewritten": rewritten }))
        },
    ))
}

#[tauri::command]
pub fn ai_show_notes(
    app: AppHandle,
    project_id: String,
    style: Option<String>,
) -> CmdResult<String> {
    let id = project_id.clone();
    Ok(tasks::spawn_async(
        &app,
        "notes",
        &project_id,
        None,
        move |ctx| async move {
            let app = ctx.app().clone();
            let state = app.state::<AppState>();
            let settings = state.settings();
            let (project, timeline, _) = state.snapshot(&id)?;
            let lines = transcript::paragraphs(&project, &timeline);
            anyhow::ensure!(!lines.is_empty(), "请先转写");
            let chapters = transcript::to_chapters(&project, &timeline);
            ctx.progress(0.1, "生成节目文案");
            let notes = ai::show_notes(
                &settings,
                ai::transcript_for_notes(&lines, 40_000),
                &project.name,
                style.as_deref(),
                &chapters,
            )
            .await?;
            state.sync_working_agent_model(&settings);
            state.mutate(&app, &id, |project| {
                project.show_notes = Some(notes.clone());
                Ok(())
            })?;
            Ok(json!({ "notes": notes }))
        },
    ))
}

#[tauri::command]
pub fn ai_cover_copy(app: AppHandle, project_id: String) -> CmdResult<String> {
    let id = project_id.clone();
    Ok(tasks::spawn_async(
        &app,
        "cover-copy",
        &project_id,
        None,
        move |ctx| async move {
            let app = ctx.app().clone();
            let state = app.state::<AppState>();
            let settings = state.settings();
            let (project, timeline, _) = state.snapshot(&id)?;
            let lines = transcript::paragraphs(&project, &timeline);
            anyhow::ensure!(!lines.is_empty(), "请先转写");
            let show_name = show::load(&state.root(), &project.show_id)
                .map(|s| s.name)
                .unwrap_or_else(|_| "播客".into());
            ctx.progress(0.15, "正在提炼封面文案与高光切片");
            let copy = ai::cover_copy(
                &settings,
                ai::transcript_for_notes(&lines, 24_000),
                &project.name,
                &show_name,
                timeline.output_duration,
                store::now(),
            )
            .await?;
            state.sync_working_agent_model(&settings);
            state.mutate(&app, &id, |project| {
                project.cover_copy = Some(copy.clone());
                Ok(())
            })?;
            Ok(json!({ "coverCopy": copy }))
        },
    ))
}

/// 美化一段录音并写回节目：成品、降噪中间结果与实测结果写到 Take 上，旧文件随即删除。
/// 处方来自这段录音所在行（Track::enhance）。enhance_track 命令与流水线「声音修复」共用这一个入口
pub(crate) fn enhance_voice(
    app: &AppHandle,
    project_id: &str,
    take_id: &str,
    options: &EnhanceOptions,
    progress: &mut dyn FnMut(f32, &str),
    cancel: &std::sync::atomic::AtomicBool,
) -> anyhow::Result<enhance::EnhanceReport> {
    let state = app.state::<AppState>();
    let ffmpeg_path = state.ffmpeg()?;
    let (project, _, dir) = state.snapshot(project_id)?;
    let asset = project.take(take_id).context("找不到这段录音")?.asset.clone();
    let assets = store::assets_dir(&dir);
    let stamp = store::new_id();
    let file = format!("studio-{stamp}.wav");
    let repaired = format!("repaired-{stamp}.wav");
    let report = enhance::enhance(
        &ffmpeg_path,
        &assets.join(&asset),
        &assets.join(&file),
        Some(&assets.join(&repaired)),
        options,
        progress,
        cancel,
    )
    .inspect_err(|_| {
        let _ = std::fs::remove_file(assets.join(&file));
        let _ = std::fs::remove_file(assets.join(&repaired));
    })?;
    let repaired = report.repaired.then_some(repaired);
    let (previous, _) = state.mutate(app, project_id, |project| {
        let take = project
            .takes
            .iter_mut()
            .find(|take| take.id == take_id)
            .context("这段录音已被删除")?;
        let old = [
            take.enhanced_asset.replace(file.clone()),
            std::mem::replace(&mut take.repaired_asset, repaired.clone()),
        ];
        // 处方（track.enhance）归用户：处理期间用户可能又改了，这里不覆盖，只在结果里记下实际用的那份
        take.enhance_report = Some(report.clone());
        Ok(old)
    })?;
    for name in previous.into_iter().flatten() {
        if name != file && Some(&name) != repaired.as_ref() {
            let _ = std::fs::remove_file(assets.join(name));
        }
    }
    if let Ok((updated, _, updated_dir)) = state.snapshot(project_id) {
        for track in &updated.tracks {
            if !podcast_core::speed::is_normal_speed(track.speed)
                && track.voice_clips.iter().any(|clip| clip.take == take_id)
            {
                let _ = state.ensure_speed_assets(&updated, &updated_dir, Some(&track.id));
            }
        }
        state.refresh_player(project_id);
    }
    Ok(report)
}

/// 处理一行人声：按这一行的处方处理它用到的录音。
/// 只处理还没处理过、或上次用的处方与这次不同的段落：接着录了新的一段时只处理新段
#[tauri::command]
pub fn enhance_track(
    app: AppHandle,
    project_id: String,
    track_id: String,
    options: EnhanceOptions,
) -> CmdResult<String> {
    let state = app.state::<AppState>();
    state.ffmpeg().or_fail()?;
    let (project, _, _) = state.snapshot(&project_id).or_fail()?;
    let placed: Vec<_> = project
        .placed_takes()
        .into_iter()
        .filter(|(_, track, _)| track.id == track_id)
        .collect();
    if placed.is_empty() {
        return Err("这一行还没有录音".into());
    }
    let stale = |take: &Take| {
        take.enhanced_asset.is_none()
            || take.enhance_report.as_ref().is_none_or(|report| report.options != options)
    };
    let mut takes: Vec<String> = placed
        .iter()
        .filter(|(take, _, _)| stale(take))
        .map(|(take, _, _)| take.id.clone())
        .collect();
    // 全都是最新的：用户点了「处理」就是要重做
    if takes.is_empty() {
        takes = placed.iter().map(|(take, _, _)| take.id.clone()).collect();
    }
    let id = project_id.clone();
    let tid = track_id.clone();
    Ok(tasks::spawn_blocking(
        &app,
        "enhance",
        &project_id,
        Some(track_id),
        move |ctx| {
            let app = ctx.app().clone();
            let count = takes.len() as f32;
            let mut reports = Vec::new();
            for (index, take) in takes.iter().enumerate() {
                let base = index as f32 / count;
                let report = enhance_voice(
                    &app,
                    &id,
                    take,
                    &options,
                    &mut |value, message| ctx.progress(base + value / count, message),
                    &ctx.cancel,
                )?;
                reports.push(report);
            }
            // 用户主动触发整轨降噪/美化后，立即设为「成片使用处理结果」并切回成片试听，所见所听即生效
            let st = app.state::<AppState>();
            let _ = st.mutate(&app, &id, |project| {
                if let Some(track) = project.tracks.iter_mut().find(|t| t.id == tid) {
                    track.use_enhanced = true;
                }
                Ok(())
            });
            let _ = st.set_monitor(&id, podcast_core::mixer::Monitor::Product);
            Ok(json!({ "reports": reports }))
        },
    ))
}

/// 用所属播客补全导出元数据中留空的字段（专辑名、主播、简介）
fn enrich_export_metadata(state: &AppState, project: &Project, options: &mut ExportOptions) {
    if options.title.trim().is_empty() {
        options.title = project.name.clone();
    }
    let show = show::load(&state.root(), &project.show_id).ok();
    if options.album.trim().is_empty()
        && let Some(s) = &show
    {
        options.album = s.name.clone();
    }
    if options.artist.trim().is_empty() {
        if let Some(s) = &show
            && !s.hosts.is_empty()
        {
            options.artist = s.hosts.join("、");
        } else {
            let names: Vec<String> = project
                .voice_tracks()
                .map(|t| t.name.trim().to_string())
                .filter(|n| !n.is_empty())
                .collect();
            if !names.is_empty() {
                options.artist = names.join("、");
            }
        }
    }
    if options.comment.trim().is_empty()
        && let Some(s) = &show
    {
        options.comment = s.description.clone();
    }
}

fn safe_filename(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| match c {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            _ => c,
        })
        .collect();
    if cleaned.is_empty() { "podcast".into() } else { cleaned }
}

#[tauri::command]
pub fn export_audio(
    app: AppHandle,
    project_id: String,
    mut options: ExportOptions,
) -> CmdResult<String> {
    let state = app.state::<AppState>();
    let ffmpeg_path = state.ffmpeg().or_fail()?;
    let dir = state.project_dir(&project_id).or_fail()?;
    let id = project_id.clone();
    Ok(tasks::spawn_blocking(
        &app,
        "export",
        &project_id,
        None,
        move |ctx| {
            let state = ctx.app().state::<AppState>();
            let (project, _, _) = state.snapshot(&id)?;
            enrich_export_metadata(&state, &project, &mut options);
            let mixer = state.build_mixer(&id)?;
            let path = media::export_audio(
                &ffmpeg_path,
                &mixer,
                &store::cache_dir(&dir),
                &options,
                &mut |value, message| ctx.progress(value, message),
                &ctx.cancel,
            )?;
            Ok(json!({ "path": path }))
        },
    ))
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishBundleRequest {
    pub project_id: String,
    /// 用户选定的父目录；命令在其中自动建立「{节目名}-发布包」文件夹
    pub parent_dir: String,
    pub audio: ExportOptions,
    pub include_audio: bool,
    pub include_cover: bool,
    pub include_notes: bool,
    pub include_srt: bool,
    pub include_chapters: bool,
    pub include_transcript: bool,
    pub notes_text: Option<String>,
}

/// 一键导出发布包：把勾选的成片音频（含封面与 ID3）、1:1 封面、Show Notes、字幕、章节与逐字稿写入同一目录
#[tauri::command]
pub fn export_publish_bundle(
    app: AppHandle,
    request: PublishBundleRequest,
) -> CmdResult<String> {
    let state = app.state::<AppState>();
    let ffmpeg_path = if request.include_audio {
        Some(state.ffmpeg().or_fail()?)
    } else {
        None
    };
    let project_dir = state.project_dir(&request.project_id).or_fail()?;
    let id = request.project_id.clone();
    Ok(tasks::spawn_blocking(
        &app,
        "export",
        &request.project_id,
        None,
        move |ctx| {
            let state = ctx.app().state::<AppState>();
            let (project, timeline, _) = state.snapshot(&id)?;
            let stem = safe_filename(&project.name);
            let bundle_dir = PathBuf::from(&request.parent_dir).join(format!("{stem}-发布包"));
            std::fs::create_dir_all(&bundle_dir)?;
            let mut written: Vec<String> = Vec::new();

            if request.include_audio {
                let mut opts = request.audio.clone();
                let ext = match opts.format.as_str() {
                    "wav" => "wav",
                    "flac" => "flac",
                    "m4a" => "m4a",
                    _ => "mp3",
                };
                let audio_file = bundle_dir.join(format!("{stem}.{ext}"));
                opts.path = audio_file.to_string_lossy().into_owned();
                enrich_export_metadata(&state, &project, &mut opts);
                let mixer = state.build_mixer(&id)?;
                let ffmpeg = ffmpeg_path.as_deref().context("未找到 ffmpeg")?;
                media::export_audio(
                    ffmpeg,
                    &mixer,
                    &store::cache_dir(&project_dir),
                    &opts,
                    &mut |value, message| ctx.progress(value * 0.85, message),
                    &ctx.cancel,
                )?;
                written.push(format!("{stem}.{ext}"));
            }

            ctx.progress(0.88, "正在打包封面与文稿");
            if request.include_cover
                && let Some(raw) = request.audio.cover_png_base64.as_deref()
                && !raw.trim().is_empty()
            {
                let bytes = media::decode_png_base64(raw)?;
                let name = format!("{stem}-封面.png");
                std::fs::write(bundle_dir.join(&name), bytes)?;
                written.push(name);
            }

            if request.include_notes {
                let notes = request
                    .notes_text
                    .as_deref()
                    .or(project.show_notes.as_deref())
                    .unwrap_or("")
                    .trim();
                if !notes.is_empty() {
                    let name = format!("{stem}-ShowNotes.md");
                    std::fs::write(bundle_dir.join(&name), notes)?;
                    written.push(name);
                }
            }

            let speakers = project.voice_tracks().count() > 1;
            if request.include_srt {
                let srt = transcript::to_srt(&transcript::subtitle_lines(&project, &timeline));
                if !srt.trim().is_empty() {
                    let name = format!("{stem}.srt");
                    std::fs::write(bundle_dir.join(&name), srt)?;
                    written.push(name);
                }
            }

            if request.include_chapters {
                let chapters = transcript::to_chapters(&project, &timeline);
                if !chapters.trim().is_empty() {
                    let name = format!("{stem}-chapters.txt");
                    std::fs::write(bundle_dir.join(&name), chapters)?;
                    written.push(name);
                }
            }

            if request.include_transcript {
                let text = transcript::to_text(&transcript::paragraphs(&project, &timeline), speakers);
                if !text.trim().is_empty() {
                    let name = format!("{stem}-逐字稿.txt");
                    std::fs::write(bundle_dir.join(&name), text)?;
                    written.push(name);
                }
            }

            anyhow::ensure!(!written.is_empty(), "勾选的项当前没有可导出的内容");
            ctx.progress(1.0, "发布包已就绪");
            Ok(json!({
                "path": bundle_dir,
                "bundle": true,
                "files": written,
            }))
        },
    ))
}

#[tauri::command(async)]
pub fn export_transcript(
    state: State<'_, AppState>,
    project_id: String,
    path: String,
    format: String,
) -> CmdResult<String> {
    (|| {
        let (project, timeline, _) = state.snapshot(&project_id)?;
        let speakers = project.voice_tracks().count() > 1;
        let body = match format.as_str() {
            "srt" => transcript::to_srt(&transcript::subtitle_lines(&project, &timeline)),
            "vtt" => transcript::to_vtt(&transcript::subtitle_lines(&project, &timeline)),
            "chapters" => transcript::to_chapters(&project, &timeline),
            "md" => {
                let mut out = format!("# {}\n\n", project.name);
                if let Some(notes) = project
                    .show_notes
                    .as_deref()
                    .filter(|notes| !notes.trim().is_empty())
                {
                    out.push_str(notes.trim());
                    out.push_str("\n\n## 逐字稿\n\n");
                }
                out.push_str(&transcript::to_text(
                    &transcript::paragraphs(&project, &timeline),
                    speakers,
                ));
                out
            }
            _ => transcript::to_text(&transcript::paragraphs(&project, &timeline), speakers),
        };
        anyhow::ensure!(!body.trim().is_empty(), "还没有逐字稿");
        std::fs::write(&path, body)?;
        Ok(path)
    })()
    .or_fail()
}

#[tauri::command(async)]
pub fn list_models(state: State<'_, AppState>) -> Vec<ModelInfo> {
    models::list(&state.data_dir)
}

/// 设置页「重新查找本机已有的模型」
#[tauri::command(async)]
pub fn rescan_models(state: State<'_, AppState>) -> Vec<ModelInfo> {
    models::rescan();
    models::list(&state.data_dir)
}

#[tauri::command]
pub fn download_model(app: AppHandle, id: String) -> CmdResult<String> {
    let state = app.state::<AppState>();
    let data_dir = state.data_dir.clone();
    let mirror = state.settings().hf_mirror;
    Ok(tasks::spawn_async(
        &app,
        "model",
        "",
        Some(id.clone()),
        move |ctx| async move {
            let path = models::download(data_dir, id, mirror, &ctx).await?;
            Ok(json!({ "path": path }))
        },
    ))
}

/// Starts following the reader through `script` from UTF-16 `offset`.
/// Audio comes from whichever recording or monitoring session is running.
#[tauri::command(async)]
pub fn start_prompter(
    app: AppHandle,
    script: String,
    offset: usize,
    source: usize,
) -> CmdResult<String> {
    let state = app.state::<AppState>();
    let model = models::resolve_fast(&state.data_dir).or_fail()?;
    state
        .tap
        .source
        .store(source, std::sync::atomic::Ordering::Relaxed);
    let language = state.settings().language;
    let follower = crate::follower::Follower::start(
        app.clone(),
        state.tap.clone(),
        model.clone(),
        &script,
        offset,
        language,
    );
    let previous = state.follower.lock().unwrap().replace(follower);
    drop(previous);
    Ok(model
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default())
}

#[tauri::command]
pub fn update_prompter(
    state: State<'_, AppState>,
    script: Option<String>,
    offset: usize,
    source: Option<usize>,
) {
    if let Some(source) = source {
        state
            .tap
            .source
            .store(source, std::sync::atomic::Ordering::Relaxed);
    }
    if let Some(follower) = state.follower.lock().unwrap().as_ref() {
        match script {
            Some(script) => follower.set_script(&script, offset),
            None => follower.seek(offset),
        }
    }
}

#[tauri::command(async)]
pub fn stop_prompter(state: State<'_, AppState>) {
    let follower = state.follower.lock().unwrap().take();
    drop(follower);
}

#[cfg(test)]
mod tests {
    use super::*;
    use podcast_core::model::{Marker, MarkerKind};

    #[test]
    fn spoken_commands_dedup_on_retranscribe_and_keep_manual_markers() {
        let mut project = Project {
            markers: vec![
                Marker {
                    id: "manual-1".into(),
                    time: 5.0,
                    label: "开场".into(),
                    kind: MarkerKind::Chapter,
                },
                Marker {
                    id: format!("{SPOKEN_ID_PREFIX}-t1-999"),
                    time: 0.999,
                    label: "旧指令".into(),
                    kind: MarkerKind::Todo,
                },
            ],
            ..crate::fixtures::one_take(
                "t1",
                vec![
                    Word { text: "聊".into(), start: 0.0, end: 0.2, ..Word::default() },
                    Word { text: "标个重点".into(), start: 0.8, end: 1.5, ..Word::default() },
                    Word { text: "继续".into(), start: 2.0, end: 2.3, ..Word::default() },
                ],
                10.0,
            )
        };
        let count = apply_spoken_to_project(&mut project, &["t1".into()]);
        assert_eq!(count, 1);
        assert!(project.takes[0].words[1].deleted);
        assert!(!project.takes[0].words[0].deleted);
        let ids: Vec<&str> = project.markers.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec!["manual-1", "spoken-t1-10800"]);
    }
}
