/**
 * [INPUT]: 依赖 pipeline::plan 的状态机与落盘；依赖 pipeline::trim 的规则精简；依赖 tasks::spawn_blocking 跑每一步；
 *          依赖 commands 的 jobs、transcribe_whisper、transcribe_cloud、is_local_engine 转写；依赖 AppState 的 snapshot、mutate 与能量包络
 * [OUTPUT]: 导出 Runs（正在跑的步骤表）与 start、resume、rerun、cancel、decide_likely、status、recover_all
 * [POS]: 流水线的执行层。一步 = 一个 kind 为 "pipeline" 的后台任务，所以 cancel_task 与吐司天然可用。
 *        一步结束 → 写 pipeline.json → 发 "pipeline" 事件 → advance 起下一步。
 *        Runs 的锁同时保护 pipeline.json 的读改写，锁序固定为 Runs → AppState.projects，不反向
 *        取消：有任务就置它的取消标志；两步之间没有任务，就在同一把锁下把下一步记为已取消
 *        失败：消息 = 原因 + 该步的修复方法（StepId::fix_hint），流水线停在该步
 *        无 LLM 依赖：五步都不调用 LLM，未配置模型时照常跑完（PRODUCT.md §11 通用规则）
 *        步骤实现：对齐多轨只核对（时钟漂移已在停止录音时校准）；声音修复逐段录音调 commands::enhance_voice，
 *        按录音所在行的处方（Track::enhance）跑，单轨失败只记进结果、不中断流水线（VOICE.md §10）；包装是空步骤；
 *        转写只转没有文稿的录音，重跑时转全部；精简见 trim.rs
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::collections::HashMap;
use std::ops::Range;
use std::sync::{Arc, Mutex, MutexGuard};

use anyhow::Context;
use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};

use super::edits::{self, Confidence};
use super::plan::{self, Outcome, PipelineRecord, StepId};
use super::trim::{self, Rules};
use crate::commands;
use crate::settings;
use crate::state::AppState;
use crate::tasks::{self, TaskCtx};

/// 节目 id → 正在跑的步骤的任务 id
#[derive(Default)]
pub struct Runs {
    active: Mutex<HashMap<String, String>>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PipelineEvent<'a> {
    project_id: &'a str,
    record: &'a PipelineRecord,
}

fn runs(app: &AppHandle) -> MutexGuard<'_, HashMap<String, String>> {
    app.state::<Runs>().inner().active.lock().unwrap()
}

fn persist(app: &AppHandle, project_id: &str, record: &mut PipelineRecord) -> anyhow::Result<()> {
    let dir = app.state::<AppState>().project_dir(project_id)?;
    plan::save(&dir, record)?;
    let _ = app.emit("pipeline", PipelineEvent { project_id, record });
    Ok(())
}

fn load(app: &AppHandle, project_id: &str) -> anyhow::Result<PipelineRecord> {
    let dir = app.state::<AppState>().project_dir(project_id)?;
    Ok(plan::load(&dir).unwrap_or_default())
}

/* ============================== 对外操作 ============================== */

pub fn status(app: &AppHandle, project_id: &str) -> anyhow::Result<Option<PipelineRecord>> {
    let dir = app.state::<AppState>().project_dir(project_id)?;
    Ok(plan::load(&dir))
}

/// 从头开始。已经在跑就什么都不做
pub fn start(app: &AppHandle, project_id: &str) -> anyhow::Result<PipelineRecord> {
    change(app, project_id, |record, running| {
        if !running {
            record.start();
        }
        Ok(())
    })
}

/// 从停下的步骤继续
pub fn resume(app: &AppHandle, project_id: &str) -> anyhow::Result<PipelineRecord> {
    change(app, project_id, |record, running| {
        if !running {
            record.resume();
        }
        Ok(())
    })
}

/// 重跑一步：它和后面的步骤回到待运行，然后从它继续
pub fn rerun(app: &AppHandle, project_id: &str, step: StepId) -> anyhow::Result<PipelineRecord> {
    change(app, project_id, |record, running| {
        anyhow::ensure!(!running, "流水线正在运行，先取消当前步骤再重跑");
        record.rerun(step);
        Ok(())
    })
}

