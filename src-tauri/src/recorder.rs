//! [INPUT]: 依赖 cpal 音频输入流、podcast_core::wav::WavWriter、tauri 事件与 serde；
//!          依赖 retro::Retro（回溯缓冲）与 soundcheck::ClipGuard（连续削波守卫）
//! [OUTPUT]: 导出多轨录音会话 Session（带录进哪一行的 track_id）、设备探测、试音采样、防休眠锁、崩溃恢复清单与 Tap（一路 16 kHz 的近 12 秒，可 listen 实时转发）
//! [POS]: src-tauri 核心采集层，支撑试音零写盘、回溯录音、实时波形/电平遥测、流掉线告警、
//!        录音中连续削波自动降增益，以及每 2 秒 fsync 落盘并上报「已安全写入」时长。
//!        写入线程按停止标志带超时退出，不依赖 cpal 释放音频流（见 f42b65d）
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

use std::collections::{BTreeMap, VecDeque};
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use anyhow::Context;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use podcast_core::model::db_to_gain;
use podcast_core::wav::{AudioAsset, WavWriter};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use crate::retro::{self, Retro};
use crate::soundcheck::{CLIP_STEP_DB, ClipGuard, GAIN_MAX_DB, GAIN_MIN_DB};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InputDevice {
    pub name: String,
    pub channels: u16,
    pub sample_rate: u32,
    pub is_default: bool,
    pub is_bluetooth: bool,
    pub is_virtual: bool,
}

fn looks_virtual(name: &str) -> bool {
    let lower = name.to_lowercase();
    [
        "blackhole",
        "loopback",
        "soundflower",
        "vb-cable",
        "virtual",
        "aggregate",
        "multi-output",
        "ndi",
        "obs",
        "background music",
        "screen",
        // 远程控制、会议软件装的虚拟声卡
        "remote",
        "teams",
        "zoom",
        "wemeet",
        "腾讯会议",
        "飞书",
        "lark",
        "dingtalk",
        "钉钉",
        "rogue amoeba",
        "krisp",
        "camo",
    ]
    .iter()
    .any(|kw| lower.contains(kw))
}

fn looks_bluetooth(name: &str, rate: u32) -> bool {
    let lower = name.to_lowercase();
    rate <= 24_000
        || ["airpods", "bluetooth", "hands-free", "headset", "buds", "bose", "wh-1000"]
            .iter()
            .any(|kw| lower.contains(kw))
}

pub fn list_inputs() -> anyhow::Result<Vec<InputDevice>> {
    let host = cpal::default_host();
    let default = host
        .default_input_device()
        .and_then(|device| device.name().ok());
    let mut out = Vec::new();
    for device in host.input_devices()? {
        let Ok(name) = device.name() else { continue };
        let Ok(config) = device.default_input_config() else {
            continue;
        };
        let rate = config.sample_rate().0;
        out.push(InputDevice {
            is_default: default.as_deref() == Some(name.as_str()),
            is_bluetooth: looks_bluetooth(&name, rate),
            is_virtual: looks_virtual(&name),
            name,
            channels: config.channels(),
            sample_rate: rate,
        });
    }
    out.sort_by_key(|device| !device.is_default);
    Ok(out)
}

pub const TAP_RATE: u32 = 16_000;
const TAP_SECONDS: usize = 12;

/// The last few seconds of one source at 16 kHz, for the teleprompter's
/// live recognition. `listener` also receives every new 16 kHz block as it
/// arrives (和 AI 对谈把它实时发给豆包).
#[derive(Default)]
pub struct Tap {
    pub source: AtomicUsize,
    buffer: Mutex<VecDeque<f32>>,
    written: AtomicU64,
    listener: Mutex<Option<tokio::sync::mpsc::UnboundedSender<Vec<f32>>>>,
}

impl Tap {
    pub fn clear(&self) {
        self.buffer.lock().unwrap().clear();
    }

    /// 实时接收这一路的 16 kHz 声音；None 取消
    pub fn listen(&self, listener: Option<tokio::sync::mpsc::UnboundedSender<Vec<f32>>>) {
        *self.listener.lock().unwrap() = listener;
    }

