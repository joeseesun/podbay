/**
 * [INPUT]: 依赖 apple_iso（macOS 系统人声隔离）、dfn（DeepFilterNet3）、gate（尾音保护非语音间隙门限）、leveler（语音感知+停顿锁定电平骑手）、cap_rnnoise（回落降噪）、ffmpeg 滤镜管线、wav::{AudioAsset, SAMPLE_RATE, WavWriter}
 * [OUTPUT]: 导出 VoiceTimbre、DenoiseMode、EnhanceOptions、EnhanceReport、build_filter_chain、measure_k_weighted_lufs、loudness_spread_db、denoise（RNNoise）与 enhance
 * [POS]: podcast-core 的人声美化烘焙链：降噪/人声隔离（自然人声 Isolate / 强力去背景 Deep）→ 语音感知防淡出电平骑手 → 整形 → 响度对齐 → 真峰值限幅。
 *        默认自然人声模式直接用相位一致的 Apple AUSoundIsolation（非 macOS 回落纯 DFN3），不叠加硬切门限，保留字头字尾与自然空气感；
 *        EnhanceReport 带回前后底噪与响度，宿主据此做同响度对比（原声轨按 original_trim_db 补偿）
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::collections::VecDeque;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use anyhow::bail;
use cap_rnnoise::{DELAY_SAMPLES, DenoiseState, FRAME_SIZE};
use serde::{Deserialize, Serialize};

use crate::{apple_iso, dfn, ffmpeg, gate, leveler};
use crate::wav::{AudioAsset, SAMPLE_RATE, WavWriter};

/// 降噪与背景音隔离模式
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DenoiseMode {
    /// 自然人声（默认）：macOS 使用相位一致的系统人声隔离（零门限切尾音，保留自然质感）；非 macOS 回落纯 DFN3
    #[default]
    Isolate,
    /// 强力去背景：系统隔离 + 轻柔 DeepFilterNet3 + 尾音保护瞬态门限，专治切菜声、重度音乐与嘈杂现场
    Deep,
    /// 历史兼容档：旧工程反序列化保留（等价温和 DFN3，界面已收敛为前两档）
    Natural,
}

/// 人声质感预设（灵感源自开源播客插件 PodcastPlugins：用听感词代替 EQ 频点参数）。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum VoiceTimbre {
    /// 原汁原味：不做音色 EQ 染色，保留麦克风原本声色。默认值：不看音色直接加均衡会伤害好麦（VOICE.md §2.2）。
    #[default]
    Natural,
    /// 温暖磁性：温和增强胸腔厚度、削去房间闷声，适合对谈与叙事播客。
    Warm,
    /// 清澈通透：削减中低频浑浊、略微提亮咬字清晰度，适合知识口播。
    Clear,
}

/// 美化处方。随人声轨保存在节目文件里（Track::enhance）。
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EnhanceOptions {
    pub denoise: bool,
    pub denoise_mode: DenoiseMode,
    pub strength: f32,
    pub highpass: bool,
    pub deess: bool,
    pub compress: bool,
    pub leveler: bool,
    pub normalize: bool,
    pub target_lufs: f32,
    pub timbre: VoiceTimbre,
}

impl Default for EnhanceOptions {
    fn default() -> Self {
        Self {
            denoise: true,
            denoise_mode: DenoiseMode::Isolate,
            strength: 0.75,
            highpass: true,
            deess: false,
            compress: true,
            leveler: true,
            normalize: true,
            target_lufs: -16.0,
            timbre: VoiceTimbre::Natural,
        }
    }
}

/// 一次美化的实测结果。数值都来自测量，供面板说明「做了什么」与同响度对比
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EnhanceReport {
    /// 实际使用的降噪引擎："deepfilternet3" / "rnnoise" / "none"（底噪已达标，未降噪）
    pub engine: String,
    pub floor_before_db: Option<f32>,
    pub floor_after_db: Option<f32>,
    /// 原声与成品的积分响度（LUFS）
    pub lufs_original: Option<f32>,
    pub lufs_enhanced: Option<f32>,
    /// 原声要补多少分贝才与成品同响度
    pub original_trim_db: f32,
    /// 是否跑了电平骑手（音量起伏超过阈值才跑）
    pub leveled: bool,
    pub spread_before_db: Option<f32>,
    /// 降噪中间产物是否已保留（用于「听被拿掉的声音」）
    pub repaired: bool,
    /// 这次实际使用的处方。与 Track::enhance 不同时，说明用户改了设置、成品待重算
    pub options: EnhanceOptions,
}

/// 轻柔透明的播客胶水压缩（跟在纯 Rust 停顿保持电平骑手之后，轻推峰谷而不压扁音色）。
const COMPRESSOR: &str =
    "acompressor=threshold=0.22:ratio=1.6:attack=20:release=220:knee=4:makeup=1";

/// 目标真峰值上限：−1.0 dBTP（10^(-1/20)），4 倍过采样检测（VOICE.md §7.2）。
const TRUE_PEAK_LIMIT: f32 = 0.891_251;

/// 音量起伏超过它才跑电平骑手。干净稳定的录音不动（VOICE.md §2.2）
const LEVELER_SPREAD_DB: f32 = 8.0;

/// 按广播级处理顺序组装单遍 FFmpeg 滤镜链：防喷高通 → 质感 EQ → 去齿音 → 轻柔胶水压缩（电平骑手已改用纯 Rust 停顿锁定制动）。
pub fn build_filter_chain(options: &EnhanceOptions) -> String {
    let mut chain = Vec::new();
    if options.highpass {
        chain.push("highpass=f=80:poles=2".to_string());
    }
    match options.timbre {
        VoiceTimbre::Natural => {}
        VoiceTimbre::Warm => {
            // 温和增强低频胸腔（145 Hz），清理盒音（260 Hz），适度提亮清晰度（3.2 kHz）与空气感（10 kHz）
            chain.push("equalizer=f=145:t=q:w=1.1:g=1.4".to_string());
            chain.push("equalizer=f=260:t=q:w=1.4:g=-1.8".to_string());
            chain.push("equalizer=f=3200:t=q:w=1.3:g=1.2".to_string());
            chain.push("highshelf=f=10000:g=0.6".to_string());
        }
        VoiceTimbre::Clear => {
            chain.push("equalizer=f=250:t=q:w=1.4:g=-2.2".to_string());
            chain.push("equalizer=f=3500:t=q:w=1.2:g=2.0".to_string());
            chain.push("highshelf=f=9500:g=1.4".to_string());
        }
    }
    if options.deess {
        chain.push("deesser=i=0.35:m=0.45:f=0.55".to_string());
    }
    if options.compress {
        chain.push(COMPRESSOR.to_string());
    }
    if chain.is_empty() {
        "anull".to_string()
    } else {
        chain.join(",")
    }
}

/// RNNoise 降噪（回落引擎，也用于录音时的实时监听场景）。VAD 自适应干湿混合：停顿期压干净底噪，开口期适度保留泛音。
pub fn denoise(
    input: &AudioAsset,
    output: &Path,
    strength: f32,
    progress: &mut dyn FnMut(f32),
    cancel: &AtomicBool,
) -> anyhow::Result<()> {
    let wet = if strength.is_finite() {
        strength.clamp(0.0, 1.0)
    } else {
        0.85
    };
    let speech_wet = (wet * 0.90).clamp(0.0, 0.96);
    let silence_wet = if wet <= 0.001 {
        0.0
    } else {
        (wet + (1.0 - wet) * 0.85).clamp(wet, 1.0)
    };

    let frames = input.frames();
    let mut writer = WavWriter::create(output, 1, SAMPLE_RATE)?;
    let mut state = DenoiseState::new();
    let mut dry: VecDeque<f32> = std::iter::repeat_n(0.0, DELAY_SAMPLES).collect();
    let mut skip = DELAY_SAMPLES;
    let mut produced = 0usize;
    let total = frames.div_ceil(FRAME_SIZE) + DELAY_SAMPLES / FRAME_SIZE;
    let mut raw = [0.0f32; FRAME_SIZE];
    let mut clean = [0.0f32; FRAME_SIZE];
    let mut block = Vec::with_capacity(FRAME_SIZE * 100);
    let mut vad_env = 0.0f32;
    let mut prev_wet = silence_wet;

    for index in 0..total {
        let base = index * FRAME_SIZE;
        for (offset, value) in raw.iter_mut().enumerate() {
            let frame = base + offset;
            *value = if frame < frames {
                input.mono(frame).clamp(-1.0, 1.0) * 32_768.0
            } else {
                0.0
            };
        }
        let vad = state.process_frame(&mut clean, &raw).clamp(0.0, 1.0);
        // 快开慢放包络：开口即刻减少抑制，尾音约 80 ms 平滑收敛，避免吞音与抽吸
        let alpha = if vad > vad_env { 0.55 } else { 0.12 };
        vad_env += (vad - vad_env) * alpha;
        let frame_wet = silence_wet + (speech_wet - silence_wet) * vad_env;

        for (sample_i, (cleaned, original)) in clean.iter().zip(&raw).enumerate() {
            let delayed = dry.pop_front().unwrap_or(0.0);
            dry.push_back(original / 32_768.0);
            if skip > 0 {
                skip -= 1;
                continue;
            }
            if produced < frames {
                let t = (sample_i + 1) as f32 / FRAME_SIZE as f32;
                let w = prev_wet + (frame_wet - prev_wet) * t;
                block.push(cleaned / 32_768.0 * w + delayed * (1.0 - w));
                produced += 1;
            }
        }
        prev_wet = frame_wet;
        if block.len() >= FRAME_SIZE * 100 {
            writer.write(&block)?;
            block.clear();
            if cancel.load(Ordering::Relaxed) {
                bail!("已取消");
            }
            progress(index as f32 / total as f32);
        }
    }
    writer.write(&block)?;
    writer.finish()?;
    Ok(())
}

#[derive(Clone, Copy)]
struct Biquad {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
    z1: f64,
    z2: f64,
}

impl Biquad {
    fn new(b: [f64; 3], a: [f64; 3]) -> Self {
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

    #[inline]
    fn tick(&mut self, x: f64) -> f64 {
        let y = self.b0 * x + self.z1;
        self.z1 = self.b1 * x - self.a1 * y + self.z2;
        self.z2 = self.b2 * x - self.a2 * y;
        y
    }
}

/// 400 ms K 加权块响度（步长 100 ms），只保留高于 −70 LUFS 的块。BS.1770 积分响度与起伏都基于它
fn block_loudness(asset: &AudioAsset) -> Vec<f64> {
    const HOP: usize = (SAMPLE_RATE as usize) / 10; // 100 ms = 4800 采样
    const BLOCK_HOPS: usize = 4; // 400 ms = 4 × 100 ms
    let frames = asset.frames();
    if frames < HOP * BLOCK_HOPS {
        return Vec::new();
    }

    // ITU-R BS.1770-4 标准 48 kHz K-加权双级滤波器系数
    let mut shelf = Biquad::new(
        [1.535_124_859_586_97, -2.691_696_189_406_38, 1.198_392_810_852_85],
        [1.0, -1.690_659_293_182_41, 0.732_480_774_215_85],
    );
    let mut rlb = Biquad::new(
        [1.0, -2.0, 1.0],
        [1.0, -1.990_047_454_833_98, 0.990_072_250_366_21],
    );

    let hop_count = frames / HOP;
    let mut hop_powers = Vec::with_capacity(hop_count);
    for hop_idx in 0..hop_count {
        let start = hop_idx * HOP;
        let end = start + HOP;
        let mut sum_sq = 0.0f64;
        for i in start..end {
            let y = rlb.tick(shelf.tick(f64::from(asset.mono(i))));
            sum_sq += y * y;
        }
        hop_powers.push(sum_sq / HOP as f64);
    }

    hop_powers
        .windows(BLOCK_HOPS)
        .filter_map(|win| {
            let mean_power = win.iter().sum::<f64>() / BLOCK_HOPS as f64;
            let lufs = -0.691 + 10.0 * mean_power.max(1e-20).log10();
            (lufs > -70.0).then_some(lufs)
        })
        .collect()
}

fn power_mean_lufs(blocks: &[f64]) -> Option<f64> {
    if blocks.is_empty() {
        return None;
    }
    let mean = blocks
        .iter()
        .map(|l| 10f64.powf((l + 0.691) / 10.0))
        .sum::<f64>()
        / blocks.len() as f64;
    Some(-0.691 + 10.0 * mean.log10())
}

/// 相对门限（−10 LU）之后的语音块
fn gated_blocks(asset: &AudioAsset) -> Vec<f64> {
    let blocks = block_loudness(asset);
    let Some(rel_threshold) = power_mean_lufs(&blocks).map(|l| l - 10.0) else {
        return Vec::new();
    };
    blocks.into_iter().filter(|l| *l > rel_threshold).collect()
}

/// 纯 Rust 流式计算 48 kHz 单声道素材的 ITU-R BS.1770-4 积分响度（LUFS），静音返回 None。
/// 节省 2 遍额外 FFmpeg `loudnorm` 子进程，内存占用恒定极低。
pub fn measure_k_weighted_lufs(asset: &AudioAsset) -> Option<f32> {
    power_mean_lufs(&gated_blocks(asset)).map(|v| v as f32)
}

/// 音量起伏（dB）：门限后 400 ms 块响度的 90% − 10% 分位。与基准集的 spreadDb 同口径
pub fn loudness_spread_db(asset: &AudioAsset) -> Option<f32> {
    let mut blocks = gated_blocks(asset);
    if blocks.len() < 10 {
        return None;
    }
    blocks.sort_by(f64::total_cmp);
    let at = |q: f64| blocks[((blocks.len() - 1) as f64 * q).round() as usize];
    Some((at(0.9) - at(0.1)) as f32)
}

/* ============================== 真峰值检测 ============================== */

