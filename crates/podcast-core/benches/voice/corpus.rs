//! [INPUT]: 依赖 dsp 的 Rng/Biquad/convolve/响度工具；依赖 podcast_core::ffmpeg 解码 `say` 输出；依赖 podcast_core::wav 读写 WAV；依赖 macOS `say` 合成中文干净人声
//! [OUTPUT]: 导出 Case（一段测试录音的描述）、build（生成 10 段合成劣化录音）、real_cases（接入真实录音目录）
//! [POS]: 听感基准的语料层。只负责「造题」，不碰候选与指标。每段 = 输入 WAV + 干净参考 WAV + 构造方法说明
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

use std::path::{Path, PathBuf};
use std::process::Command;

use anyhow::{Context, bail};
use podcast_core::ffmpeg;
use podcast_core::wav::{AudioAsset, SAMPLE_RATE, write_wav};

use crate::dsp::{self, Biquad, RATE, Rng};

/// 全部劣化的根种子。改它等于换一套题，基线数据要重跑。
pub const SEED: u64 = 20_261_127;
/// 干净人声与多数劣化输入的响度（家庭录音的典型电平）。
const INPUT_LUFS: f64 = -23.0;
const VOICE_A: &str = "Tingting";
const VOICE_B: &str = "Meijia";
const SENTENCES: [&str; 6] = [
    "欢迎收听本期节目，我是主持人。",
    "今天我们聊一聊，在家录播客，怎样才能让声音听起来更专业。",
    "很多人以为，买一支贵的麦克风就够了，其实房间和说话习惯更重要。",
    "比如空调的嗡嗡声、桌面的回声，还有离麦太近时的喷麦，都会让听众分心。",
    "所以我们做了这套测试，用同样的内容，对比不同的处理方法。",
    "希望下一次你按下录音键的时候，心里更有底。",
];
const LEAD_SECONDS: f64 = 1.0;
const GAP_SECONDS: f64 = 0.6;

pub struct Case {
    pub id: String,
    pub label: String,
    pub method: String,
    pub input: PathBuf,
    /// 干净参考。真实录音没有参考时为 None，失真类指标留空。
    pub reference: Option<PathBuf>,
}

// ------------------------------------------------------------------
// 干净素材：逐句合成，句间留静音，便于测底噪与定位喷麦
// ------------------------------------------------------------------

struct Material {
    /// 主持人（VOICE_A）全段，已到 INPUT_LUFS。
    clean: Vec<f32>,
    /// 每句在 clean 里的 [起, 止) 采样区间。
    spans: Vec<(usize, usize)>,
    /// 两人交替（A 正常、B 低 15 dB），已到 INPUT_LUFS。
    duet: Vec<f32>,
}

fn synth(ffmpeg: &Path, voice: &str, text: &str, cache: &Path) -> anyhow::Result<Vec<f32>> {
    if cache.is_file() {
        return Ok(AudioAsset::open(cache)?.mono_samples());
    }
    let aiff = cache.with_extension("aiff");
    let status = Command::new("say")
        .args(["-v", voice, "-o"])
        .arg(&aiff)
        .arg(text)
        .status()
        .context("无法启动 macOS say（合成干净人声需要它）")?;
    if !status.success() {
        bail!("say 合成失败（音色 {voice} 未安装？）");
    }
    let mut samples = ffmpeg::decode_f32(ffmpeg, &aiff, SAMPLE_RATE)?;
    let _ = std::fs::remove_file(&aiff);
    let first = samples.iter().position(|v| v.abs() > 1e-4).unwrap_or(0);
    let last = samples.iter().rposition(|v| v.abs() > 1e-4).map_or(0, |i| i + 1);
    samples = samples[first..last.max(first)].to_vec();
    write_wav(cache, &samples, 1, SAMPLE_RATE)?;
    Ok(samples)
}

fn assemble(clips: &[&[f32]]) -> (Vec<f32>, Vec<(usize, usize)>) {
    let lead = (LEAD_SECONDS * RATE as f64) as usize;
    let gap = (GAP_SECONDS * RATE as f64) as usize;
    let mut out = vec![0.0; lead];
    let mut spans = Vec::new();
    for (index, clip) in clips.iter().enumerate() {
        if index > 0 {
            out.extend(std::iter::repeat_n(0.0, gap));
        }
        spans.push((out.len(), out.len() + clip.len()));
        out.extend_from_slice(clip);
    }
    out.extend(std::iter::repeat_n(0.0, lead));
    (out, spans)
}