    fn push(&self, samples: &[f32]) {
        if let Some(listener) = self.listener.lock().unwrap().as_ref() {
            let _ = listener.send(samples.to_vec());
        }
        let mut buffer = self.buffer.lock().unwrap();
        buffer.extend(samples);
        let excess = buffer.len().saturating_sub(TAP_RATE as usize * TAP_SECONDS);
        buffer.drain(..excess);
        self.written
            .fetch_add(samples.len() as u64, Ordering::Relaxed);
    }

    pub fn latest(&self, seconds: f64) -> (Vec<f32>, u64) {
        let buffer = self.buffer.lock().unwrap();
        let take = ((seconds * f64::from(TAP_RATE)) as usize).min(buffer.len());
        let skip = buffer.len() - take;
        (
            buffer.iter().skip(skip).copied().collect(),
            self.written.load(Ordering::Relaxed),
        )
    }
}

struct Downsample {
    step: f64,
    acc: f64,
    sum: f32,
    count: u32,
}

impl Downsample {
    fn new(rate: u32) -> Self {
        Self {
            step: f64::from(rate) / f64::from(TAP_RATE),
            acc: 0.0,
            sum: 0.0,
            count: 0,
        }
    }

    fn process(&mut self, input: &[f32], out: &mut Vec<f32>) {
        for &sample in input {
            self.sum += sample;
            self.count += 1;
            self.acc += 1.0;
            if self.acc >= self.step {
                out.push(self.sum / self.count as f32);
                self.acc -= self.step;
                self.sum = 0.0;
                self.count = 0;
            }
        }
    }
}

/// One track to record: a whole device mixed to mono, or one of its channels.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceSpec {
    pub device: String,
    pub channel: Option<u16>,
    pub name: String,
    #[serde(default)]
    pub gain_db: f32,
    #[serde(default)]
    pub muted: bool,
}

pub struct RawTake {
    pub index: usize,
    pub device_index: usize,
    pub path: PathBuf,
    pub rate: u32,
    pub frames: u64,
    pub spec: SourceSpec,
}

