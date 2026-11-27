/**
 * [INPUT]: 依赖 AppState、store、show、media、recorder、asr、ai、llm、models、settings、tasks 等后端模块；依赖 podcast_core 的模型、音频算法与 voiceprint 特征提取
 * [OUTPUT]: 导出全部常规 #[tauri::command]（含声纹画特征与海报 PNG 导出）；另以 pub(crate) 导出 Job、jobs、transcribe_whisper、transcribe_doubao、remark_fillers 供流水线与测试复用
 * [POS]: 前端 IPC 的主体实现。节目（Show）命令在 show_commands.rs；list_projects / open_project 在这里触发旧节目迁移。已超 800 行，新功能放独立模块，这里只放薄命令
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::path::PathBuf;
use std::sync::Arc;

use anyhow::Context;
use podcast_core::bleed::{self, Source};
use podcast_core::enhance::{self, EnhanceOptions};
use podcast_core::ffmpeg;
use podcast_core::fillers;
use podcast_core::model::{Clip, Project, Track, TrackKind, Word};
use podcast_core::timeline::Timeline;
use podcast_core::transcript;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, State};

use crate::ai;
use crate::asr::{doubao, qwen, whisper};
use crate::llm;
use crate::media::{self, ExportOptions};
use crate::models::{self, ModelInfo};
use crate::player::PlaybackStatus;
use crate::recorder::{self, InputDevice, RecoveryInfo, SoundcheckReport, SourceSpec};
use crate::settings::{self, LlmSettings, Settings};
use crate::show;
use crate::state::{AppState, ProjectView};
use crate::store::{self, ProjectSummary};
use crate::tasks::{self, TaskCtx};

type CmdResult<T> = Result<T, String>;

fn fail(error: anyhow::Error) -> String {
    format!("{error:#}")
}

trait OrFail<T> {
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
    data_dir: String,
    projects_dir: String,
}

#[tauri::command]
pub fn app_info(state: State<'_, AppState>) -> AppInfo {
    AppInfo {
        version: env!("CARGO_PKG_VERSION").into(),
        ffmpeg: ffmpeg::find_ffmpeg().map(|path| path.to_string_lossy().into_owned()),
        data_dir: state.data_dir.to_string_lossy().into_owned(),
        projects_dir: state.root().to_string_lossy().into_owned(),
    }
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Settings {
    state.settings()
}

#[tauri::command]
pub fn save_settings(state: State<'_, AppState>, settings: Settings) -> CmdResult<Settings> {
    settings::save(&state.data_dir, &settings).or_fail()?;
    *state.settings.lock().unwrap() = settings.clone();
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
pub fn delete_project(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    let dir = state.project_dir(&id).or_fail()?;
    state.close(&id);
    trash::delete(&dir).map_err(|error| format!("移到废纸篓失败: {error}"))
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
        for track in project.voice_tracks() {
            let Some(name) = track.active_asset() else { continue };
            valid_asset(name)?;
            assets.push((state.asset(&store::assets_dir(&dir).join(name))?, track));
        }
        let print = (duration > 0.0 && !assets.is_empty()).then(|| {
            let sources: Vec<VoiceSource> = assets
                .iter()
                .map(|(asset, track)| VoiceSource { asset, offset: track.offset, words: &track.words })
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
    project_id: String,
    paths: Vec<String>,
    kind: TrackKind,
    track_id: Option<String>,
    at: Option<f64>,
    #[serde(default)]
    split_channels: bool,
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
            let (added, view) = state.mutate(ctx.app(), &project_id, |project| {
                let mut added = Vec::new();
                for item in voices {
                    let id = store::new_id();
                    added.push(id.clone());
                    project.tracks.push(Track {
                        id,
                        name: item.name,
                        asset: Some(item.file),
                        duration: item.duration,
                        offset: at,
                        ..Track::default()
                    });
                }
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
                            .find(|track| &track.id == id && track.kind == TrackKind::Music)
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
                Ok(added)
            })?;
            Ok(json!({ "added": added, "view": view }))
        },
    ))
}

#[tauri::command(async)]
pub fn list_input_devices() -> CmdResult<Vec<InputDevice>> {
    recorder::list_inputs().or_fail()
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordRequest {
    project_id: String,
    sources: Vec<SourceSpec>,
    #[serde(default)]
    at: f64,
    #[serde(default)]
    play_along: bool,
    #[serde(default)]
    monitor: bool,
    #[serde(default)]
    prompt_source: usize,
}

/// Starts recording every source into its own track. The take lands at the
/// session time under the playhead `at` (edited-timeline seconds).
#[tauri::command(async)]
pub fn start_recording(app: AppHandle, request: RecordRequest) -> CmdResult<f64> {
    let state = app.state::<AppState>();
    let mut slot = state.recorder.lock().unwrap();
    if slot.is_some() {
        return Err("已经在录音".into());
    }
    let (_, timeline, dir) = state.snapshot(&request.project_id).or_fail()?;
    let offset = if request.monitor {
        0.0
    } else {
        timeline.output_to_session(request.at.max(0.0))
    };
    let target = if request.monitor {
        store::cache_dir(&dir).join("monitor")
    } else {
        store::assets_dir(&dir)
    };
    std::fs::create_dir_all(&target).map_err(|error| error.to_string())?;
    let manifest_path = if request.monitor {
        None
    } else {
        Some(store::cache_dir(&dir).join(recorder::RECOVERY_FILE))
    };
    let play_along = request.play_along && !request.monitor;
    state
        .tap
        .source
        .store(request.prompt_source, std::sync::atomic::Ordering::Relaxed);
    let session = recorder::start(
        &app,
        &target,
        request.sources,
        recorder::Options {
            project_id: request.project_id,
            offset,
            play_along,
            monitor: request.monitor,
            manifest_path,
        },
        state.tap.clone(),
    )
    .or_fail()?;
    if play_along {
        state.player.ensure_started(&app).or_fail()?;
        state.player.play(Some(request.at.max(0.0)));
    }
    *slot = Some(session);
    Ok(offset)
}

#[tauri::command]
pub fn set_record_source(
    state: State<'_, AppState>,
    index: usize,
    muted: bool,
    gain_db: f32,
) -> CmdResult<()> {
    if let Some(session) = state.recorder.lock().unwrap().as_ref() {
        session.set_source_control(index, muted, gain_db);
    }
    Ok(())
}

#[tauri::command(async)]
pub fn run_soundcheck(
    app: AppHandle,
    project_id: String,
    source_index: usize,
    source_name: String,
    seconds: Option<f64>,
) -> CmdResult<SoundcheckReport> {
    let state = app.state::<AppState>();
    let dir = state.project_dir(&project_id).or_fail()?;
    let cache = store::cache_dir(&dir);
    std::fs::create_dir_all(&cache).map_err(|e| e.to_string())?;
    let (samples, rate) = {
        let slot = state.recorder.lock().unwrap();
        let session = slot.as_ref().ok_or("请先开启试音")?;
        session
            .capture_soundcheck(source_index, seconds.unwrap_or(4.0))
            .or_fail()?
    };
    let wav_path = cache.join("soundcheck.wav");
    recorder::analyze_soundcheck(&samples, rate, source_name, &wav_path).or_fail()
}

#[tauri::command(async)]
pub fn play_soundcheck(state: State<'_, AppState>, project_id: String) -> CmdResult<()> {
    let dir = state.project_dir(&project_id).or_fail()?;
    let wav_path = store::cache_dir(&dir).join("soundcheck.wav");
    if !wav_path.is_file() {
        return Err("还没有试音录音".into());
    }
    recorder::play_wav_once(&wav_path).or_fail()
}

#[tauri::command(async)]
pub fn pending_recovery(
    state: State<'_, AppState>,
    project_id: String,
) -> CmdResult<Option<RecoveryInfo>> {
    if state.recorder.lock().unwrap().is_some() {
        return Ok(None);
    }
    let dir = state.project_dir(&project_id).or_fail()?;
    Ok(recorder::read_recovery(&store::cache_dir(&dir)).map(|(_, info)| info))
}

#[tauri::command(async)]
pub fn recover_recording(
    app: AppHandle,
    project_id: String,
    keep: bool,
) -> CmdResult<Option<ProjectView>> {
    let state = app.state::<AppState>();
    let dir = state.project_dir(&project_id).or_fail()?;
    let cache = store::cache_dir(&dir);
    let Some((manifest, _)) = recorder::read_recovery(&cache) else {
        return Ok(None);
    };
    let manifest_path = cache.join(recorder::RECOVERY_FILE);
    if !keep {
        for track in &manifest.tracks {
            let _ = std::fs::remove_file(&track.path);
        }
        let _ = std::fs::remove_file(&manifest_path);
        return Ok(None);
    }
    (|| {
        let assets = store::assets_dir(&dir);
        let ffmpeg_path = state.ffmpeg().ok();
        let mut imported = Vec::new();
        for track in &manifest.tracks {
            let p = PathBuf::from(&track.path);
            let Ok(asset) = podcast_core::wav::AudioAsset::open(&p) else {
                continue;
            };
            let take = recorder::RawTake {
                index: track.index,
                device_index: track.index,
                path: p,
                rate: track.rate,
                frames: asset.frames() as u64,
                spec: SourceSpec {
                    device: String::new(),
                    channel: None,
                    name: track.name.clone(),
                    gain_db: 0.0,
                    muted: false,
                },
            };
            if let Some(item) = media::finalize_take(ffmpeg_path.as_deref(), &take, &assets, None)?
            {
                imported.push(item);
            }
        }
        let _ = std::fs::remove_file(&manifest_path);
        anyhow::ensure!(!imported.is_empty(), "没有可恢复的有效音轨");
        let (_, view) = state.mutate(&app, &project_id, |project| {
            let existing = project
                .tracks
                .iter()
                .filter(|t| t.kind == TrackKind::Voice)
                .count();
            for (index, item) in imported.into_iter().enumerate() {
                project.tracks.push(Track {
                    id: store::new_id(),
                    name: if item.name.trim().is_empty() {
                        format!("恢复录音 {}", existing + index + 1)
                    } else {
                        item.name
                    },
                    asset: Some(item.file),
                    duration: item.duration,
                    offset: manifest.offset,
                    ..Track::default()
                });
            }
            Ok(())
        })?;
        Ok(Some(view))
    })()
    .or_fail()
}

#[tauri::command]
pub fn pause_recording(state: State<'_, AppState>, paused: bool) -> CmdResult<()> {
    let slot = state.recorder.lock().unwrap();
    let session = slot.as_ref().ok_or("当前没有在录音")?;
    session
        .paused
        .store(paused, std::sync::atomic::Ordering::Relaxed);
    if session.play_along {
        if paused {
            state.player.pause();
        } else {
            state.player.play(None);
        }
    }
    Ok(())
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundboardPadInfo {
    id: String,
    name: String,
    custom: bool,
}

fn custom_pad_path(data_dir: &std::path::Path, pad_id: &str) -> anyhow::Result<PathBuf> {
    anyhow::ensure!(
        podcast_core::sfx::find_pad(pad_id).is_some(),
        "未知音效垫 {pad_id}"
    );
    Ok(data_dir.join("soundboard").join(format!("custom-{pad_id}.wav")))
}

#[tauri::command(async)]
pub fn list_soundboard_pads(state: State<'_, AppState>) -> Vec<SoundboardPadInfo> {
    podcast_core::sfx::PADS
        .iter()
        .map(|pad| {
            let custom = custom_pad_path(&state.data_dir, pad.id)
                .map(|p| p.is_file())
                .unwrap_or(false);
            SoundboardPadInfo {
                id: pad.id.to_string(),
                name: pad.name.to_string(),
                custom,
            }
        })
        .collect()
}

#[tauri::command(async)]
pub fn set_soundboard_pad(
    state: State<'_, AppState>,
    pad_id: String,
    source_path: Option<String>,
) -> CmdResult<bool> {
    (|| {
        let target = custom_pad_path(&state.data_dir, &pad_id)?;
        match source_path {
            None => {
                if target.is_file() {
                    std::fs::remove_file(&target)?;
                }
                Ok(false)
            }
            Some(src) => {
                let ffmpeg_path = state.ffmpeg()?;
                if let Some(parent) = target.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                ffmpeg::decode_to_wav(&ffmpeg_path, std::path::Path::new(&src), &target, 2)?;
                Ok(true)
            }
        }
    })()
    .or_fail()
}

#[tauri::command(async)]
pub fn trigger_soundboard(
    state: State<'_, AppState>,
    project_id: String,
    pad_id: String,
    elapsed: Option<f64>,
) -> CmdResult<f64> {
    let dir = state.project_dir(&project_id).or_fail()?;
    let assets = store::assets_dir(&dir);
    std::fs::create_dir_all(&assets).map_err(|e| e.to_string())?;
    let pad = podcast_core::sfx::find_pad(&pad_id).ok_or_else(|| format!("未知音效垫 {pad_id}"))?;
    let custom_path = custom_pad_path(&state.data_dir, &pad_id).or_fail()?;
    let (asset_name, wav_path, duration) = if custom_path.is_file() {
        let asset_name = format!("sfx-custom-{pad_id}.wav");
        let wav_path = assets.join(&asset_name);
        let needs_copy = match (std::fs::metadata(&wav_path), std::fs::metadata(&custom_path)) {
            (Ok(dst), Ok(src)) => dst.modified().ok() < src.modified().ok(),
            _ => true,
        };
        if needs_copy {
            std::fs::copy(&custom_path, &wav_path).map_err(|e| format!("复制自定义音效失败: {e}"))?;
        }
        let dur = podcast_core::wav::AudioAsset::open(&wav_path)
            .map(|a| a.duration())
            .unwrap_or(pad.duration_secs);
        (asset_name, wav_path, dur)
    } else {
        let asset_name = format!("sfx-{pad_id}.wav");
        let wav_path = assets.join(&asset_name);
        podcast_core::sfx::ensure_pad_wav(&pad_id, &wav_path).or_fail()?;
        (asset_name, wav_path, pad.duration_secs)
    };
    if let Some(elapsed) = elapsed
        && let Some(session) = state.recorder.lock().unwrap().as_ref()
    {
        session.record_cue(recorder::SoundboardCue {
            name: pad.name.to_string(),
            asset: asset_name,
            start: (session.offset + elapsed.max(0.0)).max(0.0),
            duration,
        });
    }
    let play_path = wav_path;
    std::thread::spawn(move || {
        let _ = recorder::play_wav_once(&play_path);
    });
    Ok(duration)
}

#[tauri::command(async)]
pub fn save_poster_png(path: String, png_base64: String) -> CmdResult<String> {
    use base64::Engine;
    (|| {
        let clean = png_base64
            .strip_prefix("data:image/png;base64,")
            .unwrap_or(&png_base64);
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(clean)
            .context("海报图片编码无效")?;
        std::fs::write(&path, bytes).with_context(|| format!("保存海报失败: {path}"))?;
        Ok(path)
    })()
    .or_fail()
}

#[tauri::command(async)]
pub fn stop_recording(app: AppHandle, discard: Option<bool>) -> CmdResult<Option<ProjectView>> {
    let state = app.state::<AppState>();
    let session = state
        .recorder
        .lock()
        .unwrap()
        .take()
        .ok_or("当前没有在录音")?;
    if session.play_along {
        state.player.pause();
    }
    let (project_id, offset, monitor) =
        (session.project_id.clone(), session.offset, session.monitor);
    let cues = session.take_cues();
    let takes = session.finish().or_fail()?;
    if monitor || discard.unwrap_or(false) {
        for take in &takes {
            let _ = std::fs::remove_file(&take.path);
        }
        return Ok(None);
    }
    (|| {
        let dir = state.project_dir(&project_id)?;
        let assets = store::assets_dir(&dir);
        let ffmpeg_path = state.ffmpeg().ok();
        let primary = takes.first();
        let ref_duration = primary.map_or(0.0, |t| t.frames as f64 / f64::from(t.rate.max(1)));
        let primary_device = primary.map_or(0, |t| t.device_index);
        let mut imported = Vec::new();
        for take in &takes {
            let effective_rate = if take.device_index != primary_device && ffmpeg_path.is_some() {
                media::drift_effective_rate(take.frames, take.rate, ref_duration).map(|(rate, _)| rate)
            } else {
                None
            };
            if let Some(item) =
                media::finalize_take(ffmpeg_path.as_deref(), take, &assets, effective_rate)?
            {
                imported.push(item);
            }
        }
        anyhow::ensure!(!imported.is_empty(), "没有录到声音");
        let (_, view) = state.mutate(&app, &project_id, |project| {
            let existing = project
                .tracks
                .iter()
                .filter(|track| track.kind == TrackKind::Voice)
                .count();
            for (index, item) in imported.into_iter().enumerate() {
                project.tracks.push(Track {
                    id: store::new_id(),
                    name: if item.name.trim().is_empty() {
                        format!("录音 {}", existing + index + 1)
                    } else {
                        item.name
                    },
                    asset: Some(item.file),
                    duration: item.duration,
                    offset,
                    ..Track::default()
                });
            }
            if !cues.is_empty() {
                let clips: Vec<Clip> = cues
                    .into_iter()
                    .map(|cue| Clip {
                        id: store::new_id(),
                        name: cue.name,
                        asset: cue.asset,
                        asset_duration: cue.duration,
                        source_in: 0.0,
                        source_out: cue.duration,
                        start: cue.start,
                        gain_db: -2.0,
                        fade_in: 0.02,
                        fade_out: 0.08,
                    })
                    .collect();
                if let Some(track) = project
                    .tracks
                    .iter_mut()
                    .find(|t| t.kind == TrackKind::Music && t.name == "音效垫")
                {
                    track.clips.extend(clips);
                } else {
                    project.tracks.push(Track {
                        id: store::new_id(),
                        name: "音效垫".into(),
                        kind: TrackKind::Music,
                        gain_db: -3.0,
                        duck: false,
                        clips,
                        ..Track::default()
                    });
                }
            }
            Ok(())
        })?;
        Ok(Some(view))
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

#[tauri::command]
pub fn set_playback_speed(state: State<'_, AppState>, speed: f32) -> f32 {
    state.player.set_speed(speed)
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
            for track in project
                .tracks
                .iter_mut()
                .filter(|track| track.kind == TrackKind::Voice)
            {
                remark_fillers(&mut track.words, &fillers);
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

pub(crate) fn jobs(state: &AppState, project_id: &str, track_ids: &[String]) -> anyhow::Result<Vec<Job>> {
    let (project, _, dir) = state.snapshot(project_id)?;
    let jobs: Vec<Job> = project
        .voice_tracks()
        .filter(|track| track_ids.is_empty() || track_ids.contains(&track.id))
        .filter_map(|track| {
            Some(Job {
                id: track.id.clone(),
                name: track.name.clone(),
                path: store::assets_dir(&dir).join(track.asset.as_ref()?),
            })
        })
        .collect();
    anyhow::ensure!(!jobs.is_empty(), "没有可转写的人声轨");
    Ok(jobs)
}

fn store_words(
    app: &AppHandle,
    project_id: &str,
    track_id: &str,
    mut words: Vec<Word>,
    language: String,
) -> anyhow::Result<usize> {
    let state = app.state::<AppState>();
    remark_fillers(&mut words, &state.settings().fillers);
    let (count, _) = state.mutate(app, project_id, |project| {
        let track = project
            .tracks
            .iter_mut()
            .find(|track| track.id == track_id)
            .context("音轨已被删除")?;
        track.words = words;
        track.language = Some(language);
        Ok(track.words.len())
    })?;
    Ok(count)
}

/// Drops words that another track recorded louder at the same moment.
fn remove_crosstalk(app: &AppHandle, project_id: &str) -> anyhow::Result<usize> {
    let state = app.state::<AppState>();
    let (project, _, dir) = state.snapshot(project_id)?;
    let tracks: Vec<&Track> = project
        .voice_tracks()
        .filter(|track| !track.words.is_empty())
        .collect();
    if tracks.len() < 2 {
        return Ok(0);
    }
    let assets = tracks
        .iter()
        .map(|track| {
            state.asset(&store::assets_dir(&dir).join(track.asset.as_deref().unwrap_or_default()))
        })
        .collect::<anyhow::Result<Vec<_>>>()?;
    let sources: Vec<Source<'_>> = tracks
        .iter()
        .zip(&assets)
        .map(|(track, asset)| Source {
            words: &track.words,
            asset,
            offset: track.offset,
        })
        .collect();
    let drops = bleed::crosstalk(&sources, 6.0);
    let plan: Vec<(String, usize, Vec<usize>)> = tracks
        .iter()
        .zip(drops)
        .filter(|(_, drops)| !drops.is_empty())
        .map(|(track, drops)| (track.id.clone(), track.words.len(), drops))
        .collect();
    if plan.is_empty() {
        return Ok(0);
    }
    let (removed, _) = state.mutate(app, project_id, |project| {
        let mut removed = 0;
        for (id, len, drops) in &plan {
            let Some(track) = project.tracks.iter_mut().find(|track| &track.id == id) else {
                continue;
            };
            if track.words.len() != *len {
                continue;
            }
            for index in drops.iter().rev() {
                track.words.remove(*index);
                removed += 1;
            }
        }
        Ok(removed)
    })?;
    Ok(removed)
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
    }
    ctx.progress(0.99, "去除串音");
    let crosstalk = remove_crosstalk(&app, &project_id)?;
    Ok(json!({ "words": words, "crosstalk": crosstalk }))
}

pub(crate) async fn transcribe_doubao(
    ctx: Arc<TaskCtx>,
    project_id: String,
    jobs: Vec<Job>,
) -> anyhow::Result<Value> {
    let app = ctx.app().clone();
    let state = app.state::<AppState>();
    let settings = state.settings();
    let ffmpeg_path = state.ffmpeg()?;
    let count = jobs.len();
    let mut words = 0;
    for (index, job) in jobs.into_iter().enumerate() {
        anyhow::ensure!(!ctx.cancelled(), "已取消");
        let base = index as f32 / count as f32;
        ctx.progress(base, &format!("解码「{}」", job.name));
        let path = job.path.clone();
        let decoder = ffmpeg_path.clone();
        let samples = tauri::async_runtime::spawn_blocking(move || {
            ffmpeg::decode_f32(&decoder, &path, 16_000)
        })
        .await
        .context("解码任务异常退出")??;
        let reporter = ctx.clone();
        let watcher = ctx.clone();
        let label = job.name.clone();
        let result = doubao::transcribe(
            settings.doubao.clone(),
            samples,
            move |fraction| {
                reporter.progress(
                    base + fraction / count as f32,
                    &format!("豆包识别「{label}」"),
                );
            },
            move || watcher.cancelled(),
        )
        .await?;
        let language = if settings.language == "auto" {
            "zh".to_string()
        } else {
            settings.language.clone()
        };
        words += store_words(&app, &project_id, &job.id, result, language)?;
    }
    ctx.progress(0.99, "去除串音");
    let crosstalk = remove_crosstalk(&app, &project_id)?;
    Ok(json!({ "words": words, "crosstalk": crosstalk }))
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
    Ok(if engine == "doubao" {
        tasks::spawn_async(&app, "transcribe", &project_id, None, move |ctx| {
            transcribe_doubao(ctx, id, jobs)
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
    if settings.llm.base_url.trim().is_empty() {
        return Err("请先在设置中配置大模型".into());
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
                .voice_tracks()
                .filter(|track| !track.words.is_empty())
                .filter(|track| track_ids.is_empty() || track_ids.contains(&track.id))
                .map(|track| (track.id.clone(), track.words.clone()))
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
                let (applied, _) = state.mutate(&app, &id, |project| {
                    Ok(project
                        .tracks
                        .iter_mut()
                        .find(|track| track.id == track_id)
                        .map(|track| ai::apply(&mut track.words, &changes))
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
            state.mutate(&app, &id, |project| {
                project.show_notes = Some(notes.clone());
                Ok(())
            })?;
            Ok(json!({ "notes": notes }))
        },
    ))
}

#[tauri::command]
pub fn enhance_track(
    app: AppHandle,
    project_id: String,
    track_id: String,
    options: EnhanceOptions,
) -> CmdResult<String> {
    let state = app.state::<AppState>();
    let ffmpeg_path = state.ffmpeg().or_fail()?;
    let (project, _, dir) = state.snapshot(&project_id).or_fail()?;
    let track = project
        .tracks
        .iter()
        .find(|track| track.id == track_id && track.kind == TrackKind::Voice)
        .ok_or("找不到人声轨")?;
    let asset = track.asset.clone().ok_or("该音轨没有音频")?;
    let id = project_id.clone();
    let task_track = track_id.clone();
    Ok(tasks::spawn_blocking(
        &app,
        "enhance",
        &project_id,
        Some(track_id),
        move |ctx| {
            let assets = store::assets_dir(&dir);
            let file = format!("studio-{}.wav", store::new_id());
            enhance::enhance(
                &ffmpeg_path,
                &assets.join(&asset),
                &assets.join(&file),
                &options,
                &mut |value, message| ctx.progress(value, message),
                &ctx.cancel,
            )
            .inspect_err(|_| {
                let _ = std::fs::remove_file(assets.join(&file));
            })?;
            let app = ctx.app().clone();
            let state = app.state::<AppState>();
            let (previous, _) = state.mutate(&app, &id, |project| {
                let track = project
                    .tracks
                    .iter_mut()
                    .find(|track| track.id == task_track)
                    .context("音轨已被删除")?;
                let previous = track.enhanced_asset.replace(file.clone());
                track.use_enhanced = true;
                Ok(previous)
            })?;
            if let Some(previous) = previous.filter(|previous| previous != &file) {
                let _ = std::fs::remove_file(assets.join(previous));
            }
            Ok(json!({ "asset": file }))
        },
    ))
}

#[tauri::command]
pub fn export_audio(
    app: AppHandle,
    project_id: String,
    options: ExportOptions,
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

#[tauri::command]
pub async fn test_llm(settings: LlmSettings) -> CmdResult<String> {
    llm::chat(
        &settings,
        "你是连通性测试。只回复“连接成功”。",
        "ping",
        false,
    )
    .await
    .or_fail()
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
