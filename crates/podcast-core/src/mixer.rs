/**
 * [INPUT]: 依赖 model::{Project, Take, Track, VoiceClip, PartSource, db_to_gain}、timeline::Timeline 与 wav::{AudioAsset, WavWriter}
 * [OUTPUT]: 导出 Mixer、MixState、Monitor、frames 与 render_to_wav
 * [POS]: podcast-core 的 48 kHz 多轨混音器。播放器与导出共用 render，所以试听即成片。
 *        Monitor 只影响试听：Product 听成片设置，Original 听原声，Removed 听原声减降噪结果（被拿掉的声音）。
 *        人声行的每个 VoiceClip 是一段：按录音时间放置，自选素材（跟随这一行/原声/处理后），带片段音量与淡入淡出。
 *        每一行都可以同时放录音与音乐，TrackKind 不再决定混音方式。行只看静音与音量，没有独奏与声像。原声一律按 Take::original_trim_db 补偿到与处理后同响度，对比不骗耳朵（VOICE.md §8.3）。导出固定用 Product
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use crate::model::{PartSource, Project, Track, db_to_gain};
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

/// 一个人声片段，时间是录音时间轴（session）上的帧号。素材帧号 = session 帧号 + shift
struct LanePart {
    start: i64,
    end: i64,
    shift: i64,
    asset: Arc<AudioAsset>,
    /// Removed 模式下从 asset 里减掉的降噪结果
    minus: Option<Arc<AudioAsset>>,
    /// 片段音量 × 同响度补偿
    gain: f32,
    fade_in: i64,
    fade_out: i64,
}

impl LanePart {
    #[inline]
    fn envelope(&self, frame: i64) -> f32 {
        let mut gain = self.gain;
        if self.fade_in > 0 && frame < self.start + self.fade_in {
            gain *= ((frame - self.start) as f32 / self.fade_in as f32).clamp(0.0, 1.0);
        }
        if self.fade_out > 0 && frame > self.end - self.fade_out {
            gain *= ((self.end - frame) as f32 / self.fade_out as f32).clamp(0.0, 1.0);
        }
        gain
    }
}

/// 一行人声：按开始时间排好的片段
struct VoiceLane {
    parts: Vec<LanePart>,
    left: f32,
    right: f32,
}

impl VoiceLane {
    /// 从录音时间帧号 `session` 起读 out.len() 帧：按片段选素材、减去降噪结果、乘片段音量与淡入淡出。
    /// 片段重叠时相加；片段之外是静音
    fn read(&self, session: i64, out: &mut [f32], scratch: &mut [f32]) {
        out.fill(0.0);
        let end = session + out.len() as i64;
        for part in &self.parts {
            if part.start >= end {
                break;
            }
            let from = session.max(part.start);
            let to = end.min(part.end);
            if to <= from {
                continue;
            }
            let at = (from - session) as usize;
            let count = (to - from) as usize;
            let buffer = &mut scratch[..count];
            part.asset.read_mono(from + part.shift, buffer);
            for (index, value) in out[at..at + count].iter_mut().enumerate() {
                *value += buffer[index] * part.envelope(from + index as i64);
            }
            if let Some(minus) = &part.minus {
                minus.read_mono(from + part.shift, buffer);
                for (index, value) in out[at..at + count].iter_mut().enumerate() {
                    *value -= buffer[index] * part.envelope(from + index as i64);
                }
            }
        }
    }
}

fn lookup_speed(
    lookup: &dyn Fn(&str) -> Option<Arc<AudioAsset>>,
    name: &str,
    track_speed: f32,
) -> Option<(Arc<AudioAsset>, f64)> {
    if crate::speed::is_normal_speed(track_speed) {
        return lookup(name).map(|asset| (asset, 1.0));
    }
    let eff = f64::from(crate::speed::normalize_speed(track_speed));
    if let Some(cached) = lookup(&crate::speed::cache_key(name, track_speed)) {
        return Some((cached, eff));
    }
    lookup(name).map(|asset| (asset, 1.0))
}

/// 一行人声按试听模式与片段设置拆成 LanePart。素材缺失的片段跳过（静音）
fn lane_parts(
    project: &Project,
    track: &Track,
    lookup: &dyn Fn(&str) -> Option<Arc<AudioAsset>>,
    monitor: Monitor,
) -> Vec<LanePart> {
    let speed = track.effective_speed();
    let normal = crate::speed::is_normal_speed(track.speed);
    let mut parts: Vec<LanePart> = track
        .voice_clips
        .iter()
        .filter_map(|clip| {
            let take = project.take(&clip.take)?;
            let has_enhanced = take.enhanced_asset.is_some();
            let use_enhanced = monitor == Monitor::Product
                && has_enhanced
                && match clip.source {
                    PartSource::Auto => track.use_enhanced,
                    PartSource::Original => false,
                    PartSource::Enhanced => true,
                };
            let (asset, minus, asset_speed) = match monitor {
                // 没有降噪结果：这段什么都没拿掉；若两版变速缓存都存在则按变速读，否则同按原速避免错位
                Monitor::Removed => {
                    let rep_name = take.repaired_asset.as_deref()?;
                    if !normal
                        && let (Some(orig), Some(rep)) = (
                            lookup(&crate::speed::cache_key(&take.asset, track.speed)),
                            lookup(&crate::speed::cache_key(rep_name, track.speed)),
                        )
                    {
                        (orig, Some(rep), speed)
                    } else {
                        (lookup(&take.asset)?, Some(lookup(rep_name)?), 1.0)
                    }
                }
                _ if use_enhanced => {
                    let (a, s) = lookup_speed(
                        lookup,
                        take.enhanced_asset.as_deref()?,
                        track.speed,
                    )?;
                    (a, None, s)
                }
                _ => {
                    let (a, s) = lookup_speed(lookup, &take.asset, track.speed)?;
                    (a, None, s)
                }
            };
            // 原声要补到与处理后同响度：这一行成片本来用处理后的声音，或者正在做对比
            let level_match = take.enhanced_asset.is_some()
                && (track.use_enhanced || monitor != Monitor::Product);
            let matched = if !use_enhanced && level_match {
                db_to_gain(take.original_trim_db())
            } else {
                1.0
            };
            Some(LanePart {
                start: frames(clip.start),
                end: frames(clip.end_at(speed)),
                shift: frames(clip.source_in / asset_speed) - frames(clip.start),
                asset,
                minus,
                gain: if clip.muted {
                    0.0
                } else {
                    db_to_gain(clip.gain_db) * matched
                },
                fade_in: frames(clip.fade_in.max(0.0)),
                fade_out: frames(clip.fade_out.max(0.0)),
            })
        })
        .collect();
    parts.sort_by_key(|part| part.start);
    parts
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
            if track.muted {
                continue;
            }
            let gain = db_to_gain(track.gain_db) * master;
            // 每一行都可以同时有录音片段与音乐片段：录音进人声总线，音乐进音乐总线并按这一行的设置闪避
            let parts = lane_parts(project, track, lookup, monitor);
            if !parts.is_empty() {
                voices.push(VoiceLane {
                    parts,
                    left: gain,
                    right: gain,
                });
            }
            let track_speed = track.effective_speed();
            let clips: Vec<ClipLane> = track
                .clips
                .iter()
                .filter_map(|clip| {
                    let (asset, asset_speed) = lookup_speed(lookup, &clip.asset, track.speed)?;
                    Some(ClipLane {
                        asset,
                        out_start: frames(clip.start),
                        src_in: frames(clip.source_in / asset_speed),
                        len: frames(clip.length_at(track_speed)),
                        gain: if clip.muted {
                            0.0
                        } else {
                            db_to_gain(clip.gain_db)
                        },
                        fade_in: frames(clip.fade_in.max(0.0)),
                        fade_out: frames(clip.fade_out.max(0.0)),
                    })
                })
                .collect();
            if !clips.is_empty() {
                music.push(MusicLane {
                    clips,
                    left: gain,
                    right: gain,
                    ducked: track.duck.then(|| db_to_gain(track.duck_db.min(0.0))),
                });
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
                    lane.read(source, &mut state.left[..n], &mut state.right[..n]);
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
    use crate::model::{Clip, PartSource, Span, Take, Track, TrackKind, VoiceClip};
    use crate::timeline;
    use crate::wav::write_wav;

    /// 一行人声：给定录音文件与片段
    fn voice_project(takes: Vec<Take>, clips: Vec<VoiceClip>, use_enhanced: bool) -> Project {
        Project {
            takes,
            tracks: vec![Track {
                id: "v".into(),
                use_enhanced,
                voice_clips: clips,
                ..Track::default()
            }],
            ..Project::default()
        }
    }

    fn take(id: &str, asset: &str, duration: f64) -> Take {
        Take {
            id: id.into(),
            asset: asset.into(),
            duration,
            ..Take::default()
        }
    }

    fn whole(take: &str, start: f64, duration: f64) -> VoiceClip {
        VoiceClip {
            id: format!("{take}-{start}"),
            take: take.into(),
            start,
            source_out: duration,
            ..VoiceClip::default()
        }
    }

    #[test]
    fn cut_is_removed_and_crossfaded() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v.wav");
        write_wav(&path, &vec![0.5f32; 48_000 * 3], 1, SAMPLE_RATE).unwrap();
        let asset = Arc::new(AudioAsset::open(&path).unwrap());
        let mut project = voice_project(vec![take("k", "v.wav", 3.0)], vec![whole("k", 0.0, 3.0)], false);
        project.manual_cuts = vec![Span::new(1.0, 2.0)];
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
    fn appended_take_plays_after_the_first() {
        let dir = tempfile::tempdir().unwrap();
        let mut names = std::collections::HashMap::new();
        for (name, value) in [("a", 0.2f32), ("b", 0.6)] {
            let path = dir.path().join(name);
            write_wav(&path, &vec![value; 48_000], 1, SAMPLE_RATE).unwrap();
            names.insert(name, Arc::new(AudioAsset::open(&path).unwrap()));
        }
        let project = voice_project(
            vec![take("ka", "a", 1.0), take("kb", "b", 1.0)],
            vec![whole("ka", 0.0, 1.0), whole("kb", 1.0, 1.0)],
            false,
        );
        let timeline = timeline::compute(&project, None);
        let mixer = Mixer::build(&project, &timeline, &|name| names.get(name).cloned());
        assert_eq!(mixer.total_frames(), 96_000);
        let mut out = vec![0.0; 96_000 * 2];
        mixer.render(0, &mut out, &mut MixState::default());
        assert!((out[2 * 24_000] - 0.2).abs() < 1e-4);
        assert!((out[2 * 72_000] - 0.6).abs() < 1e-4);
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
        let mut project = voice_project(vec![take("k", "v", 2.0)], vec![whole("k", 0.0, 2.0)], false);
        project.tracks.push(Track {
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
        });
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
        let recorded = Take {
            enhanced_asset: Some("fx".into()),
            repaired_asset: Some("rep".into()),
            enhance_report: Some(EnhanceReport {
                original_trim_db: 6.0,
                ..EnhanceReport::default()
            }),
            ..take("k", "raw", 1.0)
        };
        let project = voice_project(vec![recorded], vec![whole("k", 0.0, 1.0)], true);
        let timeline = timeline::compute(&project, None);
        let lookup = |name: &str| names.get(name).cloned();
        let sample = |monitor| {
            let mixer = Mixer::build_monitor(&project, &timeline, &lookup, monitor);
            let mut out = vec![0.0; 2_000];
            mixer.render(10_000, &mut out, &mut MixState::default());
            out[0]
        };
        assert!((sample(Monitor::Product) - 0.8).abs() < 1e-3);
        // 原声 0.4 补 +6 dB ≈ 0.8，与处理后同响度
        assert!((sample(Monitor::Original) - 0.4 * db_to_gain(6.0)).abs() < 1e-3);
        // 被拿掉的声音 = (0.4 − 0.3) × 同响度补偿
        assert!((sample(Monitor::Removed) - 0.1 * db_to_gain(6.0)).abs() < 1e-3);
    }

    #[test]
    fn clips_pick_source_gain_and_fades() {
        let dir = tempfile::tempdir().unwrap();
        let mut names = std::collections::HashMap::new();
        for (name, value) in [("raw", 0.2f32), ("fx", 0.5)] {
            let path = dir.path().join(name);
            write_wav(&path, &vec![value; 96_000], 1, SAMPLE_RATE).unwrap();
            names.insert(name, Arc::new(AudioAsset::open(&path).unwrap()));
        }
        let recorded = Take {
            enhanced_asset: Some("fx".into()),
            ..take("k", "raw", 2.0)
        };
        let project = voice_project(
            vec![recorded],
            vec![
                VoiceClip {
                    id: "a".into(),
                    take: "k".into(),
                    source_out: 1.0,
                    fade_in: 0.5,
                    ..VoiceClip::default()
                },
                VoiceClip {
                    id: "b".into(),
                    take: "k".into(),
                    start: 1.0,
                    source_in: 1.0,
                    source_out: 2.0,
                    gain_db: -6.0,
                    source: PartSource::Original,
                    ..VoiceClip::default()
                },
            ],
            true,
        );
        let timeline = timeline::compute(&project, None);
        let mixer = Mixer::build(&project, &timeline, &|name| names.get(name).cloned());
        let mut out = vec![0.0; 96_000 * 2];
        mixer.render(0, &mut out, &mut MixState::default());
        // 第一段：处理后 0.5，淡入 0.5 秒，0.25 秒处约一半
        assert!((out[2 * 12_000] - 0.25).abs() < 0.01, "{}", out[2 * 12_000]);
        assert!((out[2 * 36_000] - 0.5).abs() < 1e-3);
        // 第二段：原声 0.2，−6 dB（未补同响度：没有实测结果）
        assert!((out[2 * 72_000] - 0.2 * db_to_gain(-6.0)).abs() < 1e-3);
    }

    #[test]
    fn muted_clips_and_floor_db_render_silence() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tone.wav");
        write_wav(&path, &vec![0.5f32; 48_000], 1, SAMPLE_RATE).unwrap();
        let asset = Arc::new(AudioAsset::open(&path).unwrap());

        let mut project = voice_project(
            vec![take("k", "tone", 1.0)],
            vec![
                VoiceClip {
                    id: "a".into(),
                    take: "k".into(),
                    source_out: 0.5,
                    muted: true,
                    ..VoiceClip::default()
                },
                VoiceClip {
                    id: "b".into(),
                    take: "k".into(),
                    start: 0.5,
                    source_in: 0.5,
                    source_out: 1.0,
                    gain_db: -60.0,
                    ..VoiceClip::default()
                },
            ],
            false,
        );
        project.tracks.push(Track {
            id: "bgm".into(),
            kind: TrackKind::Music,
            clips: vec![Clip {
                id: "m1".into(),
                asset: "tone".into(),
                asset_duration: 1.0,
                source_out: 1.0,
                muted: true,
                fade_in: 0.0,
                fade_out: 0.0,
                ..Clip::default()
            }],
            ..Track::default()
        });
        let timeline = timeline::compute(&project, None);
        let mixer = Mixer::build(&project, &timeline, &|_| Some(asset.clone()));
        let mut out = vec![0.0; 48_000 * 2];
        mixer.render(0, &mut out, &mut MixState::default());
        assert!(out.iter().all(|&sample| sample == 0.0));
    }

    #[test]
    fn track_speed_uses_speed_cache_key_and_scales_output() {
        let dir = tempfile::tempdir().unwrap();
        let raw_path = dir.path().join("raw.wav");
        let fast_path = dir.path().join("200x-raw.wav");
        write_wav(&raw_path, &vec![0.2f32; 48_000 * 2], 1, SAMPLE_RATE).unwrap();
        write_wav(&fast_path, &vec![0.75f32; 48_000], 1, SAMPLE_RATE).unwrap();
        let raw_asset = Arc::new(AudioAsset::open(&raw_path).unwrap());
        let fast_asset = Arc::new(AudioAsset::open(&fast_path).unwrap());

        let mut project = voice_project(vec![take("k", "raw.wav", 2.0)], vec![whole("k", 0.0, 2.0)], false);
        project.tracks[0].speed = 2.0;
        let tl = timeline::compute(&project, None);
        assert_eq!(frames(tl.output_duration), 48_000);
        let speed_key = crate::speed::cache_key("raw.wav", 2.0);
        let mixer = Mixer::build(&project, &tl, &|name| {
            if name == speed_key {
                Some(fast_asset.clone())
            } else if name == "raw.wav" {
                Some(raw_asset.clone())
            } else {
                None
            }
        });
        assert_eq!(mixer.total_frames(), 48_000);
        let mut out = vec![0.0; 48_000 * 2];
        mixer.render(0, &mut out, &mut MixState::default());
        assert!((out[2 * 24_000] - 0.75).abs() < 1e-4);
    }
}