fn material(ffmpeg: &Path, cache: &Path) -> anyhow::Result<Material> {
    std::fs::create_dir_all(cache)?;
    let mut a = Vec::new();
    let mut b = Vec::new();
    for (index, text) in SENTENCES.iter().enumerate() {
        a.push(synth(ffmpeg, VOICE_A, text, &cache.join(format!("a_{index:02}.wav")))?);
        b.push(synth(ffmpeg, VOICE_B, text, &cache.join(format!("b_{index:02}.wav")))?);
    }
    let refs: Vec<&[f32]> = a.iter().map(Vec::as_slice).collect();
    let (mut clean, spans) = assemble(&refs);
    dsp::gain_to_lufs(&mut clean, INPUT_LUFS);
    // 两人交替：偶数句 A、奇数句 B，B 先与 A 同响度再压低 15 dB
    let quiet = 10f32.powf(-15.0 / 20.0);
    let level_a = dsp::integrated_lufs(&a.concat()).unwrap_or(INPUT_LUFS);
    let level_b = dsp::integrated_lufs(&b.concat()).unwrap_or(INPUT_LUFS);
    let match_b = 10f64.powf((level_a - level_b) / 20.0) as f32 * quiet;
    let b_scaled: Vec<Vec<f32>> = b
        .iter()
        .map(|clip| clip.iter().map(|v| v * match_b).collect())
        .collect();
    let turns: Vec<&[f32]> = (0..SENTENCES.len())
        .map(|i| if i % 2 == 0 { a[i].as_slice() } else { b_scaled[i].as_slice() })
        .collect();
    let (mut duet, _) = assemble(&turns);
    dsp::gain_to_lufs(&mut duet, INPUT_LUFS);
    Ok(Material { clean, spans, duet })
}

/// 干净源的指纹（FNV-1a over f32 bits）。`say` 随系统版本变化时，指纹会变。
pub fn fingerprint(path: &Path) -> anyhow::Result<String> {
    let samples = AudioAsset::open(path)?.mono_samples();
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for value in samples {
        for byte in value.to_bits().to_le_bytes() {
            hash ^= u64::from(byte);
            hash = hash.wrapping_mul(0x0100_0000_01b3);
        }
    }
    Ok(format!("{hash:016x}"))
}

// ------------------------------------------------------------------
// 噪声与混合工具
// ------------------------------------------------------------------

/// 语音段 RMS：只算高于 −50 dBFS 的 20 ms 帧。
fn speech_rms(signal: &[f32]) -> f64 {
    let active: Vec<f64> = signal
        .chunks(dsp::FRAME)
        .map(dsp::mean_square)
        .filter(|ms| dsp::db(*ms) > -50.0)
        .collect();
    (active.iter().sum::<f64>() / active.len().max(1) as f64).sqrt()
}

/// 按给定信噪比叠加噪声（噪声 RMS 相对语音段 RMS）。
fn add_noise(signal: &[f32], noise: &[f32], snr_db: f64) -> Vec<f32> {
    let noise_rms = dsp::mean_square(noise).sqrt().max(1e-12);
    let scale = (speech_rms(signal) / noise_rms * 10f64.powf(-snr_db / 20.0)) as f32;
    signal.iter().zip(noise).map(|(s, n)| s + n * scale).collect()
}

fn white(len: usize, rng: &mut Rng) -> Vec<f32> {
    (0..len).map(|_| rng.gauss() as f32).collect()
}

/// Paul Kellet 经济型粉红噪声。
fn pink(len: usize, rng: &mut Rng) -> Vec<f32> {
    let (mut b0, mut b1, mut b2) = (0.0, 0.0, 0.0);
    (0..len)
        .map(|_| {
            let w = rng.gauss();
            b0 = 0.99765 * b0 + w * 0.099_046;
            b1 = 0.963 * b1 + w * 0.296_516_4;
            b2 = 0.57 * b2 + w * 1.052_691_3;
            (b0 + b1 + b2 + w * 0.1848) as f32
        })
        .collect()
}

fn to_lufs(mut signal: Vec<f32>, target: f64) -> Vec<f32> {
    dsp::gain_to_lufs(&mut signal, target);
    signal
}

// ------------------------------------------------------------------
// 10 种劣化：每种返回（输入，参考）
// ------------------------------------------------------------------

type Degrade = fn(&Material, &mut Rng) -> (Vec<f32>, Vec<f32>);

struct Spec {
    id: &'static str,
    label: &'static str,
    method: &'static str,
    degrade: Degrade,
}

