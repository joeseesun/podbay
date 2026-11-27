/**
 * [INPUT]: 依赖 wav::AudioAsset 的随机读取 read_mono；依赖 model::Word 的逐字时间
 * [OUTPUT]: 导出 Voiceprint 特征、VoiceSource 输入与 analyze 纯函数
 * [POS]: 声纹画（PRODUCT.md §8.2）的特征层。只产出确定性的数字，不画图；画由前端 lib/voiceprint.ts 完成
 *        三类特征：能量轮廓、说话人交替节奏、音高分布。同一输入永远得到同一输出
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use serde::{Deserialize, Serialize};

use crate::model::Word;
use crate::wav::AudioAsset;

/* ============================== 常量 ============================== */

/// 能量轮廓的时间分箱数。缩略图与 1600px 导出共用一份
pub const ENERGY_BINS: usize = 96;
/// 音高直方图分箱数，覆盖 60–400 Hz 的对数刻度
pub const PITCH_BINS: usize = 24;
/// 每个时间分箱、每条音轨的探测窗数。探测而非全量扫描，一小时节目也只读几 MB
const PROBES_PER_BIN: usize = 6;
/// 探测窗长度（帧）。48 kHz 下约 43 ms，足够容纳两个 60 Hz 周期
const PROBE_FRAMES: usize = 2048;
/// 音高估计的目标采样率。降采样后自相关的运算量降为 1/16
const PITCH_RATE: f32 = 12_000.0;
const PITCH_MIN_HZ: f32 = 60.0;
const PITCH_MAX_HZ: f32 = 400.0;
/// 归一化自相关峰值低于此值视为清音或噪声，不计入音高分布
const VOICED_CORRELATION: f32 = 0.55;
/// 能量映射区间：-60 dBFS → 0，-12 dBFS → 1
const FLOOR_DB: f32 = -60.0;
const CEIL_DB: f32 = -12.0;
/// 低于此归一化能量的分箱算静音，没有说话人
const SILENT: f32 = 0.08;
/// turns 中表示「此处无人说话」的值
pub const NOBODY: u8 = 255;

/* ============================== 数据 ============================== */

/// 声纹画的全部输入。前端只依赖这份结构，不再读音频
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Voiceprint {
    /// 录音时间轴总长（秒）
    pub duration: f64,
    /// 每个分箱的归一化能量 0..1，取各轨最大值
    pub energy: Vec<f32>,
    /// 每个分箱的主说话人（音轨序号，按 sources 顺序）；NOBODY 表示静音
    pub turns: Vec<u8>,
    /// 音高直方图，总和为 1；全清音时全零
    pub pitch: Vec<f32>,
    /// 有声音的说话人数
    pub speakers: u8,
    /// 逐字统计的说话人交替次数
    pub switches: u32,
}

/// 一条人声轨：音频、在录音时间轴上的起点、逐字稿
pub struct VoiceSource<'a> {
    pub asset: &'a AudioAsset,
    pub offset: f64,
    pub words: &'a [Word],
}

/* ============================== 分析 ============================== */

pub fn analyze(sources: &[VoiceSource], duration: f64) -> Voiceprint {
    let speakers = sources.len().min(usize::from(NOBODY));
    let mut energy = vec![0.0f32; ENERGY_BINS];
    let mut turns = vec![NOBODY; ENERGY_BINS];
    let mut pitch = vec![0.0f32; PITCH_BINS];
    let mut heard = vec![false; speakers];
    if duration <= 0.0 || speakers == 0 {
        return Voiceprint { duration: duration.max(0.0), energy, turns, pitch, speakers: 0, switches: 0 };
    }

    let bin_seconds = duration / ENERGY_BINS as f64;
    let mut window = vec![0.0f32; PROBE_FRAMES];
    let mut per_track = vec![0.0f32; speakers];
    let speech = word_seconds(sources, duration);

    for (bin, slot) in energy.iter_mut().enumerate() {
        for (track, source) in sources.iter().take(speakers).enumerate() {
            let rate = f64::from(source.asset.sample_rate());
            let mut loudest = 0.0f32;
            for probe in 0..PROBES_PER_BIN {
                // 探测点均匀落在分箱内部，避开边界，保证确定性
                let at = (bin as f64 + (probe as f64 + 0.5) / PROBES_PER_BIN as f64) * bin_seconds;
                let start = ((at - source.offset) * rate).round() as i64 - (PROBE_FRAMES / 2) as i64;
                source.asset.read_mono(start, &mut window);
                let level = rms(&window);
                loudest = loudest.max(level);
                if level > 0.0
                    && to_unit(level) > SILENT
                    && let Some(hz) = estimate_pitch(&window, source.asset.sample_rate())
                {
                    pitch[pitch_bin(hz)] += 1.0;
                }
            }
            per_track[track] = to_unit(loudest);
        }
        let loudest = per_track.iter().copied().fold(0.0f32, f32::max);
        *slot = round3(loudest);
        if loudest <= SILENT {
            continue;
        }
        // 有逐字稿时按说话时长判定主说话人，否则按能量
        let by_words = speech.get(bin).filter(|row| row.iter().any(|seconds| *seconds > 0.0));
        let who = match by_words {
            Some(row) => argmax(row),
            None => argmax(&per_track),
        };
        turns[bin] = who as u8;
        heard[who] = true;
    }

    let total: f32 = pitch.iter().sum();
    if total > 0.0 {
        for value in &mut pitch {
            *value = round3(*value / total);
        }
    }

    Voiceprint {
        duration,
        energy,
        turns,
        pitch,
        speakers: heard.iter().filter(|seen| **seen).count() as u8,
        switches: switches(sources),
    }
}

