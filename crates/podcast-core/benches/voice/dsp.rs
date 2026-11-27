//! [INPUT]: 依赖标准库数值运算，无外部 crate 依赖
//! [OUTPUT]: 导出 Rng（固定种子随机源）、Biquad（RBJ 双二阶滤波器）、fft/convolve、BS.1770 响度（integrated_lufs/block_loudness/gain_to_lufs）与帧电平工具
//! [POS]: 听感基准的数值地基。corpus 用它造劣化，metrics 用它算指标，voice_bench 用它做同响度归一
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

use std::f64::consts::TAU;

pub const RATE: usize = 48_000;
/// 20 ms 分析帧，底噪与信噪比都按这个粒度统计。
pub const FRAME: usize = 960;
/// 帧电平的下限。数字静音记为这个值，避免 -inf 进表。
pub const FLOOR_DB: f64 = -100.0;

// ------------------------------------------------------------------
// 固定种子随机源（SplitMix64）：同一种子在任何机器上产出同一序列
// ------------------------------------------------------------------

pub struct Rng(u64);

impl Rng {
    pub fn new(seed: u64) -> Self {
        Self(seed)
    }

    pub fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    /// [0, 1) 均匀分布。
    pub fn uniform(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / (1u64 << 53) as f64
    }

    /// 标准正态分布（Box-Muller）。
    pub fn gauss(&mut self) -> f64 {
        let u1 = self.uniform().max(1e-12);
        let u2 = self.uniform();
        (-2.0 * u1.ln()).sqrt() * (TAU * u2).cos()
    }
}

// ------------------------------------------------------------------
// RBJ Audio EQ Cookbook 双二阶滤波器（转置直接 II 型，f64 状态）
// ------------------------------------------------------------------

#[derive(Clone, Copy)]
pub struct Biquad {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
    z1: f64,
    z2: f64,
}

impl Biquad {
    fn normalized(b: [f64; 3], a: [f64; 3]) -> Self {
        Self {
            b0: b[0] / a[0],
            b1: b[1] / a[0],
            b2: b[2] / a[0],
            a1: a[1] / a[0],
            a2: a[2] / a[0],
            z1: 0.0,
            z2: 0.0,
        }
    }

    fn omega(freq: f64) -> (f64, f64) {
        let w = TAU * freq / RATE as f64;
        (w.cos(), w.sin())
    }

    pub fn lowpass(freq: f64, q: f64) -> Self {
        let (cos, sin) = Self::omega(freq);
        let alpha = sin / (2.0 * q);
        Self::normalized(
            [(1.0 - cos) / 2.0, 1.0 - cos, (1.0 - cos) / 2.0],
            [1.0 + alpha, -2.0 * cos, 1.0 - alpha],
        )
    }

    pub fn highpass(freq: f64, q: f64) -> Self {
        let (cos, sin) = Self::omega(freq);
        let alpha = sin / (2.0 * q);
        Self::normalized(
            [(1.0 + cos) / 2.0, -(1.0 + cos), (1.0 + cos) / 2.0],
            [1.0 + alpha, -2.0 * cos, 1.0 - alpha],
        )
    }

    /// 0 dB 峰值增益的带通。
    pub fn bandpass(freq: f64, q: f64) -> Self {
        let (cos, sin) = Self::omega(freq);
        let alpha = sin / (2.0 * q);
        Self::normalized([alpha, 0.0, -alpha], [1.0 + alpha, -2.0 * cos, 1.0 - alpha])
    }

    pub fn peaking(freq: f64, q: f64, gain_db: f64) -> Self {
        let (cos, sin) = Self::omega(freq);
        let alpha = sin / (2.0 * q);
        let a = 10f64.powf(gain_db / 40.0);
        Self::normalized(
            [1.0 + alpha * a, -2.0 * cos, 1.0 - alpha * a],
            [1.0 + alpha / a, -2.0 * cos, 1.0 - alpha / a],
        )
    }

    /// 斜率 S = 1 的高架。
    pub fn high_shelf(freq: f64, gain_db: f64) -> Self {
        let (cos, sin) = Self::omega(freq);
        let a = 10f64.powf(gain_db / 40.0);
        let alpha = sin / 2.0 * 2f64.sqrt();
        let root = 2.0 * a.sqrt() * alpha;
        Self::normalized(
            [
                a * ((a + 1.0) + (a - 1.0) * cos + root),
                -2.0 * a * ((a - 1.0) + (a + 1.0) * cos),
                a * ((a + 1.0) + (a - 1.0) * cos - root),
            ],
            [
                (a + 1.0) - (a - 1.0) * cos + root,
                2.0 * ((a - 1.0) - (a + 1.0) * cos),
                (a + 1.0) - (a - 1.0) * cos - root,
            ],
        )
    }

