//! [INPUT]: 依赖 state::AppState、recorder（多轨会话与崩溃恢复）、soundcheck（试音分析与自动设增益）、clap_align（拍手对齐）、media 与 store
//! [OUTPUT]: 导出录制台与双系统对齐相关全部 Tauri IPC 命令（list_input_devices、start_recording、stop_recording、run_soundcheck、align_by_clap、音效（10 格，可改名、换成自己的音频）等）
//! [POS]: src-tauri 的录制台命令边界，从 commands.rs 拆出以控制单文件体积，并在 main.rs 注册。
//!        录完每路音源成为一段录音（Take），经 Project::place_take 放到指定行或同名行，同一位说话人反复录时排在同一行。
//!        begin_recording 是开录的唯一实现（dialog 也用）；stop_recording 先收 dialog 的 AI 音轨（带文稿、单独一行、不降噪）
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

use std::path::PathBuf;
use std::sync::atomic::Ordering;

use anyhow::Context;
use podcast_core::ffmpeg;
use podcast_core::model::{Clip, Take, Track, TrackKind};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::clap_align::{self, ClapAlignSummary};
use crate::commands::{CmdResult, OrFail};
use crate::media;
use crate::recorder::{self, InputDevice, RecoveryInfo, SourceSpec};
use crate::soundcheck::{self, SoundcheckReport};
use crate::state::{AppState, ProjectView};
use crate::store;