const SPECS: [Spec; 10] = [
    Spec {
        id: "01-aircon",
        label: "空调底噪",
        method: "粉红噪声 + 泄漏积分棕噪声（各半），整体 3 kHz 低通，SNR 12 dB（相对语音段 RMS），输入 −23 LUFS",
        degrade: aircon,
    },
    Spec {
        id: "02-reverb",
        label: "空旷房间混响",
        method: "合成房间脉冲响应：直达声 + 6 条早期反射（6–41 ms）+ RT60 0.9 s 指数衰减高斯尾（5 kHz 低通），FFT 卷积；参考为干声",
        degrade: reverb,
    },
    Spec {
        id: "03-laptop",
        label: "笔记本麦",
        method: "1.2 ms 桌面反射梳状（0.45）、250 Hz 高通×2、7 kHz 低通×2、2.5 kHz +6 dB 箱音；风扇噪声（1.5 kHz 带通白噪 + 185 Hz 啸叫）SNR 18 dB；输入 −30 LUFS（偏小）",
        degrade: laptop,
    },
    Spec {
        id: "04-bluetooth",
        label: "蓝牙耳机窄带",
        method: "白噪 SNR 35 dB → 300 Hz 高通×2、3.4 kHz 低通×4 → 抽取到 8 kHz → μ-law 8 bit 量化 → 零阶保持升回 48 kHz → 3.6 kHz 低通×4",
        degrade: bluetooth,
    },
    Spec {
        id: "05-plosive",
        label: "喷麦",
        method: "每句句首与句中各一个 80 ms 低频冲击（150 Hz 低通噪声 + 40 Hz 正弦，2 ms 起音、18 ms 衰减），峰值 0.8 FS，起点随机抖动 0–30 ms",
        degrade: plosive,
    },
    Spec {
        id: "06-levels",
        label: "两人音量悬殊",
        method: "主持人（Tingting）与嘉宾（Meijia）逐句交替，嘉宾先对齐响度再压低 15 dB；参考即同一对话（无噪），叠加 −70 dB 粉红底噪",
        degrade: levels,
    },
    Spec {
        id: "07-clipping",
        label: "削波",
        method: "−23 LUFS 干净人声放大到峰值 4.0（过载 12 dB）后硬削波到 ±1.0",
        degrade: clipping,
    },
    Spec {
        id: "08-hum",
        label: "电源哼声",
        method: "50 Hz 基频 + 2–8 次谐波（幅度 1/k^0.8，奇次谐波 ×1.5，随机相位），SNR 22 dB",
        degrade: hum,
    },
    Spec {
        id: "09-sibilance",
        label: "齿音重",
        method: "6.5 kHz 峰值 EQ +12 dB（Q 1.2）+ 9 kHz 高架 +4 dB，再回到 −23 LUFS",
        degrade: sibilance,
    },
    Spec {
        id: "10-clean",
        label: "干净专业麦",
        method: "干净人声 + SNR 60 dB 粉红底噪，−23 LUFS。用于检验「不产生可闻劣化」",
        degrade: clean,
    },
];

fn aircon(m: &Material, rng: &mut Rng) -> (Vec<f32>, Vec<f32>) {
    let len = m.clean.len();
    let pink = pink(len, rng);
    let mut brown_state = 0.0f64;
    let mut noise: Vec<f32> = pink
        .iter()
        .map(|p| {
            brown_state = brown_state * 0.995 + rng.gauss() * 0.1;
            *p + brown_state as f32
        })
        .collect();
    dsp::filter(&mut noise, &[Biquad::lowpass(3000.0, 0.707)]);
    let input = to_lufs(add_noise(&m.clean, &noise, 12.0), INPUT_LUFS);
    (input, m.clean.clone())
}

fn reverb(m: &Material, rng: &mut Rng) -> (Vec<f32>, Vec<f32>) {
    let rt60 = 0.9;
    let len = (1.1 * RATE as f64) as usize;
    let mut tail = vec![0.0f32; len];
    let onset = RATE / 50;
    for (index, value) in tail.iter_mut().enumerate().skip(onset) {
        let t = index as f64 / RATE as f64;
        *value = (rng.gauss() * 0.25 * (-6.908 * t / rt60).exp()) as f32;
    }
    dsp::filter(&mut tail, &[Biquad::lowpass(5000.0, 0.707)]);
    tail[0] += 1.0;
    for (ms, gain) in [(6.3, 0.55), (11.7, -0.45), (17.9, 0.38), (23.1, -0.32), (31.4, 0.27), (41.0, 0.2)] {
        tail[(ms * RATE as f64 / 1000.0) as usize] += gain;
    }
    let wet = dsp::convolve(&m.clean, &tail);
    (to_lufs(wet, INPUT_LUFS), m.clean.clone())
}

