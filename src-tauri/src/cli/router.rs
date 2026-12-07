/**
 * [INPUT]: 依赖 cli::handlers 的各类业务处理函数、podbay_cli_protocol 的 WireRequest / WireResponse / CliError / ErrorCode
 * [OUTPUT]: 导出 dispatch（按方法名路由、校验并统一返回 WireResponse）
 * [POS]: 泊声桌面端 CLI 请求路由器，对应 Rockshot 的 CLIRequestRouter。所有未知方法返回 unknownMethod，业务错误转为结构化 CliError
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use podbay_cli_protocol::{CliError, ErrorCode, WireRequest, WireResponse};
use serde_json::Value;
use tauri::AppHandle;

use super::handlers;

pub type HandlerResult = Result<Value, CliError>;

pub async fn dispatch(app: &AppHandle, req: WireRequest) -> WireResponse {
    let result = route(app, &req.method, req.params).await;
    match result {
        Ok(value) => WireResponse::ok(req.id, value),
        Err(error) => WireResponse::err(req.id, error),
    }
}

async fn route(app: &AppHandle, method: &str, params: Value) -> HandlerResult {
    match method {
        "system.status" => handlers::system_status(app),

        "show.list" => handlers::show_list(app),
        "show.create" => handlers::show_create(app, params),
        "show.use" => handlers::show_use(app, params),
        "show.rename" => handlers::show_rename(app, params),
        "show.delete" => handlers::show_delete(app, params),

        "project.list" => handlers::project_list(app, params),
        "project.info" => handlers::project_info(app, params),
        "project.create" => handlers::project_create(app, params),
        "project.rename" => handlers::project_rename(app, params),
        "project.move" => handlers::project_move(app, params),
        "project.delete" => handlers::project_delete(app, params),
        "project.path" => handlers::project_path(app, params),

        "import.audio" => handlers::import_audio(app, params).await,
        "align.clap" => handlers::align_clap(app, params),

        "record.devices" => handlers::record_devices(),
        "record.start" => handlers::record_start(app, params),
        "record.stop" => handlers::record_stop(app, params),
        "record.status" => handlers::record_status(app),

        "transcribe.run" => handlers::transcribe_run(app, params).await,
        "enhance.run" => handlers::enhance_run(app, params).await,
        "fillers.detect" => handlers::fillers_detect(app, params),

        "pipeline.status" => handlers::pipeline_status(app, params),
        "pipeline.start" => handlers::pipeline_start(app, params).await,
        "pipeline.resume" => handlers::pipeline_resume(app, params).await,
        "pipeline.rerun" => handlers::pipeline_rerun(app, params).await,
        "pipeline.cancel" => handlers::pipeline_cancel(app, params),

        "ai.review" => handlers::ai_review(app, params).await,
        "ai.notes" => handlers::ai_notes(app, params).await,
        "ai.coverCopy" => handlers::ai_cover_copy(app, params).await,

        "export.audio" => handlers::export_audio(app, params).await,
        "export.transcript" => handlers::export_transcript(app, params),
        "export.bundle" => handlers::export_bundle(app, params).await,

        "models.list" => handlers::models_list(app),
        "models.download" => handlers::models_download(app, params).await,

        other => Err(CliError::with_hint(
            ErrorCode::UnknownMethod,
            format!("未知方法：{other}"),
            "请更新泊声桌面端或检查命令行工具版本（podbay version）",
        )),
    }
}