/// 取消正在跑的那一步。流水线停在这一步，已完成的步骤保留。
/// 恰在两步之间（上一步刚结束、下一步还没起任务）时，直接把下一步记为已取消，advance 随之停下
pub fn cancel(app: &AppHandle, project_id: &str) -> anyhow::Result<()> {
    let active = runs(app);
    if let Some(task) = active.get(project_id) {
        app.state::<AppState>().tasks.cancel(task);
        return Ok(());
    }
    let mut record = load(app, project_id)?;
    if record.cancel_between() {
        persist(app, project_id, &mut record)?;
    }
    Ok(())
}

/// 失败消息：原因 + 修复方法。原因里已经说了怎么办（含「重试」）就不再重复
fn failure(step: StepId, error: &anyhow::Error) -> String {
    let reason = format!("{error:#}");
    if reason.contains("重试") {
        format!("{}失败：{reason}", step.label())
    } else {
        format!("{}失败：{reason}。{}", step.label(), step.fix_hint())
    }
}

fn change(
    app: &AppHandle,
    project_id: &str,
    edit: impl FnOnce(&mut PipelineRecord, bool) -> anyhow::Result<()>,
) -> anyhow::Result<PipelineRecord> {
    let record = {
        let active = runs(app);
        let mut record = load(app, project_id)?;
        edit(&mut record, active.contains_key(project_id))?;
        persist(app, project_id, &mut record)?;
        record
    };
    advance(app, project_id)?;
    Ok(record)
}

/// 用户回答「较确定的修改要不要自动处理」。记进设置，答「要」时立刻执行本节目里待处理的这一级
pub fn decide_likely(app: &AppHandle, project_id: &str, auto: bool) -> anyhow::Result<PipelineRecord> {
    let state = app.state::<AppState>();
    {
        let mut current = state.settings.lock().unwrap();
        current.pipeline.auto_likely = Some(auto);
        settings::save(&state.data_dir, &current)?;
    }
    let _active = runs(app);
    let mut record = load(app, project_id)?;
    record.ask_likely = false;
    if auto {
        let mut pending: Vec<_> = record
            .edits
            .iter_mut()
            .filter(|edit| edit.confidence == Confidence::Likely && !edit.applied && !edit.declined)
            .collect();
        if !pending.is_empty() {
            state.mutate(app, project_id, |project| {
                for edit in &mut pending {
                    edits::apply(project, edit);
                    edit.applied = true;
                }
                Ok(())
            })?;
        }
    }
    persist(app, project_id, &mut record)?;
    Ok(record)
}

/// 应用启动时调用：上次被杀掉时正在跑的流水线，从中断的步骤继续
pub fn recover_all(app: &AppHandle) {
    let root = app.state::<AppState>().root();
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let Some(mut record) = plan::load(&entry.path()) else {
            continue;
        };
        let project_id = entry.file_name().to_string_lossy().into_owned();
        let interrupted = record.running().is_some();
        let resume = record.recover();
        if interrupted && let Err(error) = persist(app, &project_id, &mut record) {
            eprintln!("流水线恢复 {project_id}: {error:#}");
            continue;
        }
        if resume && let Err(error) = advance(app, &project_id) {
            eprintln!("流水线续跑 {project_id}: {error:#}");
        }
    }
}

/* ============================== 推进 ============================== */

/// 起下一步。已有一步在跑、流水线未激活或已跑完时什么都不做
fn advance(app: &AppHandle, project_id: &str) -> anyhow::Result<()> {
    let mut active = runs(app);
    if active.contains_key(project_id) {
        return Ok(());
    }
    let mut record = load(app, project_id)?;
    if !record.active {
        return Ok(());
    }
    let Some(step) = record.next() else {
        record.active = false;
        return persist(app, project_id, &mut record);
    };
    record.begin(step);
    persist(app, project_id, &mut record)?;
    let rerun = record.step(step).rerun;
    let id = project_id.to_string();
    let task = tasks::spawn_blocking(app, "pipeline", project_id, None, move |ctx| {
        run_step(ctx, id, step, rerun)
    });
    active.insert(project_id.to_string(), task);
    Ok(())
}

