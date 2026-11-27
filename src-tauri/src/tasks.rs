use std::collections::HashMap;
use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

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

#[derive(Default)]
pub struct Tasks {
    running: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl Tasks {
    pub fn cancel(&self, id: &str) {
        if let Some(flag) = self.running.lock().unwrap().get(id) {
            flag.store(true, Ordering::Relaxed);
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
            state.tasks.running.lock().unwrap().remove(&event.id);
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
        state
            .tasks
            .running
            .lock()
            .unwrap()
            .insert(id.clone(), cancel.clone());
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
