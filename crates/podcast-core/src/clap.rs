//! [INPUT]: 只依赖 std；输入两段同一场对话的单声道 PCM（同一采样率）
//! [OUTPUT]: 导出 ClapAlignment 与 align_by_clap（双系统录音互相关对齐）
//! [POS]: podcast-core 的纯函数对齐器。src-tauri/clap_align.rs 读素材前几分钟后调用它，
//!        把手机录音等第二系统的音轨挪到与主录音对齐的 offset
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

// ============================================================
//  三级由粗到细的互相关
//  1. 10 ms 起音包络：在 ±max_lag 内全量搜索，找到大致位置
//  2. 1 ms 起音包络：在粗结果 ±20 ms 内细化
//  3. 样本级整流包络：在最强瞬态附近 ±1.5 ms 内细化，再做抛物线插值
//  整流包络没有正负振荡，所以第 3 级不会锁错到相邻周期
// ============================================================

/// 对齐结果。`lag` 的含义：other 的第 t 秒对应 reference 的第 t + lag 秒。
/// 因此把 other 放到 `reference.offset + lag` 处即可对齐。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ClapAlignment {
    pub lag: f64,
    /// 最佳位置的归一化相关系数（0..1）。低于 0.3 时不应自动应用。
    pub confidence: f32,
}

/// 置信度门槛：低于它说明两段音频大概率不是同一场录音
pub const MIN_CONFIDENCE: f32 = 0.3;

const REFINE_MS: i64 = 20;
const FINE_SEARCH_MS: f64 = 1.5;
const FINE_WINDOW_SECS: f64 = 1.0;
const FINE_SMOOTH: usize = 8;

/// 求 other 相对 reference 的偏移。两段都应从各自文件开头截取（建议各取前 3 分钟）。
/// 返回 None：输入太短、全静音或采样率为 0。
pub fn align_by_clap(
    reference: &[f32],
    other: &[f32],
    rate: u32,
    max_lag: f64,
) -> Option<ClapAlignment> {
    if rate < 1000 || reference.len() < rate as usize / 10 || other.len() < rate as usize / 10 {
        return None;
    }
    let rate_f = f64::from(rate);
    let ref_hp = high_pass(reference);
    let oth_hp = high_pass(other);

    // ---- 1. 10 ms 粗搜索 ----
    let hop10 = (rate / 100) as usize;
    let a10 = onset_envelope(&ref_hp, hop10);
    let b10 = onset_envelope(&oth_hp, hop10);
    let max_bins = ((max_lag * 100.0).ceil() as i64).max(1);
    let (coarse, _) = best_lag(&a10, &b10, -max_bins, max_bins)?;

    // ---- 2. 1 ms 细化 ----
    let hop1 = (rate / 1000) as usize;
    let a1 = onset_envelope(&ref_hp, hop1);
    let b1 = onset_envelope(&oth_hp, hop1);
    let center = coarse * 10;
    let (mid, confidence) = best_lag(&a1, &b1, center - REFINE_MS, center + REFINE_MS)?;

    // ---- 3. 样本级细化 ----
    let lag_samples = mid * hop1 as i64;
    let fine = refine_samples(&ref_hp, &oth_hp, lag_samples, rate_f).unwrap_or(lag_samples as f64);
    Some(ClapAlignment {
        lag: fine / rate_f,
        confidence,
    })
}

/// 一阶差分高通：去掉直流与低频轰鸣，让拍手、爆破音等瞬态更突出
fn high_pass(samples: &[f32]) -> Vec<f32> {
    let mut out = Vec::with_capacity(samples.len());
    let mut prev = 0.0f32;
    for &sample in samples {
        out.push(sample - prev);
        prev = sample;
    }
    out
}

