//! [INPUT]: 依赖 crate::wav::{AudioAsset, SAMPLE_RATE, WavWriter}
//! [OUTPUT]: 导出 LevelerParams 与 ride_vocal_level（语音感知、停顿锁定纯 Rust 电平骑手）
//! [POS]: podcast-core 声音美化链的动态均衡模块：只根据真实人声段计算温和增益，并在句尾与停顿期锁定末尾人声增益，彻底杜绝 dynaudnorm 在静音前拉低增益造成的「人声尾音不自然淡出」与静音抽吸
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use anyhow::bail;

use crate::wav::{AudioAsset, SAMPLE_RATE, WavWriter};

/// 100 ms 步长（4800 采样 @ 48 kHz）
const HOP_SAMPLES: usize = (SAMPLE_RATE as usize) / 10;

#[derive(Clone, Copy, Debug)]
pub struct LevelerParams {
    /// 轻声片段最大提升幅度（dB，正值）
    pub max_boost_db: f32,
    /// 过响片段最大压低幅度（dB，正值）
    pub max_cut_db: f32,
    /// 句尾说完后保持末尾增益不变的步数（100 ms/步），保护尾音与呼吸绝不淡出
    pub hold_hops: usize,
    /// 对称平滑窗口半径（100 ms/步），±600 ms 平缓过渡、无听觉泵浦
    pub smooth_radius_hops: usize,
}

impl Default for LevelerParams {
    fn default() -> Self {
        Self {
            max_boost_db: 5.0,
            max_cut_db: 5.0,
            hold_hops: 5,
            smooth_radius_hops: 6,
        }
    }
}

/// 复制原样音频（素材过短或未检出有效人声时使用，保证逐采样等长）。
fn passthrough(
    input: &AudioAsset,
    output: &Path,
    progress: &mut dyn FnMut(f32),
    cancel: &AtomicBool,
) -> anyhow::Result<()> {
    let frames = input.frames();
    let mut writer = WavWriter::create(output, 1, SAMPLE_RATE)?;
    let chunk = SAMPLE_RATE as usize;
    let mut buf = Vec::with_capacity(chunk);
    let mut i = 0usize;
    while i < frames {
        if cancel.load(Ordering::Relaxed) {
            bail!("已取消");
        }
        let end = (i + chunk).min(frames);
        buf.clear();
        for pos in i..end {
            buf.push(input.mono(pos));
        }
        writer.write(&buf)?;
        i = end;
        progress(i as f32 / frames.max(1) as f32);
    }
    writer.finish()?;
    Ok(())
}

