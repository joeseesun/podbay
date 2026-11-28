/**
 * [INPUT]: 依赖 model::{Project, Track, TrackKind, VoicePart, PartSource, db_to_gain}、timeline::Timeline 与 wav::{AudioAsset, WavWriter}
 * [OUTPUT]: 导出 Mixer、MixState、Monitor、frames 与 render_to_wav
 * [POS]: podcast-core 的 48 kHz 多轨混音器。播放器与导出共用 render，所以试听即成片。
 *        Monitor 只影响试听：Product 听成片设置，Original 听原声，Removed 听原声减降噪结果（被拿掉的声音）。
 *        人声轨按 VoicePart 拆成片段：每段自选素材（跟随整轨/原声/处理后）、片段音量与淡入淡出。
 *        音轨只看静音，独奏已废弃。原声一律按 Track::original_trim_db 补偿到与成品同响度，对比不骗耳朵（VOICE.md §8.3）。导出固定用 Product
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use crate::model::{PartSource, Project, Track, TrackKind, db_to_gain};
use crate::timeline::Timeline;
use crate::wav::{AudioAsset, SAMPLE_RATE, WavWriter};

/// Each edit point crossfades over 10 ms so a cut never clicks.
const XFADE_FRAMES: i64 = 480;
const DUCK_BLOCK: usize = 480;
const DUCK_ON_DB: f32 = -45.0;
const DUCK_HOLD: usize = SAMPLE_RATE as usize * 3 / 10;
const DUCK_ATTACK_SECONDS: f32 = 0.08;
const DUCK_RELEASE_SECONDS: f32 = 0.6;

pub fn frames(seconds: f64) -> i64 {
    (seconds * f64::from(SAMPLE_RATE)).round() as i64
}

fn balance(pan: f32) -> (f32, f32) {
    let pan = if pan.is_finite() {
        pan.clamp(-1.0, 1.0)
    } else {
        0.0
    };
    ((1.0 - pan).min(1.0), (1.0 + pan).min(1.0))
}

/// 试听什么。只在播放器里切换，导出永远是 Product
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Monitor {
    /// 成片：每条人声按自己的「美化/原声」设置
    #[default]
    Product,
    /// 原声：全部人声听原始录音（同响度）
    Original,
    /// 被拿掉的声音：原声 − 降噪结果。里面出现人声说明力度过大
    Removed,
}

/// 一条人声轨上的一个片段，时间是素材内帧号。首段向前、末段向后延伸到无穷，保证片段之间不留缝
struct LanePart {
    start: i64,
    end: i64,
    asset: Arc<AudioAsset>,
    /// Removed 模式下从 asset 里减掉的降噪结果
    minus: Option<Arc<AudioAsset>>,
    /// 片段音量 × 同响度补偿
    gain: f32,
    /// 淡入从片段真实起点算，淡出到真实终点（start/end 对首末段做了延伸）
    fade_from: i64,
    fade_to: i64,
    fade_in: i64,
    fade_out: i64,
}

impl LanePart {
    #[inline]
    fn envelope(&self, frame: i64) -> f32 {
        let mut gain = self.gain;
        if self.fade_in > 0 && frame < self.fade_from + self.fade_in {
            gain *= ((frame - self.fade_from) as f32 / self.fade_in as f32).clamp(0.0, 1.0);
        }
        if self.fade_out > 0 && frame > self.fade_to - self.fade_out {
            gain *= ((self.fade_to - frame) as f32 / self.fade_out as f32).clamp(0.0, 1.0);
        }
        gain
    }
}

struct VoiceLane {
    parts: Vec<LanePart>,
    offset: i64,
    left: f32,
    right: f32,
}

impl VoiceLane {
    /// 从素材内帧号 `local` 起读 out.len() 帧：按片段选素材、减去降噪结果、乘片段音量与淡入淡出
    fn read(&self, local: i64, out: &mut [f32], scratch: &mut [f32]) {
        out.fill(0.0);
        let end = local + out.len() as i64;
        let first = self.parts.partition_point(|part| part.end <= local);
        for part in &self.parts[first..] {
            if part.start >= end {
                break;
            }
            let from = local.max(part.start);
            let to = end.min(part.end);
            if to <= from {
                continue;
            }
            let at = (from - local) as usize;
            let count = (to - from) as usize;
            let slice = &mut out[at..at + count];
            part.asset.read_mono(from, slice);
            if let Some(minus) = &part.minus {
                minus.read_mono(from, &mut scratch[..count]);
                for (value, removed) in slice.iter_mut().zip(&scratch[..count]) {
                    *value -= removed;
                }
            }
            for (index, value) in slice.iter_mut().enumerate() {
                *value *= part.envelope(from + index as i64);
            }
        }
    }
}

/// 一条人声轨按试听模式与片段设置拆成 LanePart。素材缺失的片段跳过（静音）
fn lane_parts(
    track: &Track,
    lookup: &dyn Fn(&str) -> Option<Arc<AudioAsset>>,
    monitor: Monitor,
) -> Vec<LanePart> {
    let original = track.asset.as_deref().and_then(lookup);
    let enhanced = track.enhanced_asset.as_deref().and_then(lookup);
    let repaired = track.repaired_asset.as_deref().and_then(lookup);
    // 原声要补到与成品同响度：成片本来用处理后的声音，或者正在做对比
    let level_match = enhanced.is_some() && (track.use_enhanced || monitor != Monitor::Product);
    let trim = db_to_gain(track.original_trim_db());
    let parts = track.voice_parts();
    let last = parts.len().saturating_sub(1);
    parts
        .iter()
        .enumerate()
        .filter_map(|(index, part)| {
            let use_enhanced = monitor == Monitor::Product
                && enhanced.is_some()
                && match part.source {
                    PartSource::Auto => track.use_enhanced,
                    PartSource::Original => false,
                    PartSource::Enhanced => true,
                };
            let (asset, minus) = match monitor {
                // 没有降噪结果：这段什么都没拿掉
                Monitor::Removed => (original.clone()?, Some(repaired.clone()?)),
                _ if use_enhanced => (enhanced.clone()?, None),
                _ => (original.clone()?, None),
            };
            let matched = if !use_enhanced && level_match { trim } else { 1.0 };
            Some(LanePart {
                start: if index == 0 { i64::MIN / 2 } else { frames(part.start) },
                end: if index == last { i64::MAX / 2 } else { frames(part.end) },
                asset,
                minus,
                gain: db_to_gain(part.gain_db) * matched,
                fade_from: frames(part.start),
                fade_to: frames(part.end),
                fade_in: frames(part.fade_in.max(0.0)),
                fade_out: frames(part.fade_out.max(0.0)),
            })
        })
        .collect()
}

struct SegmentFrames {
    out_start: i64,
    len: i64,
    src_start: i64,
    ramp_in: bool,
    ramp_out: bool,
}

struct ClipLane {
    asset: Arc<AudioAsset>,
    out_start: i64,
    src_in: i64,
    len: i64,
    gain: f32,
    fade_in: i64,
    fade_out: i64,
}

struct MusicLane {
    clips: Vec<ClipLane>,
    left: f32,
    right: f32,
    ducked: Option<f32>,
}

/// Renders the edited episode: voice tracks follow the edit list together,
/// music clips sit on the edited timeline and duck under the voices.
pub struct Mixer {
    voices: Vec<VoiceLane>,
    music: Vec<MusicLane>,
    segments: Vec<SegmentFrames>,
    total_frames: i64,
}

#[derive(Default)]
pub struct MixState {
    duck: f32,
    hold: usize,
    voice: Vec<f32>,
    left: Vec<f32>,
    right: Vec<f32>,
    window: Vec<f32>,
    curve: Vec<f32>,
}

impl MixState {
    pub fn reset(&mut self) {
        self.duck = 0.0;
        self.hold = 0;
    }
}

impl Mixer {
    pub fn build(
        project: &Project,
        timeline: &Timeline,
        lookup: &dyn Fn(&str) -> Option<Arc<AudioAsset>>,
    ) -> Self {
        Self::build_monitor(project, timeline, lookup, Monitor::Product)
    }

    pub fn build_monitor(
        project: &Project,
        timeline: &Timeline,
        lookup: &dyn Fn(&str) -> Option<Arc<AudioAsset>>,
        monitor: Monitor,
    ) -> Self {
        let master = db_to_gain(project.master_gain_db);
        let mut voices = Vec::new();
        let mut music = Vec::new();
        for track in &project.tracks {
            // 独奏已从界面移除（Track::solo 只为旧节目读取兼容保留），这里只看静音
            if track.muted {
                continue;
            }
            let gain = db_to_gain(track.gain_db) * master;
            let (left, right) = balance(track.pan);
            match track.kind {
                TrackKind::Voice => {
                    let parts = lane_parts(track, lookup, monitor);
                    if parts.is_empty() {
                        continue;
                    }
                    voices.push(VoiceLane {
                        parts,
                        offset: frames(track.offset),
                        left: left * gain,
                        right: right * gain,
                    });
                }
                TrackKind::Music => {
                    let clips = track
                        .clips
                        .iter()
                        .filter_map(|clip| {
                            let asset = lookup(&clip.asset)?;
                            Some(ClipLane {
                                asset,
                                out_start: frames(clip.start),
                                src_in: frames(clip.source_in),
                                len: frames(clip.length()),
                                gain: db_to_gain(clip.gain_db),
                                fade_in: frames(clip.fade_in.max(0.0)),
                                fade_out: frames(clip.fade_out.max(0.0)),
                            })
                        })
                        .collect();
                    music.push(MusicLane {
                        clips,
                        left: left * gain,
                        right: right * gain,
                        ducked: track.duck.then(|| db_to_gain(track.duck_db.min(0.0))),
                    });
                }
            }
        }
        let session_end = timeline.session_duration - 1e-6;
        let segments = timeline
            .segments
            .iter()
            .map(|segment| {
                let out_start = frames(segment.output_start);
                SegmentFrames {
                    out_start,
                    len: frames(segment.output_end()) - out_start,
                    src_start: frames(segment.session_start),
                    ramp_in: segment.session_start > 1e-6,
                    ramp_out: segment.session_end < session_end,
                }
            })
            .collect();
        Self {
            voices,
            music,
            segments,
            total_frames: frames(timeline.output_duration),
        }
    }

    pub fn total_frames(&self) -> i64 {
        self.total_frames
    }

    /// Fills `out` (interleaved stereo) with the mix starting at output frame
    /// `start`. `state` carries the ducking envelope between consecutive calls.
    pub fn render(&self, start: i64, out: &mut [f32], state: &mut MixState) {
        let count = out.len() / 2;
        out.fill(0.0);
        state.voice.clear();
        state.voice.resize(count, 0.0);
        if state.left.len() < count {
            state.left.resize(count, 0.0);
            state.right.resize(count, 0.0);
            state.window.resize(count, 0.0);
        }
        let end = start + count as i64;
        let half = XFADE_FRAMES / 2;

        if !self.voices.is_empty() {
            let first = self
                .segments
                .partition_point(|segment| segment.out_start + segment.len + half <= start);
            for segment in &self.segments[first..] {
                if segment.out_start - half >= end {
                    break;
                }
                let lead = if segment.ramp_in { half } else { 0 };
                let tail = if segment.ramp_out { half } else { 0 };
                let from = start.max(segment.out_start - lead);
                let to = end.min(segment.out_start + segment.len + tail);
                if to <= from {
                    continue;
                }
                let n = (to - from) as usize;
                let offset = (from - start) as usize;
                let segment_end = segment.out_start + segment.len;
                for (index, weight) in state.window[..n].iter_mut().enumerate() {
                    let time = from + index as i64;
                    let mut value = 1.0f32;
                    if segment.ramp_in && time < segment.out_start + half {
                        let x = (time - (segment.out_start - half)) as f32 / XFADE_FRAMES as f32;
                        value *= 0.5 - 0.5 * (std::f32::consts::PI * x.clamp(0.0, 1.0)).cos();
                    }
                    if segment.ramp_out && time >= segment_end - half {
                        let x = (time - (segment_end - half)) as f32 / XFADE_FRAMES as f32;
                        value *= 0.5 + 0.5 * (std::f32::consts::PI * x.clamp(0.0, 1.0)).cos();
                    }
                    *weight = value;
                }
                let source = segment.src_start + (from - segment.out_start);
                for lane in &self.voices {
                    lane.read(
                        source - lane.offset,
                        &mut state.left[..n],
                        &mut state.right[..n],
                    );
                    for index in 0..n {
                        let sample = state.left[index] * state.window[index];
                        let at = offset + index;
                        out[at * 2] += sample * lane.left;
                        out[at * 2 + 1] += sample * lane.right;
                        state.voice[at] += sample * (lane.left + lane.right) * 0.5;
                    }
                }
            }
        }

        if self.music.is_empty() {
            return;
        }
        self.duck_curve(count, state);
        for lane in &self.music {
            for clip in &lane.clips {
                let from = start.max(clip.out_start);
                let to = end.min(clip.out_start + clip.len);
                if to <= from {
                    continue;
                }
                let n = (to - from) as usize;
                let offset = (from - start) as usize;
                let (left, right) = (&mut state.left, &mut state.right);
                clip.asset.read_stereo(
                    clip.src_in + (from - clip.out_start),
                    &mut left[..n],
                    &mut right[..n],
                );
                for index in 0..n {
                    let position = from + index as i64 - clip.out_start;
                    let mut gain = clip.gain;
                    if clip.fade_in > 0 && position < clip.fade_in {
                        gain *= position as f32 / clip.fade_in as f32;
                    }
                    let remaining = clip.len - position;
                    if clip.fade_out > 0 && remaining < clip.fade_out {
                        gain *= remaining as f32 / clip.fade_out as f32;
                    }
                    let at = offset + index;
                    if let Some(ducked) = lane.ducked {
                        gain *= 1.0 - state.curve[at] * (1.0 - ducked);
                    }
                    out[at * 2] += left[index] * gain * lane.left;
                    out[at * 2 + 1] += right[index] * gain * lane.right;
                }
            }
        }
    }

    fn duck_curve(&self, count: usize, state: &mut MixState) {
        state.curve.clear();
        state.curve.reserve(count);
        let attack = (-1.0 / (DUCK_ATTACK_SECONDS * SAMPLE_RATE as f32)).exp();
        let release = (-1.0 / (DUCK_RELEASE_SECONDS * SAMPLE_RATE as f32)).exp();
        let threshold = 10f32.powf(DUCK_ON_DB / 10.0);
        let mut block_start = 0;
        while block_start < count {
            let block_end = (block_start + DUCK_BLOCK).min(count);
            let block = &state.voice[block_start..block_end];
            let power =
                block.iter().map(|sample| sample * sample).sum::<f32>() / block.len() as f32;
            if power > threshold {
                state.hold = DUCK_HOLD;
            } else {
                state.hold = state.hold.saturating_sub(block.len());
            }
            let target = if state.hold > 0 { 1.0 } else { 0.0 };
            for _ in block_start..block_end {
                let coefficient = if target > state.duck { attack } else { release };
                state.duck = target + (state.duck - target) * coefficient;
                state.curve.push(state.duck);
            }
            block_start = block_end;
        }
    }
}

/// Renders the whole mix to a float WAV, mono or stereo.
pub fn render_to_wav(
    mixer: &Mixer,
    path: &std::path::Path,
    channels: u16,
    progress: &mut dyn FnMut(f32),
    cancel: &AtomicBool,
) -> anyhow::Result<()> {
    const BLOCK: usize = 48_000;
    let mut writer = WavWriter::create(path, channels, SAMPLE_RATE)?;
    let mut state = MixState::default();
    let mut buffer = vec![0.0f32; BLOCK * 2];
    let mut mono = Vec::with_capacity(BLOCK);
    let total = mixer.total_frames().max(0);
    let mut at = 0i64;
    while at < total {
        if cancel.load(Ordering::Relaxed) {
            anyhow::bail!("已取消");
        }
        let n = ((total - at) as usize).min(BLOCK);
        mixer.render(at, &mut buffer[..n * 2], &mut state);
        if channels == 1 {
            mono.clear();
            mono.extend(
                buffer[..n * 2]
                    .chunks(2)
                    .map(|pair| (pair[0] + pair[1]) * 0.5),
            );
            writer.write(&mono)?;
        } else {
            writer.write(&buffer[..n * 2])?;
        }
        at += n as i64;
        progress(at as f32 / total.max(1) as f32);
    }
    writer.finish()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::enhance::EnhanceReport;
    use crate::model::{Clip, Span, Track};
    use crate::timeline;
    use crate::wav::write_wav;

    #[test]
    fn cut_is_removed_and_crossfaded() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v.wav");
        let samples = vec![0.5f32; 48_000 * 3];
        write_wav(&path, &samples, 1, SAMPLE_RATE).unwrap();
        let asset = Arc::new(AudioAsset::open(&path).unwrap());
        let project = Project {
            tracks: vec![Track {
                id: "v".into(),
                asset: Some("v.wav".into()),
                duration: 3.0,
                ..Track::default()
            }],
            manual_cuts: vec![Span::new(1.0, 2.0)],
            ..Project::default()
        };
        let timeline = timeline::compute(&project, None);
        let mixer = Mixer::build(&project, &timeline, &|_| Some(asset.clone()));
        assert_eq!(mixer.total_frames(), 96_000);
        let mut state = MixState::default();
        let mut out = vec![0.0; 96_000 * 2];
        mixer.render(0, &mut out, &mut state);
        for (frame, pair) in out.chunks(2).enumerate() {
            assert!((pair[0] - 0.5).abs() < 1e-4, "frame {frame}: {}", pair[0]);
        }
    }

    #[test]
    fn music_ducks_under_voice() {
        let dir = tempfile::tempdir().unwrap();
        let voice_path = dir.path().join("v.wav");
        let music_path = dir.path().join("m.wav");
        let mut voice = vec![0.0f32; 48_000 * 2];
        for (index, sample) in voice.iter_mut().enumerate().skip(48_000) {
            *sample = ((index as f32) * 0.05).sin() * 0.3;
        }
        write_wav(&voice_path, &voice, 1, SAMPLE_RATE).unwrap();
        write_wav(&music_path, &vec![0.2f32; 48_000 * 4], 2, SAMPLE_RATE).unwrap();
        let voice_asset = Arc::new(AudioAsset::open(&voice_path).unwrap());
        let music_asset = Arc::new(AudioAsset::open(&music_path).unwrap());
        let project = Project {
            tracks: vec![
                Track {
                    id: "v".into(),
                    asset: Some("v".into()),
                    duration: 2.0,
                    ..Track::default()
                },
                Track {
                    id: "m".into(),
                    kind: TrackKind::Music,
                    clips: vec![Clip {
                        asset: "m".into(),
                        source_out: 2.0,
                        fade_in: 0.0,
                        fade_out: 0.0,
                        ..Clip::default()
                    }],
                    ..Track::default()
                },
            ],
            ..Project::default()
        };
        let timeline = timeline::compute(&project, None);
        let mixer = Mixer::build(&project, &timeline, &|name| {
            Some(if name == "v" {
                voice_asset.clone()
            } else {
                music_asset.clone()
            })
        });
        let mut state = MixState::default();
        let mut out = vec![0.0; 96_000 * 2];
        mixer.render(0, &mut out, &mut state);
        assert!((out[2 * 40_000] - 0.2).abs() < 1e-3);
        assert!(state.duck > 0.9);
    }

    #[test]
    fn monitor_matches_loudness_and_hears_removed() {
        let dir = tempfile::tempdir().unwrap();
        let mut names = std::collections::HashMap::new();
        for (name, value) in [("raw", 0.4f32), ("fx", 0.8), ("rep", 0.3)] {
            let path = dir.path().join(name);
            write_wav(&path, &vec![value; 48_000], 1, SAMPLE_RATE).unwrap();
            names.insert(name, Arc::new(AudioAsset::open(&path).unwrap()));
        }
        let project = Project {
            tracks: vec![Track {
                id: "v".into(),
                asset: Some("raw".into()),
                enhanced_asset: Some("fx".into()),
                repaired_asset: Some("rep".into()),
                use_enhanced: true,
                enhance_report: Some(EnhanceReport {
                    original_trim_db: 6.0,
                    ..EnhanceReport::default()
                }),
                duration: 1.0,
                ..Track::default()
            }],
            ..Project::default()
        };
        let timeline = timeline::compute(&project, None);
        let lookup = |name: &str| names.get(name).cloned();
        let sample = |monitor| {
            let mixer = Mixer::build_monitor(&project, &timeline, &lookup, monitor);
            let mut out = vec![0.0; 2_000];
            mixer.render(10_000, &mut out, &mut MixState::default());
            out[0]
        };
        assert!((sample(Monitor::Product) - 0.8).abs() < 1e-3);
        // 原声 0.4 补 +6 dB ≈ 0.8，与成品同响度
        assert!((sample(Monitor::Original) - 0.4 * db_to_gain(6.0)).abs() < 1e-3);
        // 被拿掉的声音 = (0.4 − 0.3) × 同响度补偿
        assert!((sample(Monitor::Removed) - 0.1 * db_to_gain(6.0)).abs() < 1e-3);
    }

    #[test]
    fn voice_parts_pick_source_gain_and_fades() {
        use crate::model::{PartSource, VoicePart};
        let dir = tempfile::tempdir().unwrap();
        let mut names = std::collections::HashMap::new();
        for (name, value) in [("raw", 0.2f32), ("fx", 0.5)] {
            let path = dir.path().join(name);
            write_wav(&path, &vec![value; 96_000], 1, SAMPLE_RATE).unwrap();
            names.insert(name, Arc::new(AudioAsset::open(&path).unwrap()));
        }
        let project = Project {
            tracks: vec![Track {
                id: "v".into(),
                asset: Some("raw".into()),
                enhanced_asset: Some("fx".into()),
                use_enhanced: true,
                duration: 2.0,
                parts: vec![
                    VoicePart {
                        id: "a".into(),
                        start: 0.0,
                        end: 1.0,
                        fade_in: 0.5,
                        ..VoicePart::default()
                    },
                    VoicePart {
                        id: "b".into(),
                        start: 1.0,
                        end: 2.0,
                        gain_db: -6.0,
                        source: PartSource::Original,
                        ..VoicePart::default()
                    },
                ],
                ..Track::default()
            }],
            ..Project::default()
        };
        let timeline = timeline::compute(&project, None);
        let mixer = Mixer::build(&project, &timeline, &|name| names.get(name).cloned());
        let mut out = vec![0.0; 96_000 * 2];
        mixer.render(0, &mut out, &mut MixState::default());
        // 第一段：处理后 0.5，淡入 0.5 秒，0.25 秒处约一半
        assert!((out[2 * 12_000] - 0.25).abs() < 0.01, "{}", out[2 * 12_000]);
        assert!((out[2 * 36_000] - 0.5).abs() < 1e-3);
        // 第二段：原声 0.2，−6 dB
        assert!((out[2 * 72_000] - 0.2 * db_to_gain(-6.0)).abs() < 1e-3);
    }
}
