//! Live recognition for the karaoke teleprompter: every few hundred
//! milliseconds the newest seconds from the tap are recognised with a small
//! Whisper model, biased toward the script around the cursor, and aligned.
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use podcast_core::prompter::{Script, advance};
use serde::Serialize;
use tauri::{AppHandle, Emitter};
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

use crate::recorder::{TAP_RATE, Tap};

const WINDOW_SECONDS: f64 = 5.0;
const MIN_NEW_SECONDS: f64 = 0.3;
const SPEECH_DB: f32 = -48.0;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct FollowEvent {
    offset: usize,
    heard: String,
    score: f32,
    moved: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct StatusEvent {
    ready: bool,
    model: String,
    error: Option<String>,
}

struct Shared {
    script: Script,
    cursor: usize,
}

pub struct Follower {
    stop: Arc<AtomicBool>,
    shared: Arc<Mutex<Shared>>,
    thread: Option<JoinHandle<()>>,
}

impl Follower {
    pub fn start(
        app: AppHandle,
        tap: Arc<Tap>,
        model: PathBuf,
        text: &str,
        offset: usize,
        language: String,
    ) -> Self {
        let script = Script::new(text);
        let cursor = script.from_offset(offset);
        let shared = Arc::new(Mutex::new(Shared { script, cursor }));
        let stop = Arc::new(AtomicBool::new(false));
        let thread = {
            let (shared, stop) = (shared.clone(), stop.clone());
            std::thread::Builder::new()
                .name("prompter".into())
                .spawn(move || run(app, tap, model, shared, stop, language))
                .ok()
        };
        Self {
            stop,
            shared,
            thread,
        }
    }

    pub fn set_script(&self, text: &str, offset: usize) {
        let mut shared = self.shared.lock().unwrap();
        shared.script = Script::new(text);
        shared.cursor = shared.script.from_offset(offset);
    }

    pub fn seek(&self, offset: usize) {
        let mut shared = self.shared.lock().unwrap();
        shared.cursor = shared.script.from_offset(offset);
    }
}

impl Drop for Follower {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn level_db(samples: &[f32]) -> f32 {
    let power = samples.iter().map(|s| s * s).sum::<f32>() / samples.len().max(1) as f32;
    10.0 * power.max(1e-12).log10()
}

/// Encoder context for a window of `seconds`. Shrinking it below the full
/// 1500 frames makes short windows fast, but ggml's Metal matrix kernels
/// assert that F16 rows are 8-byte aligned (`nb01 % 8 == 0`) and abort the
/// whole process otherwise, so the value is rounded up to a multiple of 32.
fn audio_ctx(seconds: f64) -> i32 {
    let frames = (seconds * 50.0) as i32 + 64;
    ((frames + 31) / 32 * 32).min(1500)
}

fn recognise(
    context: &WhisperContext,
    audio: &[f32],
    language: &str,
    prompt: &str,
) -> anyhow::Result<String> {
    let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    params.set_language(Some(language));
    params.set_translate(false);
    params.set_no_context(true);
    params.set_single_segment(true);
    params.set_no_timestamps(true);
    params.set_print_special(false);
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_print_timestamps(false);
    params.set_suppress_blank(true);
    params.set_temperature(0.0);
    params.set_temperature_inc(0.0);
    let seconds = audio.len() as f64 / f64::from(TAP_RATE);
    params.set_audio_ctx(audio_ctx(seconds));
    // Nobody reads faster than about seven syllables a second; the cap cuts
    // short the repetition loops small models fall into, which otherwise
    // stall following for a second or more.
    params.set_max_tokens((seconds * 10.0) as i32 + 10);
    params.set_n_threads(4);
    if !prompt.is_empty() {
        params.set_initial_prompt(prompt);
    }
    let mut state = context.create_state()?;
    state.full(params, audio)?;
    let mut text = String::new();
    for segment in 0..state.full_n_segments()? {
        text.push_str(&String::from_utf8_lossy(
            &state.full_get_segment_bytes(segment)?,
        ));
    }
    Ok(text.replace('\u{FFFD}', "").trim().to_string())
}

fn run(
    app: AppHandle,
    tap: Arc<Tap>,
    model: PathBuf,
    shared: Arc<Mutex<Shared>>,
    stop: Arc<AtomicBool>,
    language: String,
) {
    let name = model
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let context = match model.to_str().map(|path| {
        WhisperContext::new_with_params(path, {
            let mut params = WhisperContextParameters::default();
            params.use_gpu(true);
            params
        })
    }) {
        Some(Ok(context)) => context,
        other => {
            let error = match other {
                Some(Err(error)) => format!("加载提词识别模型失败: {error}"),
                _ => "模型路径无效".into(),
            };
            let _ = app.emit(
                "prompter-status",
                StatusEvent {
                    ready: false,
                    model: name,
                    error: Some(error),
                },
            );
            return;
        }
    };
    let _ = app.emit(
        "prompter-status",
        StatusEvent {
            ready: true,
            model: name,
            error: None,
        },
    );
    let language = if language == "auto" {
        "zh".to_string()
    } else {
        language
    };
    let mut last_written = 0u64;
    while !stop.load(Ordering::Relaxed) {
        std::thread::sleep(Duration::from_millis(150));
        let (audio, written) = tap.latest(WINDOW_SECONDS);
        if written < last_written {
            last_written = 0;
        }
        if (written - last_written) < (MIN_NEW_SECONDS * f64::from(TAP_RATE)) as u64
            || audio.len() < TAP_RATE as usize
        {
            continue;
        }
        last_written = written;
        if let Some(event) = listen(&context, &audio, &language, &shared) {
            let _ = app.emit("prompter", event);
        }
    }
}

/// One recognition pass over the newest audio. Moves the shared cursor
/// unless the reader jumped somewhere else while recognition was running.
fn listen(
    context: &WhisperContext,
    audio: &[f32],
    language: &str,
    shared: &Mutex<Shared>,
) -> Option<FollowEvent> {
    let recent = &audio[audio.len().saturating_sub(TAP_RATE as usize * 6 / 5)..];
    if level_db(recent) < SPEECH_DB {
        return None;
    }
    let (prompt, cursor) = {
        let shared = shared.lock().unwrap();
        (
            shared.script.context(shared.cursor, 40, 20).to_string(),
            shared.cursor,
        )
    };
    let heard = recognise(context, audio, language, &prompt)
        .inspect_err(|error| eprintln!("prompter recognition failed: {error:#}"))
        .ok()?;
    if heard.is_empty() {
        return None;
    }
    let mut shared = shared.lock().unwrap();
    let found = shared.script.align(cursor, &heard);
    let before = shared.cursor;
    let mut score = 0.0;
    if let Some(found) = found
        && shared.cursor == cursor
    {
        shared.cursor = advance(cursor, found);
        score = found.score;
    }
    Some(FollowEvent {
        offset: shared.script.to_offset(shared.cursor),
        heard,
        score,
        moved: shared.cursor != before,
    })
}

#[cfg(test)]
mod tests {
    use std::path::Path;
    use std::time::Instant;

    use super::*;

    /// Piecewise-linear reading position over time from `[time, offset]` points.
    fn truth_at(points: &[(f64, f64)], t: f64) -> f64 {
        match points.iter().position(|&(time, _)| time > t) {
            Some(0) => points[0].1,
            Some(i) => {
                let (t0, o0) = points[i - 1];
                let (t1, o1) = points[i];
                o0 + (o1 - o0) * ((t - t0) / (t1 - t0).max(1e-6))
            }
            None => points.last().map_or(0.0, |point| point.1),
        }
    }

    #[test]
    fn audio_ctx_stays_metal_aligned() {
        for tenth in 1..=400 {
            let ctx = audio_ctx(f64::from(tenth) / 10.0);
            assert!(ctx == 1500 || ctx % 32 == 0, "{ctx}");
            assert!((64..=1500).contains(&ctx));
        }
    }

    /// 回归：短 audio_ctx + GPU 曾触发 ggml-metal 的 GGML_ASSERT(nb01 % 8 == 0) 并中止进程。
    /// 用法：PROMPTER_MODEL=…/ggml-base-q5_1.bin PROMPTER_GPU=1 cargo test --bin podbay -- --ignored recognises_short_window
    #[test]
    #[ignore = "needs PROMPTER_MODEL"]
    fn recognises_short_window() {
        let model = std::env::var("PROMPTER_MODEL").expect("PROMPTER_MODEL");
        let gpu = std::env::var("PROMPTER_GPU").is_ok_and(|value| value == "1");
        let context = WhisperContext::new_with_params(&model, {
            let mut params = WhisperContextParameters::default();
            params.use_gpu(gpu);
            params
        })
        .unwrap();
        let context = std::sync::Arc::new(context);
        let rate = f64::from(TAP_RATE);
        // 跟读窗口长度会在 0.5–12 秒间变化；两个线程同时识别模拟跟读线程被重复启动
        let workers: Vec<_> = (0..2)
            .map(|worker| {
                let context = context.clone();
                std::thread::spawn(move || {
                    for step in 1..=24 {
                        let seconds = 0.5 * f64::from(step) + f64::from(worker) * 0.25;
                        let audio: Vec<f32> = (0..(seconds * rate) as usize).map(|i| ((i as f32) * 0.05).sin() * 0.1).collect();
                        let _ = recognise(&context, &audio, "zh", "大家好").unwrap();
                    }
                })
            })
            .collect();
        for worker in workers {
            worker.join().unwrap();
        }
    }

    /// Replays a reading in real time through the follower. The fixture
    /// directory holds `script.txt`, `audio.wav` (16 kHz mono) and
    /// `truth.json` with `[seconds, utf16_offset]` points.
    #[test]
    #[ignore = "needs PROMPTER_FIXTURE and PROMPTER_MODEL"]
    fn follows_a_real_reading() {
        let fixture = std::env::var("PROMPTER_FIXTURE").expect("PROMPTER_FIXTURE");
        let model = std::env::var("PROMPTER_MODEL").expect("PROMPTER_MODEL");
        let fixture = Path::new(&fixture);
        let text = std::fs::read_to_string(fixture.join("script.txt")).unwrap();
        let samples = podcast_core::wav::AudioAsset::open(&fixture.join("audio.wav"))
            .unwrap()
            .mono_samples();
        let points: Vec<(f64, f64)> =
            serde_json::from_slice(&std::fs::read(fixture.join("truth.json")).unwrap()).unwrap();
        let context = WhisperContext::new_with_params(&model, {
            let mut params = WhisperContextParameters::default();
            params.use_gpu(true);
            params
        })
        .unwrap();
        let script = Script::new(&text);
        let shared = Mutex::new(Shared { script, cursor: 0 });
        let rate = f64::from(TAP_RATE);
        let total = samples.len() as f64 / rate;
        let mut t = 1.0;
        let mut errors = Vec::new();
        let mut slowest = 0.0f64;
        while t < total + 2.0 {
            let end = ((t * rate) as usize).min(samples.len());
            let start = end.saturating_sub((WINDOW_SECONDS * rate) as usize);
            let began = Instant::now();
            let event = listen(&context, &samples[start..end], "zh", &shared);
            let spent = began.elapsed().as_secs_f64();
            slowest = slowest.max(spent);
            let offset = {
                let shared = shared.lock().unwrap();
                shared.script.to_offset(shared.cursor)
            };
            let truth = truth_at(&points, t);
            errors.push(truth - offset as f64);
            println!(
                "t={t:6.2}s truth={truth:6.1} shown={offset:4} err={:+6.1} spent={:.0}ms heard={}",
                truth - offset as f64,
                spent * 1000.0,
                event.map(|event| event.heard).unwrap_or_default()
            );
            t += 0.15 + spent;
        }
        let mut sorted: Vec<f64> = errors.iter().map(|error| error.abs()).collect();
        sorted.sort_by(f64::total_cmp);
        let median = sorted[sorted.len() / 2];
        let p90 = sorted[sorted.len() * 9 / 10];
        let last = *errors.last().unwrap();
        println!(
            "median |err|={median:.1} p90={p90:.1} final={last:+.1} slowest={:.0}ms",
            slowest * 1000.0
        );
        assert!(
            last.abs() <= 6.0,
            "ended {last:+.1} units away from the true position"
        );
        assert!(median <= 3.0, "median error {median:.1} units");
        assert!(p90 <= 8.0, "90th percentile error {p90:.1} units");
    }
}
