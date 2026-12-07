/**
 * [INPUT]: 依赖 AppState、commands、record_commands、show、store、trash、pipeline、models、ffmpeg_mgr、llm、asr、media 与 podcast_core
 * [OUTPUT]: 导出全部 CLI RPC 方法处理函数（system / show / project / import / align / record / transcribe / enhance / fillers / pipeline / ai / export / models）
 * [POS]: 泊声桌面端 CLI 业务执行层。复用桌面端全部核心能力与同一份内存状态 AppState，长任务通过 Tasks::wait 等待并在连接断开时自动取消
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::time::Duration;

use podcast_core::enhance::{DenoiseMode, EnhanceOptions, VoiceTimbre};
use podcast_core::model::TrackKind;
use podcast_core::transcript;
use podbay_cli_protocol::{CliError, ErrorCode};
use serde::Deserialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};

use super::router::HandlerResult;
use crate::commands::{self, ImportRequest, PublishBundleRequest};
use crate::ffmpeg_mgr;
use crate::llm;
use crate::media::ExportOptions;
use crate::models;
use crate::pipeline::{self, PipelineRecord, StepId};
use crate::record_commands::{self, RecordRequest};
use crate::recorder::{self, SourceSpec};
use crate::show::{self, Show};
use crate::state::AppState;
use crate::store::{self, ProjectSummary};
use crate::trash;

/* ============================== 通用工具与解析 ============================== */

fn decode<T: for<'de> Deserialize<'de>>(params: Value) -> Result<T, CliError> {
    serde_json::from_value(params).map_err(|err| {
        CliError::new(ErrorCode::InvalidArguments, format!("请求参数无效：{err}"))
    })
}

fn classify_error(msg: String) -> CliError {
    if msg.contains("找不到项目")
        || msg.contains("找不到这段录音")
        || msg.contains("播客不存在")
        || msg.contains("节目不存在")
        || msg.contains("当前没有在录音")
        || msg.contains("没有可转写的人声")
        || msg.contains("这一行还没有录音")
        || msg.contains("还没有逐字稿")
    {
        return CliError::new(ErrorCode::TargetNotFound, msg);
    }
    if msg.contains("已经在录音") || msg.contains("流水线正在运行") {
        return CliError::new(ErrorCode::Busy, msg);
    }
    if msg.contains("ffmpeg")
        || msg.contains("FFmpeg")
        || msg.contains("设置 › AI")
        || msg.contains("设置 › 转写")
        || msg.contains("模型")
        || msg.contains("密钥")
        || msg.contains("API Key")
    {
        return CliError::new(ErrorCode::DependencyMissing, msg);
    }
    if msg.contains("已取消") {
        return CliError::new(ErrorCode::Cancelled, msg);
    }
    CliError::new(ErrorCode::Internal, msg)
}

fn check_output_path(path: &Path, force: bool) -> Result<(), CliError> {
    if path.exists() && !force {
        return Err(CliError::with_hint(
            ErrorCode::InvalidArguments,
            format!("输出文件已存在：{}", path.display()),
            "传入 --force 覆盖已有文件，或指定新的输出路径",
        ));
    }
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
        && !parent.exists()
    {
        std::fs::create_dir_all(parent).map_err(|err| {
            CliError::new(
                ErrorCode::Internal,
                format!("无法创建输出目录 {}：{err}", parent.display()),
            )
        })?;
    }
    Ok(())
}

/// 按精确 ID → 精确名字（忽略大小写）→ 唯一前缀匹配一档播客
fn resolve_show(root: &Path, query: &str) -> Result<Show, CliError> {
    let q = query.trim();
    if q.is_empty() {
        return Err(CliError::new(ErrorCode::InvalidArguments, "播客名称或 ID 不能为空"));
    }
    let lib = show::library(root).map_err(|e| CliError::new(ErrorCode::Internal, format!("{e:#}")))?;
    if let Some(found) = lib.shows.iter().find(|s| s.id == q) {
        return Ok(found.clone());
    }
    let lower = q.to_lowercase();
    let exact: Vec<&Show> = lib.shows.iter().filter(|s| s.name.to_lowercase() == lower).collect();
    if exact.len() == 1 {
        return Ok(exact[0].clone());
    }
    if exact.len() > 1 {
        let ids: Vec<&str> = exact.iter().map(|s| s.id.as_str()).collect();
        return Err(CliError::with_hint(
            ErrorCode::InvalidArguments,
            format!("有多个同名播客「{q}」：{}", ids.join(", ")),
            "请改用播客 ID 指定（可运行 podbay show list 查看）",
        ));
    }
    let prefix: Vec<&Show> = lib
        .shows
        .iter()
        .filter(|s| s.name.to_lowercase().starts_with(&lower))
        .collect();
    if prefix.len() == 1 {
        return Ok(prefix[0].clone());
    }
    if prefix.len() > 1 {
        let ids: Vec<String> = prefix.iter().map(|s| format!("{} ({})", s.name, s.id)).collect();
        return Err(CliError::with_hint(
            ErrorCode::InvalidArguments,
            format!("匹配到多档播客：{}", ids.join(", ")),
            "请提供更完整名称或直接传入播客 ID",
        ));
    }
    Err(CliError::with_hint(
        ErrorCode::TargetNotFound,
        format!("找不到播客：{q}"),
        "运行 podbay show list 查看已有播客",
    ))
}

