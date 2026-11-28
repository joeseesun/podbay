//! [INPUT]: 依赖 crate::wav::{SAMPLE_RATE, WavWriter} 与标准库数学运算
//! [OUTPUT]: 导出 10 款内置播客音效元数据（PADS，对应快捷键 1–0）及 48 kHz 立体声 WAV 合成器（ensure_pad_wav）
//! [POS]: podcast-core 的零资源播客音效合成模块，供录制台「音效」即时播放并写入音乐轨；用户可在设置里把任一格换成自己的音频
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

use std::f32::consts::PI;
use std::path::Path;

use crate::wav::{SAMPLE_RATE, WavWriter};

#[derive(Clone, Copy, Debug)]
pub struct SfxPad {
    pub id: &'static str,
    pub name: &'static str,
    pub duration_secs: f64,
}

pub const PADS: &[SfxPad] = &[
    SfxPad {
        id: "intro",
        name: "开场和弦",
        duration_secs: 2.6,
    },
    SfxPad {
        id: "transition",
        name: "转场拨弦",
        duration_secs: 1.35,
    },
    SfxPad {
        id: "chime",
        name: "重点叮咚",
        duration_secs: 1.15,
    },
    SfxPad {
        id: "applause",
        name: "掌声鼓励",
        duration_secs: 2.1,
    },
    SfxPad {
        id: "sting",
        name: "轻快提示",
        duration_secs: 0.9,
    },
    SfxPad {
        id: "woodblock",
        name: "木鱼敲点",
        duration_secs: 0.55,
    },
    SfxPad {
        id: "rimshot",
        name: "包袱鼓点",
        duration_secs: 1.4,
    },
    SfxPad {
        id: "whoosh",
        name: "嗖一下",
        duration_secs: 0.9,
    },
    SfxPad {
        id: "bell",
        name: "叮铃铃",
        duration_secs: 1.6,
    },
    SfxPad {
        id: "drumroll",
        name: "小鼓滚奏",
        duration_secs: 2.2,
    },
];

pub fn find_pad(id: &str) -> Option<SfxPad> {
    PADS.iter().copied().find(|pad| pad.id == id)
}

fn env_ad(t: f32, attack: f32, decay: f32) -> f32 {
    if t < 0.0 {
        return 0.0;
    }
    let a = if attack > 0.0 {
        (t / attack).min(1.0)
    } else {
        1.0
    };
    a * (-t / decay.max(1e-4)).exp()
}

fn lcg(seed: &mut u32) -> f32 {
    *seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
    ((*seed >> 8) as f32 / 8_388_608.0) - 1.0
}

