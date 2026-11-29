//! [INPUT]: 依赖 cap_rnnoise::DenoiseState（10 ms 帧 VAD 概率）与 wav::{AudioAsset, SAMPLE_RATE, WavWriter}
//! [OUTPUT]: 导出 GateParams 与 suppress_non_speech（基于前瞻 VAD 与底噪止步下限的非语音残余噪声压低器）
//! [POS]: podcast-core 修复层的静音收口模块。仅在强力去背景模式串联运行，带柔和保持/释放与 −74 dBFS 底噪止步下限，保护尾音绝不切入死静真空
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use anyhow::bail;
use cap_rnnoise::{DenoiseState, FRAME_SIZE};

use crate::wav::{AudioAsset, SAMPLE_RATE, WavWriter};

#[derive(Clone, Copy, Debug)]
pub struct GateParams {
    /// RNNoise VAD 判定为人声的概率阈值（0..1）
    pub vad_threshold: f32,
    /// 非语音间隙额外压低的分贝数（负值，如 -24.0）
    pub floor_atten_db: f32,
    /// 开口前瞻保护（ms）：提前打开门限，防止切掉辅音气音
    pub lookahead_ms: usize,
    /// 字尾保持时间（ms）：说完后延迟关门，保护尾音自然衰减
    pub hold_ms: usize,
    /// 从全开到压低状态的过渡时长（ms）
    pub release_ms: usize,
    /// 底噪止步下限（dBFS）：原本就低于此电平的安静停顿不再硬压进数字真空，保留自然衔接
    pub min_floor_db: f32,
}

impl Default for GateParams {
    fn default() -> Self {
        Self {
            vad_threshold: 0.35,
            floor_atten_db: -24.0,
            lookahead_ms: 40,
            hold_ms: 220,
            release_ms: 150,
            min_floor_db: -74.0,
        }
    }
}