/// 起音包络：每 hop 个样本求一次能量，取对数后的正向增量，再去均值。
/// 对数让两只增益不同的麦克风可比，正向增量只保留「声音突然变大」的时刻
fn onset_envelope(samples: &[f32], hop: usize) -> Vec<f32> {
    let hop = hop.max(1);
    let energy: Vec<f32> = samples
        .chunks(hop)
        .map(|chunk| {
            let power = chunk.iter().map(|s| s * s).sum::<f32>() / chunk.len() as f32;
            (power + 1e-10).log10()
        })
        .collect();
    let mut onset = Vec::with_capacity(energy.len());
    let mut prev = energy.first().copied().unwrap_or(0.0);
    for &value in &energy {
        onset.push((value - prev).max(0.0));
        prev = value;
    }
    let mean = onset.iter().sum::<f32>() / onset.len().max(1) as f32;
    for value in &mut onset {
        *value -= mean;
    }
    onset
}

/// 在 [lo, hi] 区间内找互相关最大的 lag（a[i + lag] 对 b[i]）。
/// 返回 lag 与该处的归一化相关系数
fn best_lag(a: &[f32], b: &[f32], lo: i64, hi: i64) -> Option<(i64, f32)> {
    let mut best: Option<(i64, f64)> = None;
    for lag in lo..=hi {
        let score = dot_at(a, b, lag).0;
        if best.is_none_or(|(_, top)| score > top) {
            best = Some((lag, score));
        }
    }
    let (lag, _) = best?;
    let (dot, ea, eb) = dot_at(a, b, lag);
    if ea <= 0.0 || eb <= 0.0 {
        return None;
    }
    let confidence = (dot / (ea * eb).sqrt()).clamp(0.0, 1.0) as f32;
    Some((lag, confidence))
}

/// 返回 (Σ a[i+lag]·b[i], 重叠区 a 能量, 重叠区 b 能量)
fn dot_at(a: &[f32], b: &[f32], lag: i64) -> (f64, f64, f64) {
    let start = (-lag).max(0) as usize;
    let end = (a.len() as i64 - lag).min(b.len() as i64);
    if end <= start as i64 {
        return (0.0, 0.0, 0.0);
    }
    let mut dot = 0.0f64;
    let mut ea = 0.0f64;
    let mut eb = 0.0f64;
    for (index, &bv) in b.iter().enumerate().take(end as usize).skip(start) {
        let av = a[(index as i64 + lag) as usize];
        dot += f64::from(av) * f64::from(bv);
        ea += f64::from(av) * f64::from(av);
        eb += f64::from(bv) * f64::from(bv);
    }
    (dot, ea, eb)
}

/// 在 other 最强瞬态附近取 1 秒，用轻度平滑的整流信号做样本级互相关
fn refine_samples(reference: &[f32], other: &[f32], lag: i64, rate: f64) -> Option<f64> {
    let window = (FINE_WINDOW_SECS * rate) as usize;
    let search = (FINE_SEARCH_MS / 1000.0 * rate).ceil() as i64;
    // 只在两段都存在的区域里找最强瞬态
    let lo = (-lag).max(0) as usize;
    let hi = ((reference.len() as i64 - lag).min(other.len() as i64)).max(0) as usize;
    if hi <= lo + window / 4 {
        return None;
    }
    let peak = (lo..hi).max_by(|&x, &y| other[x].abs().total_cmp(&other[y].abs()))?;
    let begin = peak.saturating_sub(window / 2).max(lo);
    let end = (begin + window).min(hi);
    let rect_b = smooth_abs(&other[begin..end]);
    let ref_begin = begin as i64 + lag - search;
    let ref_end = end as i64 + lag + search;
    if ref_begin < 0 || ref_end > reference.len() as i64 {
        return None;
    }
    let rect_a = smooth_abs(&reference[ref_begin as usize..ref_end as usize]);
    // rect_a[k + search + d] 对齐 rect_b[k]，d 为相对 lag 的修正量
    let scores: Vec<f64> = (-search..=search)
        .map(|d| dot_at(&rect_a, &rect_b, d + search).0)
        .collect();
    let (best, _) = scores
        .iter()
        .enumerate()
        .max_by(|x, y| x.1.total_cmp(y.1))?;
    let mut offset = best as f64;
    if best > 0 && best + 1 < scores.len() {
        let (l, c, r) = (scores[best - 1], scores[best], scores[best + 1]);
        let denom = l - 2.0 * c + r;
        if denom.abs() > f64::EPSILON {
            offset += (0.5 * (l - r) / denom).clamp(-0.5, 0.5);
        }
    }
    Some(lag as f64 + offset - search as f64)
}