/// 语音感知 + 停顿锁定的人声电平骑手：
/// 1. 只在人声活跃帧计算相对中位响度的温和修正（±5 dB）；
/// 2. 停顿间隙至少锁定 500 ms 句尾增益，再平滑过渡到下一句人声，从不向 0 dB 回落；
/// 3. 静音段始终保持微弱增益平稳，不把尾音拉塌，也不把空档底噪泵大。
pub fn ride_vocal_level(
    input: &AudioAsset,
    output: &Path,
    params: LevelerParams,
    progress: &mut dyn FnMut(f32),
    cancel: &AtomicBool,
) -> anyhow::Result<()> {
    let frames = input.frames();
    if frames == 0 {
        let writer = WavWriter::create(output, 1, SAMPLE_RATE)?;
        writer.finish()?;
        return Ok(());
    }

    let hop_count = frames.div_ceil(HOP_SAMPLES);
    if hop_count < 8 {
        return passthrough(input, output, progress, cancel);
    }

    let mut hop_powers = Vec::with_capacity(hop_count);
    for hop_idx in 0..hop_count {
        if hop_idx % 200 == 0 && cancel.load(Ordering::Relaxed) {
            bail!("已取消");
        }
        let start = hop_idx * HOP_SAMPLES;
        let end = (start + HOP_SAMPLES).min(frames);
        let len = (end - start).max(1) as f64;
        let mut sum_sq = 0.0f64;
        for pos in start..end {
            let s = f64::from(input.mono(pos));
            sum_sq += s * s;
        }
        hop_powers.push(sum_sq / len);
        if hop_idx % 200 == 0 {
            progress((hop_idx as f32 / hop_count as f32) * 0.35);
        }
    }

    // 用每 100 ms 自身响度（hop_db）做锚点检测，避免滑窗跨到静音边缘时虚低而误提句末增益
    let hop_db: Vec<f32> = hop_powers
        .iter()
        .map(|&p| (10.0 * p.max(1e-12).log10()) as f32)
        .collect();

    let mut sorted = hop_db.clone();
    sorted.sort_by(f32::total_cmp);
    let peak_db = sorted[((sorted.len() - 1) as f32 * 0.95).round() as usize];
    let candidate_floor = (peak_db - 28.0).max(-52.0);
    let mut candidates: Vec<f32> = hop_db
        .iter()
        .copied()
        .filter(|&db| db >= candidate_floor)
        .collect();
    if candidates.len() < 8 {
        return passthrough(input, output, progress, cancel);
    }
    candidates.sort_by(f32::total_cmp);
    // 取第 25%..75% 四分位区间均值作为目标响度，避免双分布测试或双人对谈各占一半时单点中位数偏向某一侧
    let q_lo = candidates.len() / 4;
    let q_hi = (candidates.len() * 3 / 4).max(q_lo + 1);
    let target_db =
        candidates[q_lo..q_hi].iter().sum::<f32>() / (q_hi - q_lo) as f32;

    // 只把 100 ms 自身响度达到主体人声水平（>= target - 10.5 dB）的帧作增益锚点，句尾轻气声/尾音保持上一段锁定增益，既不跌落也不突兀抬高呼吸声
    let active_threshold = target_db - 10.5;
    let max_boost = params.max_boost_db.max(0.0);
    let max_cut = params.max_cut_db.max(0.0);

    let mut active_indices = Vec::new();
    let mut raw_gain_db = vec![0.0f32; hop_count];
    for (idx, &h_db) in hop_db.iter().enumerate() {
        if h_db >= active_threshold {
            active_indices.push(idx);
            raw_gain_db[idx] = (target_db - h_db).clamp(-max_cut, max_boost);
        }
    }
    if active_indices.is_empty() {
        return passthrough(input, output, progress, cancel);
    }

    // 停顿间隙增益保持：开头/结尾延续相邻人声增益；句间先锁住上句尾音 hold_hops 步，再线性衔接下句
    let mut held_db = vec![0.0f32; hop_count];
    let first = active_indices[0];
    let last = *active_indices.last().unwrap_or(&first);
    held_db[..=first].fill(raw_gain_db[first]);
    held_db[last..].fill(raw_gain_db[last]);

    for pair in active_indices.windows(2) {
        let a = pair[0];
        let b = pair[1];
        let g_a = raw_gain_db[a];
        let g_b = raw_gain_db[b];
        held_db[a] = g_a;
        let gap = b - a - 1;
        if gap == 0 {
            continue;
        }
        let hold = params.hold_hops.min(gap);
        for item in &mut held_db[a + 1..=a + hold] {
            *item = g_a;
        }
        let ramp = gap - hold;
        for step in 0..ramp {
            let t = (step + 1) as f32 / (ramp + 1) as f32;
            held_db[a + hold + 1 + step] = g_a + (g_b - g_a) * t;
        }
    }

    // 对称 Hann 权重平滑，消除块边界转折
    let radius = params.smooth_radius_hops;
    let mut gains = Vec::with_capacity(hop_count);
    for center in 0..hop_count {
        let lo = center.saturating_sub(radius);
        let hi = (center + radius + 1).min(hop_count);
        let mut w_sum = 0.0f32;
        let mut v_sum = 0.0f32;
        for (j, &db) in held_db[lo..hi].iter().enumerate() {
            let dist = ((lo + j) as isize - center as isize).unsigned_abs();
            let norm = dist as f32 / (radius + 1) as f32;
            let weight = 0.5 * (1.0 + (std::f32::consts::PI * norm).cos());
            w_sum += weight;
            v_sum += db * weight;
        }
        let smooth_db = if w_sum > 0.0 { v_sum / w_sum } else { 0.0 };
        gains.push(10f32.powf(smooth_db / 20.0));
    }

    let mut writer = WavWriter::create(output, 1, SAMPLE_RATE)?;
    let mut block = Vec::with_capacity(HOP_SAMPLES * 20);
    for hop_idx in 0..hop_count {
        let g0 = gains[hop_idx];
        let g1 = gains.get(hop_idx + 1).copied().unwrap_or(g0);
        let base = hop_idx * HOP_SAMPLES;
        let valid = (frames - base).min(HOP_SAMPLES);
        for offset in 0..valid {
            let t = offset as f32 / HOP_SAMPLES as f32;
            let g = g0 + (g1 - g0) * t;
            block.push(input.mono(base + offset) * g);
        }
        if block.len() >= HOP_SAMPLES * 20 {
            writer.write(&block)?;
            block.clear();
            if cancel.load(Ordering::Relaxed) {
                bail!("已取消");
            }
            progress(0.35 + (hop_idx as f32 / hop_count as f32) * 0.65);
        }
    }
    if !block.is_empty() {
        writer.write(&block)?;
    }
    writer.finish()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wav::write_wav;
    use std::f32::consts::TAU;

    fn seg_rms_db(asset: &AudioAsset, t0: f32, t1: f32) -> f32 {
        let sr = SAMPLE_RATE as f32;
        let i0 = (t0 * sr) as usize;
        let i1 = ((t1 * sr) as usize).min(asset.frames());
        let len = (i1 - i0).max(1) as f32;
        let p = (i0..i1)
            .map(|i| {
                let x = asset.mono(i);
                x * x
            })
            .sum::<f32>()
            / len;
        10.0 * p.max(1e-12).log10()
    }

    #[test]
    fn no_tail_fade_out_before_silence() {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("tail_in.wav");
        let output = dir.path().join("tail_out.wav");
        let sr = SAMPLE_RATE as usize;
        // 2.0s 正常人声 (-26 dBFS, amp=0.071) + 0.3s 柔和尾音 (-38 dBFS, amp=0.0178) + 2.0s 极安静停顿 (-110 dBFS)
        let total = sr * 4 + sr * 3 / 10;
        let mut samples = vec![3e-6f32; total];
        for (i, s) in samples[..sr * 2].iter_mut().enumerate() {
            *s = 0.071 * (TAU * 220.0 * i as f32 / SAMPLE_RATE as f32).sin();
        }
        for (i, s) in samples[sr * 2..sr * 2 + sr * 3 / 10].iter_mut().enumerate() {
            let phase = (sr * 2 + i) as f32;
            *s = 0.0178 * (TAU * 220.0 * phase / SAMPLE_RATE as f32).sin();
        }
        write_wav(&input, &samples, 1, SAMPLE_RATE).unwrap();

        let asset = AudioAsset::open(&input).unwrap();
        ride_vocal_level(
            &asset,
            &output,
            LevelerParams::default(),
            &mut |_| {},
            &AtomicBool::new(false),
        )
        .unwrap();

        let leveled = AudioAsset::open(&output).unwrap();
        assert_eq!(leveled.frames(), asset.frames());

        let mid_diff = seg_rms_db(&leveled, 0.5, 1.3) - seg_rms_db(&asset, 0.5, 1.3);
        let end_diff = seg_rms_db(&leveled, 1.6, 2.0) - seg_rms_db(&asset, 1.6, 2.0);
        let tail_diff = seg_rms_db(&leveled, 2.0, 2.3) - seg_rms_db(&asset, 2.0, 2.3);

        // 绝不出现 dynaudnorm 式句末 10–25 dB 骤降，同时停顿后半保持极低底噪
        assert!(
            (end_diff - mid_diff).abs() < 0.8,
            "phrase end gain drifted: mid={mid_diff} end={end_diff}"
        );
        assert!(
            tail_diff >= mid_diff - 0.8,
            "vocal tail faded out unnaturally: mid={mid_diff} tail={tail_diff}"
        );
        let silence_db = seg_rms_db(&leveled, 2.8, 4.0);
        assert!(silence_db < -90.0, "silence pumped too high: {silence_db}");
    }

    #[test]
    fn evens_out_quiet_and_loud_sections_without_pumping_silence() {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("even_in.wav");
        let output = dir.path().join("even_out.wav");
        let sr = SAMPLE_RATE as usize;
        // 2s 响 (-18 dBFS, amp=0.178) + 1.5s 静音 + 2s 轻 (-30 dBFS, amp=0.0447)
        let total = sr * 5 + sr / 2;
        let mut samples = vec![5e-6f32; total];
        for (i, s) in samples[..sr * 2].iter_mut().enumerate() {
            *s = 0.178 * (TAU * 220.0 * i as f32 / SAMPLE_RATE as f32).sin();
        }
        for (i, s) in samples[sr * 3 + sr / 2..].iter_mut().enumerate() {
            *s = 0.0447 * (TAU * 220.0 * i as f32 / SAMPLE_RATE as f32).sin();
        }
        write_wav(&input, &samples, 1, SAMPLE_RATE).unwrap();

        let asset = AudioAsset::open(&input).unwrap();
        ride_vocal_level(
            &asset,
            &output,
            LevelerParams::default(),
            &mut |_| {},
            &AtomicBool::new(false),
        )
        .unwrap();

        let leveled = AudioAsset::open(&output).unwrap();
        assert_eq!(leveled.frames(), asset.frames());

        let orig_gap = seg_rms_db(&asset, 0.3, 1.7) - seg_rms_db(&asset, 3.8, 5.2);
        let new_gap = seg_rms_db(&leveled, 0.3, 1.7) - seg_rms_db(&leveled, 3.8, 5.2);
        assert!(orig_gap > 11.0);
        assert!(
            orig_gap - new_gap >= 5.0,
            "gap should narrow by >= 5 dB: orig={orig_gap}, new={new_gap}"
        );
        let silence_db = seg_rms_db(&leveled, 2.3, 3.2);
        assert!(silence_db < -80.0, "silence pumped too high: {silence_db}");
    }
}