fn laptop(m: &Material, rng: &mut Rng) -> (Vec<f32>, Vec<f32>) {
    let delay = 58;
    let mut shaped: Vec<f32> = (0..m.clean.len())
        .map(|i| m.clean[i] + if i >= delay { 0.45 * m.clean[i - delay] } else { 0.0 })
        .collect();
    dsp::filter(
        &mut shaped,
        &[
            Biquad::highpass(250.0, 0.707),
            Biquad::highpass(250.0, 0.707),
            Biquad::lowpass(7000.0, 0.707),
            Biquad::lowpass(7000.0, 0.707),
            Biquad::peaking(2500.0, 1.0, 6.0),
        ],
    );
    let mut fan = white(shaped.len(), rng);
    dsp::filter(&mut fan, &[Biquad::bandpass(1500.0, 0.7)]);
    let fan_rms = dsp::mean_square(&fan).sqrt() as f32;
    for (index, value) in fan.iter_mut().enumerate() {
        let t = index as f64 / RATE as f64;
        *value += fan_rms * 0.5 * (std::f64::consts::TAU * 185.0 * t).sin() as f32;
    }
    (to_lufs(add_noise(&shaped, &fan, 18.0), -30.0), m.clean.clone())
}

fn bluetooth(m: &Material, rng: &mut Rng) -> (Vec<f32>, Vec<f32>) {
    let noise = white(m.clean.len(), rng);
    let mut band = add_noise(&m.clean, &noise, 35.0);
    let lp = |freq| [Biquad::lowpass(freq, 0.707); 4];
    dsp::filter(&mut band, &[Biquad::highpass(300.0, 0.707), Biquad::highpass(300.0, 0.707)]);
    dsp::filter(&mut band, &lp(3400.0));
    let mu = 255.0f32;
    let factor = 6;
    let mut held = Vec::with_capacity(band.len());
    for chunk in band.chunks(factor) {
        // μ-law 压扩 + 8 bit（每侧 128 级）量化，模拟窄带语音编码的颗粒感
        let x = (chunk[0] * 2.0).clamp(-1.0, 1.0);
        let compressed = x.signum() * (1.0 + mu * x.abs()).ln() / (1.0 + mu).ln();
        let quantized = (compressed * 127.0).round() / 127.0;
        let expanded = quantized.signum() * ((1.0 + mu).powf(quantized.abs()) - 1.0) / mu / 2.0;
        held.extend(std::iter::repeat_n(expanded, chunk.len()));
    }
    dsp::filter(&mut held, &lp(3600.0));
    (to_lufs(held, INPUT_LUFS), m.clean.clone())
}

fn plosive(m: &Material, rng: &mut Rng) -> (Vec<f32>, Vec<f32>) {
    let mut input = m.clean.clone();
    let burst_len = RATE * 80 / 1000;
    for (start, end) in &m.spans {
        for at in [*start, start + (end - start) * 45 / 100] {
            let at = at + (rng.uniform() * 0.03 * RATE as f64) as usize;
            let mut body = white(burst_len, rng);
            dsp::filter(&mut body, &[Biquad::lowpass(150.0, 0.707), Biquad::lowpass(150.0, 0.707)]);
            let body_peak = dsp::peak(&body).max(1e-6);
            let mut burst: Vec<f32> = body
                .iter()
                .enumerate()
                .map(|(i, v)| {
                    let t = i as f64 / RATE as f64;
                    let env = (1.0 - (-t / 0.002).exp()) * (-t / 0.018).exp();
                    let tone = (std::f64::consts::TAU * 40.0 * t).sin();
                    ((f64::from(*v / body_peak) * 0.6 + tone) * env) as f32
                })
                .collect();
            let scale = 0.8 / dsp::peak(&burst).max(1e-6);
            burst.iter_mut().for_each(|v| *v *= scale);
            for (dst, src) in input.iter_mut().skip(at).zip(&burst) {
                *dst += src;
            }
        }
    }
    (input, m.clean.clone())
}

fn levels(m: &Material, rng: &mut Rng) -> (Vec<f32>, Vec<f32>) {
    let noise = pink(m.duet.len(), rng);
    let noise_rms = dsp::mean_square(&noise).sqrt().max(1e-12) as f32;
    let scale = 10f32.powf(-70.0 / 20.0) / noise_rms;
    let input = m.duet.iter().zip(&noise).map(|(s, n)| s + n * scale).collect();
    (input, m.duet.clone())
}

fn clipping(m: &Material, _rng: &mut Rng) -> (Vec<f32>, Vec<f32>) {
    let gain = 4.0 / dsp::peak(&m.clean).max(1e-6);
    let input = m.clean.iter().map(|v| (v * gain).clamp(-1.0, 1.0)).collect();
    (input, m.clean.clone())
}

