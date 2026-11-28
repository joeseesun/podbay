/**
 * [INPUT]: 依赖 AppState、store、show、media、clap_align、recorder、asr、ai、llm、models、settings、tasks 等后端模块；依赖 podcast_core 的模型、音频算法、口头指令与 voiceprint 特征提取
 * [OUTPUT]: 导出项目管理、音频导入（含拍手自动对齐）、ASR 转写（含串音剔除与口头指令识别）、声纹画、声音美化、试听模式（set_monitor）、AI 文案与导出 IPC 命令；另以 pub(crate) 导出 Job、jobs、transcribe_whisper、transcribe_doubao、remark_fillers、enhance_voice 供流水线与测试复用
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
use podcast_core::model::{Clip, Project, Track, TrackKind, Word};
use podcast_core::spoken::{self, SPOKEN_ID_PREFIX};
use podcast_core::timeline::Timeline;
use podcast_core::transcript;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, State};

use crate::ai;
use crate::asr::{doubao, qwen, whisper};
use crate::clap_align;
use crate::llm;
use crate::media::{self, ExportOptions};
use crate::models::{self, ModelInfo};
use crate::player::PlaybackStatus;
use crate::settings::{self, LlmSettings, Settings};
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
            let ((added, aligned), view) = state.mutate(ctx.app(), &project_id, |project| {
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
                let aligned = if request.kind == TrackKind::Voice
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
                Ok((added, aligned))
            })?;
            Ok(json!({ "added": added, "view": view, "aligned": aligned }))
        },
    ))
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

/// 在去除串音后的文稿上识别口头指令（「这段重来」「这里剪掉」「标个重点」），
/// 将指令词标为已删并把生成的标记合并进项目（重转写时按轨道前缀去重）。
pub(crate) fn apply_spoken_to_project(project: &mut Project, track_ids: &[String]) -> usize {
    let mut total = 0usize;
    for id in track_ids {
        let prefix = format!("{SPOKEN_ID_PREFIX}-{id}-");
        project.markers.retain(|m| !m.id.starts_with(&prefix));
        let Some(track) = project.tracks.iter_mut().find(|t| &t.id == id) else {
            continue;
        };
        let markers = spoken::apply_spoken_commands(&mut track.words, track.offset, id);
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
    let mut done_ids = Vec::with_capacity(count);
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
        done_ids.push(job.id);
    }
    ctx.progress(0.98, "去除串音");
    let crosstalk = remove_crosstalk(&app, &project_id)?;
    let spoken = apply_spoken_to_tracks(&app, &project_id, &done_ids)?;
    Ok(json!({ "words": words, "crosstalk": crosstalk, "spoken": spoken }))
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

/// 美化一条人声轨并写回节目：成品、降噪中间结果、处方与实测结果一起落盘，旧文件随即删除。
/// enhance_track 命令与流水线「声音修复」共用这一个入口
pub(crate) fn enhance_voice(
    app: &AppHandle,
    project_id: &str,
    track_id: &str,
    options: &EnhanceOptions,
    progress: &mut dyn FnMut(f32, &str),
    cancel: &std::sync::atomic::AtomicBool,
) -> anyhow::Result<enhance::EnhanceReport> {
    let state = app.state::<AppState>();
    let ffmpeg_path = state.ffmpeg()?;
    let (project, _, dir) = state.snapshot(project_id)?;
    let asset = project
        .tracks
        .iter()
        .find(|track| track.id == track_id && track.kind == TrackKind::Voice)
        .context("找不到人声轨")?
        .asset
        .clone()
        .context("该音轨没有音频")?;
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
        let track = project
            .tracks
            .iter_mut()
            .find(|track| track.id == track_id)
            .context("音轨已被删除")?;
        let old = [
            track.enhanced_asset.replace(file.clone()),
            std::mem::replace(&mut track.repaired_asset, repaired.clone()),
        ];
        // 处方（track.enhance）归用户：处理期间用户可能又改了，这里不覆盖，只记下实际用的那份
        track.use_enhanced = true;
        track.enhance_report = Some(report.clone());
        Ok(old)
    })?;
    for name in previous.into_iter().flatten() {
        if name != file && Some(&name) != repaired.as_ref() {
            let _ = std::fs::remove_file(assets.join(name));
        }
    }
    Ok(report)
}

#[tauri::command]
pub fn enhance_track(
    app: AppHandle,
    project_id: String,
    track_id: String,
    options: EnhanceOptions,
) -> CmdResult<String> {
    let state = app.state::<AppState>();
    state.ffmpeg().or_fail()?;
    let id = project_id.clone();
    let task_track = track_id.clone();
    Ok(tasks::spawn_blocking(
        &app,
        "enhance",
        &project_id,
        Some(track_id),
        move |ctx| {
            let app = ctx.app().clone();
            let report = enhance_voice(
                &app,
                &id,
                &task_track,
                &options,
                &mut |value, message| ctx.progress(value, message),
                &ctx.cancel,
            )?;
            Ok(json!({ "report": report }))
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
            tracks: vec![Track {
                id: "t1".into(),
                offset: 10.0,
                words: vec![
                    Word { text: "聊".into(), start: 0.0, end: 0.2, ..Word::default() },
                    Word { text: "标个重点".into(), start: 0.8, end: 1.5, ..Word::default() },
                    Word { text: "继续".into(), start: 2.0, end: 2.3, ..Word::default() },
                ],
                ..Track::default()
            }],
            ..Project::default()
        };
        let count = apply_spoken_to_project(&mut project, &["t1".into()]);
        assert_eq!(count, 1);
        assert!(project.tracks[0].words[1].deleted);
        assert!(!project.tracks[0].words[0].deleted);
        let ids: Vec<&str> = project.markers.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec!["manual-1", "spoken-t1-10800"]);
    }
}