    pub fn tick(&mut self, x: f64) -> f64 {
        let y = self.b0 * x + self.z1;
        self.z1 = self.b1 * x - self.a1 * y + self.z2;
        self.z2 = self.b2 * x - self.a2 * y;
        y
    }
}

/// 依次通过一串滤波器（就地）。
pub fn filter(signal: &mut [f32], chain: &[Biquad]) {
    for stage in chain {
        let mut stage = *stage;
        for value in signal.iter_mut() {
            *value = stage.tick(f64::from(*value)) as f32;
        }
    }
}

// ------------------------------------------------------------------
// 基 2 复数 FFT 与重叠相加卷积
// ------------------------------------------------------------------

/// 就地 FFT。长度必须是 2 的幂；`inverse` 时结果已除以 n。
pub fn fft(re: &mut [f64], im: &mut [f64], inverse: bool) {
    let n = re.len();
    assert!(n.is_power_of_two() && im.len() == n, "FFT 长度必须是 2 的幂");
    let mut j = 0;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j |= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let sign = if inverse { 1.0 } else { -1.0 };
    let twiddles: Vec<(f64, f64)> = (0..n / 2)
        .map(|k| (sign * TAU * k as f64 / n as f64).sin_cos())
        .collect();
    let mut len = 2;
    while len <= n {
        let half = len / 2;
        let stride = n / len;
        for start in (0..n).step_by(len) {
            for k in 0..half {
                let (wi, wr) = twiddles[k * stride];
                let a = start + k;
                let b = a + half;
                let tr = re[b] * wr - im[b] * wi;
                let ti = re[b] * wi + im[b] * wr;
                re[b] = re[a] - tr;
                im[b] = im[a] - ti;
                re[a] += tr;
                im[a] += ti;
            }
        }
        len <<= 1;
    }
    if inverse {
        let scale = 1.0 / n as f64;
        re.iter_mut().chain(im.iter_mut()).for_each(|v| *v *= scale);
    }
}

/// 线性卷积，输出长度与 `signal` 相同（尾巴截掉）。
pub fn convolve(signal: &[f32], ir: &[f32]) -> Vec<f32> {
    let size = (ir.len() * 2).next_power_of_two();
    let block = size - ir.len() + 1;
    let mut ir_re = vec![0.0; size];
    let mut ir_im = vec![0.0; size];
    for (dst, src) in ir_re.iter_mut().zip(ir) {
        *dst = f64::from(*src);
    }
    fft(&mut ir_re, &mut ir_im, false);
    let mut out = vec![0.0f64; signal.len() + size];
    for start in (0..signal.len()).step_by(block) {
        let end = (start + block).min(signal.len());
        let mut re = vec![0.0; size];
        let mut im = vec![0.0; size];
        for (dst, src) in re.iter_mut().zip(&signal[start..end]) {
            *dst = f64::from(*src);
        }
        fft(&mut re, &mut im, false);
        for ((r, i), (hr, hi)) in re.iter_mut().zip(im.iter_mut()).zip(ir_re.iter().zip(&ir_im)) {
            let (a, b) = (*r, *i);
            *r = a * hr - b * hi;
            *i = a * hi + b * hr;
        }
        fft(&mut re, &mut im, true);
        for (dst, src) in out[start..start + size].iter_mut().zip(&re) {
            *dst += src;
        }
    }
    out.truncate(signal.len());
    out.into_iter().map(|v| v as f32).collect()
}

// ------------------------------------------------------------------
// 电平与响度（ITU-R BS.1770-4，48 kHz 单声道）
// ------------------------------------------------------------------

pub fn db(power_ratio: f64) -> f64 {
    if power_ratio > 0.0 {
        (10.0 * power_ratio.log10()).max(FLOOR_DB)
    } else {
        FLOOR_DB
    }
}

pub fn mean_square(signal: &[f32]) -> f64 {
    if signal.is_empty() {
        return 0.0;
    }
    signal.iter().map(|v| f64::from(*v).powi(2)).sum::<f64>() / signal.len() as f64
}

pub fn peak(signal: &[f32]) -> f32 {
    signal.iter().fold(0.0f32, |acc, v| acc.max(v.abs()))
}

