//! [INPUT]: 依赖 podcast_core::wav（WavWriter、AudioAsset、SAMPLE_RATE）、cpal 输出流与 serde
//! [OUTPUT]: 导出 SoundcheckReport、analyze_soundcheck、suggest_gain（自动设增益）、ClipGuard（连续削波守卫）、play_wav_once
//! [POS]: src-tauri 的试音与增益层。recorder.rs 采样后交给这里分析；commands.rs 的 run_soundcheck 据 suggest_gain 直接把增益调到位；
//!        录音线程每 50 ms 把爆音标志喂给 ClipGuard，连续削波时自动降 3 dB
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

use std::collections::VecDeque;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use anyhow::Context;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use podcast_core::wav::{AudioAsset, SAMPLE_RATE, WavWriter};
use serde::Serialize;

// ============================================================
//  增益常量：与 recorder 的 set_source_control 夹取范围一致
// ============================================================
pub const GAIN_MIN_DB: f32 = -24.0;
pub const GAIN_MAX_DB: f32 = 18.0;
/// 试音后把语音段（85 分位窗口）调到这个电平，落在电平表黄金区附近
const TARGET_SPEECH_DB: f32 = -20.0;
/// 调完后峰值不得超过这个电平，留出说话激动时的余量
const PEAK_CEILING_DB: f32 = -3.0;
/// 差距小于它就不动，避免来回抖
const MIN_CHANGE_DB: f32 = 1.5;
/// 录音中自动降增益的步长
pub const CLIP_STEP_DB: f32 = 3.0;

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
    /// 自动设增益后的新增益；None 表示原增益已合适或没有信号
    pub applied_gain_db: Option<f32>,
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
        applied_gain_db: None,
    })
}

/// 自动设增益：试音样本已含当前增益，所以新增益 = 当前 + 差距。
/// 语音段对准 -20 dB，同时保证峰值不超过 -3 dB；有爆音时至少降 6 dB。
/// 返回 None：没有信号，或差距太小不值得动。
pub fn suggest_gain(current_db: f32, report: &SoundcheckReport) -> Option<f32> {
    if report.verdict == "no_signal" {
        return None;
    }
    let mut delta = TARGET_SPEECH_DB - report.speech_rms_db;
    delta = delta.min(PEAK_CEILING_DB - report.peak_db);
    if report.clip_count > 3 {
        delta = delta.min(-6.0);
    }
    let next = (current_db + delta).round().clamp(GAIN_MIN_DB, GAIN_MAX_DB);
    ((next - current_db).abs() >= MIN_CHANGE_DB).then_some(next)
}

/// 把自动设增益的结果写进报告，并改写建议文案：增益已经调好，就不再让用户去调
pub fn apply_suggestion(report: &mut SoundcheckReport, current_db: f32, next_db: f32) {
    report.applied_gain_db = Some(next_db);
    let hardware = if report.verdict == "too_loud" && next_db <= GAIN_MIN_DB {
        "软件增益已到最低，仍有爆音时请调小声卡增益。"
    } else {
        "直接开录即可。"
    };
    report.advice = format!("已自动把增益从 {current_db:+.0} dB 调到 {next_db:+.0} dB。{hardware}");
}

// ============================================================
//  ClipGuard：录音中连续削波的判定
//  以 50 ms 为一拍。1.5 秒内有 4 拍爆音 = 连续削波，触发一次；
//  触发后冷却 2 秒，等新增益生效后再判断
// ============================================================
const CLIP_WINDOW_TICKS: u32 = 30;
const CLIP_TRIGGER: usize = 4;
const CLIP_COOLDOWN_TICKS: u32 = 40;

#[derive(Default)]
pub struct ClipGuard {
    tick: u32,
    recent: VecDeque<u32>,
    cooldown_until: u32,
}

impl ClipGuard {
    /// 喂一拍；返回 true 表示此刻应自动降增益
    pub fn observe(&mut self, clipped: bool) -> bool {
        self.tick += 1;
        while self
            .recent
            .front()
            .is_some_and(|&at| self.tick - at >= CLIP_WINDOW_TICKS)
        {
            self.recent.pop_front();
        }
        if self.tick < self.cooldown_until {
            return false;
        }
        if clipped {
            self.recent.push_back(self.tick);
        }
        if self.recent.len() >= CLIP_TRIGGER {
            self.recent.clear();
            self.cooldown_until = self.tick + CLIP_COOLDOWN_TICKS;
            return true;
        }
        false
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    fn report(verdict: &'static str, speech: f32, peak: f32, clips: usize) -> SoundcheckReport {
        SoundcheckReport {
            source_name: String::new(),
            duration: 4.0,
            noise_floor_db: -60.0,
            speech_rms_db: speech,
            peak_db: peak,
            clip_count: clips,
            verdict,
            advice: String::new(),
            applied_gain_db: None,
        }
    }

    #[test]
    fn 偏轻时提高增益但峰值留余量() {
        // 语音 -32，峰值 -14：想 +12，但峰值只允许 +11
        assert_eq!(suggest_gain(0.0, &report("too_quiet", -32.0, -14.0, 0)), Some(11.0));
    }

    #[test]
    fn 爆音时至少降六分贝() {
        assert_eq!(suggest_gain(6.0, &report("too_loud", -18.0, 0.0, 20)), Some(0.0));
    }

    #[test]
    fn 已在黄金区时不动() {
        assert_eq!(suggest_gain(0.0, &report("great", -20.5, -6.0, 0)), None);
    }

    #[test]
    fn 无信号时不动且结果夹在范围内() {
        assert_eq!(suggest_gain(0.0, &report("no_signal", -80.0, -60.0, 0)), None);
        assert_eq!(suggest_gain(10.0, &report("too_quiet", -50.0, -40.0, 0)), Some(GAIN_MAX_DB));
    }

    #[test]
    fn 自动调好后改写建议() {
        let mut r = report("too_quiet", -32.0, -14.0, 0);
        apply_suggestion(&mut r, 0.0, 11.0);
        assert_eq!(r.applied_gain_db, Some(11.0));
        assert!(r.advice.contains("+11 dB"), "{}", r.advice);
    }

    #[test]
    fn 零星爆音不触发连续爆音才触发() {
        let mut guard = ClipGuard::default();
        // 每 20 拍一次爆音：1.5 秒窗口里最多 2 次
        for tick in 0..200 {
            assert!(!guard.observe(tick % 20 == 0));
        }
        let mut guard = ClipGuard::default();
        let fired: Vec<bool> = (0..4).map(|_| guard.observe(true)).collect();
        assert_eq!(fired, vec![false, false, false, true]);
    }

    #[test]
    fn 触发后冷却两秒() {
        let mut guard = ClipGuard::default();
        for _ in 0..4 {
            guard.observe(true);
        }
        // 冷却期内持续爆音也不再触发
        for _ in 0..(CLIP_COOLDOWN_TICKS - 1) {
            assert!(!guard.observe(true));
        }
        let fired = (0..CLIP_TRIGGER).any(|_| guard.observe(true));
        assert!(fired);
    }
}
