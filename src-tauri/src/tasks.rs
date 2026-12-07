/**
 * [INPUT]: 依赖 tauri 的 AppHandle/Emitter/Manager 与 AppState；依赖 tokio::sync::oneshot 供 CLI 服务端异步等待任务完成
 * [OUTPUT]: 导出 Tasks（运行中任务取消表、活跃任务数与异步等待 wait）、TaskCtx（节流进度回报与收尾）与 spawn_blocking / spawn_async
 * [POS]: 后台长任务统一调度器。所有导入、转写、声音美化、AI 与导出任务都经此执行，前端靠 "task" 事件展示进度，CLI 服务端靠 Tasks::wait 等候终态
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;

use crate::state::AppState;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskEvent {
    pub id: String,
    pub kind: String,
    pub project_id: String,
    pub track_id: Option<String>,
    pub status: &'static str,
    pub progress: f32,
    pub message: String,
    pub result: Option<Value>,
    pub error: Option<String>,
}

const MAX_RECENT_FINISHED: usize = 64;

#[derive(Default)]
struct TaskRegistry {
    running: HashMap<String, Arc<AtomicBool>>,
    waiters: HashMap<String, Vec<oneshot::Sender<TaskEvent>>>,
    finished: HashMap<String, TaskEvent>,
    finished_order: VecDeque<String>,
}

#[derive(Default)]
pub struct Tasks {
    inner: Mutex<TaskRegistry>,
}

impl Tasks {
    pub fn cancel(&self, id: &str) {
        if let Some(flag) = self.inner.lock().unwrap().running.get(id) {
            flag.store(true, Ordering::Relaxed);
        }
    }

    pub fn active_count(&self) -> usize {
        self.inner.lock().unwrap().running.len()
    }

    /// 订阅指定任务的终态；若任务在调用前已结束，立刻返回其终态快照
    pub fn subscribe(&self, id: &str) -> Option<oneshot::Receiver<TaskEvent>> {
        let mut reg = self.inner.lock().unwrap();
        if let Some(done) = reg.finished.get(id).cloned() {
            let (tx, rx) = oneshot::channel();
            let _ = tx.send(done);
            return Some(rx);
        }
        if !reg.running.contains_key(id) {
            return None;
        }
        let (tx, rx) = oneshot::channel();
        reg.waiters.entry(id.to_string()).or_default().push(tx);
        Some(rx)
    }

    fn register(&self, id: String, cancel: Arc<AtomicBool>) {
        let mut reg = self.inner.lock().unwrap();
        reg.running.insert(id, cancel);
    }

    fn complete(&self, event: &TaskEvent) {
        let mut reg = self.inner.lock().unwrap();
        reg.running.remove(&event.id);
        let waiters = reg.waiters.remove(&event.id).unwrap_or_default();
        reg.finished.insert(event.id.clone(), event.clone());
        reg.finished_order.push_back(event.id.clone());
        while reg.finished_order.len() > MAX_RECENT_FINISHED {
            if let Some(oldest) = reg.finished_order.pop_front() {
                reg.finished.remove(&oldest);
            }
        }
        drop(reg);
        for tx in waiters {
            let _ = tx.send(event.clone());
        }
    }
}

pub struct TaskCtx {
    app: AppHandle,
    base: TaskEvent,
    pub cancel: Arc<AtomicBool>,
    last: Mutex<Instant>,
}

impl TaskCtx {
    pub fn progress(&self, progress: f32, message: &str) {
        let mut last = self.last.lock().unwrap();
        if last.elapsed() < Duration::from_millis(120) && progress < 1.0 {
            return;
        }
        *last = Instant::now();
        let mut event = self.base.clone();
        event.progress = progress.clamp(0.0, 1.0);
        event.message = message.to_string();
        let _ = self.app.emit("task", event);
    }

    pub fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }

    pub fn app(&self) -> &AppHandle {
        &self.app
    }

    fn finish(&self, result: anyhow::Result<Value>) {
        let mut event = self.base.clone();
        match result {
            _ if self.cancelled() => {
                event.status = "cancelled";
                event.message = "已取消".into();
            }
            Ok(value) => {
                event.status = "done";
                event.progress = 1.0;
                event.result = Some(value);
            }
            Err(error) => {
                event.status = "error";
                event.error = Some(format!("{error:#}"));
            }
        }
        if let Some(state) = self.app.try_state::<AppState>() {
            state.tasks.complete(&event);
        }
        let _ = self.app.emit("task", event);
    }
}

fn context(
    app: &AppHandle,
    kind: &str,
    project_id: &str,
    track_id: Option<String>,
) -> Arc<TaskCtx> {
    let id = crate::store::new_id();
    let cancel = Arc::new(AtomicBool::new(false));
    if let Some(state) = app.try_state::<AppState>() {
        state.tasks.register(id.clone(), cancel.clone());
    }
    let base = TaskEvent {
        id,
        kind: kind.to_string(),
        project_id: project_id.to_string(),
        track_id,
        status: "running",
        progress: 0.0,
        message: String::new(),
        result: None,
        error: None,
    };
    let _ = app.emit("task", base.clone());
    Arc::new(TaskCtx {
        app: app.clone(),
        base,
        cancel,
        last: Mutex::new(Instant::now() - Duration::from_secs(1)),
    })
}

pub fn spawn_blocking<F>(
    app: &AppHandle,
    kind: &str,
    project_id: &str,
    track_id: Option<String>,
    work: F,
) -> String
where
    F: FnOnce(Arc<TaskCtx>) -> anyhow::Result<Value> + Send + 'static,
{
    let ctx = context(app, kind, project_id, track_id);
    let id = ctx.base.id.clone();
    std::thread::spawn(move || {
        let result = work(ctx.clone());
        ctx.finish(result);
    });
    id
}

pub fn spawn_async<F, Fut>(
    app: &AppHandle,
    kind: &str,
    project_id: &str,
    track_id: Option<String>,
    work: F,
) -> String
where
    F: FnOnce(Arc<TaskCtx>) -> Fut + Send + 'static,
    Fut: Future<Output = anyhow::Result<Value>> + Send + 'static,
{
    let ctx = context(app, kind, project_id, track_id);
    let id = ctx.base.id.clone();
    tauri::async_runtime::spawn(async move {
        let result = work(ctx.clone()).await;
        ctx.finish(result);
    });
    id
}
