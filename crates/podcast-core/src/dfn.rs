/**
 * [INPUT]: 依赖 deep_filter（DeepFilterNet3 v0.5.6，commit 978576aa，tract 纯 Rust 推理，模型编进二进制）；依赖 wav::{AudioAsset, SAMPLE_RATE, WavWriter}
 * [OUTPUT]: 导出 denoise（DeepFilterNet3 流式降噪）、atten_limit_db（目标底噪 → 衰减上限）与 noise_floor_db（底噪实测）
 * [POS]: podcast-core 修复层的默认降噪引擎（VOICE.md §5.3）。enhance.rs 调用它；初始化失败时 enhance.rs 回落到 RNNoise。
 *        力度用 DeepFilterNet3 原生的衰减上限表达，不做干湿混合，原始噪声不会被混回成品。
 *        输出与输入逐采样等长：模型延迟在内部补偿，文稿的逐字时间戳因此继续有效
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use anyhow::{Context, bail, ensure};
use df::tract::{DfParams, DfTract, RuntimeParams};
use ndarray::{ArrayView2, ArrayViewMut2};

use crate::wav::{AudioAsset, SAMPLE_RATE, WavWriter};

/* ============================== 底噪实测 ============================== */

/// 20 ms 帧
const FRAME: usize = SAMPLE_RATE as usize / 50;

/// 底噪电平（dBFS）：20 ms 帧 RMS 的 10% 分位。人声段落在高分位，停顿段决定低分位。
/// 素材太短或全静音时返回 None
pub fn noise_floor_db(asset: &AudioAsset) -> Option<f32> {
    let frames = asset.frames();
    if frames < FRAME * 10 {
        return None;
    }
    // 长素材抽样：最多取 30_000 帧（10 分钟），步长均匀，结果与全量统计相差可忽略
    let count = frames / FRAME;
    let step = count.div_ceil(30_000).max(1);
    let mut levels: Vec<f32> = (0..count)
        .step_by(step)
        .filter_map(|index| {
            let start = index * FRAME;
            let power = (start..start + FRAME)
                .map(|i| {
                    let x = asset.mono(i);
                    x * x
                })
                .sum::<f32>()
                / FRAME as f32;
            (power > 1e-12).then(|| 10.0 * power.log10())
        })
        .collect();
    if levels.len() < 10 {
        return None;
    }
    levels.sort_by(f32::total_cmp);
    Some(levels[levels.len() / 10])
}

/// 力度 → 衰减上限（dB）。力度把目标底噪放在 −60 dB（自然）到 −70 dB（干净）之间，
/// 衰减上限 = 实测底噪 − 目标底噪 + 6 dB 余量。底噪本来就低于目标时返回 None：不降噪。
/// 返回 100 以上表示不设上限（DeepFilterNet3 的约定）
pub fn atten_limit_db(floor_db: f32, amount: f32) -> Option<f32> {
    let amount = if amount.is_finite() { amount.clamp(0.0, 1.0) } else { 0.5 };
    let target = -60.0 - 10.0 * amount;
    if floor_db <= target {
        return None;
    }
    Some((floor_db - target + 6.0).clamp(6.0, 100.0))
}

/* ============================== 流式降噪 ============================== */

/// DeepFilterNet3 降噪：按 hop 逐帧推理，边读边写，内存恒定。
/// `atten_lim_db` 是最多压低的分贝数；≥ 100 表示不设上限
pub fn denoise(
    input: &AudioAsset,
    output: &Path,
    atten_lim_db: f32,
    progress: &mut dyn FnMut(f32),
    cancel: &AtomicBool,
) -> anyhow::Result<()> {
    let params = RuntimeParams::default_with_ch(1).with_atten_lim(atten_lim_db);
    let mut model = DfTract::new(DfParams::default(), &params).context("DeepFilterNet3 初始化失败")?;
    ensure!(model.sr == SAMPLE_RATE as usize, "DeepFilterNet3 采样率与素材不符");
    let hop = model.hop_size;
    // STFT 延迟 + 模型前瞻。输入尾部补零，输出丢掉开头这段，保持逐采样对齐
    let delay = model.fft_size - hop + model.lookahead * hop;
    let frames = input.frames();
    let total = (frames + delay).div_ceil(hop) * hop;
    let steps = total / hop;

    let mut writer = WavWriter::create(output, 1, SAMPLE_RATE)?;
    let mut noisy = vec![0.0f32; hop];
    let mut enhanced = vec![0.0f32; hop];
    let mut block = Vec::with_capacity(SAMPLE_RATE as usize);
    let mut skip = delay;
    let mut written = 0usize;

    for step in 0..steps {
        let base = step * hop;
        for (offset, value) in noisy.iter_mut().enumerate() {
            let frame = base + offset;
            *value = if frame < frames { input.mono(frame).clamp(-1.0, 1.0) } else { 0.0 };
        }
        model.process(
            ArrayView2::from_shape((1, hop), &noisy)?,
            ArrayViewMut2::from_shape((1, hop), &mut enhanced)?,
        )?;
        for &sample in &enhanced {
            if skip > 0 {
                skip -= 1;
            } else if written < frames {
                block.push(sample);
                written += 1;
            }
        }
        if block.len() >= SAMPLE_RATE as usize {
            writer.write(&block)?;
            block.clear();
            if cancel.load(Ordering::Relaxed) {
                bail!("已取消");
            }
            progress(step as f32 / steps as f32);
        }
    }
    writer.write(&block)?;
    writer.finish()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wav::write_wav;

    #[test]
    fn atten_limit_follows_target_floor() {
        // 安静录音：底噪已低于目标，不降噪
        assert_eq!(atten_limit_db(-75.0, 0.5), None);
        // 空调底噪 −27 dB，力度 1：目标 −70，上限 49 dB
        assert_eq!(atten_limit_db(-27.0, 1.0), Some(49.0));
        // 力度越大，压得越深
        assert!(atten_limit_db(-40.0, 1.0) > atten_limit_db(-40.0, 0.0));
    }

    #[test]
    fn denoise_keeps_length_and_quiets_noise() {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("in.wav");
        let output = dir.path().join("out.wav");
        // 1.5 秒确定性白噪声，约 −30 dBFS
        let mut seed = 0x2026_1127u32;
        let samples: Vec<f32> = (0..72_000)
            .map(|_| {
                seed ^= seed << 13;
                seed ^= seed >> 17;
                seed ^= seed << 5;
                (seed as f32 / u32::MAX as f32 - 0.5) * 0.11
            })
            .collect();
        write_wav(&input, &samples, 1, SAMPLE_RATE).unwrap();
        let asset = AudioAsset::open(&input).unwrap();
        let before = noise_floor_db(&asset).unwrap();
        denoise(&asset, &output, 100.0, &mut |_| {}, &AtomicBool::new(false)).unwrap();
        let cleaned = AudioAsset::open(&output).unwrap();
        assert_eq!(cleaned.frames(), asset.frames());
        let after = noise_floor_db(&cleaned).unwrap_or(-120.0);
        assert!(after < before - 20.0, "before {before} after {after}");
    }
}