fn smooth_abs(samples: &[f32]) -> Vec<f32> {
    let mut out = Vec::with_capacity(samples.len());
    let mut acc = 0.0f32;
    for (index, sample) in samples.iter().enumerate() {
        acc += sample.abs();
        if index >= FINE_SMOOTH {
            acc -= samples[index - FINE_SMOOTH].abs();
        }
        out.push(acc / FINE_SMOOTH as f32);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 48_000;

    /// 可复现的伪随机数（xorshift），不引外部依赖
    struct Noise(u32);
    impl Noise {
        fn next(&mut self) -> f32 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 17;
            self.0 ^= self.0 << 5;
            (self.0 as f32 / u32::MAX as f32) * 2.0 - 1.0
        }
    }

    /// 合成一段「房间」：低底噪 + 若干拍手（指数衰减的噪声爆发）+ 类语音的调幅音
    fn scene(seconds: f64, seed: u32) -> Vec<f32> {
        let n = (seconds * f64::from(RATE)) as usize;
        let mut noise = Noise(seed);
        let mut out: Vec<f32> = (0..n).map(|_| noise.next() * 0.002).collect();
        for &at in &[1.0, 1.6, 2.2, 7.3, 11.9] {
            let start = (at * f64::from(RATE)) as usize;
            for k in 0..(RATE as usize / 20) {
                if start + k < n {
                    out[start + k] += noise.next() * 0.8 * (-(k as f32) / 600.0).exp();
                }
            }
        }
        for (index, value) in out.iter_mut().enumerate() {
            let t = index as f32 / RATE as f32;
            let syllable = ((t * 4.0 * std::f32::consts::TAU).sin().max(0.0)).powi(2);
            let speaking = if (3.0..6.5).contains(&t) || (8.0..11.0).contains(&t) { 1.0 } else { 0.0 };
            *value += speaking * syllable * 0.2 * (t * 180.0 * std::f32::consts::TAU).sin();
        }
        out
    }

    /// 模拟第二台设备：晚开机 delay 秒、增益不同、低通、另有底噪
    fn second_system(scene: &[f32], delay_samples: usize, seed: u32) -> Vec<f32> {
        let mut noise = Noise(seed);
        let mut lp = 0.0f32;
        scene[delay_samples..]
            .iter()
            .map(|&s| {
                lp += 0.35 * (s - lp);
                lp * 0.5 + noise.next() * 0.004
            })
            .collect()
    }

    #[test]
    fn 晚开机的手机录音对齐误差小于一毫秒() {
        let room = scene(16.0, 7);
        let delay = 37_123; // 0.7734 秒
        let phone = second_system(&room, delay, 99);
        let found = align_by_clap(&room, &phone, RATE, 5.0).expect("应找到对齐");
        let truth = delay as f64 / f64::from(RATE);
        assert!((found.lag - truth).abs() < 0.001, "lag {} vs {truth}", found.lag);
        assert!(found.confidence >= MIN_CONFIDENCE, "confidence {}", found.confidence);
    }

    #[test]
    fn 先开机的一方作为参考时得到负偏移() {
        let room = scene(16.0, 3);
        let delay = 52_801;
        let late = second_system(&room, delay, 5);
        // 以晚开机的为参考，早开机的应放到负 lag 处
        let found = align_by_clap(&late, &room, RATE, 5.0).expect("应找到对齐");
        let truth = -(delay as f64) / f64::from(RATE);
        assert!((found.lag - truth).abs() < 0.001, "lag {} vs {truth}", found.lag);
    }

    #[test]
    fn 无关的两段音频置信度低() {
        let a = scene(10.0, 11);
        let mut noise = Noise(12345);
        let b: Vec<f32> = (0..a.len()).map(|_| noise.next() * 0.1).collect();
        let found = align_by_clap(&a, &b, RATE, 3.0);
        assert!(found.is_none_or(|f| f.confidence < MIN_CONFIDENCE));
    }

    #[test]
    fn 太短的输入返回空() {
        assert!(align_by_clap(&[0.0; 100], &[0.0; 100], RATE, 1.0).is_none());
    }
}