/// 对降噪后的人声做平滑非语音间隙压低，保证输出与输入逐采样等长。
pub fn suppress_non_speech(
    input: &AudioAsset,
    output: &Path,
    params: GateParams,
    progress: &mut dyn FnMut(f32),
    cancel: &AtomicBool,
) -> anyhow::Result<()> {
    let frames = input.frames();
    let frame_count = frames.div_ceil(FRAME_SIZE);
    if frame_count == 0 {
        let writer = WavWriter::create(output, 1, SAMPLE_RATE)?;
        writer.finish()?;
        return Ok(());
    }

    let mut vad_state = DenoiseState::new();
    let mut raw = [0.0f32; FRAME_SIZE];
    let mut dummy = [0.0f32; FRAME_SIZE];
    let mut frame_vad = Vec::with_capacity(frame_count);
    let mut frame_db = Vec::with_capacity(frame_count);

    for idx in 0..frame_count {
        if idx % 200 == 0 && cancel.load(Ordering::Relaxed) {
            bail!("已取消");
        }
        let base = idx * FRAME_SIZE;
        let mut power = 0.0f32;
        for (offset, dst) in raw.iter_mut().enumerate() {
            let pos = base + offset;
            let sample = if pos < frames {
                input.mono(pos).clamp(-1.0, 1.0)
            } else {
                0.0
            };
            power += sample * sample;
            *dst = sample * 32_768.0;
        }
        let prob = vad_state.process_frame(&mut dummy, &raw).clamp(0.0, 1.0);
        let rms_db = 10.0 * (power / FRAME_SIZE as f32).max(1e-12).log10();
        frame_vad.push(prob);
        frame_db.push(rms_db);
        if idx % 200 == 0 {
            progress((idx as f32 / frame_count as f32) * 0.45);
        }
    }

    let speech_ref_db = {
        let mut sorted = frame_db.clone();
        sorted.sort_by(f32::total_cmp);
        sorted[((sorted.len() - 1) as f32 * 0.90).round() as usize]
    };

    let mut active = vec![false; frame_count];
    for idx in 0..frame_count {
        let is_speech_energy = frame_db[idx] >= speech_ref_db - 42.0;
        let strong_voiced = frame_db[idx] >= speech_ref_db - 20.0;
        if (frame_vad[idx] >= params.vad_threshold && is_speech_energy) || strong_voiced {
            active[idx] = true;
        }
    }

    // 滤除孤立的 10–20 ms 瞬态敲击（切菜板声、拍桌、鼠标键盘点击等低语音概率尖峰），保护连续人声
    let raw_active = active.clone();
    for idx in 0..frame_count {
        if !raw_active[idx] || frame_vad[idx] >= 0.40 {
            continue;
        }
        let prev = idx > 0 && raw_active[idx - 1];
        let next = idx + 1 < frame_count && raw_active[idx + 1];
        let prev2 = idx > 1 && raw_active[idx - 2];
        let next2 = idx + 2 < frame_count && raw_active[idx + 2];
        let run_len = 1
            + usize::from(prev)
            + usize::from(next)
            + usize::from(prev && prev2)
            + usize::from(next && next2);
        if run_len <= 2 {
            active[idx] = false;
        }
    }

    let lookahead_frames = params.lookahead_ms.div_ceil(10);
    let hold_frames = params.hold_ms.div_ceil(10);
    let mut open = vec![false; frame_count];
    for (idx, &is_active) in active.iter().enumerate() {
        if !is_active {
            continue;
        }
        let lo = idx.saturating_sub(lookahead_frames);
        let hi = (idx + hold_frames).min(frame_count - 1);
        open[lo..=hi].fill(true);
    }

    let floor_db = params.floor_atten_db.min(0.0);
    let attack_frames = 1.5f32; // ~15 ms 快速线性开闸（dB 域）
    let release_frames = ((params.release_ms as f32) / 10.0).max(2.0);
    let attack_step = (-floor_db).max(6.0) / attack_frames;
    let release_step = (-floor_db).max(6.0) / release_frames;

    let mut gains = Vec::with_capacity(frame_count);
    let first_target = if open[0] {
        0.0
    } else {
        let cap = (params.min_floor_db - frame_db[0]).min(0.0);
        floor_db.max(cap)
    };
    let mut env_db = first_target;
    for (idx, &is_open) in open.iter().enumerate() {
        let target_db = if is_open {
            0.0
        } else {
            let cap = (params.min_floor_db - frame_db[idx]).min(0.0);
            floor_db.max(cap)
        };
        if target_db > env_db {
            env_db = (env_db + attack_step).min(target_db);
        } else {
            env_db = (env_db - release_step).max(target_db);
        }
        gains.push(10f32.powf(env_db / 20.0));
    }

    let mut writer = WavWriter::create(output, 1, SAMPLE_RATE)?;
    let mut block = Vec::with_capacity(FRAME_SIZE * 100);
    for idx in 0..frame_count {
        let g0 = gains[idx];
        let g1 = gains.get(idx + 1).copied().unwrap_or(g0);
        let base = idx * FRAME_SIZE;
        let valid = (frames - base).min(FRAME_SIZE);
        for offset in 0..valid {
            let t = offset as f32 / FRAME_SIZE as f32;
            let g = g0 + (g1 - g0) * t;
            block.push(input.mono(base + offset) * g);
        }
        if block.len() >= FRAME_SIZE * 100 {
            writer.write(&block)?;
            block.clear();
            if cancel.load(Ordering::Relaxed) {
                bail!("已取消");
            }
            progress(0.45 + (idx as f32 / frame_count as f32) * 0.55);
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

    #[test]
    fn suppresses_noise_gaps_without_cutting_speech() {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("in.wav");
        let output = dir.path().join("out.wav");
        // 0.6s 噪声 + 0.8s 语音级正弦 + 0.6s 噪声
        let total = SAMPLE_RATE as usize * 2;
        let mut seed = 0x55aa_1234u32;
        let samples: Vec<f32> = (0..total)
            .map(|i| {
                seed ^= seed << 13;
                seed ^= seed >> 17;
                seed ^= seed << 5;
                let noise = (seed as f32 / u32::MAX as f32 - 0.5) * 0.02;
                if (28_800..67_200).contains(&i) {
                    0.3 * (TAU * 220.0 * i as f32 / SAMPLE_RATE as f32).sin() + noise
                } else {
                    noise
                }
            })
            .collect();
        write_wav(&input, &samples, 1, SAMPLE_RATE).unwrap();

        let asset = AudioAsset::open(&input).unwrap();
        suppress_non_speech(
            &asset,
            &output,
            GateParams {
                floor_atten_db: -30.0,
                ..GateParams::default()
            },
            &mut |_| {},
            &AtomicBool::new(false),
        )
        .unwrap();

        let cleaned = AudioAsset::open(&output).unwrap();
        assert_eq!(cleaned.frames(), asset.frames());

        let speech_mid_rms = ((40_000..55_000)
            .map(|i| {
                let s = cleaned.mono(i);
                s * s
            })
            .sum::<f32>()
            / 15_000.0)
            .sqrt();
        let tail_noise_rms = ((86_000..96_000)
            .map(|i| {
                let s = cleaned.mono(i);
                s * s
            })
            .sum::<f32>()
            / 10_000.0)
            .sqrt();
        let orig_noise_rms = ((86_000..96_000)
            .map(|i| {
                let s = asset.mono(i);
                s * s
            })
            .sum::<f32>()
            / 10_000.0)
            .sqrt();

        assert!(speech_mid_rms > 0.19, "speech attenuated too much: {speech_mid_rms}");
        assert!(
            tail_noise_rms < orig_noise_rms * 0.15,
            "gap noise not suppressed: {tail_noise_rms} vs {orig_noise_rms}"
        );
    }

    #[test]
    fn ignores_isolated_impulsive_knocks() {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("knock_in.wav");
        let output = dir.path().join("knock_out.wav");
        let sr = SAMPLE_RATE as usize;
        // 0.5s 语音（0.2 振幅） + 1.5s 含 10 ms 高能切菜板敲击脉冲（0.18 振幅，在 1.1s 处）
        let mut samples = vec![0.002f32; sr * 2];
        for (i, s) in samples[..sr / 2].iter_mut().enumerate() {
            *s = 0.25 * (TAU * 220.0 * i as f32 / SAMPLE_RATE as f32).sin();
        }
        let knock_at = sr + sr / 10;
        for (i, s) in samples[knock_at..knock_at + 400].iter_mut().enumerate() {
            let decay = 1.0 - (i as f32 / 400.0);
            *s = 0.18 * decay * (TAU * 1800.0 * i as f32 / SAMPLE_RATE as f32).sin();
        }
        write_wav(&input, &samples, 1, SAMPLE_RATE).unwrap();

        let asset = AudioAsset::open(&input).unwrap();
        suppress_non_speech(
            &asset,
            &output,
            GateParams {
                floor_atten_db: -30.0,
                ..GateParams::default()
            },
            &mut |_| {},
            &AtomicBool::new(false),
        )
        .unwrap();

        let cleaned = AudioAsset::open(&output).unwrap();
        let knock_peak = (knock_at..knock_at + 400)
            .map(|i| cleaned.mono(i).abs())
            .fold(0.0f32, f32::max);
        assert!(
            knock_peak < 0.02,
            "isolated impulsive knock was not suppressed: peak={knock_peak}"
        );
    }
}