fn run_step(ctx: Arc<TaskCtx>, project_id: String, step: StepId, rerun: bool) -> anyhow::Result<Value> {
    let app = ctx.app().clone();
    ctx.progress(0.0, step.label());
    let result = execute(&ctx, &project_id, step, rerun);
    let message = {
        let mut active = runs(&app);
        active.remove(&project_id);
        let mut record = load(&app, &project_id)?;
        let message = match &result {
            Ok(outcome) => {
                let message = outcome.message.clone();
                record.finish(step, outcome.clone());
                // 取消按下时这一步恰好跑完：结果保留，下一步记为已取消，标题栏给出「继续」
                if ctx.cancelled() {
                    record.cancel_between();
                }
                Ok(message)
            }
            Err(_) if ctx.cancelled() => {
                record.cancel(step);
                Ok(String::new())
            }
            Err(error) => {
                let reason = failure(step, error);
                record.fail(step, reason.clone());
                Err(reason)
            }
        };
        persist(&app, &project_id, &mut record)?;
        message
    };
    advance(&app, &project_id)?;
    // 失败吐司与标题栏显示同一句「原因 + 修复方法」
    let message = message.map_err(anyhow::Error::msg)?;
    result.map(|_| json!({ "step": step, "label": step.label(), "message": message }))
}

fn execute(ctx: &Arc<TaskCtx>, project_id: &str, step: StepId, rerun: bool) -> anyhow::Result<Outcome> {
    match step {
        StepId::Align => align(ctx, project_id),
        StepId::Transcribe => transcribe(ctx, project_id, rerun),
        StepId::Trim => trim_step(ctx, project_id),
        StepId::Repair => repair(ctx, project_id, rerun),
        StepId::Package => Ok(Outcome {
            skipped: true,
            message: "这一步将在后续版本提供".into(),
            ..Outcome::default()
        }),
    }
}

/* ============================== 步骤实现 ============================== */

fn align(ctx: &Arc<TaskCtx>, project_id: &str) -> anyhow::Result<Outcome> {
    let (project, _, _) = ctx.app().state::<AppState>().snapshot(project_id)?;
    let voices = project.voice_tracks().count();
    anyhow::ensure!(voices > 0, "没有人声轨。先录音或导入音频，再点「重试」");
    let message = if voices > 1 {
        format!("{voices} 条人声轨已在同一时间轴上")
    } else {
        "单条人声轨，无需对齐".into()
    };
    Ok(Outcome {
        message,
        summary: Some(json!({ "tracks": voices })),
        ..Outcome::default()
    })
}

/// 声音修复：逐条人声轨降噪与美化。已美化过的轨只在重跑时重做
fn repair(ctx: &Arc<TaskCtx>, project_id: &str, rerun: bool) -> anyhow::Result<Outcome> {
    let app = ctx.app();
    let state = app.state::<AppState>();
    if state.ffmpeg().is_err() {
        return Ok(Outcome {
            skipped: true,
            message: "没有找到 FFmpeg，声音保持原样".into(),
            ..Outcome::default()
        });
    }
    if !rerun && !state.settings().defaults.auto_enhance {
        return Ok(Outcome {
            skipped: true,
            message: "设置里关了「自动降噪美化」，声音保持原样".into(),
            ..Outcome::default()
        });
    }
    let (project, _, _) = state.snapshot(project_id)?;
    // 一段录音一项，处方取它所在行的；默认用原声的行不自动处理
    let todo: Vec<_> = project
        .placed_takes()
        .into_iter()
        .filter(|(take, track, _)| rerun || (take.enhanced_asset.is_none() && track.use_enhanced))
        .map(|(take, track, _)| (take.id.clone(), track.name.clone(), track.enhance))
        .collect();
    if todo.is_empty() {
        return Ok(Outcome {
            message: "每条人声都已处理过".into(),
            ..Outcome::default()
        });
    }
    let count = todo.len() as f32;
    let mut notes = Vec::new();
    let mut failed = Vec::new();
    let mut reports = Vec::new();
    for (index, (take_id, name, options)) in todo.iter().enumerate() {
        let base = index as f32 / count;
        let result = commands::enhance_voice(
            app,
            project_id,
            take_id,
            options,
            &mut |value, message| ctx.progress(base + value / count, &format!("{name}：{message}")),
            &ctx.cancel,
        );
        if ctx.cancelled() {
            anyhow::bail!("已取消");
        }
        match result {
            Ok(report) => {
                if let (Some(before), Some(after)) = (report.floor_before_db, report.floor_after_db)
                    && report.engine != "none"
                {
                    notes.push(format!("{name} 底噪 {before:.0} → {after:.0} dB"));
                }
                reports.push(json!({ "take": take_id, "report": report }));
            }
            Err(error) => failed.push(format!("{name}（{error:#}）")),
        }
    }
    let done = reports.len();
    let mut message = if done == 0 {
        "人声都保持原声".to_string()
    } else if notes.is_empty() {
        format!("{done} 条人声已对齐响度，底噪本来就低，未降噪")
    } else {
        format!("{done} 条人声已处理：{}", notes.join("，"))
    };
    if !failed.is_empty() {
        message.push_str(&format!("。{} 条保持原声：{}", failed.len(), failed.join("；")));
    }
    Ok(Outcome {
        message,
        summary: Some(json!({ "tracks": reports, "failed": failed })),
        ..Outcome::default()
    })
}