/// 4 倍过采样的半窗长：12 抽头加窗 sinc 插值出两采样之间的 3 个点
const TP_HALF: usize = 6;

/// 4 倍过采样的 3 个分数相位系数（t = 1/4, 2/4, 3/4），Hann 窗 sinc
fn true_peak_taps() -> [[f32; TP_HALF * 2]; 3] {
    let mut taps = [[0.0f32; TP_HALF * 2]; 3];
    for (phase, row) in taps.iter_mut().enumerate() {
        let t = (phase + 1) as f64 / 4.0;
        for (k, tap) in row.iter_mut().enumerate() {
            // 第 k 个抽头对应采样 m + k − (TP_HALF − 1)，插值点在 m + t
            let x = t - (k as f64 - (TP_HALF as f64 - 1.0));
            let sinc = if x.abs() < 1e-9 {
                1.0
            } else {
                (std::f64::consts::PI * x).sin() / (std::f64::consts::PI * x)
            };
            let window = 0.5 + 0.5 * (std::f64::consts::PI * x / TP_HALF as f64).cos();
            *tap = (sinc * window) as f32;
        }
    }
    taps
}

/// 应用线性增益，并用 5 ms 前瞻限幅器把真峰值压在 `TRUE_PEAK_LIMIT`（−1.0 dBTP）以内，同时精确对齐到 `target_frames` 长度。
/// 检测用 4 倍过采样，码间峰值（两个采样之间的真实波峰）也计入，不只看采样峰值
fn write_leveled_limited(
    shaped: &AudioAsset,
    output: &Path,
    target_frames: usize,
    gain_db: f32,
) -> anyhow::Result<()> {
    const LOOKAHEAD: usize = 240; // 5 ms @ 48 kHz
    const RELEASE_COEFF: f32 = 0.000_35; // ~60 ms 柔和释放

    let linear_gain = 10f32.powf(gain_db / 20.0);
    let taps = true_peak_taps();
    let mut writer = WavWriter::create(output, 1, SAMPLE_RATE)?;
    let shaped_frames = shaped.frames();
    let total_steps = target_frames + LOOKAHEAD;

    let mut delay: VecDeque<f32> = VecDeque::with_capacity(LOOKAHEAD + 1);
    // 最近 12 个采样，用于估计码间峰值
    let mut history = [0.0f32; TP_HALF * 2];
    // 单调非增队列存放 `(步索引, 所需最小衰减系数)`，O(1) 求前瞻窗口最紧衰减目标
    let mut min_att: VecDeque<(usize, f32)> = VecDeque::with_capacity(LOOKAHEAD + 1);
    let mut att_env = 1.0f32;
    let mut out_chunk = Vec::with_capacity(48_000);

    for step in 0..total_steps {
        let sample = if step < target_frames && step < shaped_frames {
            shaped.sample(step, 0) * linear_gain
        } else {
            0.0
        };
        history.copy_within(1.., 0);
        history[TP_HALF * 2 - 1] = sample;
        // 窗口中心两采样之间的 3 个插值点 + 采样本身，取最大值
        let mut peak = sample.abs();
        for row in &taps {
            let value: f32 = row.iter().zip(&history).map(|(c, x)| c * x).sum();
            peak = peak.max(value.abs());
        }
        let req_att = if peak > TRUE_PEAK_LIMIT {
            TRUE_PEAK_LIMIT / peak
        } else {
            1.0
        };
        while let Some(&(_, back_att)) = min_att.back() {
            if back_att >= req_att {
                min_att.pop_back();
            } else {
                break;
            }
        }
        min_att.push_back((step, req_att));
        delay.push_back(sample);

        if step >= LOOKAHEAD {
            let out_idx = step - LOOKAHEAD;
            // 插值点落后当前步 TP_HALF 个采样，所以窗口往回多留 TP_HALF
            while let Some(&(front_idx, _)) = min_att.front() {
                if front_idx + TP_HALF < out_idx {
                    min_att.pop_front();
                } else {
                    break;
                }
            }
            let target_att = min_att.front().map_or(1.0, |&(_, a)| a);
            if target_att < att_env {
                // 在前瞻窗内快速收紧，确保峰值到来时已平稳压住
                att_env += (target_att - att_env) * 0.28;
            } else {
                att_env += (target_att - att_env) * RELEASE_COEFF;
            }
            let delayed = delay.pop_front().unwrap_or(0.0);
            let leveled = (delayed * att_env).clamp(-TRUE_PEAK_LIMIT, TRUE_PEAK_LIMIT);
            out_chunk.push(leveled);
            if out_chunk.len() >= 48_000 {
                writer.write(&out_chunk)?;
                out_chunk.clear();
            }
        }
    }
    if !out_chunk.is_empty() {
        writer.write(&out_chunk)?;
    }
    writer.finish()?;
    Ok(())
}

