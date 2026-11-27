//! [INPUT]: 依赖 dsp 的帧电平、百分位、短时响度与 FFT
//! [OUTPUT]: 导出 Metrics（一行指标）、count_clips（削波事件计数）、measure（对齐后计算全部指标）
//! [POS]: 听感基准的打分层。只读样本，不写文件；输入须已归一到同一响度，保证底噪等电平类指标可比
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

use serde::Serialize;

use crate::dsp::{self, FRAME, RATE};

/// 达到这个幅度即视为削波采样。
const CLIP_LEVEL: f32 = 0.999;
/// 参考帧低于它算静音（参考已归一到 −16 LUFS，语音帧约 −20 dBFS）。
const SILENT_DB: f64 = -60.0;
/// 静音帧须与语音帧保持的距离（帧数，5 帧 = 100 ms），避开语音尾音。
const SILENT_MARGIN: usize = 5;
/// 对齐搜索半径：±20 ms。
const MAX_LAG: usize = RATE / 50;
/// 频谱距离只看语音带（≤ 8 kHz），避开合成素材 11 kHz 以上的空频段。
const LSD_MAX_HZ: f64 = 8000.0;
const LSD_FFT: usize = 1024;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    /// 实时倍率：音频时长 / 处理耗时。
    pub realtime: f64,
    /// 残余底噪（dBFS，归一后）：有参考时取参考静音段，否则取 10% 分位帧。
    pub noise_floor_db: f64,
    /// 盲估信噪比：语音帧 95% 分位 − 10% 分位（与将来 diagnose.rs 同口径）。
    pub snr_db: f64,
    /// 削波事件数（连续削波采样算一次），在归一前的原始输出上统计。
    pub clips: usize,
    /// 尺度不变信噪失真比（相对干净参考，越高越好）。
    pub si_sdr_db: Option<f64>,
    /// 对数谱距离（相对干净参考，越低越好）。
    pub lsd_db: Option<f64>,
    /// 语音电平起伏：活跃 400 ms 块响度的 90% − 10% 分位（越低越平）。
    pub spread_db: f64,
    /// 输出相对参考的延迟（毫秒）。
    pub lag_ms: Option<f64>,
}

pub fn count_clips(raw: &[f32]) -> usize {
    let mut events = 0;
    let mut inside = false;
    for value in raw {
        let clipped = value.abs() >= CLIP_LEVEL;
        if clipped && !inside {
            events += 1;
        }
        inside = clipped;
    }
    events
}

// ------------------------------------------------------------------
// 对齐：先 4 倍抽取粗搜，再全速率 ±4 采样精搜
// ------------------------------------------------------------------

fn correlation(reference: &[f32], output: &[f32], lag: i64) -> f64 {
    let skip_ref = (-lag).max(0) as usize;
    let skip_out = lag.max(0) as usize;
    reference
        .iter()
        .skip(skip_ref)
        .zip(output.iter().skip(skip_out))
        .map(|(r, o)| f64::from(*r) * f64::from(*o))
        .sum()
}

/// 在 `lags` 里取相关最大的延迟。
fn best_lag(reference: &[f32], output: &[f32], lags: std::ops::RangeInclusive<i64>) -> i64 {
    lags.map(|lag| (lag, correlation(reference, output, lag)))
        .max_by(|a, b| a.1.total_cmp(&b.1))
        .map_or(0, |(lag, _)| lag)
}

/// 输出相对参考的延迟（采样，正值 = 输出偏后）。
fn find_lag(reference: &[f32], output: &[f32]) -> i64 {
    let decimate = |signal: &[f32]| -> Vec<f32> {
        signal.chunks(4).map(|c| c.iter().sum::<f32>() / c.len() as f32).collect()
    };
    let radius = (MAX_LAG / 4) as i64;
    let coarse = best_lag(&decimate(reference), &decimate(output), -radius..=radius) * 4;
    best_lag(reference, output, coarse - 4..=coarse + 4)
}

fn aligned<'a>(reference: &'a [f32], output: &'a [f32], lag: i64) -> (&'a [f32], &'a [f32]) {
    let (reference, output) = if lag >= 0 {
        (reference, &output[(lag as usize).min(output.len())..])
    } else {
        (&reference[(lag.unsigned_abs() as usize).min(reference.len())..], output)
    };
    let len = reference.len().min(output.len());
    (&reference[..len], &output[..len])
}

// ------------------------------------------------------------------
// 失真指标
// ------------------------------------------------------------------

fn si_sdr(reference: &[f32], output: &[f32]) -> f64 {
    let mean = |s: &[f32]| s.iter().map(|v| f64::from(*v)).sum::<f64>() / s.len().max(1) as f64;
    let (mr, mo) = (mean(reference), mean(output));
    let (mut dot, mut energy) = (0.0, 0.0);
    for (r, o) in reference.iter().zip(output) {
        let (r, o) = (f64::from(*r) - mr, f64::from(*o) - mo);
        dot += r * o;
        energy += r * r;
    }
    let alpha = dot / energy.max(1e-20);
    let (mut target, mut error) = (0.0, 0.0);
    for (r, o) in reference.iter().zip(output) {
        let t = alpha * (f64::from(*r) - mr);
        target += t * t;
        error += (f64::from(*o) - mo - t).powi(2);
    }
    10.0 * (target / error.max(1e-20)).log10()
}

