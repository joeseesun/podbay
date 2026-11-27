/**
 * [INPUT]: 依赖 pipeline::run 的执行层；依赖 tauri 的 AppHandle 注册 IPC 命令
 * [OUTPUT]: 导出 Runs、recover_all，以及 pipeline_status/start/resume/rerun/cancel/decide_likely 六个 IPC 命令
 * [POS]: 一键成片流水线（PRODUCT.md §2.1、§2.2）的模块入口与 IPC 面。子模块分工：
 *        plan.rs 纯状态机与 pipeline.json 落盘；edits.rs 每处修改的形状与非破坏执行/收回；
 *        trim.rs 规则精简分级；retake.rs 口误重录识别（前端 retakes.ts 的移植）；run.rs 把步骤串成后台任务
 *        前端经 "pipeline" 事件拿到整份 PipelineRecord，经 "task" 事件（kind = "pipeline"）拿到当前步骤进度
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
mod edits;
mod plan;
mod retake;
mod run;
mod trim;

use tauri::AppHandle;

pub use plan::{PipelineRecord, StepId};
pub use run::{Runs, recover_all};

type CmdResult<T> = Result<T, String>;

fn fail(error: anyhow::Error) -> String {
    format!("{error:#}")
}

#[tauri::command(async)]
pub fn pipeline_status(app: AppHandle, project_id: String) -> CmdResult<Option<PipelineRecord>> {
    run::status(&app, &project_id).map_err(fail)
}

#[tauri::command(async)]
pub fn pipeline_start(app: AppHandle, project_id: String) -> CmdResult<PipelineRecord> {
    run::start(&app, &project_id).map_err(fail)
}

#[tauri::command(async)]
pub fn pipeline_resume(app: AppHandle, project_id: String) -> CmdResult<PipelineRecord> {
    run::resume(&app, &project_id).map_err(fail)
}

#[tauri::command(async)]
pub fn pipeline_rerun(app: AppHandle, project_id: String, step: StepId) -> CmdResult<PipelineRecord> {
    run::rerun(&app, &project_id, step).map_err(fail)
}

#[tauri::command(async)]
pub fn pipeline_cancel(app: AppHandle, project_id: String) -> CmdResult<()> {
    run::cancel(&app, &project_id).map_err(fail)
}

#[tauri::command(async)]
pub fn pipeline_decide_likely(app: AppHandle, project_id: String, auto: bool) -> CmdResult<PipelineRecord> {
    run::decide_likely(&app, &project_id, auto).map_err(fail)
}