/* ============================== 工具 ============================== */

fn rms(window: &[f32]) -> f32 {
    if window.is_empty() {
        return 0.0;
    }
    (window.iter().map(|value| value * value).sum::<f32>() / window.len() as f32).sqrt()
}

fn to_unit(level: f32) -> f32 {
    if level <= 0.0 {
        return 0.0;
    }
    let db = 20.0 * level.log10();
    ((db - FLOOR_DB) / (CEIL_DB - FLOOR_DB)).clamp(0.0, 1.0)
}

/// 三位小数，让序列化结果跨平台逐字节一致
fn round3(value: f32) -> f32 {
    (value * 1000.0).round() / 1000.0
}

fn argmax(values: &[f32]) -> usize {
    let mut best = 0;
    for (index, value) in values.iter().enumerate() {
        if *value > values[best] {
            best = index;
        }
    }
    best
}

fn pitch_bin(hz: f32) -> usize {
    let span = (PITCH_MAX_HZ / PITCH_MIN_HZ).ln();
    let position = (hz / PITCH_MIN_HZ).ln() / span;
    ((position * PITCH_BINS as f32) as usize).min(PITCH_BINS - 1)
}

/// 降采样后做归一化自相关，返回基频；清音返回 None
fn estimate_pitch(window: &[f32], sample_rate: u32) -> Option<f32> {
    let factor = ((sample_rate as f32 / PITCH_RATE).round() as usize).max(1);
    let rate = sample_rate as f32 / factor as f32;
    let reduced: Vec<f32> = window
        .chunks_exact(factor)
        .map(|chunk| chunk.iter().sum::<f32>() / factor as f32)
        .collect();
    let mean = reduced.iter().sum::<f32>() / reduced.len().max(1) as f32;
    let centered: Vec<f32> = reduced.iter().map(|value| value - mean).collect();
    let energy: f32 = centered.iter().map(|value| value * value).sum();
    if energy <= 1e-9 {
        return None;
    }
    let min_lag = (rate / PITCH_MAX_HZ).floor() as usize;
    let max_lag = ((rate / PITCH_MIN_HZ).ceil() as usize).min(centered.len() / 2);
    let mut best_lag = 0;
    let mut best = 0.0f32;
    for lag in min_lag.max(1)..=max_lag {
        let mut sum = 0.0f32;
        for index in 0..centered.len() - lag {
            sum += centered[index] * centered[index + lag];
        }
        // 按重叠长度归一化，抵消长滞后天然偏小的偏差
        let score = sum / energy * centered.len() as f32 / (centered.len() - lag) as f32;
        if score > best {
            best = score;
            best_lag = lag;
        }
    }
    (best >= VOICED_CORRELATION && best_lag > 0).then(|| rate / best_lag as f32)
}