/* ============================== 烘焙链 ============================== */

/// 降噪与背景音隔离阶段：按 `DenoiseMode` 选择系统隔离 / 双引擎深度净化 / 自然 DFN3，必要时串联前瞻 VAD 静音收口
fn denoise_stage(
    source: &AudioAsset,
    output: &Path,
    options: &EnhanceOptions,
    report: &mut EnhanceReport,
    progress: &mut dyn FnMut(f32, &str),
    cancel: &AtomicBool,
) -> anyhow::Result<bool> {
    report.engine = "none".into();
    if !options.denoise {
        return Ok(false);
    }
    let Some(floor) = report.floor_before_db else {
        return Ok(false);
    };
    let s = if options.strength.is_finite() {
        options.strength.clamp(0.0, 1.0)
    } else {
        0.75
    };
    if s <= 0.01 {
        return Ok(false);
    }

    let makeup = match (options.normalize, report.lufs_original) {
        (true, Some(lufs)) => (options.target_lufs - lufs).clamp(-12.0, 24.0),
        _ => 0.0,
    };

    match options.denoise_mode {
        DenoiseMode::Natural => {
            let Some(limit) = dfn::atten_limit_db(floor + makeup, s) else {
                return Ok(false);
            };
            progress(0.0, "自然降噪中");
            let dfn_result = dfn::denoise_with_options(
                source,
                output,
                limit,
                0.0,
                &mut |value| progress(value * 0.55, "自然降噪中"),
                cancel,
            );
            match dfn_result {
                Ok(()) => report.engine = "deepfilternet3".into(),
                Err(error) => {
                    if cancel.load(Ordering::Relaxed) {
                        return Err(error);
                    }
                    denoise(
                        source,
                        output,
                        0.7 + 0.3 * s,
                        &mut |value| progress(value * 0.55, "降噪中"),
                        cancel,
                    )?;
                    report.engine = "rnnoise".into();
                }
            }
            Ok(true)
        }
        DenoiseMode::Isolate => {
            if apple_iso::is_available() {
                progress(0.0, "隔离人声与环境背景");
                // 默认 0.75 → 95.5% 相位一致混合，既保留微弱自然空气感与完整尾音，又可干净压除切菜等背景声；100% 时全湿隔离
                let wet = if s >= 0.98 {
                    100.0
                } else {
                    (82.0 + 18.0 * s).clamp(82.0, 100.0)
                };
                if apple_iso::denoise(
                    source,
                    output,
                    wet,
                    true,
                    &mut |v| progress(v * 0.55, "隔离人声与环境背景"),
                    cancel,
                )
                .is_ok()
                {
                    report.engine = "apple_voice_isolation".into();
                    return Ok(true);
                }
                if cancel.load(Ordering::Relaxed) {
                    bail!("已取消");
                }
            }

            // 非 macOS 回退纯 DeepFilterNet3（关闭 post_filter 金属感与强门限，保住自然尾音）
            progress(0.0, "自然人声降噪中");
            let limit = (30.0 + 70.0 * s).clamp(30.0, 100.0);
            if dfn::denoise_with_options(
                source,
                output,
                limit,
                0.0,
                &mut |v| progress(v * 0.55, "自然人声降噪中"),
                cancel,
            )
            .is_ok()
            {
                report.engine = "deepfilternet3".into();
                return Ok(true);
            }
            if cancel.load(Ordering::Relaxed) {
                bail!("已取消");
            }
            denoise(
                source,
                output,
                0.75 + 0.25 * s,
                &mut |v| progress(v * 0.55, "降噪中"),
                cancel,
            )?;
            report.engine = "rnnoise".into();
            Ok(true)
        }
        DenoiseMode::Deep => {
            let stage1 = output.with_extension("deep1.tmp.wav");
            let stage2 = output.with_extension("deep2.tmp.wav");
            let res = (|| -> anyhow::Result<()> {
                let mut used_apple = false;
                if apple_iso::is_available() {
                    progress(0.0, "深度人声隔离 (1/3)");
                    if apple_iso::denoise(
                        source,
                        &stage1,
                        100.0,
                        true,
                        &mut |v| progress(v * 0.25, "深度人声隔离 (1/3)"),
                        cancel,
                    )
                    .is_ok()
                    {
                        used_apple = true;
                    } else if cancel.load(Ordering::Relaxed) {
                        bail!("已取消");
                    }
                }

                let stage2_in = if used_apple {
                    Some(AudioAsset::open(&stage1)?)
                } else {
                    None
                };
                let dfn_source = stage2_in.as_ref().unwrap_or(source);
                let dfn_base = if used_apple { 0.25 } else { 0.0 };
                let dfn_span = if used_apple { 0.20 } else { 0.45 };
                progress(dfn_base, "清除残余背景音 (2/3)");
                let limit = (35.0 + 65.0 * s).clamp(35.0, 100.0);
                let beta = (0.015 * s).clamp(0.0, 0.015);
                let dfn_ok = dfn::denoise_with_options(
                    dfn_source,
                    &stage2,
                    limit,
                    beta,
                    &mut |v| progress(dfn_base + v * dfn_span, "清除残余背景音 (2/3)"),
                    cancel,
                )
                .is_ok();

                if dfn_ok {
                    report.engine = if used_apple {
                        "apple_voice_isolation+dfn3".into()
                    } else {
                        "deepfilternet3".into()
                    };
                } else {
                    if cancel.load(Ordering::Relaxed) {
                        bail!("已取消");
                    }
                    denoise(
                        dfn_source,
                        &stage2,
                        1.0,
                        &mut |v| progress(dfn_base + v * dfn_span, "深度降噪中"),
                        cancel,
                    )?;
                    report.engine = if used_apple {
                        "apple_voice_isolation+rnnoise".into()
                    } else {
                        "rnnoise".into()
                    };
                }
                progress(0.45, "清理停顿间隙底噪 (3/3)");
                let gate_in = AudioAsset::open(&stage2)?;
                gate::suppress_non_speech(
                    &gate_in,
                    output,
                    gate::GateParams {
                        vad_threshold: 0.35,
                        floor_atten_db: -14.0 - 10.0 * s,
                        lookahead_ms: 50,
                        hold_ms: 420,
                        release_ms: 320,
                        min_floor_db: -74.0,
                    },
                    &mut |v| progress(0.45 + v * 0.10, "清理停顿间隙底噪 (3/3)"),
                    cancel,
                )?;
                Ok(())
            })();
            let _ = std::fs::remove_file(&stage1);
            let _ = std::fs::remove_file(&stage2);
            res?;
            Ok(true)
        }
    }
}