fn render_samples(id: &str) -> Vec<f32> {
    let rate = SAMPLE_RATE as f32;
    let pad = find_pad(id).unwrap_or(PADS[2]);
    let frames = (pad.duration_secs * f64::from(SAMPLE_RATE)).round() as usize;
    let mut out = vec![0.0f32; frames * 2];

    match id {
        // Warm Rhodes-style Cmaj9 swell
        "intro" => {
            let notes: &[(f32, f32, f32)] = &[
                (261.63, 0.00, -0.35), // C4
                (329.63, 0.07, 0.35),  // E4
                (392.00, 0.14, -0.20), // G4
                (493.88, 0.21, 0.25),  // B4
                (587.33, 0.28, 0.00),  // D5
            ];
            for frame in 0..frames {
                let t = frame as f32 / rate;
                let mut l = 0.0f32;
                let mut r = 0.0f32;
                for &(freq, onset, pan) in notes {
                    let dt = t - onset;
                    if dt < 0.0 {
                        continue;
                    }
                    let e = env_ad(dt, 0.025, 0.85);
                    let s = (2.0 * PI * freq * dt).sin()
                        + 0.25 * (4.0 * PI * freq * dt).sin() * (-dt * 4.0).exp();
                    let sample = s * e * 0.14;
                    l += sample * (1.0 - pan).min(1.0);
                    r += sample * (1.0 + pan).min(1.0);
                }
                let fade = ((frames - frame) as f32 / (0.2 * rate)).min(1.0);
                out[frame * 2] = (l * fade).clamp(-0.9, 0.9);
                out[frame * 2 + 1] = (r * fade).clamp(-0.9, 0.9);
            }
        }
        // Rising pentatonic harp transition
        "transition" => {
            let notes: &[(f32, f32, f32)] = &[
                (392.00, 0.00, -0.4), // G4
                (440.00, 0.09, -0.2), // A4
                (523.25, 0.18, 0.0),  // C5
                (659.25, 0.27, 0.2),  // E5
                (783.99, 0.36, 0.4),  // G5
            ];
            for frame in 0..frames {
                let t = frame as f32 / rate;
                let mut l = 0.0f32;
                let mut r = 0.0f32;
                for &(freq, onset, pan) in notes {
                    let dt = t - onset;
                    if dt < 0.0 {
                        continue;
                    }
                    let e = env_ad(dt, 0.006, 0.32);
                    let s = (2.0 * PI * freq * dt).sin() + 0.35 * (4.0 * PI * freq * dt).sin();
                    let sample = s * e * 0.16;
                    l += sample * (1.0 - pan).min(1.0);
                    r += sample * (1.0 + pan).min(1.0);
                }
                out[frame * 2] = l.clamp(-0.9, 0.9);
                out[frame * 2 + 1] = r.clamp(-0.9, 0.9);
            }
        }
        // Studio bell chime (E5 -> B5)
        "chime" => {
            let notes: &[(f32, f32)] = &[(659.25, 0.0), (987.77, 0.11)];
            for frame in 0..frames {
                let t = frame as f32 / rate;
                let mut sum = 0.0f32;
                for &(freq, onset) in notes {
                    let dt = t - onset;
                    if dt < 0.0 {
                        continue;
                    }
                    let e = env_ad(dt, 0.004, 0.36);
                    sum += ((2.0 * PI * freq * dt).sin()
                        + 0.3 * (2.0 * PI * freq * 2.0 * dt).sin() * (-dt * 8.0).exp())
                        * e
                        * 0.26;
                }
                out[frame * 2] = sum.clamp(-0.9, 0.9);
                out[frame * 2 + 1] = sum.clamp(-0.9, 0.9);
            }
        }
        // Layered studio applause texture (multiple randomized clap bursts)
        "applause" => {
            let mut seed = 0x51A7_BEEFu32;
            let mut lp_l = 0.0f32;
            let mut lp_r = 0.0f32;
            // Generate clap burst timings
            let mut claps = Vec::with_capacity(48);
            for i in 0..48 {
                let onset = (i as f32 / 48.0) * 1.45 + (lcg(&mut seed).abs() * 0.08);
                let pan = lcg(&mut seed) * 0.7;
                claps.push((onset, pan));
            }
            for frame in 0..frames {
                let t = frame as f32 / rate;
                let global_env = (t / 0.18).min(1.0) * (((2.1 - t) / 0.65).clamp(0.0, 1.0));
                let mut l = 0.0f32;
                let mut r = 0.0f32;
                for &(onset, pan) in &claps {
                    let dt = t - onset;
                    if dt < 0.0 || dt > 0.09 {
                        continue;
                    }
                    let burst = env_ad(dt, 0.002, 0.022);
                    let n1 = lcg(&mut seed);
                    let n2 = lcg(&mut seed);
                    l += n1 * burst * (1.0 - pan).min(1.0);
                    r += n2 * burst * (1.0 + pan).min(1.0);
                }
                // Simple 1-pole lowpass + subtle high-mid warmth
                lp_l = lp_l * 0.72 + l * 0.28;
                lp_r = lp_r * 0.72 + r * 0.28;
                out[frame * 2] = ((l - lp_l * 0.5) * global_env * 0.16).clamp(-0.85, 0.85);
                out[frame * 2 + 1] = ((r - lp_r * 0.5) * global_env * 0.16).clamp(-0.85, 0.85);
            }
        }
        // Playful 3-note marimba sting
        "sting" => {
            let notes: &[(f32, f32)] = &[(523.25, 0.0), (659.25, 0.12), (783.99, 0.24)];
            for frame in 0..frames {
                let t = frame as f32 / rate;
                let mut sum = 0.0f32;
                for &(freq, onset) in notes {
                    let dt = t - onset;
                    if dt < 0.0 {
                        continue;
                    }
                    let e = env_ad(dt, 0.003, 0.18);
                    sum += (2.0 * PI * freq * dt).sin() * e * 0.28;
                }
                out[frame * 2] = sum.clamp(-0.9, 0.9);
                out[frame * 2 + 1] = sum.clamp(-0.9, 0.9);
            }
        }
        // 包袱鼓点：两下嗵嗵 + 一记镲（ba-dum-tss）
        "rimshot" => {
            let mut seed = 0x0B0D_7A55u32;
            let mut hp = 0.0f32;
            for frame in 0..frames {
                let t = frame as f32 / rate;
                let mut sum = 0.0f32;
                for &(freq, onset) in &[(180.0f32, 0.0f32), (140.0, 0.16)] {
                    let dt = t - onset;
                    if dt >= 0.0 {
                        // 音高下滑的鼓皮
                        let f = freq * (1.0 + 0.6 * (-dt * 30.0).exp());
                        sum += (2.0 * PI * f * dt).sin() * env_ad(dt, 0.002, 0.12) * 0.55;
                    }
                }
                let dt = t - 0.36;
                if dt >= 0.0 {
                    let noise = lcg(&mut seed);
                    hp = 0.6 * hp + 0.4 * noise;
                    sum += (noise - hp) * env_ad(dt, 0.002, 0.35) * 0.32;
                }
                out[frame * 2] = sum.clamp(-0.9, 0.9);
                out[frame * 2 + 1] = sum.clamp(-0.9, 0.9);
            }
        }
        // 嗖一下：噪声在左右声道间扫过，音色由暗到亮再收
        "whoosh" => {
            let mut seed = 0x5EED_F00Du32;
            let mut lp = 0.0f32;
            for frame in 0..frames {
                let t = frame as f32 / rate;
                let progress = t / pad.duration_secs as f32;
                let env = (PI * progress).sin().powf(1.6);
                let cutoff = 0.04 + 0.5 * (PI * progress).sin();
                lp += cutoff * (lcg(&mut seed) - lp);
                let pan = -0.8 + 1.6 * progress;
                let value = lp * env * 0.9;
                out[frame * 2] = (value * (1.0 - pan).min(1.0)).clamp(-0.9, 0.9);
                out[frame * 2 + 1] = (value * (1.0 + pan).min(1.0)).clamp(-0.9, 0.9);
            }
        }
        // 叮铃铃：前台铃那样的金属泛音，两下
        "bell" => {
            let partials: &[(f32, f32)] = &[(1.0, 1.0), (2.76, 0.5), (5.4, 0.25), (8.93, 0.12)];
            for frame in 0..frames {
                let t = frame as f32 / rate;
                let mut sum = 0.0f32;
                for onset in [0.0f32, 0.28] {
                    let dt = t - onset;
                    if dt < 0.0 {
                        continue;
                    }
                    for &(ratio, gain) in partials {
                        sum += (2.0 * PI * 1318.5 * ratio * dt).sin() * gain * env_ad(dt, 0.001, 0.55 / ratio.sqrt());
                    }
                }
                let value = sum * 0.14;
                out[frame * 2] = value.clamp(-0.9, 0.9);
                out[frame * 2 + 1] = value.clamp(-0.9, 0.9);
            }
        }
        // 小鼓滚奏：越滚越密越响，最后一记镲
        "drumroll" => {
            let mut seed = 0xD12D_0001u32;
            let mut hits = Vec::new();
            let mut at = 0.0f32;
            while at < 1.75 {
                hits.push(at);
                at += 0.09 - 0.05 * (at / 1.75);
            }
            let mut hp = 0.0f32;
            for frame in 0..frames {
                let t = frame as f32 / rate;
                let mut sum = 0.0f32;
                for &onset in &hits {
                    let dt = t - onset;
                    if (0.0..0.08).contains(&dt) {
                        let noise = lcg(&mut seed);
                        sum += (noise * 0.7 + (2.0 * PI * 220.0 * dt).sin() * 0.3) * env_ad(dt, 0.001, 0.03) * (0.25 + 0.5 * onset / 1.75);
                    }
                }
                let dt = t - 1.8;
                if dt >= 0.0 {
                    let noise = lcg(&mut seed);
                    hp = 0.55 * hp + 0.45 * noise;
                    sum += (noise - hp) * env_ad(dt, 0.002, 0.3) * 0.4;
                }
                out[frame * 2] = (sum * 0.6).clamp(-0.9, 0.9);
                out[frame * 2 + 1] = (sum * 0.6).clamp(-0.9, 0.9);
            }
        }
        // Crisp double woodblock tap
        _ => {
            let taps: &[(f32, f32)] = &[(820.0, 0.0), (1040.0, 0.14)];
            for frame in 0..frames {
                let t = frame as f32 / rate;
                let mut sum = 0.0f32;
                for &(freq, onset) in taps {
                    let dt = t - onset;
                    if dt < 0.0 {
                        continue;
                    }
                    let e = env_ad(dt, 0.001, 0.045);
                    sum += ((2.0 * PI * freq * dt).sin()
                        + 0.45 * (2.0 * PI * freq * 1.48 * dt).sin())
                        * e
                        * 0.3;
                }
                out[frame * 2] = sum.clamp(-0.9, 0.9);
                out[frame * 2 + 1] = sum.clamp(-0.9, 0.9);
            }
        }
    }
    out
}

/// Ensures the requested built-in pad WAV exists at `path` (48 kHz stereo float).
pub fn ensure_pad_wav(id: &str, path: &Path) -> anyhow::Result<SfxPad> {
    let pad = find_pad(id).ok_or_else(|| anyhow::anyhow!("未知音效垫 {id}"))?;
    if !path.is_file() {
        let samples = render_samples(pad.id);
        let mut writer = WavWriter::create(path, 2, SAMPLE_RATE)?;
        writer.write(&samples)?;
        writer.finish()?;
    }
    Ok(pad)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wav::AudioAsset;

    #[test]
    fn synthesizes_all_builtin_pads_as_valid_stereo_wav() {
        let dir = tempfile::tempdir().unwrap();
        for pad in PADS {
            let path = dir.path().join(format!("sfx-{}.wav", pad.id));
            ensure_pad_wav(pad.id, &path).unwrap();
            let asset = AudioAsset::open(&path).unwrap();
            assert_eq!(asset.channels(), 2);
            assert_eq!(asset.sample_rate(), SAMPLE_RATE);
            assert!((asset.duration() - pad.duration_secs).abs() < 0.02);
        }
    }
}