/// 每个分箱里各轨的说话秒数（只算未剪的字）
fn word_seconds(sources: &[VoiceSource], duration: f64) -> Vec<Vec<f32>> {
    let bin_seconds = duration / ENERGY_BINS as f64;
    let mut out = vec![vec![0.0f32; sources.len()]; ENERGY_BINS];
    for (track, source) in sources.iter().enumerate() {
        for word in source.words.iter().filter(|word| !word.deleted) {
            let start = source.offset + word.start;
            let end = source.offset + word.end.max(word.start);
            let mut bin = ((start / bin_seconds) as usize).min(ENERGY_BINS - 1);
            let mut cursor = start;
            while cursor < end && bin < ENERGY_BINS {
                let edge = ((bin + 1) as f64 * bin_seconds).min(end);
                out[bin][track] += (edge - cursor).max(0.0) as f32;
                cursor = edge;
                bin += 1;
            }
        }
    }
    out
}

/// 把所有未剪的字按开始时间合流，数相邻两字换人的次数
fn switches(sources: &[VoiceSource]) -> u32 {
    let mut stream: Vec<(f64, usize)> = sources
        .iter()
        .enumerate()
        .flat_map(|(track, source)| {
            source
                .words
                .iter()
                .filter(|word| !word.deleted)
                .map(move |word| (source.offset + word.start, track))
        })
        .collect();
    stream.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
    stream.windows(2).filter(|pair| pair[0].1 != pair[1].1).count() as u32
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wav::{SAMPLE_RATE, write_wav};

    fn tone(hz: f32, seconds: f32, gain: f32, silent_from: f32) -> Vec<f32> {
        let rate = SAMPLE_RATE as f32;
        (0..(seconds * rate) as usize)
            .map(|frame| {
                let t = frame as f32 / rate;
                if t >= silent_from { 0.0 } else { gain * (std::f32::consts::TAU * hz * t).sin() }
            })
            .collect()
    }

    fn asset(dir: &tempfile::TempDir, name: &str, samples: &[f32]) -> AudioAsset {
        let path = dir.path().join(name);
        write_wav(&path, samples, 1, SAMPLE_RATE).unwrap();
        AudioAsset::open(&path).unwrap()
    }

    fn word(start: f64, end: f64) -> Word {
        Word { text: "字".into(), start, end, deleted: false, filler: None }
    }

    #[test]
    fn same_input_gives_identical_features() {
        let dir = tempfile::tempdir().unwrap();
        let a = asset(&dir, "a.wav", &tone(140.0, 6.0, 0.3, 3.0));
        let b = asset(&dir, "b.wav", &tone(220.0, 6.0, 0.2, 6.0));
        let words_a = vec![word(0.2, 0.6), word(0.7, 1.2)];
        let words_b = vec![word(3.2, 3.8)];
        let sources = [
            VoiceSource { asset: &a, offset: 0.0, words: &words_a },
            VoiceSource { asset: &b, offset: 0.0, words: &words_b },
        ];
        let first = analyze(&sources, 6.0);
        let second = analyze(&sources, 6.0);
        assert_eq!(first, second);
        assert_eq!(serde_json::to_string(&first).unwrap(), serde_json::to_string(&second).unwrap());
        assert_eq!(first.energy.len(), ENERGY_BINS);
        assert_eq!(first.pitch.len(), PITCH_BINS);
        assert_eq!(first.switches, 1);
        assert_eq!(first.speakers, 2);
    }

    #[test]
    fn pitch_lands_near_the_tone() {
        let dir = tempfile::tempdir().unwrap();
        let a = asset(&dir, "a.wav", &tone(150.0, 4.0, 0.3, 4.0));
        let sources = [VoiceSource { asset: &a, offset: 0.0, words: &[] }];
        let print = analyze(&sources, 4.0);
        let peak = argmax(&print.pitch);
        assert_eq!(peak, pitch_bin(150.0));
        assert!((print.pitch.iter().sum::<f32>() - 1.0).abs() < 0.01);
    }

    #[test]
    fn silence_has_nobody_and_quiet_energy() {
        let dir = tempfile::tempdir().unwrap();
        let a = asset(&dir, "a.wav", &tone(150.0, 4.0, 0.3, 2.0));
        let sources = [VoiceSource { asset: &a, offset: 0.0, words: &[] }];
        let print = analyze(&sources, 4.0);
        assert_eq!(print.turns[0], 0);
        assert_eq!(print.turns[ENERGY_BINS - 1], NOBODY);
        assert!(print.energy[0] > 0.5);
        assert!(print.energy[ENERGY_BINS - 1] < SILENT);
    }

    #[test]
    fn empty_project_is_blank() {
        let print = analyze(&[], 0.0);
        assert_eq!(print.speakers, 0);
        assert!(print.energy.iter().all(|value| *value == 0.0));
    }
}