fn hum(m: &Material, rng: &mut Rng) -> (Vec<f32>, Vec<f32>) {
    let harmonics: Vec<(f64, f64, f64)> = (1..=8)
        .map(|k| {
            let odd = if k % 2 == 1 && k >= 3 { 1.5 } else { 1.0 };
            let amplitude = odd / f64::from(k).powf(0.8);
            (50.0 * f64::from(k), amplitude, rng.uniform() * std::f64::consts::TAU)
        })
        .collect();
    let noise: Vec<f32> = (0..m.clean.len())
        .map(|i| {
            let t = i as f64 / RATE as f64;
            harmonics
                .iter()
                .map(|(f, a, phase)| a * (std::f64::consts::TAU * f * t + phase).sin())
                .sum::<f64>() as f32
        })
        .collect();
    (to_lufs(add_noise(&m.clean, &noise, 22.0), INPUT_LUFS), m.clean.clone())
}

fn sibilance(m: &Material, _rng: &mut Rng) -> (Vec<f32>, Vec<f32>) {
    let mut input = m.clean.clone();
    dsp::filter(&mut input, &[Biquad::peaking(6500.0, 1.2, 12.0), Biquad::high_shelf(9000.0, 4.0)]);
    (to_lufs(input, INPUT_LUFS), m.clean.clone())
}

fn clean(m: &Material, rng: &mut Rng) -> (Vec<f32>, Vec<f32>) {
    let noise = pink(m.clean.len(), rng);
    (to_lufs(add_noise(&m.clean, &noise, 60.0), INPUT_LUFS), m.clean.clone())
}

// ------------------------------------------------------------------
// 对外入口
// ------------------------------------------------------------------

/// 生成 10 段合成录音到 `dir`。`say` 输出缓存在 `dir/source/`，劣化每次重算。
pub fn build(ffmpeg: &Path, dir: &Path, only: Option<&[String]>) -> anyhow::Result<Vec<Case>> {
    let material = material(ffmpeg, &dir.join("source"))?;
    let mut cases = Vec::new();
    for (index, spec) in SPECS.iter().enumerate() {
        if only.is_some_and(|ids| !ids.iter().any(|id| spec.id.contains(id.as_str()))) {
            continue;
        }
        let mut rng = Rng::new(SEED + index as u64);
        let (input, reference) = (spec.degrade)(&material, &mut rng);
        let input_path = dir.join(format!("{}.wav", spec.id));
        let reference_path = dir.join(format!("{}.ref.wav", spec.id));
        write_wav(&input_path, &input, 1, SAMPLE_RATE)?;
        write_wav(&reference_path, &reference, 1, SAMPLE_RATE)?;
        cases.push(Case {
            id: spec.id.to_string(),
            label: spec.label.to_string(),
            method: spec.method.to_string(),
            input: input_path,
            reference: Some(reference_path),
        });
    }
    Ok(cases)
}

/// 真实录音：`dir` 下每个 `<名>.wav`（或 ffmpeg 能读的音频）成一段，同名 `<名>.ref.wav` 作参考（可选）。
pub fn real_cases(ffmpeg: &Path, dir: &Path, work: &Path) -> anyhow::Result<Vec<Case>> {
    std::fs::create_dir_all(work)?;
    let mut entries: Vec<PathBuf> = std::fs::read_dir(dir)
        .with_context(|| format!("读不到真实录音目录: {}", dir.display()))?
        .filter_map(|entry| entry.ok().map(|e| e.path()))
        .filter(|path| path.is_file())
        .filter(|path| !path.to_string_lossy().ends_with(".ref.wav"))
        .collect();
    entries.sort();
    let mut cases = Vec::new();
    for path in entries {
        let stem = path.file_stem().unwrap_or_default().to_string_lossy().to_string();
        let id = format!("real-{stem}");
        let input = work.join(format!("{id}.wav"));
        if ffmpeg::decode_to_wav(ffmpeg, &path, &input, 1).is_err() {
            continue;
        }
        let ref_source = path.with_file_name(format!("{stem}.ref.wav"));
        let reference = if ref_source.is_file() {
            let target = work.join(format!("{id}.ref.wav"));
            ffmpeg::decode_to_wav(ffmpeg, &ref_source, &target, 1)?;
            Some(target)
        } else {
            None
        };
        cases.push(Case {
            id,
            label: format!("真实录音 {stem}"),
            method: format!("真实录音 `{}`", path.display()),
            input,
            reference,
        });
    }
    Ok(cases)
}