/// 按 latest → 精确 ID → 精确名字 → 唯一前缀匹配一期节目
fn resolve_project(root: &Path, query: &str) -> Result<ProjectSummary, CliError> {
    let q = query.trim();
    if q.is_empty() {
        return Err(CliError::new(ErrorCode::InvalidArguments, "节目名称或 ID 不能为空"));
    }
    let list = store::list(root);
    if q.eq_ignore_ascii_case("latest") {
        return list.into_iter().next().ok_or_else(|| {
            CliError::with_hint(
                ErrorCode::TargetNotFound,
                "节目库里还没有节目",
                "先运行 podbay project create \"节目名\" 新建一期",
            )
        });
    }
    if let Some(found) = list.iter().find(|p| p.id == q) {
        return Ok(found.clone());
    }
    let lower = q.to_lowercase();
    let exact: Vec<&ProjectSummary> = list.iter().filter(|p| p.name.to_lowercase() == lower).collect();
    if exact.len() == 1 {
        return Ok(exact[0].clone());
    }
    if exact.len() > 1 {
        let ids: Vec<&str> = exact.iter().map(|p| p.id.as_str()).collect();
        return Err(CliError::with_hint(
            ErrorCode::InvalidArguments,
            format!("有多个同名节目「{q}」：{}", ids.join(", ")),
            "请改用节目 ID 指定（运行 podbay project list 查看）",
        ));
    }
    let prefix: Vec<&ProjectSummary> = list
        .iter()
        .filter(|p| p.name.to_lowercase().starts_with(&lower) || p.id.starts_with(q))
        .collect();
    if prefix.len() == 1 {
        return Ok(prefix[0].clone());
    }
    if prefix.len() > 1 {
        let ids: Vec<String> = prefix.iter().map(|p| format!("{} ({})", p.name, p.id)).collect();
        return Err(CliError::with_hint(
            ErrorCode::InvalidArguments,
            format!("匹配到多期节目：{}", ids.join(", ")),
            "请提供更完整名称或直接传入节目 ID",
        ));
    }
    Err(CliError::with_hint(
        ErrorCode::TargetNotFound,
        format!("找不到节目：{q}"),
        "运行 podbay project list 查看全部节目",
    ))
}

/// 连接中途断开（如用户 Ctrl-C）时自动取消后台任务
struct CancelTaskOnDrop {
    app: AppHandle,
    task_id: Option<String>,
}

impl Drop for CancelTaskOnDrop {
    fn drop(&mut self) {
        if let Some(id) = self.task_id.take()
            && let Some(state) = self.app.try_state::<AppState>()
        {
            state.tasks.cancel(&id);
        }
    }
}

async fn await_task(app: &AppHandle, task_id: String) -> HandlerResult {
    let mut guard = CancelTaskOnDrop {
        app: app.clone(),
        task_id: Some(task_id.clone()),
    };
    let rx = app.state::<AppState>().tasks.subscribe(&task_id);
    let Some(rx) = rx else {
        guard.task_id = None;
        return Err(CliError::new(ErrorCode::Internal, "任务未找到或已提前丢失"));
    };
    let event = rx
        .await
        .map_err(|_| CliError::new(ErrorCode::Internal, "任务通道异常关闭"))?;
    guard.task_id = None;
    match event.status {
        "done" => Ok(event.result.unwrap_or_else(|| json!({ "ok": true }))),
        "cancelled" => Err(CliError::new(ErrorCode::Cancelled, "任务已取消")),
        _ => Err(classify_error(
            event.error.unwrap_or_else(|| "任务执行失败".into()),
        )),
    }
}

fn emit_library_changed(app: &AppHandle) {
    let _ = app.emit("library-changed", json!({ "source": "cli" }));
}

/* ============================== system.status ============================== */

pub fn system_status(app: &AppHandle) -> HandlerResult {
    let state = app.state::<AppState>();
    let settings = state.settings();
    let root = state.root();
    let ffmpeg = ffmpeg_mgr::status(&state.data_dir, settings.ffmpeg_path.as_deref());
    let local_models = models::list(&state.data_dir);
    let local_asr_ready = local_models.iter().any(|m| m.path.is_some());
    let asr_ready = if commands::is_local_engine(&settings.asr_engine) {
        local_asr_ready
    } else {
        crate::asr::cloud::service(&settings.asr_engine)
            .map(|svc| !crate::asr::cloud::key_for(&settings, svc).is_empty())
            .unwrap_or(false)
    };
    let llm_target = llm::target(&settings).map(|_| llm::target_label(&settings));
    let shows = show::list(&root);
    let projects = store::list(&root);
    let recording = state.recorder.lock().unwrap().as_ref().map(|s| {
        json!({
            "projectId": s.project_id,
            "elapsedSeconds": s.started_at.elapsed().as_secs_f64(),
            "paused": s.paused.load(Ordering::Relaxed),
            "monitor": s.monitor,
            "sources": s.source_names,
        })
    });

    Ok(json!({
        "appVersion": env!("CARGO_PKG_VERSION"),
        "cliEnabled": settings.cli_enabled,
        "dataDir": state.data_dir.to_string_lossy(),
        "projectsDir": root.to_string_lossy(),
        "ffmpeg": {
            "ready": ffmpeg.path.is_some() && ffmpeg.status == "ok",
            "status": ffmpeg.status,
            "path": ffmpeg.path,
            "version": ffmpeg.version,
        },
        "asr": {
            "engine": settings.asr_engine,
            "ready": asr_ready,
            "installedLocalModels": local_models.iter().filter(|m| m.path.is_some()).count(),
        },
        "llm": {
            "ready": llm_target.is_some(),
            "target": llm_target,
        },
        "showsCount": shows.len(),
        "projectsCount": projects.len(),
        "activeTasks": state.tasks.active_count(),
        "recording": recording,
    }))
}

/* ============================== show.* ============================== */