#[derive(Clone, Debug)]
pub struct SoundboardCue {
    pub name: String,
    pub asset: String,
    pub start: f64,
    pub duration: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryTrack {
    pub index: usize,
    pub path: String,
    pub rate: u32,
    pub name: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryManifest {
    pub project_id: String,
    pub offset: f64,
    pub started_at: String,
    pub tracks: Vec<RecoveryTrack>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryInfo {
    pub started_at: String,
    pub duration: f64,
    pub tracks: Vec<String>,
}

pub const RECOVERY_FILE: &str = "recording-active.json";

pub fn read_recovery(cache_dir: &Path) -> Option<(RecoveryManifest, RecoveryInfo)> {
    let manifest_path = cache_dir.join(RECOVERY_FILE);
    let bytes = std::fs::read(&manifest_path).ok()?;
    let manifest: RecoveryManifest = serde_json::from_slice(&bytes).ok()?;
    let mut max_dur = 0.0f64;
    let mut names = Vec::new();
    for track in &manifest.tracks {
        let p = Path::new(&track.path);
        if let Ok(asset) = AudioAsset::open(p)
            && asset.duration() >= 0.2
        {
            max_dur = max_dur.max(asset.duration());
            names.push(track.name.clone());
        }
    }
    if names.is_empty() {
        let _ = std::fs::remove_file(&manifest_path);
        return None;
    }
    let info = RecoveryInfo {
        started_at: manifest.started_at.clone(),
        duration: max_dur,
        tracks: names,
    };
    Some((manifest, info))
}

struct SoundcheckJob {
    source_index: usize,
    target_frames: usize,
    samples: Vec<f32>,
    rate: u32,
    done_tx: Option<mpsc::SyncSender<(Vec<f32>, u32)>>,
}

struct WakeLock {
    child: Option<Child>,
}

impl WakeLock {
    fn acquire(enabled: bool) -> Self {
        if !enabled {
            return Self { child: None };
        }
        #[cfg(target_os = "macos")]
        {
            let pid = std::process::id().to_string();
            let child = Command::new("caffeinate")
                .args(["-di", "-w", &pid])
                .spawn()
                .ok();
            Self { child }
        }
        #[cfg(not(target_os = "macos"))]
        {
            Self { child: None }
        }
    }
}

impl Drop for WakeLock {
    fn drop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

pub struct Session {
    pub project_id: String,
    pub offset: f64,
    /// 录进哪一行（第一路音源）；None = 按音源名找同名行，找不到就新建
    pub track_id: Option<String>,
    pub play_along: bool,
    pub monitor: bool,
    pub manifest_path: Option<PathBuf>,
    pub started_at: Instant,
    pub source_names: Vec<String>,
    stop: Arc<AtomicBool>,
    pub paused: Arc<AtomicBool>,
    mutes: Arc<Vec<AtomicBool>>,
    gains: Arc<Vec<AtomicU32>>,
    soundcheck: Arc<Mutex<Option<SoundcheckJob>>>,
    cues: Arc<Mutex<Vec<SoundboardCue>>>,
    _wake_lock: WakeLock,
    thread: Option<JoinHandle<anyhow::Result<Vec<RawTake>>>>,
}

impl Session {
    pub fn record_cue(&self, cue: SoundboardCue) {
        if !self.monitor {
            self.cues.lock().unwrap().push(cue);
        }
    }

    pub fn take_cues(&self) -> Vec<SoundboardCue> {
        std::mem::take(&mut *self.cues.lock().unwrap())
    }

    pub fn set_source_control(&self, index: usize, muted: bool, gain_db: f32) {
        if let Some(flag) = self.mutes.get(index) {
            flag.store(muted, Ordering::Relaxed);
        }
        if let Some(gain) = self.gains.get(index) {
            let linear = db_to_gain(gain_db.clamp(GAIN_MIN_DB, GAIN_MAX_DB));
            gain.store(linear.to_bits(), Ordering::Relaxed);
        }
    }

    /// 第 index 轨当前的 (静音, 增益 dB)，自动设增益据此计算新值
    pub fn source_control(&self, index: usize) -> Option<(bool, f32)> {
        let muted = self.mutes.get(index)?.load(Ordering::Relaxed);
        let linear = f32::from_bits(self.gains.get(index)?.load(Ordering::Relaxed));
        Some((muted, gain_to_db(linear)))
    }

    /// 启动一次异步试音采集，返回接收端与超时时长，调用方应先释放 Session 锁再等待结果
    pub fn start_soundcheck(
        &self,
        source_index: usize,
        seconds: f64,
    ) -> (mpsc::Receiver<(Vec<f32>, u32)>, Duration) {
        let (tx, rx) = mpsc::sync_channel(1);
        let seconds = seconds.clamp(2.0, 8.0);
        *self.soundcheck.lock().unwrap() = Some(SoundcheckJob {
            source_index,
            target_frames: (seconds * 48_000.0) as usize,
            samples: Vec::with_capacity((seconds * 48_000.0) as usize),
            rate: 0,
            done_tx: Some(tx),
        });
        (rx, Duration::from_secs_f64(seconds + 3.0))
    }

    pub fn finish(mut self) -> anyhow::Result<Vec<RawTake>> {
        self.stop.store(true, Ordering::Relaxed);
        let result = self
            .thread
            .take()
            .context("录音线程不存在")?
            .join()
            .map_err(|_| anyhow::anyhow!("录音线程崩溃"))?;
        if let Some(path) = self.manifest_path.take() {
            let _ = std::fs::remove_file(path);
        }
        result
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LevelEvent {
    levels: Vec<f32>,
    rms: Vec<f32>,
    clipped: Vec<bool>,
    silent_seconds: Vec<f32>,
    elapsed: f64,
    paused: bool,
    /// 回溯缓冲里可带入的秒数（只在试音监听时有意义）
    buffered: f64,
    /// 已 fsync 到磁盘的录音时长（秒），多设备取最短
    safe: f64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct GainEvent {
    index: usize,
    gain_db: f32,
    message: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RecordErrorEvent {
    device: String,
    message: String,
}

struct Target {
    channel: Option<usize>,
    level: usize,
    writer: Option<WavWriter>,
    path: PathBuf,
    spec: SourceSpec,
    frames_written: u64,
}

pub struct Options {
    pub project_id: String,
    pub offset: f64,
    pub play_along: bool,
    pub monitor: bool,
    pub manifest_path: Option<PathBuf>,
    /// 把回溯缓冲写到录音开头（「把刚才那段也带上」）
    pub include_retro: bool,
}

pub fn start(
    app: &AppHandle,
    dir: &Path,
    specs: Vec<SourceSpec>,
    options: Options,
    tap: Arc<Tap>,
    retro: Arc<Retro>,
) -> anyhow::Result<Session> {
    let Options {
        project_id,
        offset,
        play_along,
        monitor,
        manifest_path,
        include_retro,
    } = options;
    anyhow::ensure!(!specs.is_empty(), "请至少选择一个录音源");
    tap.clear();
    let stop = Arc::new(AtomicBool::new(false));
    let paused = Arc::new(AtomicBool::new(false));
    let mutes: Arc<Vec<AtomicBool>> = Arc::new(
        specs
            .iter()
            .map(|s| AtomicBool::new(s.muted))
            .collect(),
    );
    let gains: Arc<Vec<AtomicU32>> = Arc::new(
        specs
            .iter()
            .map(|s| AtomicU32::new(db_to_gain(s.gain_db.clamp(GAIN_MIN_DB, GAIN_MAX_DB)).to_bits()))
            .collect(),
    );
    let soundcheck: Arc<Mutex<Option<SoundcheckJob>>> = Arc::new(Mutex::new(None));
    let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<(), String>>(1);
    let dir = dir.to_path_buf();
    let app = app.clone();
    let manifest_clone = manifest_path.clone();
    let project_clone = project_id.clone();
    let source_names: Vec<String> = specs.iter().map(|s| s.name.clone()).collect();
    let thread = {
        let stop = stop.clone();
        let paused = paused.clone();
        let mutes = mutes.clone();
        let gains = gains.clone();
        let soundcheck = soundcheck.clone();
        std::thread::Builder::new()
            .name("recorder".into())
            .spawn(move || {
                record(
                    app,
                    dir,
                    specs,
                    RecordRuntime {
                        project_id: project_clone,
                        offset,
                        monitor,
                        manifest_path: manifest_clone,
                        stop,
                        paused,
                        mutes,
                        gains,
                        soundcheck,
                        tap,
                        retro,
                        include_retro,
                    },
                    ready_tx,
                )
            })?
    };
    match ready_rx.recv() {
        Ok(Ok(())) => Ok(Session {
            project_id,
            track_id: None,
            offset,
            play_along,
            monitor,
            manifest_path,
            started_at: Instant::now(),
            source_names,
            stop,
            paused,
            mutes,
            gains,
            soundcheck,
            cues: Arc::new(Mutex::new(Vec::new())),
            _wake_lock: WakeLock::acquire(!monitor),
            thread: Some(thread),
        }),
        Ok(Err(message)) => {
            let _ = thread.join();
            anyhow::bail!(message)
        }
        Err(_) => {
            let result = thread.join();
            match result {
                Ok(Err(error)) => Err(error),
                _ => anyhow::bail!("录音启动失败"),
            }
        }
    }
}

struct RecordRuntime {
    project_id: String,
    offset: f64,
    monitor: bool,
    manifest_path: Option<PathBuf>,
    stop: Arc<AtomicBool>,
    paused: Arc<AtomicBool>,
    mutes: Arc<Vec<AtomicBool>>,
    gains: Arc<Vec<AtomicU32>>,
    soundcheck: Arc<Mutex<Option<SoundcheckJob>>>,
    tap: Arc<Tap>,
    retro: Arc<Retro>,
    include_retro: bool,
}

fn record(
    app: AppHandle,
    dir: PathBuf,
    specs: Vec<SourceSpec>,
    rt: RecordRuntime,
    ready: mpsc::SyncSender<Result<(), String>>,
) -> anyhow::Result<Vec<RawTake>> {
    let setup = (|| -> anyhow::Result<_> {
        let host = cpal::default_host();
        let mut by_device: BTreeMap<String, Vec<(usize, SourceSpec)>> = BTreeMap::new();
        for (index, spec) in specs.iter().enumerate() {
            by_device
                .entry(spec.device.clone())
                .or_default()
                .push((index, spec.clone()));
        }
        let n_sources = specs.len();
        let levels: Arc<Vec<AtomicU32>> =
            Arc::new((0..n_sources).map(|_| AtomicU32::new(0)).collect());
        let rms_peaks: Arc<Vec<AtomicU32>> =
            Arc::new((0..n_sources).map(|_| AtomicU32::new(0)).collect());
        let clips: Arc<Vec<AtomicBool>> =
            Arc::new((0..n_sources).map(|_| AtomicBool::new(false)).collect());
        let elapsed = Arc::new(AtomicU64::new(0));
        // 回溯缓冲：监听时重建；正式录音时要么取出写到开头，要么丢弃
        let topology = retro::topology(&specs);
        let tails = if rt.monitor {
            rt.retro.reset(topology);
            None
        } else if rt.include_retro {
            rt.retro.take(&topology)
        } else {
            rt.retro.clear();
            None
        };
        let mut retro_us = 0u64;
        let mut safe_marks = Vec::new();
        let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
        let mut streams = Vec::new();
        let mut writers = Vec::new();
        let mut recovery_tracks = Vec::new();

        for (device_index, (device_name, sources)) in by_device.into_iter().enumerate() {
            let device = host
                .input_devices()?
                .find(|device| device.name().ok().as_deref() == Some(device_name.as_str()))
                .with_context(|| format!("找不到录音设备「{device_name}」"))?;
            let supported = device.default_input_config()?;
            let format = supported.sample_format();
            let config: cpal::StreamConfig = supported.into();
            let channels = usize::from(config.channels.max(1));
            let rate = config.sample_rate.0;
            let mut targets = Vec::new();
            let mut device_safe = u64::MAX;
            for (level, spec) in sources {
                let path = dir.join(format!("rec-{stamp}-{level}.raw.wav"));
                let channel = spec
                    .channel
                    .map(usize::from)
                    .filter(|channel| *channel < channels);
                let mut writer = if rt.monitor {
                    None
                } else {
                    recovery_tracks.push(RecoveryTrack {
                        index: level,
                        path: path.to_string_lossy().into_owned(),
                        rate,
                        name: spec.name.clone(),
                    });
                    Some(WavWriter::create(&path, 1, rate)?)
                };
                let mut frames_written = 0u64;
                let mut initial_synced = 0u64;
                if let (Some(w), Some(tail)) = (
                    writer.as_mut(),
                    tails.as_ref().and_then(|t| t.get(level)),
                ) {
                    w.write(tail)?;
                    frames_written = tail.len() as u64;
                    retro_us = retro_us.max(frames_written * 1_000_000 / u64::from(rate.max(1)));
                    if w.sync_to_disk().is_ok() {
                        initial_synced = frames_written;
                    }
                }
                if writer.is_some() {
                    device_safe = device_safe.min(initial_synced);
                }
                targets.push(Target {
                    channel,
                    level,
                    writer,
                    path,
                    spec,
                    frames_written,
                });
            }
            let (tx, rx) = mpsc::channel::<Vec<f32>>();
            let picks: Vec<(Option<usize>, usize)> = targets
                .iter()
                .map(|target| (target.channel, target.level))
                .collect();
            let tap = rt.tap.clone();
            let mutes_w = rt.mutes.clone();
            let gains_w = rt.gains.clone();
            let sc_w = rt.soundcheck.clone();
            let stop_w = rt.stop.clone();
            let retro_w = rt.monitor.then(|| rt.retro.clone());
            let init_safe_us = if device_safe == u64::MAX {
                0
            } else {
                device_safe * 1_000_000 / u64::from(rate.max(1))
            };
            let safe_us = Arc::new(AtomicU64::new(init_safe_us));
            safe_marks.push(safe_us.clone());
            let writer = std::thread::spawn(move || -> anyhow::Result<Vec<RawTake>> {
                let mut targets = targets;
                let mut mono = Vec::new();
                let mut down = Downsample::new(rate);
                let mut small = Vec::new();
                let mut last_sync = Instant::now();
                let mut dirty = false;
                // 不能只靠「发送端全部释放」来结束：cpal 在 macOS 上丢掉音频流后，
                // 回调闭包（持有发送端）可能不会释放，rx.recv() 会永远阻塞，
                // 进而卡死 stop_recording。改为带超时接收，停止后排空队列即退出。
                loop {
                    let mut timed_out = false;
                    let block = match rx.recv_timeout(Duration::from_millis(100)) {
                        Ok(block) => Some(block),
                        Err(mpsc::RecvTimeoutError::Timeout) if !stop_w.load(Ordering::Relaxed) => {
                            timed_out = true;
                            None
                        }
                        Err(_) => break,
                    };
                    if let Some(block) = block {
                        for target in &mut targets {
                            mono.clear();
                            let muted = mutes_w[target.level].load(Ordering::Relaxed);
                            let gain = f32::from_bits(gains_w[target.level].load(Ordering::Relaxed));
                            extract(&block, channels, target.channel, muted, gain, &mut mono);
                            if let Some(w) = target.writer.as_mut() {
                                w.write(&mono)?;
                                target.frames_written += mono.len() as u64;
                                dirty = true;
                            }
                            if let Some(retro) = &retro_w {
                                retro.push(target.level, rate, &mono);
                            }
                            if target.level == tap.source.load(Ordering::Relaxed) {
                                small.clear();
                                down.process(&mono, &mut small);
                                tap.push(&small);
                            }
                            if let Ok(mut guard) = sc_w.try_lock()
                                && let Some(job) = guard.as_mut()
                                && job.source_index == target.level
                            {
                                if job.rate == 0 {
                                    job.rate = rate;
                                    let secs = job.target_frames as f64 / 48_000.0;
                                    job.target_frames = (secs * f64::from(rate)).round() as usize;
                                }
                                job.samples.extend_from_slice(&mono);
                                if job.samples.len() >= job.target_frames {
                                    let finished = guard.take().unwrap();
                                    if let Some(tx) = finished.done_tx {
                                        let _ = tx.send((finished.samples, finished.rate));
                                    }
                                }
                            }
                        }
                    }
                    if dirty && last_sync.elapsed() >= Duration::from_secs(2) {
                        // fsync 成功的帧才算「已安全写入」；任何一轨失败就不推进
                        let mut synced = u64::MAX;
                        for target in &mut targets {
                            if let Some(w) = target.writer.as_mut() {
                                synced = match w.sync_to_disk() {
                                    Ok(()) => synced.min(target.frames_written),
                                    Err(_) => 0,
                                };
                            }
                        }
                        if synced != u64::MAX {
                            safe_us.store(
                                synced * 1_000_000 / u64::from(rate.max(1)),
                                Ordering::Relaxed,
                            );
                            dirty = false;
                        }
                        last_sync = Instant::now();
                    } else if timed_out {
                        continue;
                    }
                }
                targets
                    .into_iter()
                    .map(|target| {
                        let frames = match target.writer {
                            Some(w) => w.finish()?,
                            None => 0,
                        };
                        Ok(RawTake {
                            index: target.level,
                            device_index,
                            path: target.path,
                            rate,
                            frames,
                            spec: target.spec,
                        })
                    })
                    .collect()
            });

            let levels = levels.clone();
            let rms_peaks = rms_peaks.clone();
            let clips = clips.clone();
            let paused = rt.paused.clone();
            let mutes = rt.mutes.clone();
            let gains = rt.gains.clone();
            let elapsed = elapsed.clone();
            let primary = device_index == 0;
            let stopped = rt.stop.clone();
            let handle = move |block: Vec<f32>| {
                // 停止后即使音频流没被真正释放，也不再送数据
                if paused.load(Ordering::Relaxed) || stopped.load(Ordering::Relaxed) {
                    return;
                }
                let frames = block.len() / channels;
                for (channel, level) in &picks {
                    let muted = mutes[*level].load(Ordering::Relaxed);
                    if muted {
                        continue;
                    }
                    let gain = f32::from_bits(gains[*level].load(Ordering::Relaxed));
                    let mut peak = 0.0f32;
                    let mut sum_sq = 0.0f32;
                    for frame in 0..frames {
                        let raw = match channel {
                            Some(channel) => block[frame * channels + channel],
                            None => {
                                block[frame * channels..(frame + 1) * channels]
                                    .iter()
                                    .sum::<f32>()
                                    / channels as f32
                            }
                        };
                        let value = (raw * gain).clamp(-1.0, 1.0);
                        let abs = value.abs();
                        if abs > peak {
                            peak = abs;
                        }
                        sum_sq += value * value;
                    }
                    let rms = (sum_sq / frames.max(1) as f32).sqrt();
                    levels[*level].fetch_max(peak.to_bits(), Ordering::Relaxed);
                    rms_peaks[*level].fetch_max(rms.to_bits(), Ordering::Relaxed);
                    if peak >= 0.985 {
                        clips[*level].store(true, Ordering::Relaxed);
                    }
                }
                if primary {
                    elapsed.fetch_add(
                        frames as u64 * 1_000_000 / u64::from(rate),
                        Ordering::Relaxed,
                    );
                }
                let _ = tx.send(block);
            };

            let app_err = app.clone();
            let dev_err = device_name.clone();
            let error = move |error: cpal::StreamError| {
                eprintln!("record stream error ({dev_err}): {error}");
                let _ = app_err.emit(
                    "record-error",
                    RecordErrorEvent {
                        device: dev_err.clone(),
                        message: format!("录音设备「{dev_err}」信号中断：{error}"),
                    },
                );
            };
            let stream = match format {
                cpal::SampleFormat::F32 => device.build_input_stream(
                    &config,
                    move |data: &[f32], _: &_| handle(data.to_vec()),
                    error,
                    None,
                )?,
                cpal::SampleFormat::I16 => device.build_input_stream(
                    &config,
                    move |data: &[i16], _: &_| {
                        handle(data.iter().map(|v| f32::from(*v) / 32_768.0).collect())
                    },
                    error,
                    None,
                )?,
                cpal::SampleFormat::I32 => device.build_input_stream(
                    &config,
                    move |data: &[i32], _: &_| {
                        handle(data.iter().map(|v| *v as f32 / 2_147_483_648.0).collect())
                    },
                    error,
                    None,
                )?,
                cpal::SampleFormat::U16 => device.build_input_stream(
                    &config,
                    move |data: &[u16], _: &_| {
                        handle(
                            data.iter()
                                .map(|v| (f32::from(*v) - 32_768.0) / 32_768.0)
                                .collect(),
                        )
                    },
                    error,
                    None,
                )?,
                other => anyhow::bail!("不支持的采样格式 {other:?}"),
            };
            streams.push(stream);
            writers.push(writer);
        }

        if !rt.monitor
            && let Some(manifest_path) = &rt.manifest_path
        {
            if let Some(parent) = manifest_path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let manifest = RecoveryManifest {
                project_id: rt.project_id.clone(),
                offset: rt.offset,
                started_at: crate::store::now(),
                tracks: recovery_tracks,
            };
            let _ = std::fs::write(manifest_path, serde_json::to_vec_pretty(&manifest)?);
        }

        // 计时从回溯时长起算，标记与音效的时间因此与录音文件对齐
        elapsed.store(retro_us, Ordering::Relaxed);
        for stream in &streams {
            stream.play()?;
        }
        Ok((streams, writers, levels, rms_peaks, clips, elapsed, safe_marks))
    })();

    let (streams, writers, levels, rms_peaks, clips, elapsed, safe_marks) = match setup {
        Ok(parts) => {
            let _ = ready.send(Ok(()));
            parts
        }
        Err(error) => {
            let _ = ready.send(Err(format!("{error:#}")));
            return Err(error);
        }
    };

    let mut silent_seconds = vec![0.0f32; levels.len()];
    let mut guards: Vec<ClipGuard> = levels.iter().map(|_| ClipGuard::default()).collect();
    while !rt.stop.load(Ordering::Relaxed) {
        std::thread::sleep(Duration::from_millis(50));
        let is_paused = rt.paused.load(Ordering::Relaxed);
        let cur_levels: Vec<f32> = levels
            .iter()
            .map(|level| f32::from_bits(level.swap(0, Ordering::Relaxed)))
            .collect();
        let cur_rms: Vec<f32> = rms_peaks
            .iter()
            .map(|level| f32::from_bits(level.swap(0, Ordering::Relaxed)))
            .collect();
        let cur_clips: Vec<bool> = clips
            .iter()
            .map(|flag| flag.swap(false, Ordering::Relaxed))
            .collect();
        for (i, &lvl) in cur_levels.iter().enumerate() {
            if is_paused || rt.mutes[i].load(Ordering::Relaxed) || lvl > 1e-4 {
                silent_seconds[i] = 0.0;
            } else {
                silent_seconds[i] += 0.05;
            }
        }
        if !rt.monitor && !is_paused {
            auto_lower_gain(&app, &rt, &specs, &mut guards, &cur_clips);
        }
        let safe = safe_marks
            .iter()
            .map(|mark| mark.load(Ordering::Relaxed))
            .min()
            .unwrap_or(0);
        let event = LevelEvent {
            levels: cur_levels,
            rms: cur_rms,
            clipped: cur_clips,
            silent_seconds: silent_seconds.clone(),
            elapsed: elapsed.load(Ordering::Relaxed) as f64 / 1_000_000.0,
            paused: is_paused,
            buffered: if rt.monitor { rt.retro.seconds() } else { 0.0 },
            safe: safe as f64 / 1_000_000.0,
        };
        let _ = app.emit("record-levels", event);
    }

    drop(streams);
    let mut takes = Vec::new();
    for writer in writers {
        takes.extend(
            writer
                .join()
                .map_err(|_| anyhow::anyhow!("录音写入线程崩溃"))??,
        );
    }
    takes.sort_by_key(|take| take.index);
    if rt.monitor {
        rt.retro.mark_ended();
    }
    Ok(takes)
}

fn gain_to_db(linear: f32) -> f32 {
    20.0 * linear.max(1e-6).log10()
}

/// 连续削波时把该轨增益降 3 dB，并通知前端更新增益滑块与提示
fn auto_lower_gain(
    app: &AppHandle,
    rt: &RecordRuntime,
    specs: &[SourceSpec],
    guards: &mut [ClipGuard],
    clipped: &[bool],
) {
    for (index, guard) in guards.iter_mut().enumerate() {
        let muted = rt.mutes[index].load(Ordering::Relaxed);
        if !guard.observe(clipped[index] && !muted) {
            continue;
        }
        let current = gain_to_db(f32::from_bits(rt.gains[index].load(Ordering::Relaxed)));
        if current <= GAIN_MIN_DB + 0.01 {
            continue;
        }
        let next = (current - CLIP_STEP_DB).max(GAIN_MIN_DB).round();
        rt.gains[index].store(db_to_gain(next).to_bits(), Ordering::Relaxed);
        let name = specs.get(index).map_or("", |spec| spec.name.as_str());
        let _ = app.emit(
            "record-gain",
            GainEvent {
                index,
                gain_db: next,
                message: format!("「{name}」连续爆音，已自动把增益降 3 dB（现在 {next:+.0} dB）"),
            },
        );
    }
}

fn extract(
    block: &[f32],
    channels: usize,
    channel: Option<usize>,
    muted: bool,
    gain: f32,
    out: &mut Vec<f32>,
) {
    let frames = block.len() / channels;
    out.reserve(frames);
    if muted {
        out.resize(out.len() + frames, 0.0);
        return;
    }
    for frame in 0..frames {
        let samples = &block[frame * channels..(frame + 1) * channels];
        let raw = match channel {
            Some(channel) => samples[channel],
            None => samples.iter().sum::<f32>() / channels as f32,
        };
        out.push((raw * gain).clamp(-1.0, 1.0));
    }
}