fn power_spectrum(frame: &[f32], window: &[f64]) -> Vec<f64> {
    let mut re: Vec<f64> = frame.iter().zip(window).map(|(v, w)| f64::from(*v) * w).collect();
    let mut im = vec![0.0; re.len()];
    dsp::fft(&mut re, &mut im, false);
    re.iter().zip(&im).map(|(r, i)| r * r + i * i).collect()
}

/// 语音活跃帧上的平均对数谱距离（dB）。每帧以参考平均功率的 −60 dB 作地板，避免空频段主导。
fn log_spectral_distance(reference: &[f32], output: &[f32]) -> f64 {
    let window: Vec<f64> = (0..LSD_FFT)
        .map(|i| 0.5 - 0.5 * (std::f64::consts::TAU * i as f64 / LSD_FFT as f64).cos())
        .collect();
    let max_bin = (LSD_MAX_HZ / RATE as f64 * LSD_FFT as f64) as usize;
    let hop = LSD_FFT / 2;
    let frame_levels: Vec<f64> = (0..reference.len().saturating_sub(LSD_FFT) / hop)
        .map(|i| dsp::db(dsp::mean_square(&reference[i * hop..i * hop + LSD_FFT])))
        .collect();
    let loudest = frame_levels.iter().copied().fold(dsp::FLOOR_DB, f64::max);
    let mut total = 0.0;
    let mut count = 0usize;
    for (index, level) in frame_levels.iter().enumerate() {
        if *level < loudest - 40.0 {
            continue;
        }
        let start = index * hop;
        let pr = power_spectrum(&reference[start..start + LSD_FFT], &window);
        let po = power_spectrum(&output[start..start + LSD_FFT], &window);
        let floor = pr[1..max_bin].iter().sum::<f64>() / (max_bin - 1) as f64 * 1e-6;
        let sum: f64 = pr[1..max_bin]
            .iter()
            .zip(&po[1..max_bin])
            .map(|(r, o)| (10.0 * ((r + floor) / (o + floor)).log10()).powi(2))
            .sum();
        total += (sum / (max_bin - 1) as f64).sqrt();
        count += 1;
    }
    total / count.max(1) as f64
}

// ------------------------------------------------------------------
// 电平指标
// ------------------------------------------------------------------

fn noise_floor(output: &[f32], reference: Option<&[f32]>) -> f64 {
    let output_frames: Vec<f64> = output.chunks(FRAME).map(dsp::mean_square).collect();
    if let Some(reference) = reference {
        let ref_db = dsp::frame_db(reference);
        let silent: Vec<f64> = (0..ref_db.len().min(output_frames.len()))
            .filter(|i| {
                let low = i.saturating_sub(SILENT_MARGIN);
                let high = (i + SILENT_MARGIN + 1).min(ref_db.len());
                ref_db[low..high].iter().all(|db| *db < SILENT_DB)
            })
            .map(|i| output_frames[i])
            .collect();
        if !silent.is_empty() {
            return dsp::db(silent.iter().sum::<f64>() / silent.len() as f64);
        }
    }
    let levels: Vec<f64> = output_frames.into_iter().map(dsp::db).collect();
    dsp::percentile(&levels, 10.0)
}

fn level_spread(output: &[f32]) -> f64 {
    let blocks = dsp::block_loudness(output);
    let Some(integrated) = dsp::integrated_lufs(output) else {
        return 0.0;
    };
    let active: Vec<f64> = blocks.into_iter().filter(|l| *l > integrated - 20.0).collect();
    dsp::percentile(&active, 90.0) - dsp::percentile(&active, 10.0)
}

/// `output` 与 `reference` 均须已归一到同一响度。
pub fn measure(output: &[f32], reference: Option<&[f32]>, clips: usize, realtime: f64) -> Metrics {
    let levels = dsp::frame_db(output);
    let snr_db = dsp::percentile(&levels, 95.0) - dsp::percentile(&levels, 10.0);
    let (si_sdr_db, lsd_db, lag_ms, floor) = match reference {
        Some(reference) => {
            let lag = find_lag(reference, output);
            let (r, o) = aligned(reference, output, lag);
            (
                Some(si_sdr(r, o)),
                Some(log_spectral_distance(r, o)),
                Some(lag as f64 * 1000.0 / RATE as f64),
                noise_floor(o, Some(r)),
            )
        }
        None => (None, None, None, noise_floor(output, None)),
    };
    Metrics {
        realtime,
        noise_floor_db: floor,
        snr_db,
        clips,
        si_sdr_db,
        lsd_db,
        spread_db: level_spread(output),
        lag_ms,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(len: usize) -> Vec<f32> {
        let mut rng = crate::dsp::Rng::new(7);
        (0..len).map(|_| rng.gauss() as f32 * 0.1).collect()
    }

    #[test]
    fn clip_events_count_runs() {
        assert_eq!(count_clips(&[0.0, 1.0, 1.0, 0.2, -1.0, 0.0]), 2);
    }

    #[test]
    fn finds_known_delay() {
        let reference = tone(RATE);
        let mut delayed = vec![0.0; 37];
        delayed.extend_from_slice(&reference);
        assert_eq!(find_lag(&reference, &delayed), 37);
    }

    #[test]
    fn si_sdr_is_scale_invariant() {
        let reference = tone(RATE);
        let scaled: Vec<f32> = reference.iter().map(|v| v * 0.3).collect();
        assert!(si_sdr(&reference, &scaled) > 60.0);
    }
}