#[tauri::command(async)]
pub fn list_input_devices() -> CmdResult<Vec<InputDevice>> {
    recorder::list_inputs().or_fail()
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordRequest {
    pub(crate) project_id: String,
    pub(crate) sources: Vec<SourceSpec>,
    #[serde(default)]
    pub(crate) at: f64,
    #[serde(default)]
    pub(crate) play_along: bool,
    #[serde(default)]
    pub(crate) monitor: bool,
    #[serde(default)]
    pub(crate) prompt_source: usize,
    #[serde(default)]
    pub(crate) include_retro: bool,
    /// 录进哪一行；None = 按音源名放到同名行
    #[serde(default)]
    pub(crate) track_id: Option<String>,
}

/// 开始多轨录音或零写盘试音监听；`include_retro` 把试音期间的最近 60 秒带到录音开头
#[tauri::command(async)]
pub fn start_recording(app: AppHandle, request: RecordRequest) -> CmdResult<f64> {
    begin_recording(&app, request)
}

impl RecordRequest {
    pub fn project_id(&self) -> &str {
        &self.project_id
    }

    /// 第一路音源的名字（和 AI 对谈时就是嘉宾）
    pub fn first_name(&self) -> Option<&str> {
        self.sources.first().map(|source| source.name.as_str())
    }
}

/// 开录的唯一实现：录制台、剪辑台随时录音与和 AI 对谈共用。返回录音落在时间线上的起点（录音时间）
pub fn begin_recording(app: &AppHandle, request: RecordRequest) -> CmdResult<f64> {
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
        .store(request.prompt_source, Ordering::Relaxed);
    let mut session = recorder::start(
        app,
        &target,
        request.sources,
        recorder::Options {
            project_id: request.project_id,
            offset,
            play_along,
            monitor: request.monitor,
            manifest_path,
            include_retro: request.include_retro && !request.monitor,
        },
        state.tap.clone(),
        state.retro.clone(),
    )
    .or_fail()?;
    if play_along {
        state.player.ensure_started(app).or_fail()?;
        state.player.play(Some(request.at.max(0.0)));
    }
    session.track_id = request.track_id;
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

/// 采样 4 秒试音，分析后若需要则直接把该路增益调到位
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
    // 只在注册采集任务和读取初始增益时短暂持锁，避免 4 秒等待期间阻塞静音/开录
    let (rx, timeout, current_db) = {
        let slot = state.recorder.lock().unwrap();
        let session = slot.as_ref().ok_or("请先开启试音")?;
        if !session.monitor {
            return Err("只能在试音监听时执行试音体检".into());
        }
        let current_db = session
            .source_control(source_index)
            .map(|(_, db)| db)
            .unwrap_or(0.0);
        let (rx, timeout) = session.start_soundcheck(source_index, seconds.unwrap_or(4.0));
        (rx, timeout, current_db)
    };
    let (samples, rate) = rx
        .recv_timeout(timeout)
        .context("试音采集超时，请检查麦克风权限或设备状态")
        .or_fail()?;
    let wav_path = cache.join("soundcheck.wav");
    let mut report =
        soundcheck::analyze_soundcheck(&samples, rate, source_name, &wav_path).or_fail()?;
    if let Some(next_db) = soundcheck::suggest_gain(current_db, &report) {
        let slot = state.recorder.lock().unwrap();
        if let Some(session) = slot.as_ref().filter(|s| s.monitor) {
            let muted = session
                .source_control(source_index)
                .is_some_and(|(m, _)| m);
            session.set_source_control(source_index, muted, next_db);
            soundcheck::apply_suggestion(&mut report, current_db, next_db);
        }
    }
    Ok(report)
}

#[tauri::command(async)]
pub fn play_soundcheck(state: State<'_, AppState>, project_id: String) -> CmdResult<()> {
    let dir = state.project_dir(&project_id).or_fail()?;
    let wav_path = store::cache_dir(&dir).join("soundcheck.wav");
    if !wav_path.is_file() {
        return Err("还没有试音录音".into());
    }
    soundcheck::play_wav_once(&wav_path).or_fail()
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
        let template = state.settings().defaults.row_template();
        let (_, view) = state.mutate(&app, &project_id, |project| {
            for item in imported {
                let take = Take {
                    id: store::new_id(),
                    name: if item.name.trim().is_empty() {
                        "恢复的录音".into()
                    } else {
                        item.name
                    },
                    asset: item.file,
                    duration: item.duration,
                    ..Take::default()
                };
                project.place_take(take, None, Some(manifest.offset), &template, &mut store::new_id);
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
    session.paused.store(paused, Ordering::Relaxed);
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
    /// 显示名：用户改过就用用户的，否则用内置名
    name: String,
    /// 内置名，恢复默认时用
    builtin_name: String,
    custom: bool,
}

/// 用户给每格起的名字，存在 data_dir/soundboard/names.json（所有节目通用）
fn pad_names(data_dir: &std::path::Path) -> std::collections::HashMap<String, String> {
    std::fs::read(data_dir.join("soundboard").join("names.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn pad_label(data_dir: &std::path::Path, pad: &podcast_core::sfx::SfxPad) -> String {
    pad_names(data_dir)
        .get(pad.id)
        .cloned()
        .unwrap_or_else(|| pad.name.to_string())
}

fn custom_pad_path(data_dir: &std::path::Path, pad_id: &str) -> anyhow::Result<PathBuf> {
    anyhow::ensure!(
        podcast_core::sfx::find_pad(pad_id).is_some(),
        "未知音效 {pad_id}"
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
                name: pad_label(&state.data_dir, pad),
                builtin_name: pad.name.to_string(),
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

/// 试听某一格（设置页用，不需要打开节目）：有自己的音频就放它，否则放内置合成音
#[tauri::command(async)]
pub fn preview_soundboard(state: State<'_, AppState>, pad_id: String) -> CmdResult<()> {
    (|| {
        let custom = custom_pad_path(&state.data_dir, &pad_id)?;
        let path = if custom.is_file() {
            custom
        } else {
            let builtin = state.data_dir.join("soundboard").join(format!("builtin-{pad_id}.wav"));
            if let Some(parent) = builtin.parent() {
                std::fs::create_dir_all(parent)?;
            }
            podcast_core::sfx::ensure_pad_wav(&pad_id, &builtin)?;
            builtin
        };
        std::thread::spawn(move || {
            let _ = soundcheck::play_wav_once(&path);
        });
        Ok(())
    })()
    .or_fail()
}

/// 改某一格的名字；None 或空串恢复内置名
#[tauri::command(async)]
pub fn set_soundboard_name(state: State<'_, AppState>, pad_id: String, name: Option<String>) -> CmdResult<()> {
    (|| {
        anyhow::ensure!(podcast_core::sfx::find_pad(&pad_id).is_some(), "未知音效 {pad_id}");
        let dir = state.data_dir.join("soundboard");
        std::fs::create_dir_all(&dir)?;
        let mut names = pad_names(&state.data_dir);
        match name.map(|text| text.trim().to_string()).filter(|text| !text.is_empty()) {
            Some(text) => names.insert(pad_id, text),
            None => names.remove(&pad_id),
        };
        std::fs::write(dir.join("names.json"), serde_json::to_vec_pretty(&names)?)?;
        Ok(())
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
    let pad = podcast_core::sfx::find_pad(&pad_id).ok_or_else(|| format!("未知音效 {pad_id}"))?;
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
            name: pad_label(&state.data_dir, &pad),
            asset: asset_name,
            start: (session.offset + elapsed.max(0.0)).max(0.0),
            duration,
        });
    }
    let play_path = wav_path;
    std::thread::spawn(move || {
        let _ = soundcheck::play_wav_once(&play_path);
    });
    Ok(duration)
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
    // 和 AI 对谈：先让 AI 停下、写完 AI 音轨，再收麦克风
    let dialog = crate::dialog::finish(&state);
    let (project_id, offset, monitor) =
        (session.project_id.clone(), session.offset, session.monitor);
    let target = session.track_id.clone();
    let cues = session.take_cues();
    let takes = session.finish().or_fail()?;
    if monitor || discard.unwrap_or(false) {
        for take in &takes {
            let _ = std::fs::remove_file(&take.path);
        }
        if let Some(finished) = &dialog {
            finished.discard();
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
                media::drift_effective_rate(take.frames, take.rate, ref_duration)
                    .map(|(rate, _)| rate)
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
        let ai = dialog.map(|finished| finished.import(&assets)).transpose()?.flatten();
        let template = state.settings().defaults.row_template();
        let (_, view) = state.mutate(&app, &project_id, |project| {
            // 第一路音源进指定的行；其余音源按名字找同名行（同一位说话人接着录），找不到就新建
            for (index, item) in imported.into_iter().enumerate() {
                let take = Take {
                    id: store::new_id(),
                    name: item.name,
                    asset: item.file,
                    duration: item.duration,
                    ..Take::default()
                };
                let row = if index == 0 { target.as_deref() } else { None };
                project.place_take(take, row, Some(offset), &template, &mut store::new_id);
            }
            // AI 的声音是干净的合成声：单独一行（按 AI 名字），不降噪，文稿已带上
            if let Some(ai) = ai {
                let row = Track { use_enhanced: false, ..template.clone() };
                project.place_take(ai, None, Some(offset), &row, &mut store::new_id);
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
                        ..Clip::default()
                    })
                    .collect();
                if let Some(track) = project
                    .tracks
                    .iter_mut()
                    .find(|t| t.kind == TrackKind::Music && (t.name == "音效" || t.name == "音效垫"))
                {
                    track.clips.extend(clips);
                } else {
                    project.tracks.push(Track {
                        id: store::new_id(),
                        name: "音效".into(),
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

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClapAlignResponse {
    pub summary: ClapAlignSummary,
    pub view: ProjectView,
}

/// 按拍手互相关对齐当前节目里的多条人声轨
#[tauri::command(async)]
pub fn align_by_clap(app: AppHandle, project_id: String) -> CmdResult<ClapAlignResponse> {
    let state = app.state::<AppState>();
    let dir = state.project_dir(&project_id).or_fail()?;
    let assets = store::assets_dir(&dir);
    let (summary, view) = state
        .mutate(&app, &project_id, |project| {
            clap_align::align_tracks(project, &assets, None)
        })
        .or_fail()?;
    Ok(ClapAlignResponse { summary, view })
}
