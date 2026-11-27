/**
 * [INPUT]: 依赖 cap_rnnoise 降噪模型、ffmpeg 滤镜管线、wav::{AudioAsset, SAMPLE_RATE, WavWriter} 与可选外部 deep-filter 可执行文件
 * [OUTPUT]: 导出 VoiceTimbre、EnhanceOptions、build_filter_chain、measure_k_weighted_lufs、denoise 与 enhance
 * [POS]: podcast-core 的广播级人声美化引擎，融合 master_me 自动电平骑手、PodcastPlugins 二维音色塑造、VAD 自适应降噪混合与纯 Rust BS.1770 响度对齐/前瞻限幅
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};

use anyhow::{Context, bail};
use cap_rnnoise::{DELAY_SAMPLES, DenoiseState, FRAME_SIZE};
use serde::{Deserialize, Serialize};

use crate::ffmpeg;
use crate::wav::{AudioAsset, SAMPLE_RATE, WavWriter};

/// 人声质感预设（灵感源自开源播客插件 PodcastPlugins：用听感词代替 EQ 频点参数）。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum VoiceTimbre {
    /// 原汁原味：不做音色 EQ 染色，保留麦克风原本声色。
    Natural,
    /// 温暖磁性：温和增强胸腔厚度、削去房间闷声，适合对谈与叙事播客。
    #[default]
    Warm,
    /// 清澈通透：削减中低频浑浊、略微提亮咬字清晰度，适合知识口播。
    Clear,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EnhanceOptions {
    pub denoise: bool,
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
            strength: 0.85,
            highpass: true,
            deess: false,
            compress: true,
            leveler: true,
            normalize: true,
            target_lufs: -16.0,
            timbre: VoiceTimbre::Warm,
        }
    }
}

/// 轻柔胶水压缩（放在自动电平骑手之后，避免把远近声压差硬压糊）。
const COMPRESSOR: &str =
    "acompressor=threshold=0.18:ratio=2:attack=15:release=180:knee=2.828:makeup=1";

/// 借鉴 master_me 的自动电平骑手：200 ms 检测窗 + ~1.4 秒平滑 + -44 dBFS 门限（既救起轻声嘉宾又避免抬起停顿底噪）。
const LEVELER: &str = "dynaudnorm=f=200:g=7:p=0.7:m=6:t=0.006:b=1";

/// 目标真峰值上限：-1.5 dBTP（10^(-1.5/20)）。
const TRUE_PEAK_LIMIT: f32 = 0.841_395;

/// 按广播级处理顺序组装单遍 FFmpeg 滤镜链：防喷高通 → 质感 EQ → 去齿音 → 自动电平骑手 → 胶水压缩。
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
    if options.leveler {
        chain.push(LEVELER.to_string());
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

/// 探测本机可选的 DeepFilterNet3 官方 CLI（DEEP_FILTER_BIN 或 PATH）。
fn find_deep_filter() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("DEEP_FILTER_BIN").map(PathBuf::from) {
        return path.is_file().then_some(path);
    }
    std::env::var_os("PATH").and_then(|paths| {
        std::env::split_paths(&paths)
            .map(|dir| dir.join("deep-filter"))
            .find(|path| path.is_file())
    })
}

/// 尝试用外部 DeepFilterNet3 做全频带神经降噪并按 strength 融合原声；失败则返回 false 让调用方平滑回落到 RNNoise。
fn try_deep_filter(
    bin: &Path,
    ffmpeg_path: &Path,
    input: &Path,
    source: &AudioAsset,
    output: &Path,
    strength: f32,
) -> bool {
    let dir = output.with_extension("dfn.tmp.d");
    if std::fs::create_dir_all(&dir).is_err() {
        return false;
    }
    let ok = (|| -> anyhow::Result<()> {
        let out = Command::new(bin)
            .arg("-D")
            .arg("-o")
            .arg(&dir)
            .arg(input)
            .output()
            .context("启动 deep-filter 失败")?;
        if !out.status.success() {
            bail!("deep-filter 返回非零状态");
        }
        let name = input.file_name().context("缺少输入文件名")?;
        let produced = dir.join(name);
        let staged = dir.join("staged.wav");
        ffmpeg::decode_to_wav(ffmpeg_path, &produced, &staged, 1)?;
        let wet = if strength.is_finite() {
            strength.clamp(0.0, 1.0)
        } else {
            0.85
        };
        if wet >= 0.99 {
            std::fs::copy(&staged, output)?;
            return Ok(());
        }
        let cleaned = AudioAsset::open(&staged)?;
        let frames = source.frames().min(cleaned.frames());
        let mut writer = WavWriter::create(output, 1, SAMPLE_RATE)?;
        let mut block = Vec::with_capacity(48_000);
        for base in (0..frames).step_by(48_000) {
            block.clear();
            let end = (base + 48_000).min(frames);
            for i in base..end {
                let c = cleaned.sample(i, 0);
                let d = source.mono(i);
                block.push(c * wet + d * (1.0 - wet));
            }
            writer.write(&block)?;
        }
        writer.finish()?;
        Ok(())
    })()
    .is_ok();
    let _ = std::fs::remove_dir_all(&dir);
    ok
}

/// RNNoise 降噪（VAD 自适应干湿混合：停顿期压干净底噪，开口期适度保留泛音减少金属感）。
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

/// 纯 Rust 流式计算 48 kHz 单声道素材的 ITU-R BS.1770-4 积分响度（LUFS），静音返回 None。
/// 节省 2 遍额外 FFmpeg `loudnorm` 子进程，内存占用恒定极低。
pub fn measure_k_weighted_lufs(asset: &AudioAsset) -> Option<f32> {
    const HOP: usize = (SAMPLE_RATE as usize) / 10; // 100 ms = 4800 采样
    const BLOCK_HOPS: usize = 4; // 400 ms = 4 × 100 ms
    let frames = asset.frames();
    if frames < HOP * BLOCK_HOPS {
        return None;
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

    let mut block_loudness = Vec::with_capacity(hop_powers.len().saturating_sub(BLOCK_HOPS - 1));
    for win in hop_powers.windows(BLOCK_HOPS) {
        let mean_power = win.iter().sum::<f64>() / BLOCK_HOPS as f64;
        if mean_power > 0.0 {
            let lufs = -0.691 + 10.0 * mean_power.log10();
            if lufs > -70.0 {
                block_loudness.push(lufs);
            }
        }
    }

    let gate = |blocks: &[f64]| -> Option<f64> {
        if blocks.is_empty() {
            return None;
        }
        let mean = blocks
            .iter()
            .map(|l| 10f64.powf((l + 0.691) / 10.0))
            .sum::<f64>()
            / blocks.len() as f64;
        Some(-0.691 + 10.0 * mean.log10())
    };

    let rel_threshold = gate(&block_loudness)? - 10.0;
    let gated: Vec<f64> = block_loudness
        .into_iter()
        .filter(|l| *l > rel_threshold)
        .collect();
    gate(&gated).map(|v| v as f32)
}

/// 应用线性增益，并用 5 ms 前瞻防削波限幅器严格压在 `TRUE_PEAK_LIMIT`（-1.5 dBTP）以内，同时精确对齐到 `target_frames` 长度。
fn write_leveled_limited(
    shaped: &AudioAsset,
    output: &Path,
    target_frames: usize,
    gain_db: f32,
) -> anyhow::Result<()> {
    const LOOKAHEAD: usize = 240; // 5 ms @ 48 kHz
    const RELEASE_COEFF: f32 = 0.000_35; // ~60 ms 柔和释放

    let linear_gain = 10f32.powf(gain_db / 20.0);
    let mut writer = WavWriter::create(output, 1, SAMPLE_RATE)?;
    let shaped_frames = shaped.frames();
    let total_steps = target_frames + LOOKAHEAD;

    let mut delay: VecDeque<f32> = VecDeque::with_capacity(LOOKAHEAD + 1);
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
        let peak = sample.abs();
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
            while let Some(&(front_idx, _)) = min_att.front() {
                if front_idx < out_idx {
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

pub fn enhance(
    ffmpeg_path: &Path,
    input: &Path,
    output: &Path,
    options: &EnhanceOptions,
    progress: &mut dyn FnMut(f32, &str),
    cancel: &AtomicBool,
) -> anyhow::Result<()> {
    let source = AudioAsset::open(input)?;
    let frames = source.frames();
    let denoised = output.with_extension("denoise.tmp.wav");
    let shaped = output.with_extension("shape.tmp.wav");
    let result = (|| {
        let stage_input = if options.denoise {
            progress(0.0, "降噪中");
            let used_dfn = if options.strength >= 0.6 {
                find_deep_filter().is_some_and(|bin| {
                    try_deep_filter(
                        &bin,
                        ffmpeg_path,
                        input,
                        &source,
                        &denoised,
                        options.strength,
                    )
                })
            } else {
                false
            };
            if !used_dfn {
                denoise(
                    &source,
                    &denoised,
                    options.strength,
                    &mut |value| progress(value * 0.55, "降噪中"),
                    cancel,
                )?;
            }
            denoised.as_path()
        } else {
            input
        };
        if cancel.load(Ordering::Relaxed) {
            bail!("已取消");
        }
        progress(0.60, "润色人声与稳音量");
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
        progress(1.0, "完成");
        Ok(())
    })();
    let _ = std::fs::remove_file(&denoised);
    let _ = std::fs::remove_file(&shaped);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::TAU;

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
        assert_eq!(parsed.timbre, VoiceTimbre::Warm);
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

        let warm_chain = build_filter_chain(&EnhanceOptions::default());
        assert!(warm_chain.contains("equalizer=f=145"));
        assert!(warm_chain.contains("equalizer=f=260"));
        assert!(warm_chain.contains("dynaudnorm="));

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
