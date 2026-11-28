//! [INPUT]: 依赖 cpal 打开输入设备短暂采样
//! [OUTPUT]: 导出 ChannelProbe、analyze（纯函数）与 IPC 命令 probe_input_channels
//! [POS]: 录制台自动配音轨前先「听一下」多声道设备：哪些声道是数字静音（没接发射器的空位），哪些声道与前面的完全一样
//!        （无线麦接收器的单声道模式）。系统报告的声道数不可信：DJI Mic 3 的接收器报 4 个声道，实际只有 2 个有声音
//! [PROTOCOL]: Update this header on change, then check GEMINI.md
use std::sync::mpsc;
use std::time::Duration;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde::Serialize;

use crate::commands::{CmdResult, OrFail};

/// 峰值低于它算数字静音（−90 dB）
const SILENT_PEAK: f32 = 3.2e-5;
/// 两个声道逐点差的平均值低于它（相对响度）算同一份信号
const SAME_RATIO: f32 = 1e-3;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelProbe {
    pub index: u16,
    pub peak_db: f32,
    /// 整段都是数字静音：这个声道没有东西接进来
    pub silent: bool,
    /// 和前面某个声道一模一样（单声道模式会把同一份混音放进所有声道）
    pub same_as: Option<u16>,
}

fn db(value: f32) -> f32 {
    20.0 * value.max(1e-9).log10()
}

/// 交错排列的多声道采样 → 每个声道的情况
pub fn analyze(interleaved: &[f32], channels: usize) -> Vec<ChannelProbe> {
    let channels = channels.max(1);
    let frames = interleaved.len() / channels;
    let column = |c: usize| (0..frames).map(move |f| interleaved[f * channels + c]);
    let peaks: Vec<f32> = (0..channels).map(|c| column(c).fold(0.0f32, |m, v| m.max(v.abs()))).collect();
    (0..channels)
        .map(|c| {
            let silent = peaks[c] < SILENT_PEAK;
            let same_as = if silent {
                None
            } else {
                (0..c).find(|&earlier| {
                    if peaks[earlier] < SILENT_PEAK {
                        return false;
                    }
                    let (mut diff, mut level) = (0.0f64, 0.0f64);
                    for (a, b) in column(c).zip(column(earlier)) {
                        diff += f64::from((a - b).abs());
                        level += f64::from(a.abs().max(b.abs()));
                    }
                    level > 0.0 && diff <= level * f64::from(SAME_RATIO)
                })
            };
            ChannelProbe { index: c as u16, peak_db: db(peaks[c]), silent, same_as: same_as.map(|i| i as u16) }
        })
        .collect()
}

fn capture(device_name: &str, seconds: f32) -> anyhow::Result<(Vec<f32>, usize)> {
    let host = cpal::default_host();
    let device = host
        .input_devices()?
        .find(|device| device.name().ok().as_deref() == Some(device_name))
        .ok_or_else(|| anyhow::anyhow!("找不到录音设备「{device_name}」"))?;
    let supported = device.default_input_config()?;
    let format = supported.sample_format();
    let config: cpal::StreamConfig = supported.into();
    let channels = usize::from(config.channels.max(1));
    let (tx, rx) = mpsc::channel::<Vec<f32>>();
    let error = |error: cpal::StreamError| eprintln!("probe stream error: {error}");
    let stream = match format {
        cpal::SampleFormat::F32 => device.build_input_stream(&config, move |data: &[f32], _: &_| drop(tx.send(data.to_vec())), error, None)?,
        cpal::SampleFormat::I16 => device.build_input_stream(&config, move |data: &[i16], _: &_| drop(tx.send(data.iter().map(|v| f32::from(*v) / 32_768.0).collect())), error, None)?,
        cpal::SampleFormat::I32 => device.build_input_stream(&config, move |data: &[i32], _: &_| drop(tx.send(data.iter().map(|v| *v as f32 / 2_147_483_648.0).collect())), error, None)?,
        other => anyhow::bail!("不支持的采样格式 {other:?}"),
    };
    stream.play()?;
    std::thread::sleep(Duration::from_secs_f32(seconds));
    drop(stream);
    let mut samples = Vec::new();
    while let Ok(block) = rx.try_recv() {
        samples.extend(block);
    }
    Ok((samples, channels))
}

/// 听设备 0.8 秒，报告每个声道。单声道设备直接返回一个声道
#[tauri::command(async)]
pub fn probe_input_channels(device: String) -> CmdResult<Vec<ChannelProbe>> {
    let (samples, channels) = capture(&device, 0.8).or_fail()?;
    Ok(analyze(&samples, channels))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn interleave(columns: &[Vec<f32>]) -> Vec<f32> {
        (0..columns[0].len()).flat_map(|f| columns.iter().map(move |c| c[f])).collect()
    }

    #[test]
    fn dji_style_four_channels_two_live() {
        let voice: Vec<f32> = (0..4800).map(|i| (i as f32 * 0.05).sin() * 0.1).collect();
        let other: Vec<f32> = (0..4800).map(|i| (i as f32 * 0.031).sin() * 0.05).collect();
        let probes = analyze(&interleave(&[voice.clone(), other, vec![0.0; 4800], vec![0.0; 4800]]), 4);
        assert_eq!(probes.iter().map(|p| (p.silent, p.same_as)).collect::<Vec<_>>(), [(false, None), (false, None), (true, None), (true, None)]);
        let mono = analyze(&interleave(&[voice.clone(), voice]), 2);
        assert_eq!(mono[1].same_as, Some(0));
    }

    #[test]
    #[ignore = "lists real devices"]
    fn list_real_devices() {
        for device in crate::recorder::list_inputs().unwrap() {
            eprintln!("{device:?}");
        }
    }

    /// cargo test real_device_probe -- --ignored --nocapture（PROBE_DEVICE=设备名）
    #[test]
    #[ignore = "needs a real input device"]
    fn real_device_probe() {
        let name = std::env::var("PROBE_DEVICE").unwrap();
        let (samples, channels) = capture(&name, 1.0).unwrap();
        eprintln!("{channels} channels: {:?}", analyze(&samples, channels));
    }
}