fn transcribe(ctx: &Arc<TaskCtx>, project_id: &str, rerun: bool) -> anyhow::Result<Outcome> {
    let state = ctx.app().state::<AppState>();
    let mut jobs = commands::jobs(&state, project_id, &[])?;
    if !rerun {
        let (project, _, _) = state.snapshot(project_id)?;
        jobs.retain(|job| project.take(&job.id).is_some_and(|take| take.words.is_empty()));
    }
    if jobs.is_empty() {
        return Ok(Outcome {
            message: "每条人声轨都已有文稿".into(),
            ..Outcome::default()
        });
    }
    let engine = state.settings().asr_engine;
    let value = if !commands::is_local_engine(&engine) {
        tauri::async_runtime::block_on(commands::transcribe_cloud(
            ctx.clone(),
            project_id.to_string(),
            jobs,
            engine,
        ))?
    } else {
        commands::transcribe_whisper(ctx.clone(), project_id.to_string(), jobs)?
    };
    let words = value["words"].as_u64().unwrap_or(0);
    let crosstalk = value["crosstalk"].as_u64().unwrap_or(0);
    let mut message = format!("转写出 {words} 个字词");
    if crosstalk > 0 {
        message.push_str(&format!("，去掉 {crosstalk} 个串音字"));
    }
    Ok(Outcome {
        message,
        summary: Some(value),
        ..Outcome::default()
    })
}

fn silences(state: &AppState, project_id: &str) -> Vec<Range<f64>> {
    state
        .projects
        .lock()
        .unwrap()
        .get(project_id)
        .and_then(|loaded| loaded.energy.clone())
        .map(|energy| energy.silences().to_vec())
        .unwrap_or_default()
}

fn trim_step(ctx: &Arc<TaskCtx>, project_id: &str) -> anyhow::Result<Outcome> {
    let app = ctx.app();
    let state = app.state::<AppState>();
    let policy = state.settings().pipeline;
    let previous = load(app, project_id)?.edits;
    // snapshot 确保节目已载入，能量包络随之算好
    state.snapshot(project_id)?;
    let silences = silences(&state, project_id);
    ctx.progress(0.5, "按规则精简");
    let rules = Rules {
        long_pause: policy.long_pause,
        pause_keep: policy.pause_keep,
    };
    let (edits, _) = state
        .mutate(app, project_id, |project| {
            let previous: Vec<_> = previous
                .into_iter()
                .filter(|edit| edit.step == StepId::Trim)
                .collect();
            Ok(trim::rework(project, &previous, &silences, rules, policy.auto_likely))
        })
        .context("写入精简结果")?;
    let (message, summary) = trim::summarize(&edits);
    let ask_likely = policy.auto_likely.is_none()
        && edits
            .iter()
            .any(|edit| edit.confidence == Confidence::Likely && !edit.declined);
    Ok(Outcome {
        message,
        summary: Some(summary),
        edits: Some(edits),
        ask_likely,
        ..Outcome::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failure_message_names_the_step_reason_and_fix() {
        let message = failure(StepId::Transcribe, &anyhow::anyhow!("找不到转写模型"));
        assert!(message.starts_with("转写失败：找不到转写模型。"));
        assert!(message.ends_with(StepId::Transcribe.fix_hint()));
        // 原因里已经说了怎么办，就不再重复修复方法
        let message = failure(StepId::Align, &anyhow::anyhow!("没有人声轨。先录音，再点「重试」"));
        assert_eq!(message, "对齐多轨失败：没有人声轨。先录音，再点「重试」");
    }
}
