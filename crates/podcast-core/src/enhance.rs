//! "Studio Sound" for one voice track. The denoiser and the leveling chain
//! follow Capwise `crates/audio` (`voice.rs`, `voice_level.rs`): RNNoise with
//! a dry/wet mix, then gain toward the target loudness, a gentle 2:1
//! compressor, makeup gain and an oversampled true-peak limiter.
use std::collections::VecDeque;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use anyhow::bail;
use cap_rnnoise::{DELAY_SAMPLES, DenoiseState, FRAME_SIZE};
use serde::{Deserialize, Serialize};

use crate::ffmpeg;
use crate::wav::{AudioAsset, SAMPLE_RATE, WavWriter};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EnhanceOptions {
    pub denoise: bool,
    pub strength: f32,
    pub highpass: bool,
    pub deess: bool,
    pub compress: bool,
    pub normalize: bool,
    pub target_lufs: f32,
}

impl Default for EnhanceOptions {
    fn default() -> Self {
        Self {
            denoise: true,
            strength: 0.85,
            highpass: true,
            deess: false,
            compress: true,
            normalize: true,
            target_lufs: -16.0,
        }
    }
}

const COMPRESSOR: &str =
    "acompressor=threshold=0.176777:ratio=2:attack=15:release=180:knee=2.828:makeup=1";
const LIMITER: &str = "aresample=192000,alimiter=limit=0.841395:attack=5:release=80:level=false:latency=true,aresample=48000";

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
        state.process_frame(&mut clean, &raw);
        for (cleaned, original) in clean.iter().zip(&raw) {
            let delayed = dry.pop_front().unwrap_or(0.0);
            dry.push_back(original / 32_768.0);
            if skip > 0 {
                skip -= 1;
                continue;
            }
            if produced < frames {
                block.push(cleaned / 32_768.0 * wet + delayed * (1.0 - wet));
                produced += 1;
            }
        }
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
            denoise(
                &source,
                &denoised,
                options.strength,
                &mut |value| progress(value * 0.6, "降噪中"),
                cancel,
            )?;
            denoised.as_path()
        } else {
            input
        };
        if cancel.load(Ordering::Relaxed) {
            bail!("已取消");
        }
        let mut pre = Vec::new();
        if options.highpass {
            pre.push("highpass=f=80:poles=2".to_string());
        }
        if options.deess {
            pre.push("deesser=i=0.4:m=0.5:f=0.5".to_string());
        }
        let pre_chain = if pre.is_empty() {
            "anull".to_string()
        } else {
            pre.join(",")
        };
        progress(0.62, "测量响度");
        let mut gain = 0.0f32;
        let mut makeup = 0.0f32;
        if options.normalize {
            if let Some(level) = ffmpeg::measure_loudness(ffmpeg_path, stage_input, &pre_chain)? {
                gain = (options.target_lufs - level).clamp(-12.0, 24.0);
            }
            if options.compress {
                progress(0.72, "测量压缩后响度");
                let chain = format!("{pre_chain},volume={gain}dB,{COMPRESSOR}");
                if let Some(level) = ffmpeg::measure_loudness(ffmpeg_path, stage_input, &chain)? {
                    makeup = (options.target_lufs - level).clamp(-6.0, 6.0);
                }
            }
        }
        if cancel.load(Ordering::Relaxed) {
            bail!("已取消");
        }
        progress(0.82, "压缩与限幅");
        let mut chain = vec![pre_chain, format!("volume={gain}dB")];
        if options.compress {
            chain.push(COMPRESSOR.to_string());
            chain.push(format!("volume={makeup}dB"));
        }
        chain.push(LIMITER.to_string());
        let chain = chain.join(",");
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
        progress(0.95, "对齐长度");
        let shaped_asset = AudioAsset::open(&shaped)?;
        let mut writer = WavWriter::create(output, 1, SAMPLE_RATE)?;
        let mut chunk = Vec::with_capacity(48_000);
        let mut frame = 0;
        while frame < frames {
            chunk.clear();
            let end = (frame + 48_000).min(frames);
            chunk.extend((frame..end).map(|index| {
                if index < shaped_asset.frames() {
                    shaped_asset.sample(index, 0)
                } else {
                    0.0
                }
            }));
            writer.write(&chunk)?;
            frame = end;
        }
        writer.finish()?;
        progress(1.0, "完成");
        Ok(())
    })();
    let _ = std::fs::remove_file(&denoised);
    let _ = std::fs::remove_file(&shaped);
    result
}
