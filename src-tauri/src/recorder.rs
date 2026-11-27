//! [INPUT]: 依赖 cpal 音频输入流、podcast_core::wav::WavWriter、tauri 事件与 serde
//! [OUTPUT]: 导出多轨录音会话 Session、设备探测、5 秒试音体检分析、防休眠锁与崩溃恢复清单
//! [POS]: src-tauri 核心采集层，支撑试音零写盘、实时波形/电平遥测、流掉线告警与定时头同步落盘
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
use podcast_core::wav::{AudioAsset, SAMPLE_RATE, WavWriter};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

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
/// live recognition.
#[derive(Default)]
pub struct Tap {
    pub source: AtomicUsize,
    buffer: Mutex<VecDeque<f32>>,
    written: AtomicU64,
}

impl Tap {
    pub fn clear(&self) {
        self.buffer.lock().unwrap().clear();
    }

    fn push(&self, samples: &[f32]) {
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

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundcheckReport {
    pub source_name: String,
    pub duration: f64,
    pub noise_floor_db: f32,
    pub speech_rms_db: f32,
    pub peak_db: f32,
    pub clip_count: usize,
    pub verdict: &'static str,
    pub advice: String,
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
    pub play_along: bool,
    pub monitor: bool,
    pub manifest_path: Option<PathBuf>,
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
            let linear = db_to_gain(gain_db.clamp(-24.0, 18.0));
            gain.store(linear.to_bits(), Ordering::Relaxed);
        }
    }