/// 每 20 ms 帧的 RMS 电平（dBFS）。
pub fn frame_db(signal: &[f32]) -> Vec<f64> {
    signal.chunks(FRAME).map(|chunk| db(mean_square(chunk))).collect()
}

/// 线性插值百分位，`p` 取 0–100。
pub fn percentile(values: &[f64], p: f64) -> f64 {
    if values.is_empty() {
        return f64::NAN;
    }
    let mut sorted = values.to_vec();
    sorted.sort_by(f64::total_cmp);
    let rank = p.clamp(0.0, 100.0) / 100.0 * (sorted.len() - 1) as f64;
    let low = rank.floor() as usize;
    let high = rank.ceil() as usize;
    sorted[low] + (sorted[high] - sorted[low]) * (rank - low as f64)
}

/// 400 ms 块、100 ms 步进的 K 加权短时响度（LUFS）。
pub fn block_loudness(signal: &[f32]) -> Vec<f64> {
    let mut shelf = Biquad::normalized(
        [1.535_124_859_586_97, -2.691_696_189_406_38, 1.198_392_810_852_85],
        [1.0, -1.690_659_293_182_41, 0.732_480_774_215_85],
    );
    let mut rlb = Biquad::normalized(
        [1.0, -2.0, 1.0],
        [1.0, -1.990_047_454_833_98, 0.990_072_250_366_21],
    );
    let mut prefix = Vec::with_capacity(signal.len() + 1);
    prefix.push(0.0f64);
    let mut acc = 0.0;
    for value in signal {
        let y = rlb.tick(shelf.tick(f64::from(*value)));
        acc += y * y;
        prefix.push(acc);
    }
    let block = RATE * 4 / 10;
    let hop = RATE / 10;
    if signal.len() < block {
        return Vec::new();
    }
    (0..=(signal.len() - block) / hop)
        .map(|index| {
            let start = index * hop;
            let power = (prefix[start + block] - prefix[start]) / block as f64;
            if power > 0.0 {
                -0.691 + 10.0 * power.log10()
            } else {
                f64::NEG_INFINITY
            }
        })
        .collect()
}

/// 门限积分响度：绝对门限 −70 LUFS，相对门限 −10 LU。静音返回 None。
pub fn integrated_lufs(signal: &[f32]) -> Option<f64> {
    let blocks = block_loudness(signal);
    let energy = |values: &[f64]| -> Option<f64> {
        if values.is_empty() {
            return None;
        }
        let mean = values.iter().map(|l| 10f64.powf((l + 0.691) / 10.0)).sum::<f64>()
            / values.len() as f64;
        Some(-0.691 + 10.0 * mean.log10())
    };
    let absolute: Vec<f64> = blocks.into_iter().filter(|l| *l > -70.0).collect();
    let relative_gate = energy(&absolute)? - 10.0;
    let gated: Vec<f64> = absolute.into_iter().filter(|l| *l > relative_gate).collect();
    energy(&gated)
}

/// 纯增益把信号拉到目标响度（不限幅，浮点存储不会削波）。
pub fn gain_to_lufs(signal: &mut [f32], target: f64) {
    if let Some(level) = integrated_lufs(signal) {
        let gain = 10f64.powf((target - level) / 20.0) as f32;
        signal.iter_mut().for_each(|v| *v *= gain);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fft_round_trip() {
        let mut re: Vec<f64> = (0..64).map(|i| (i as f64 * 0.3).sin()).collect();
        let original = re.clone();
        let mut im = vec![0.0; 64];
        fft(&mut re, &mut im, false);
        fft(&mut re, &mut im, true);
        for (a, b) in re.iter().zip(&original) {
            assert!((a - b).abs() < 1e-9);
        }
    }

    #[test]
    fn lufs_of_full_scale_1k_sine() {
        // BS.1770：0 dBFS 1 kHz 正弦单声道 ≈ −3.01 LUFS
        let sine: Vec<f32> = (0..RATE * 3)
            .map(|i| (TAU * 1000.0 * i as f64 / RATE as f64).sin() as f32)
            .collect();
        let level = integrated_lufs(&sine).unwrap();
        assert!((level + 3.01).abs() < 0.1, "{level}");
    }

    #[test]
    fn convolve_with_impulse_is_identity() {
        let signal: Vec<f32> = (0..5000).map(|i| ((i * 7) % 13) as f32).collect();
        let out = convolve(&signal, &[1.0, 0.0, 0.0]);
        for (a, b) in out.iter().zip(&signal) {
            assert!((a - b).abs() < 1e-3);
        }
    }
}