pub fn show_list(app: &AppHandle) -> HandlerResult {
    let root = app.state::<AppState>().root();
    let _ = std::fs::create_dir_all(&root);
    let lib = show::library(&root).map_err(|e| CliError::new(ErrorCode::Internal, format!("{e:#}")))?;
    Ok(json!(lib))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShowCreateParams {
    name: String,
}

pub fn show_create(app: &AppHandle, params: Value) -> HandlerResult {
    let p: ShowCreateParams = decode(params)?;
    let root = app.state::<AppState>().root();
    let _ = std::fs::create_dir_all(&root);
    let created = show::create(&root, &p.name)
        .map_err(|e| CliError::new(ErrorCode::Internal, format!("{e:#}")))?;
    emit_library_changed(app);
    Ok(json!({ "show": created }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShowRefParams {
    show: String,
}

pub fn show_use(app: &AppHandle, params: Value) -> HandlerResult {
    let p: ShowRefParams = decode(params)?;
    let root = app.state::<AppState>().root();
    let target = resolve_show(&root, &p.show)?;
    show::set_current(&root, &target.id)
        .map_err(|e| CliError::new(ErrorCode::Internal, format!("{e:#}")))?;
    emit_library_changed(app);
    Ok(json!({ "show": target }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShowRenameParams {
    show: String,
    name: String,
}

pub fn show_rename(app: &AppHandle, params: Value) -> HandlerResult {
    let p: ShowRenameParams = decode(params)?;
    let root = app.state::<AppState>().root();
    let target = resolve_show(&root, &p.show)?;
    let updated = show::rename(&root, &target.id, &p.name).map_err(|e| classify_error(format!("{e:#}")))?;
    emit_library_changed(app);
    Ok(json!({ "show": updated }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShowDeleteParams {
    show: String,
    #[serde(default)]
    trash_episodes: bool,
}

pub fn show_delete(app: &AppHandle, params: Value) -> HandlerResult {
    let p: ShowDeleteParams = decode(params)?;
    let root = app.state::<AppState>().root();
    let target = resolve_show(&root, &p.show)?;
    let affected = show::delete(&root, &target.id, p.trash_episodes)
        .map_err(|e| CliError::new(ErrorCode::InvalidArguments, format!("{e:#}")))?;
    emit_library_changed(app);
    Ok(json!({
        "deletedId": target.id,
        "deletedName": target.name,
        "affectedEpisodes": affected,
        "trashedEpisodes": p.trash_episodes,
    }))
}

/* ============================== project.* ============================== */

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct ProjectListParams {
    show: Option<String>,
}

pub fn project_list(app: &AppHandle, params: Value) -> HandlerResult {
    let p: ProjectListParams = decode(params)?;
    let root = app.state::<AppState>().root();
    let _ = std::fs::create_dir_all(&root);
    let _ = show::migrate(&root);
    let filter_show = match p.show {
        Some(ref query) => Some(resolve_show(&root, query)?.id),
        None => None,
    };
    let mut projects = store::list(&root);
    if let Some(show_id) = &filter_show {
        projects.retain(|item| &item.show_id == show_id);
    }
    Ok(json!({ "projects": projects, "showId": filter_show }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectRefParams {
    project: String,
}

pub fn project_info(app: &AppHandle, params: Value) -> HandlerResult {
    let p: ProjectRefParams = decode(params)?;
    let state = app.state::<AppState>();
    let root = state.root();
    let summary = resolve_project(&root, &p.project)?;
    let (project, timeline, dir) = state
        .snapshot(&summary.id)
        .map_err(|e| classify_error(format!("{e:#}")))?;
    let pipe = pipeline::pipeline_status(app.clone(), summary.id.clone()).ok().flatten();
    let tracks: Vec<Value> = project
        .tracks
        .iter()
        .map(|t| {
            json!({
                "id": t.id,
                "name": t.name,
                "kind": t.kind,
                "muted": t.muted,
                "locked": t.locked,
                "gainDb": t.gain_db,
                "speed": t.speed,
                "useEnhanced": t.use_enhanced,
                "voiceClips": t.voice_clips.len(),
                "musicClips": t.clips.len(),
            })
        })
        .collect();
    let takes: Vec<Value> = project
        .takes
        .iter()
        .map(|tk| {
            json!({
                "id": tk.id,
                "name": tk.name,
                "duration": tk.duration,
                "words": tk.words.len(),
                "deletedWords": tk.words.iter().filter(|w| w.deleted).count(),
                "fillers": tk.words.iter().filter(|w| w.filler.is_some() && !w.deleted).count(),
                "enhanced": tk.enhanced_asset.is_some(),
                "language": tk.language,
            })
        })
        .collect();
    let total_words: usize = project.takes.iter().map(|t| t.words.len()).sum();
    let chapters = transcript::to_chapters(&project, &timeline);
    Ok(json!({
        "id": project.id,
        "name": project.name,
        "showId": project.show_id,
        "dir": dir.to_string_lossy(),
        "createdAt": project.created_at,
        "updatedAt": project.updated_at,
        "sessionDuration": project.session_duration(),
        "outputDuration": timeline.output_duration,
        "totalWords": total_words,
        "hasShowNotes": project.show_notes.as_deref().is_some_and(|s| !s.trim().is_empty()),
        "markersCount": project.markers.len(),
        "chapters": chapters,
        "tracks": tracks,
        "takes": takes,
        "pipeline": pipe,
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectCreateParams {
    name: String,
    #[serde(default)]
    show: Option<String>,
}

pub fn project_create(app: &AppHandle, params: Value) -> HandlerResult {
    let p: ProjectCreateParams = decode(params)?;
    let state = app.state::<AppState>();
    let root = state.root();
    std::fs::create_dir_all(&root).map_err(|e| CliError::new(ErrorCode::Internal, e.to_string()))?;
    let show_id = match p.show {
        Some(ref query) => resolve_show(&root, query)?.id,
        None => show::library(&root)
            .map_err(|e| CliError::new(ErrorCode::Internal, format!("{e:#}")))?
            .current_id,
    };
    let (project, dir) = store::create(&root, &p.name, &show_id)
        .map_err(|e| CliError::new(ErrorCode::Internal, format!("{e:#}")))?;
    emit_library_changed(app);
    Ok(json!({
        "id": project.id,
        "name": project.name,
        "showId": project.show_id,
        "dir": dir.to_string_lossy(),
        "createdAt": project.created_at,
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectRenameParams {
    project: String,
    name: String,
}

pub fn project_rename(app: &AppHandle, params: Value) -> HandlerResult {
    let p: ProjectRenameParams = decode(params)?;
    let root = app.state::<AppState>().root();
    let target = resolve_project(&root, &p.project)?;
    commands::rename_project(app.clone(), target.id.clone(), p.name.clone())
        .map_err(classify_error)?;
    emit_library_changed(app);
    Ok(json!({ "id": target.id, "name": p.name.trim() }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectMoveParams {
    project: String,
    show: String,
}

pub fn project_move(app: &AppHandle, params: Value) -> HandlerResult {
    let p: ProjectMoveParams = decode(params)?;
    let state = app.state::<AppState>();
    let root = state.root();
    let target_proj = resolve_project(&root, &p.project)?;
    let target_show = resolve_show(&root, &p.show)?;
    let dir = state
        .project_dir(&target_proj.id)
        .map_err(|e| classify_error(format!("{e:#}")))?;
    show::set_project_show_id(&root, &dir, &target_show.id)
        .map_err(|e| CliError::new(ErrorCode::Internal, format!("{e:#}")))?;
    // 如果项目在内存中已打开，同步其 show_id
    if let Some(loaded) = state.projects.lock().unwrap().get_mut(&target_proj.id) {
        loaded.project.show_id = target_show.id.clone();
    }
    emit_library_changed(app);
    Ok(json!({
        "id": target_proj.id,
        "name": target_proj.name,
        "showId": target_show.id,
        "showName": target_show.name,
    }))
}

pub fn project_delete(app: &AppHandle, params: Value) -> HandlerResult {
    let p: ProjectRefParams = decode(params)?;
    let state = app.state::<AppState>();
    let root = state.root();
    let target = resolve_project(&root, &p.project)?;
    state.close(&target.id);
    trash::move_to_trash(&root, &target.id)
        .map_err(|e| CliError::new(ErrorCode::Internal, format!("{e:#}")))?;
    emit_library_changed(app);
    Ok(json!({
        "deletedId": target.id,
        "deletedName": target.name,
        "trashed": true,
    }))
}

pub fn project_path(app: &AppHandle, params: Value) -> HandlerResult {
    let p: ProjectRefParams = decode(params)?;
    let state = app.state::<AppState>();
    let root = state.root();
    let target = resolve_project(&root, &p.project)?;
    let dir = state
        .project_dir(&target.id)
        .map_err(|e| classify_error(format!("{e:#}")))?;
    Ok(json!({
        "id": target.id,
        "name": target.name,
        "path": dir.to_string_lossy(),
    }))
}

/* ============================== import & align ============================== */

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportAudioParams {
    project: String,
    paths: Vec<String>,
    #[serde(default)]
    kind: Option<TrackKind>,
    #[serde(default)]
    track_id: Option<String>,
    #[serde(default)]
    at: Option<f64>,
    #[serde(default)]
    split_channels: bool,
}

pub async fn import_audio(app: &AppHandle, params: Value) -> HandlerResult {
    let p: ImportAudioParams = decode(params)?;
    if p.paths.is_empty() {
        return Err(CliError::new(ErrorCode::InvalidArguments, "至少需要提供一个音频文件路径"));
    }
    for raw in &p.paths {
        let path = Path::new(raw);
        if !path.is_file() {
            return Err(CliError::new(
                ErrorCode::TargetNotFound,
                format!("找不到文件：{raw}"),
            ));
        }
    }
    let root = app.state::<AppState>().root();
    let target = resolve_project(&root, &p.project)?;
    let req = ImportRequest {
        project_id: target.id.clone(),
        paths: p.paths,
        kind: p.kind.unwrap_or(TrackKind::Voice),
        track_id: p.track_id,
        at: p.at,
        split_channels: p.split_channels,
    };
    let task_id = commands::import_audio(app.clone(), req).map_err(classify_error)?;
    let res = await_task(app, task_id).await?;
    emit_library_changed(app);
    Ok(json!({
        "projectId": target.id,
        "addedTracks": res.get("added").cloned().unwrap_or(json!([])),
        "aligned": res.get("aligned").cloned().unwrap_or(json!([])),
    }))
}

pub fn align_clap(app: &AppHandle, params: Value) -> HandlerResult {
    let p: ProjectRefParams = decode(params)?;
    let root = app.state::<AppState>().root();
    let target = resolve_project(&root, &p.project)?;
    let res = record_commands::align_by_clap(app.clone(), target.id.clone())
        .map_err(classify_error)?;
    Ok(json!({
        "projectId": target.id,
        "summary": res.summary,
    }))
}

/* ============================== record.* ============================== */

pub fn record_devices() -> HandlerResult {
    let devices = recorder::list_inputs()
        .map_err(|e| CliError::new(ErrorCode::Internal, format!("{e:#}")))?;
    Ok(json!({ "devices": devices }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecordStartParams {
    project: String,
    #[serde(default)]
    device: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    channel: Option<u16>,
    #[serde(default)]
    gain_db: f32,
    #[serde(default)]
    at: Option<f64>,
    #[serde(default)]
    track_id: Option<String>,
}

pub fn record_start(app: &AppHandle, params: Value) -> HandlerResult {
    let p: RecordStartParams = decode(params)?;
    let state = app.state::<AppState>();
    let root = state.root();
    let target = resolve_project(&root, &p.project)?;
    let devices = recorder::list_inputs()
        .map_err(|e| CliError::new(ErrorCode::PermissionDenied, format!("{e:#}")))?;
    let chosen = match &p.device {
        Some(query) => {
            let q = query.trim().to_lowercase();
            devices
                .iter()
                .find(|d| d.name.to_lowercase() == q)
                .or_else(|| devices.iter().find(|d| d.name.to_lowercase().contains(&q)))
                .cloned()
                .ok_or_else(|| {
                    CliError::with_hint(
                        ErrorCode::TargetNotFound,
                        format!("找不到麦克风设备：{query}"),
                        "运行 podbay devices 查看可用输入设备",
                    )
                })?
        }
        None => devices
            .iter()
            .find(|d| d.is_default)
            .or_else(|| devices.iter().find(|d| !d.is_virtual))
            .or_else(|| devices.first())
            .cloned()
            .ok_or_else(|| {
                CliError::with_hint(
                    ErrorCode::PermissionDenied,
                    "未检测到可用的音频输入设备",
                    "请检查麦克风连接与系统设置 › 隐私与安全性 › 麦克风权限",
                )
            })?,
    };
    let at = match p.at {
        Some(sec) => sec.max(0.0),
        None => {
            let (_, timeline, _) = state
                .snapshot(&target.id)
                .map_err(|e| classify_error(format!("{e:#}")))?;
            timeline.output_duration
        }
    };
    let speaker = p
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("主播")
        .to_string();
    let req = RecordRequest {
        project_id: target.id.clone(),
        sources: vec![SourceSpec {
            device: chosen.name.clone(),
            channel: p.channel,
            name: speaker.clone(),
            gain_db: p.gain_db,
            muted: false,
        }],
        at,
        play_along: false,
        monitor: false,
        prompt_source: 0,
        include_retro: false,
        track_id: p.track_id,
    };
    let offset = record_commands::begin_recording(app, req).map_err(classify_error)?;
    Ok(json!({
        "projectId": target.id,
        "projectName": target.name,
        "device": chosen.name,
        "speaker": speaker,
        "offsetSeconds": offset,
    }))
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct RecordStopParams {
    discard: bool,
}

pub fn record_stop(app: &AppHandle, params: Value) -> HandlerResult {
    let p: RecordStopParams = decode(params)?;
    let view = record_commands::stop_recording(app.clone(), Some(p.discard))
        .map_err(classify_error)?;
    emit_library_changed(app);
    match view {
        Some(v) => Ok(json!({
            "saved": true,
            "projectId": v.project.id,
            "projectName": v.project.name,
            "sessionDuration": v.project.session_duration(),
            "outputDuration": v.timeline.output_duration,
            "takesCount": v.project.takes.len(),
        })),
        None => Ok(json!({ "saved": false, "discarded": true })),
    }
}

pub fn record_status(app: &AppHandle) -> HandlerResult {
    let state = app.state::<AppState>();
    let slot = state.recorder.lock().unwrap();
    let recording = slot.as_ref().map(|s| {
        json!({
            "projectId": s.project_id,
            "elapsedSeconds": s.started_at.elapsed().as_secs_f64(),
            "offsetSeconds": s.offset,
            "paused": s.paused.load(Ordering::Relaxed),
            "monitor": s.monitor,
            "sources": s.source_names,
        })
    });
    Ok(json!({
        "active": recording.is_some(),
        "recording": recording,
    }))
}

/* ============================== transcribe / enhance / fillers ============================== */

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TranscribeParams {
    project: String,
    #[serde(default)]
    track_ids: Vec<String>,
    #[serde(default)]
    engine: Option<String>,
}

pub async fn transcribe_run(app: &AppHandle, params: Value) -> HandlerResult {
    let p: TranscribeParams = decode(params)?;
    let root = app.state::<AppState>().root();
    let target = resolve_project(&root, &p.project)?;
    let task_id = commands::transcribe(app.clone(), target.id.clone(), p.track_ids, p.engine)
        .map_err(classify_error)?;
    let res = await_task(app, task_id).await?;
    emit_library_changed(app);
    Ok(json!({
        "projectId": target.id,
        "words": res.get("words").cloned().unwrap_or(json!(0)),
        "crosstalk": res.get("crosstalk").cloned().unwrap_or(json!(0)),
        "spoken": res.get("spoken").cloned().unwrap_or(json!(0)),
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EnhanceParams {
    project: String,
    #[serde(default)]
    track_id: Option<String>,
    #[serde(default)]
    mode: Option<String>,
    #[serde(default)]
    timbre: Option<String>,
    #[serde(default)]
    strength: Option<f32>,
    #[serde(default)]
    target_lufs: Option<f32>,
    #[serde(default)]
    denoise: Option<bool>,
    #[serde(default)]
    deess: Option<bool>,
}

pub async fn enhance_run(app: &AppHandle, params: Value) -> HandlerResult {
    let p: EnhanceParams = decode(params)?;
    let state = app.state::<AppState>();
    let root = state.root();
    let target = resolve_project(&root, &p.project)?;
    let (project, _, _) = state
        .snapshot(&target.id)
        .map_err(|e| classify_error(format!("{e:#}")))?;

    let track_ids: Vec<String> = match p.track_id {
        Some(ref id) => {
            let found = project
                .tracks
                .iter()
                .find(|t| t.id == *id || t.name == *id)
                .ok_or_else(|| CliError::new(ErrorCode::TargetNotFound, format!("找不到音轨：{id}")))?;
            vec![found.id.clone()]
        }
        None => project
            .voice_tracks()
            .filter(|t| !t.voice_clips.is_empty())
            .map(|t| t.id.clone())
            .collect(),
    };
    if track_ids.is_empty() {
        return Err(CliError::new(ErrorCode::TargetNotFound, "节目里还没有人声音轨"));
    }

    let mut all_reports = Vec::new();
    for tid in track_ids {
        let base_opts = project
            .tracks
            .iter()
            .find(|t| t.id == tid)
            .map(|t| t.enhance)
            .unwrap_or_default();
        let mut opts = EnhanceOptions { ..base_opts };
        if let Some(ref mode) = p.mode {
            opts.denoise_mode = match mode.to_lowercase().as_str() {
                "isolate" => DenoiseMode::Isolate,
                "deep" => DenoiseMode::Deep,
                other => {
                    return Err(CliError::new(
                        ErrorCode::InvalidArguments,
                        format!("未知降噪模式 {other}，可选 isolate 或 deep"),
                    ));
                }
            };
        }
        if let Some(ref timbre) = p.timbre {
            opts.timbre = match timbre.to_lowercase().as_str() {
                "natural" => VoiceTimbre::Natural,
                "warm" => VoiceTimbre::Warm,
                "clear" => VoiceTimbre::Clear,
                other => {
                    return Err(CliError::new(
                        ErrorCode::InvalidArguments,
                        format!("未知音色预设 {other}，可选 natural / warm / clear"),
                    ));
                }
            };
        }
        if let Some(strength) = p.strength {
            opts.strength = strength.clamp(0.0, 1.0);
        }
        if let Some(lufs) = p.target_lufs {
            opts.target_lufs = lufs.clamp(-24.0, -10.0);
        }
        if let Some(denoise) = p.denoise {
            opts.denoise = denoise;
        }
        if let Some(deess) = p.deess {
            opts.deess = deess;
        }
        let task_id = commands::enhance_track(app.clone(), target.id.clone(), tid.clone(), opts)
            .map_err(classify_error)?;
        let res = await_task(app, task_id).await?;
        all_reports.push(json!({
            "trackId": tid,
            "reports": res.get("reports").cloned().unwrap_or(json!([])),
        }));
    }
    Ok(json!({ "projectId": target.id, "tracks": all_reports }))
}

pub fn fillers_detect(app: &AppHandle, params: Value) -> HandlerResult {
    let p: ProjectRefParams = decode(params)?;
    let root = app.state::<AppState>().root();
    let target = resolve_project(&root, &p.project)?;
    let view = commands::detect_fillers(app.clone(), target.id.clone()).map_err(classify_error)?;
    let fillers: usize = view
        .project
        .takes
        .iter()
        .flat_map(|t| t.words.iter())
        .filter(|w| w.filler.is_some() && !w.deleted)
        .count();
    Ok(json!({ "projectId": target.id, "fillers": fillers }))
}

/* ============================== pipeline.* ============================== */

pub fn pipeline_status(app: &AppHandle, params: Value) -> HandlerResult {
    let p: ProjectRefParams = decode(params)?;
    let root = app.state::<AppState>().root();
    let target = resolve_project(&root, &p.project)?;
    let record = pipeline::pipeline_status(app.clone(), target.id.clone()).map_err(classify_error)?;
    Ok(json!({ "projectId": target.id, "pipeline": record }))
}

async fn wait_for_pipeline(app: &AppHandle, project_id: &str) -> Result<PipelineRecord, CliError> {
    loop {
        let record = pipeline::pipeline_status(app.clone(), project_id.to_string())
            .map_err(classify_error)?
            .unwrap_or_default();
        if !record.active {
            return Ok(record);
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PipelineStartParams {
    project: String,
    #[serde(default = "default_true")]
    wait: bool,
    #[serde(default)]
    auto_likely: Option<bool>,
}

fn default_true() -> bool {
    true
}

pub async fn pipeline_start(app: &AppHandle, params: Value) -> HandlerResult {
    let p: PipelineStartParams = decode(params)?;
    let root = app.state::<AppState>().root();
    let target = resolve_project(&root, &p.project)?;
    let mut record = pipeline::pipeline_start(app.clone(), target.id.clone()).map_err(classify_error)?;
    if p.wait {
        record = wait_for_pipeline(app, &target.id).await?;
        if let Some(auto) = p.auto_likely
            && record.ask_likely
        {
            record = pipeline::pipeline_decide_likely(app.clone(), target.id.clone(), auto)
                .map_err(classify_error)?;
        }
    }
    emit_library_changed(app);
    Ok(json!({ "projectId": target.id, "pipeline": record }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PipelineResumeParams {
    project: String,
    #[serde(default = "default_true")]
    wait: bool,
}

pub async fn pipeline_resume(app: &AppHandle, params: Value) -> HandlerResult {
    let p: PipelineResumeParams = decode(params)?;
    let root = app.state::<AppState>().root();
    let target = resolve_project(&root, &p.project)?;
    let mut record = pipeline::pipeline_resume(app.clone(), target.id.clone()).map_err(classify_error)?;
    if p.wait {
        record = wait_for_pipeline(app, &target.id).await?;
    }
    emit_library_changed(app);
    Ok(json!({ "projectId": target.id, "pipeline": record }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PipelineRerunParams {
    project: String,
    step: String,
    #[serde(default = "default_true")]
    wait: bool,
}

pub async fn pipeline_rerun(app: &AppHandle, params: Value) -> HandlerResult {
    let p: PipelineRerunParams = decode(params)?;
    let step = match p.step.to_lowercase().as_str() {
        "align" => StepId::Align,
        "repair" | "enhance" => StepId::Repair,
        "transcribe" => StepId::Transcribe,
        "trim" => StepId::Trim,
        "package" | "wrap" => StepId::Package,
        other => {
            return Err(CliError::new(
                ErrorCode::InvalidArguments,
                format!("未知步骤 {other}，可选 align / repair / transcribe / trim / package"),
            ));
        }
    };
    let root = app.state::<AppState>().root();
    let target = resolve_project(&root, &p.project)?;
    let mut record =
        pipeline::pipeline_rerun(app.clone(), target.id.clone(), step).map_err(classify_error)?;
    if p.wait {
        record = wait_for_pipeline(app, &target.id).await?;
    }
    emit_library_changed(app);
    Ok(json!({ "projectId": target.id, "pipeline": record }))
}

pub fn pipeline_cancel(app: &AppHandle, params: Value) -> HandlerResult {
    let p: ProjectRefParams = decode(params)?;
    let root = app.state::<AppState>().root();
    let target = resolve_project(&root, &p.project)?;
    pipeline::pipeline_cancel(app.clone(), target.id.clone()).map_err(classify_error)?;
    Ok(json!({ "projectId": target.id, "cancelled": true }))
}

/* ============================== ai.* ============================== */

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AiReviewParams {
    project: String,
    #[serde(default)]
    track_ids: Vec<String>,
}

pub async fn ai_review(app: &AppHandle, params: Value) -> HandlerResult {
    let p: AiReviewParams = decode(params)?;
    let root = app.state::<AppState>().root();
    let target = resolve_project(&root, &p.project)?;
    let task_id = commands::ai_review(app.clone(), target.id.clone(), p.track_ids)
        .map_err(classify_error)?;
    let res = await_task(app, task_id).await?;
    Ok(json!({
        "projectId": target.id,
        "hidden": res.get("hidden").cloned().unwrap_or(json!(0)),
        "rewritten": res.get("rewritten").cloned().unwrap_or(json!(0)),
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AiNotesParams {
    project: String,
    #[serde(default)]
    style: Option<String>,
    #[serde(default)]
    output: Option<String>,
    #[serde(default)]
    force: bool,
}

pub async fn ai_notes(app: &AppHandle, params: Value) -> HandlerResult {
    let p: AiNotesParams = decode(params)?;
    if let Some(ref out) = p.output {
        check_output_path(Path::new(out), p.force)?;
    }
    let root = app.state::<AppState>().root();
    let target = resolve_project(&root, &p.project)?;
    let task_id = commands::ai_show_notes(app.clone(), target.id.clone(), p.style)
        .map_err(classify_error)?;
    let res = await_task(app, task_id).await?;
    let notes = res
        .get("notes")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if let Some(ref out) = p.output {
        std::fs::write(out, &notes).map_err(|e| {
            CliError::new(ErrorCode::Internal, format!("写入 Show Notes 失败：{e}"))
        })?;
    }
    Ok(json!({
        "projectId": target.id,
        "notes": notes,
        "path": p.output,
    }))
}

pub async fn ai_cover_copy(app: &AppHandle, params: Value) -> HandlerResult {
    let p: ProjectRefParams = decode(params)?;
    let root = app.state::<AppState>().root();
    let target = resolve_project(&root, &p.project)?;
    let task_id = commands::ai_cover_copy(app.clone(), target.id.clone()).map_err(classify_error)?;
    let res = await_task(app, task_id).await?;
    Ok(json!({
        "projectId": target.id,
        "coverCopy": res.get("coverCopy").cloned().unwrap_or(Value::Null),
    }))
}

/* ============================== export.* ============================== */

fn encode_cover_png(path: Option<&str>) -> Result<Option<String>, CliError> {
    let Some(raw_path) = path else {
        return Ok(None);
    };
    let bytes = std::fs::read(raw_path).map_err(|_| {
        CliError::new(ErrorCode::TargetNotFound, format!("找不到封面图片：{raw_path}"))
    })?;
    use base64::Engine;
    Ok(Some(base64::engine::general_purpose::STANDARD.encode(bytes)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportAudioParams {
    project: String,
    output: String,
    #[serde(default)]
    format: Option<String>,
    #[serde(default = "default_true")]
    normalize: bool,
    #[serde(default = "default_lufs")]
    target_lufs: f32,
    #[serde(default = "default_true")]
    stereo: bool,
    #[serde(default = "default_bitrate")]
    bitrate: u32,
    #[serde(default)]
    title: String,
    #[serde(default)]
    artist: String,
    #[serde(default)]
    album: String,
    #[serde(default)]
    comment: String,
    #[serde(default)]
    cover: Option<String>,
    #[serde(default)]
    force: bool,
}

fn default_lufs() -> f32 {
    -16.0
}

fn default_bitrate() -> u32 {
    192
}

pub async fn export_audio(app: &AppHandle, params: Value) -> HandlerResult {
    let p: ExportAudioParams = decode(params)?;
    let out_path = PathBuf::from(&p.output);
    check_output_path(&out_path, p.force)?;
    let inferred = out_path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_lowercase());
    let format = match (p.format.as_deref(), inferred.as_deref()) {
        (Some(explicit), Some(ext)) if explicit != ext => {
            return Err(CliError::new(
                ErrorCode::InvalidArguments,
                format!("--format {explicit} 与输出路径后缀 .{ext} 不一致"),
            ));
        }
        (Some(explicit), _) => explicit.to_lowercase(),
        (None, Some(ext @ ("mp3" | "m4a" | "wav" | "flac"))) => ext.to_string(),
        (None, None) => "mp3".into(),
        (None, Some(other)) => {
            return Err(CliError::new(
                ErrorCode::InvalidArguments,
                format!("不支持的音频格式 .{other}，支持 mp3 / m4a / wav / flac"),
            ));
        }
    };
    if !matches!(format.as_str(), "mp3" | "m4a" | "wav" | "flac") {
        return Err(CliError::new(
            ErrorCode::InvalidArguments,
            format!("不支持的音频格式 {format}，支持 mp3 / m4a / wav / flac"),
        ));
    }
    let cover_b64 = encode_cover_png(p.cover.as_deref())?;
    let root = app.state::<AppState>().root();
    let target = resolve_project(&root, &p.project)?;
    let opts = ExportOptions {
        path: p.output.clone(),
        format: format.clone(),
        normalize: p.normalize,
        target_lufs: p.target_lufs,
        stereo: p.stereo,
        bitrate: p.bitrate,
        title: p.title,
        artist: p.artist,
        album: p.album,
        comment: p.comment,
        cover_png_base64: cover_b64,
    };
    let task_id = commands::export_audio(app.clone(), target.id.clone(), opts)
        .map_err(classify_error)?;
    let res = await_task(app, task_id).await?;
    let bytes = std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
    Ok(json!({
        "projectId": target.id,
        "path": res.get("path").cloned().unwrap_or(json!(p.output)),
        "format": format,
        "bytes": bytes,
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportTranscriptParams {
    project: String,
    #[serde(default)]
    output: Option<String>,
    #[serde(default)]
    format: Option<String>,
    #[serde(default)]
    force: bool,
}

pub fn export_transcript(app: &AppHandle, params: Value) -> HandlerResult {
    let p: ExportTranscriptParams = decode(params)?;
    let state = app.state::<AppState>();
    let root = state.root();
    let target = resolve_project(&root, &p.project)?;
    let format = p
        .format
        .as_deref()
        .or_else(|| {
            p.output
                .as_deref()
                .filter(|s| *s != "-")
                .and_then(|s| Path::new(s).extension()?.to_str())
        })
        .unwrap_or("txt")
        .to_lowercase();
    if !matches!(format.as_str(), "txt" | "md" | "srt" | "vtt" | "chapters") {
        return Err(CliError::new(
            ErrorCode::InvalidArguments,
            format!("不支持的文稿格式 {format}，可选 txt / md / srt / vtt / chapters"),
        ));
    }
    let write_to_file = p.output.as_deref().filter(|s| !s.is_empty() && *s != "-");
    if let Some(out) = write_to_file {
        check_output_path(Path::new(out), p.force)?;
        commands::export_transcript(state, target.id.clone(), out.to_string(), format.clone())
            .map_err(classify_error)?;
        let bytes = std::fs::metadata(out).map(|m| m.len()).unwrap_or(0);
        return Ok(json!({
            "projectId": target.id,
            "format": format,
            "path": out,
            "bytes": bytes,
        }));
    }
    // 写到临时内存返回给 CLI 直接打印到 stdout
    let (project, timeline, _) = state
        .snapshot(&target.id)
        .map_err(|e| classify_error(format!("{e:#}")))?;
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
    if body.trim().is_empty() {
        return Err(CliError::new(ErrorCode::TargetNotFound, "还没有逐字稿"));
    }
    Ok(json!({
        "projectId": target.id,
        "format": format,
        "content": body,
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportBundleParams {
    project: String,
    parent_dir: String,
    #[serde(default)]
    format: Option<String>,
    #[serde(default = "default_true")]
    normalize: bool,
    #[serde(default = "default_lufs")]
    target_lufs: f32,
    #[serde(default = "default_true")]
    stereo: bool,
    #[serde(default = "default_bitrate")]
    bitrate: u32,
    #[serde(default)]
    cover: Option<String>,
    #[serde(default = "default_true")]
    include_audio: bool,
    #[serde(default = "default_true")]
    include_notes: bool,
    #[serde(default = "default_true")]
    include_srt: bool,
    #[serde(default = "default_true")]
    include_chapters: bool,
    #[serde(default = "default_true")]
    include_transcript: bool,
}

pub async fn export_bundle(app: &AppHandle, params: Value) -> HandlerResult {
    let p: ExportBundleParams = decode(params)?;
    let cover_b64 = encode_cover_png(p.cover.as_deref())?;
    let root = app.state::<AppState>().root();
    let target = resolve_project(&root, &p.project)?;
    let req = PublishBundleRequest {
        project_id: target.id.clone(),
        parent_dir: p.parent_dir,
        audio: ExportOptions {
            format: p.format.unwrap_or_else(|| "mp3".into()),
            normalize: p.normalize,
            target_lufs: p.target_lufs,
            stereo: p.stereo,
            bitrate: p.bitrate,
            cover_png_base64: cover_b64.clone(),
            ..ExportOptions::default()
        },
        include_audio: p.include_audio,
        include_cover: cover_b64.is_some(),
        include_notes: p.include_notes,
        include_srt: p.include_srt,
        include_chapters: p.include_chapters,
        include_transcript: p.include_transcript,
        notes_text: None,
    };
    let task_id = commands::export_publish_bundle(app.clone(), req).map_err(classify_error)?;
    let res = await_task(app, task_id).await?;
    Ok(json!({
        "projectId": target.id,
        "path": res.get("path").cloned().unwrap_or(Value::Null),
        "files": res.get("files").cloned().unwrap_or(json!([])),
    }))
}

/* ============================== models.* ============================== */

pub fn models_list(app: &AppHandle) -> HandlerResult {
    let state = app.state::<AppState>();
    let list = models::list(&state.data_dir);
    Ok(json!({ "models": list }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModelDownloadParams {
    id: String,
}

pub async fn models_download(app: &AppHandle, params: Value) -> HandlerResult {
    let p: ModelDownloadParams = decode(params)?;
    let task_id = commands::download_model(app.clone(), p.id.clone()).map_err(classify_error)?;
    let res = await_task(app, task_id).await?;
    Ok(json!({
        "id": p.id,
        "path": res.get("path").cloned().unwrap_or(Value::Null),
    }))
}