    pub fn capture_soundcheck(
        &self,
        source_index: usize,
        seconds: f64,
    ) -> anyhow::Result<(Vec<f32>, u32)> {
        let (tx, rx) = mpsc::sync_channel(1);
        let seconds = seconds.clamp(2.0, 8.0);
        *self.soundcheck.lock().unwrap() = Some(SoundcheckJob {
            source_index,
            target_frames: (seconds * 48_000.0) as usize,
            samples: Vec::with_capacity((seconds * 48_000.0) as usize),
            rate: 0,
            done_tx: Some(tx),
        });
        rx.recv_timeout(Duration::from_secs_f64(seconds + 3.0))
            .context("试音采集超时，请检查麦克风权限或设备状态")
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
}

pub fn start(
    app: &AppHandle,
    dir: &Path,
    specs: Vec<SourceSpec>,
    options: Options,
    tap: Arc<Tap>,
) -> anyhow::Result<Session> {
    let Options {
        project_id,
        offset,
        play_along,
        monitor,
        manifest_path,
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
            .map(|s| AtomicU32::new(db_to_gain(s.gain_db.clamp(-24.0, 18.0)).to_bits()))
            .collect(),
    );
    let soundcheck: Arc<Mutex<Option<SoundcheckJob>>> = Arc::new(Mutex::new(None));
    let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<(), String>>(1);
    let dir = dir.to_path_buf();
    let app = app.clone();
    let manifest_clone = manifest_path.clone();
    let project_clone = project_id.clone();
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
                    },
                    ready_tx,
                )
            })?
    };
    match ready_rx.recv() {
        Ok(Ok(())) => Ok(Session {
            project_id,
            offset,
            play_along,
            monitor,
            manifest_path,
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
            for (level, spec) in sources {
                let path = dir.join(format!("rec-{stamp}-{level}.raw.wav"));
                let channel = spec
                    .channel
                    .map(usize::from)
                    .filter(|channel| *channel < channels);
                let writer = if rt.monitor {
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
                targets.push(Target {
                    channel,
                    level,
                    writer,
                    path,
                    spec,
                    frames_written: 0,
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
            let writer = std::thread::spawn(move || -> anyhow::Result<Vec<RawTake>> {
                let mut targets = targets;
                let mut mono = Vec::new();
                let mut down = Downsample::new(rate);
                let mut small = Vec::new();
                let mut last_sync = Instant::now();
                // 不能只靠「发送端全部释放」来结束：cpal 在 macOS 上丢掉音频流后，
                // 回调闭包（持有发送端）可能不会释放，rx.recv() 会永远阻塞，
                // 进而卡死 stop_recording。改为带超时接收，停止后排空队列即退出。
                loop {
                    let block = match rx.recv_timeout(Duration::from_millis(100)) {
                        Ok(block) => block,
                        Err(mpsc::RecvTimeoutError::Timeout) if !stop_w.load(Ordering::Relaxed) => continue,
                        Err(_) => break,
                    };
                    for target in &mut targets {
                        mono.clear();
                        let muted = mutes_w[target.level].load(Ordering::Relaxed);
                        let gain = f32::from_bits(gains_w[target.level].load(Ordering::Relaxed));
                        extract(&block, channels, target.channel, muted, gain, &mut mono);
                        if let Some(w) = target.writer.as_mut() {
                            w.write(&mono)?;
                            target.frames_written += mono.len() as u64;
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
                    if last_sync.elapsed() >= Duration::from_secs(2) {
                        for target in &mut targets {
                            if let Some(w) = target.writer.as_mut() {
                                let _ = w.sync_header();
                            }
                        }
                        last_sync = Instant::now();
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

        for stream in &streams {
            stream.play()?;
        }
        Ok((streams, writers, levels, rms_peaks, clips, elapsed))
    })();

    let (streams, writers, levels, rms_peaks, clips, elapsed) = match setup {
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
        let event = LevelEvent {
            levels: cur_levels,
            rms: cur_rms,
            clipped: cur_clips,
            silent_seconds: silent_seconds.clone(),
            elapsed: elapsed.load(Ordering::Relaxed) as f64 / 1_000_000.0,
            paused: is_paused,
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
    Ok(takes)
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

/// Analyzes a short soundcheck clip and returns human-friendly gain & noise guidance.
pub fn analyze_soundcheck(
    samples: &[f32],
    rate: u32,
    source_name: String,
    out_wav: &Path,
) -> anyhow::Result<SoundcheckReport> {
    let duration = samples.len() as f64 / f64::from(rate.max(1));
    let mut writer = WavWriter::create(out_wav, 1, rate.max(1))?;
    writer.write(samples)?;
    writer.finish()?;

    let mut peak = 0.0f32;
    let mut clip_count = 0usize;
    for &s in samples {
        let a = s.abs();
        if a > peak {
            peak = a;
        }
        if a >= 0.985 {
            clip_count += 1;
        }
    }
    let win = (rate as usize / 20).max(1); // 50ms windows
    let mut window_dbs = Vec::new();
    for chunk in samples.chunks(win) {
        let power = chunk.iter().map(|s| s * s).sum::<f32>() / chunk.len().max(1) as f32;
        window_dbs.push(10.0 * power.max(1e-10).log10());
    }
    window_dbs.sort_by(f32::total_cmp);
    let noise_floor_db = window_dbs
        .get(window_dbs.len() / 8)
        .copied()
        .unwrap_or(-90.0);
    let speech_rms_db = window_dbs
        .get(window_dbs.len() * 85 / 100)
        .copied()
        .unwrap_or(-90.0);
    let peak_db = 20.0 * peak.max(1e-6).log10();

    let (verdict, advice) = if peak_db < -48.0 {
        (
            "no_signal",
            "几乎没有收到声音：请检查是否选对了麦克风、或硬件静音键是否开启。".to_string(),
        )
    } else if clip_count > 3 || peak_db > -1.0 {
        (
            "too_loud",
            format!("检测到 {clip_count} 处爆音（峰值 {peak_db:.1} dB）：请调小声卡增益或离麦克风稍远一拳。"),
        )
    } else if peak_db < -24.0 {
        (
            "too_quiet",
            format!("音量偏轻（峰值 {peak_db:.1} dB）：建议靠近麦克风 15–20 cm，或把软件增益提高 +4~+8 dB。"),
        )
    } else if noise_floor_db > -45.0 {
        (
            "noisy",
            format!("环境底噪偏高（{noise_floor_db:.0} dB）：建议关闭空调/风扇或更靠近麦克风；后期也可开启 Studio Sound 降噪。"),
        )
    } else {
        (
            "great",
            format!("收音极佳 ✓ 峰值 {peak_db:.1} dB 处于黄金区间，底噪 {noise_floor_db:.0} dB 很干净，可以放心开录！"),
        )
    };

    Ok(SoundcheckReport {
        source_name,
        duration,
        noise_floor_db,
        speech_rms_db,
        peak_db,
        clip_count,
        verdict,
        advice,
    })
}

/// Plays a standalone mono/stereo WAV file once through the default output device.
pub fn play_wav_once(path: &Path) -> anyhow::Result<()> {
    let asset = AudioAsset::open(path)?;
    let frames = asset.frames();
    let src_rate = asset.sample_rate().max(1);
    let host = cpal::default_host();
    let device = host.default_output_device().context("没有可用的输出设备")?;
    let supported = device
        .supported_output_configs()?
        .filter(|range| range.sample_format() == cpal::SampleFormat::F32)
        .find(|range| {
            range.min_sample_rate().0 <= SAMPLE_RATE && range.max_sample_rate().0 >= SAMPLE_RATE
        })
        .map(|range| range.with_sample_rate(cpal::SampleRate(SAMPLE_RATE)))
        .unwrap_or(device.default_output_config()?);
    let config: cpal::StreamConfig = supported.into();
    let out_channels = usize::from(config.channels.max(1));
    let out_rate = config.sample_rate.0.max(1);
    let samples = Arc::new(asset.mono_samples());
    let done = Arc::new(AtomicBool::new(false));
    let done_cb = done.clone();
    let mut pos = 0.0f64;
    let step = f64::from(src_rate) / f64::from(out_rate);
    let stream = device.build_output_stream(
        &config,
        move |data: &mut [f32], _| {
            let count = data.len() / out_channels;
            for frame in 0..count {
                let idx = pos.floor() as usize;
                let value = if idx < frames {
                    let frac = (pos - idx as f64) as f32;
                    let a = samples[idx];
                    let b = samples.get(idx + 1).copied().unwrap_or(a);
                    (a + (b - a) * frac).clamp(-1.0, 1.0)
                } else {
                    done_cb.store(true, Ordering::Relaxed);
                    0.0
                };
                let slot = &mut data[frame * out_channels..(frame + 1) * out_channels];
                for sample in slot.iter_mut().take(2) {
                    *sample = value;
                }
                if out_channels > 2 {
                    slot[2..].fill(0.0);
                }
                pos += step;
            }
        },
        |error| eprintln!("soundcheck playback error: {error}"),
        None,
    )?;
    stream.play()?;
    let max_wait = Duration::from_secs_f64((frames as f64 / f64::from(src_rate)) + 1.5);
    let start = Instant::now();
    while !done.load(Ordering::Relaxed) && start.elapsed() < max_wait {
        std::thread::sleep(Duration::from_millis(40));
    }
    Ok(())
}