/// 美化一条人声：降噪 → 停顿锁定电平骑手 → 整形（高通/音色/去齿音/轻柔压缩）→ 响度对齐 → 真峰值限幅。
/// `repaired` 给出时，降噪后的中间结果保留在那里（「听被拿掉的声音」用）；未降噪则不写该文件
pub fn enhance(
    ffmpeg_path: &Path,
    input: &Path,
    output: &Path,
    repaired: Option<&Path>,
    options: &EnhanceOptions,
    progress: &mut dyn FnMut(f32, &str),
    cancel: &AtomicBool,
) -> anyhow::Result<EnhanceReport> {
    let source = AudioAsset::open(input)?;
    let frames = source.frames();
    let denoised = output.with_extension("denoise.tmp.wav");
    let leveled_tmp = output.with_extension("level.tmp.wav");
    let shaped = output.with_extension("shape.tmp.wav");
    let mut report = EnhanceReport {
        floor_before_db: dfn::noise_floor_db(&source),
        lufs_original: measure_k_weighted_lufs(&source),
        spread_before_db: loudness_spread_db(&source),
        options: *options,
        ..EnhanceReport::default()
    };
    let result = (|| {
        let did_denoise =
            denoise_stage(&source, &denoised, options, &mut report, progress, cancel)?;
        let denoise_out = if did_denoise {
            denoised.as_path()
        } else {
            input
        };
        if cancel.load(Ordering::Relaxed) {
            bail!("已取消");
        }

        let leveled = options.leveler
            && report
                .spread_before_db
                .is_some_and(|spread| spread > LEVELER_SPREAD_DB);
        report.leveled = leveled;
        if leveled {
            progress(0.55, "平衡音量起伏");
            let level_in = if did_denoise {
                Some(AudioAsset::open(&denoised)?)
            } else {
                None
            };
            leveler::ride_vocal_level(
                level_in.as_ref().unwrap_or(&source),
                &leveled_tmp,
                leveler::LevelerParams::default(),
                &mut |v| progress(0.55 + v * 0.10, "平衡音量起伏"),
                cancel,
            )?;
        }
        let stage_input = if leveled {
            leveled_tmp.as_path()
        } else {
            denoise_out
        };
        if cancel.load(Ordering::Relaxed) {
            bail!("已取消");
        }
        progress(0.65, "润色人声与稳音量");
        let chain = build_filter_chain(options);
        ffmpeg::run(
            ffmpeg_path,
            [
                std::ffi::OsStr::new("-v"),
                std::ffi::OsStr::new("error"),
                std::ffi::OsStr::new("-i"),
                stage_input.as_os_str(),
                std::ffi::OsStr::new("-af"),
                std::ffi::OsStr::new(&chain),
                std::ffi::OsStr::new("-ac"),
                std::ffi::OsStr::new("1"),
                std::ffi::OsStr::new("-ar"),
                std::ffi::OsStr::new("48000"),
                std::ffi::OsStr::new("-c:a"),
                std::ffi::OsStr::new("pcm_f32le"),
                shaped.as_os_str(),
            ],
        )?;
        if cancel.load(Ordering::Relaxed) {
            bail!("已取消");
        }
        progress(0.84, "对齐音量与防爆音");
        let shaped_asset = AudioAsset::open(&shaped)?;
        let gain_db = if options.normalize {
            measure_k_weighted_lufs(&shaped_asset)
                .map_or(0.0, |lufs| (options.target_lufs - lufs).clamp(-12.0, 24.0))
        } else {
            0.0
        };
        write_leveled_limited(&shaped_asset, output, frames, gain_db)?;
        let finished = AudioAsset::open(output)?;
        report.floor_after_db = dfn::noise_floor_db(&finished);
        report.lufs_enhanced = measure_k_weighted_lufs(&finished);
        report.original_trim_db = match (report.lufs_original, report.lufs_enhanced) {
            (Some(before), Some(after)) => (after - before).clamp(-24.0, 24.0),
            _ => 0.0,
        };
        if did_denoise && let Some(path) = repaired {
            std::fs::rename(&denoised, path)?;
            report.repaired = true;
        }
        progress(1.0, "完成");
        Ok(())
    })();
    let _ = std::fs::remove_file(&denoised);
    let _ = std::fs::remove_file(&leveled_tmp);
    let _ = std::fs::remove_file(&shaped);
    result.map(|()| report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::TAU;
    use std::path::PathBuf;

    fn temp_wav_path(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "podbay_enhance_test_{}_{}_{}.wav",
            std::process::id(),
            name,
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_nanos())
        ))
    }

    #[test]
    fn options_serde_backward_compatible() {
        let legacy_json = r#"{"denoise":true,"strength":0.9,"highpass":true,"deess":false,"compress":true,"normalize":true,"targetLufs":-16.0}"#;
        let parsed: EnhanceOptions = serde_json::from_str(legacy_json).unwrap();
        assert_eq!(parsed.timbre, VoiceTimbre::Natural);
        assert_eq!(parsed.denoise_mode, DenoiseMode::Isolate);
        assert!(parsed.leveler);
        assert!((parsed.strength - 0.9).abs() < 1e-6);
    }

    #[test]
    fn build_filter_chain_respects_timbre_and_leveler() {
        let natural = EnhanceOptions {
            highpass: true,
            timbre: VoiceTimbre::Natural,
            deess: false,
            leveler: false,
            compress: true,
            ..EnhanceOptions::default()
        };
        let nat_chain = build_filter_chain(&natural);
        assert!(nat_chain.contains("highpass=f=80"));
        assert!(!nat_chain.contains("equalizer="));
        assert!(!nat_chain.contains("dynaudnorm="));
        assert!(nat_chain.contains("acompressor="));

        let warm_chain = build_filter_chain(&EnhanceOptions {
            timbre: VoiceTimbre::Warm,
            ..EnhanceOptions::default()
        });
        assert!(warm_chain.contains("equalizer=f=145"));
        assert!(warm_chain.contains("equalizer=f=260"));
        // 电平骑手已迁至纯 Rust leveler，不再走会切尾音的 FFmpeg dynaudnorm
        assert!(!warm_chain.contains("dynaudnorm="));
        assert!(warm_chain.contains("acompressor=threshold=0.22"));

        let clear = EnhanceOptions {
            timbre: VoiceTimbre::Clear,
            deess: true,
            ..EnhanceOptions::default()
        };
        let clear_chain = build_filter_chain(&clear);
        assert!(clear_chain.contains("equalizer=f=3500"));
        assert!(clear_chain.contains("deesser="));
    }

    #[test]
    fn measure_k_weighted_lufs_matches_1khz_sine_and_silence() {
        let path_sine = temp_wav_path("sine");
        let mut writer = WavWriter::create(&path_sine, 1, SAMPLE_RATE).unwrap();
        let sine: Vec<f32> = (0..(SAMPLE_RATE as usize) * 2)
            .map(|i| (TAU * 1000.0 * i as f64 / SAMPLE_RATE as f64).sin() as f32)
            .collect();
        writer.write(&sine).unwrap();
        writer.finish().unwrap();
        let asset = AudioAsset::open(&path_sine).unwrap();
        let lufs = measure_k_weighted_lufs(&asset).unwrap();
        let _ = std::fs::remove_file(&path_sine);
        assert!((lufs + 3.01).abs() < 0.25, "measured {lufs}");

        let path_silent = temp_wav_path("silent");
        let mut swriter = WavWriter::create(&path_silent, 1, SAMPLE_RATE).unwrap();
        swriter.write(&vec![0.0f32; SAMPLE_RATE as usize]).unwrap();
        swriter.finish().unwrap();
        let sasset = AudioAsset::open(&path_silent).unwrap();
        assert!(measure_k_weighted_lufs(&sasset).is_none());
        let _ = std::fs::remove_file(&path_silent);
    }

    #[test]
    fn lookahead_limiter_caps_true_peak_and_preserves_length() {
        let path_in = temp_wav_path("lim_in");
        let path_out = temp_wav_path("lim_out");
        let total = (SAMPLE_RATE as usize) / 2;
        let mut writer = WavWriter::create(&path_in, 1, SAMPLE_RATE).unwrap();
        let sig: Vec<f32> = (0..total)
            .map(|i| 0.5 * (TAU * 440.0 * i as f64 / SAMPLE_RATE as f64).sin() as f32)
            .collect();
        writer.write(&sig).unwrap();
        writer.finish().unwrap();

        let asset = AudioAsset::open(&path_in).unwrap();
        write_leveled_limited(&asset, &path_out, total, 12.0).unwrap();
        let out_asset = AudioAsset::open(&path_out).unwrap();
        assert_eq!(out_asset.frames(), total);
        let peak = (0..out_asset.frames())
            .map(|i| out_asset.sample(i, 0).abs())
            .fold(0.0f32, f32::max);
        assert!(peak <= TRUE_PEAK_LIMIT + 1e-6, "peak exceeded limit: {peak}");
        let _ = std::fs::remove_file(&path_in);
        let _ = std::fs::remove_file(&path_out);
    }

    #[test]
    fn limiter_catches_inter_sample_peaks() {
        // 12 kHz 正弦相位 45°：采样峰值只有振幅的 0.707，真峰值等于振幅 1.0
        let path_in = temp_wav_path("tp_in");
        let path_out = temp_wav_path("tp_out");
        let total = SAMPLE_RATE as usize / 2;
        let sig: Vec<f32> = (0..total)
            .map(|i| (TAU * 12_000.0 * i as f64 / SAMPLE_RATE as f64 + TAU / 8.0).sin() as f32)
            .collect();
        let mut writer = WavWriter::create(&path_in, 1, SAMPLE_RATE).unwrap();
        writer.write(&sig).unwrap();
        writer.finish().unwrap();
        let asset = AudioAsset::open(&path_in).unwrap();
        write_leveled_limited(&asset, &path_out, total, 0.0).unwrap();
        let out = AudioAsset::open(&path_out).unwrap();
        // 稳态段的采样峰值应被压到 0.891 × 0.707 附近
        let peak = (total / 2..total)
            .map(|i| out.sample(i, 0).abs())
            .fold(0.0f32, f32::max);
        assert!(peak < TRUE_PEAK_LIMIT * 0.75, "inter-sample peak not limited: {peak}");
        let _ = std::fs::remove_file(&path_in);
        let _ = std::fs::remove_file(&path_out);
    }

    #[test]
    fn loudness_spread_is_small_for_steady_tone() {
        let path = temp_wav_path("spread");
        let sig: Vec<f32> = (0..SAMPLE_RATE as usize * 5)
            .map(|i| 0.2 * (TAU * 440.0 * i as f64 / SAMPLE_RATE as f64).sin() as f32)
            .collect();
        let mut writer = WavWriter::create(&path, 1, SAMPLE_RATE).unwrap();
        writer.write(&sig).unwrap();
        writer.finish().unwrap();
        let asset = AudioAsset::open(&path).unwrap();
        assert!(loudness_spread_db(&asset).unwrap() < 0.5);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn denoise_handles_extreme_strengths() {
        let path_in = temp_wav_path("denoise_in");
        let path_out = temp_wav_path("denoise_out");
        let total = SAMPLE_RATE as usize / 4;
        let mut writer = WavWriter::create(&path_in, 1, SAMPLE_RATE).unwrap();
        let sig: Vec<f32> = (0..total)
            .map(|i| 0.25 * (TAU * 220.0 * i as f64 / SAMPLE_RATE as f64).sin() as f32)
            .collect();
        writer.write(&sig).unwrap();
        writer.finish().unwrap();

        let asset = AudioAsset::open(&path_in).unwrap();
        for strength in [0.0f32, 0.85, 1.0] {
            denoise(
                &asset,
                &path_out,
                strength,
                &mut |_| {},
                &AtomicBool::new(false),
            )
            .unwrap();
            let out_asset = AudioAsset::open(&path_out).unwrap();
            assert_eq!(out_asset.frames(), total);
        }
        let _ = std::fs::remove_file(&path_in);
        let _ = std::fs::remove_file(&path_out);
    }
}
