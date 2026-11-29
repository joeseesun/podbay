/**
 * [INPUT]: 依赖 model 的 Project/Placement/Span/PauseRule、cuts 的防切字边界、energy 的静音区间
 * [OUTPUT]: 导出 Timeline、Segment、MergedWord、merged_words 与 compute
 * [POS]: 剪辑表（EDL）：删字、手动剪掉、长停顿规则在录音时间轴（session）上统一计算，所有人声行一起涟漪。
 *        文稿字来自 Take，经 VoiceClip 放到录音时间轴上；片段只截取 [source_in, source_out) 内的字
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::ops::Range;

use serde::Serialize;

use crate::cuts::{self, ONSET_GUARD, TAIL_GUARD, merge_ranges};
use crate::energy::EnergyEnvelope;
use crate::model::{PauseRule, Project, Span};

const MIN_CUT: f64 = 0.01;
const MIN_KEEP: f64 = 0.03;
const SILENCE_MARGIN: f64 = 0.01;

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Segment {
    pub session_start: f64,
    pub session_end: f64,
    pub output_start: f64,
}

impl Segment {
    pub fn len(&self) -> f64 {
        self.session_end - self.session_start
    }

    pub fn is_empty(&self) -> bool {
        self.session_end <= self.session_start
    }

    pub fn output_end(&self) -> f64 {
        self.output_start + self.len()
    }
}

/// The edit decision list: which stretches of the recording survive, and
/// where each lands on the edited timeline.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Timeline {
    pub session_duration: f64,
    pub removed: Vec<Span>,
    pub segments: Vec<Segment>,
    pub voice_duration: f64,
    pub output_duration: f64,
}

impl Timeline {
    pub fn output_to_session(&self, output: f64) -> f64 {
        let index = self
            .segments
            .partition_point(|segment| segment.output_end() <= output);
        match self.segments.get(index) {
            Some(segment) => segment.session_start + (output - segment.output_start).max(0.0),
            None => self.segments.last().map_or(output, |segment| {
                segment.session_end + (output - segment.output_end())
            }),
        }
    }

    /// A time inside a cut maps to where the cut closes on the edited timeline.
    pub fn session_to_output(&self, session: f64) -> f64 {
        let index = self
            .segments
            .partition_point(|segment| segment.session_end <= session);
        match self.segments.get(index) {
            Some(segment) if session >= segment.session_start => {
                segment.output_start + (session - segment.session_start)
            }
            Some(segment) => segment.output_start,
            None => self.voice_duration,
        }
    }

    pub fn is_removed(&self, session: f64) -> bool {
        let index = self.removed.partition_point(|span| span.end <= session);
        self.removed
            .get(index)
            .is_some_and(|span| session >= span.start)
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MergedWord {
    /// 所在行（说话人）
    pub track: usize,
    /// 字所属的录音文件；(take, index) 是字的身份
    pub take: usize,
    pub index: usize,
    pub start: f64,
    pub end: f64,
    pub deleted: bool,
    pub filler: bool,
}

/// 所有人声片段里的字放到录音时间轴上，按说出的先后排序，剪辑时能看到所有说话人的前后字
pub fn merged_words(project: &Project) -> Vec<MergedWord> {
    let mut words: Vec<MergedWord> = project
        .placements()
        .flat_map(|placed| {
            let clip = placed.clip;
            let speed = placed.track.effective_speed();
            placed
                .take
                .words
                .iter()
                .enumerate()
                .filter(move |(_, word)| word.start >= clip.source_in && word.start < clip.source_out)
                .map(move |(index, word)| MergedWord {
                    track: placed.track_index,
                    take: placed.take_index,
                    index,
                    start: clip.start + (word.start - clip.source_in) / speed,
                    end: clip.start
                        + (word.end.max(word.start).min(clip.source_out) - clip.source_in) / speed,
                    deleted: word.deleted,
                    filler: word.filler.is_some(),
                })
        })
        .collect();
    words.sort_by(|a, b| a.start.total_cmp(&b.start).then(a.track.cmp(&b.track)));
    words
}

pub fn compute(project: &Project, energy: Option<&EnergyEnvelope>) -> Timeline {
    let duration = project.session_duration();
    let words = merged_words(project);
    let voiced: Vec<Range<f64>> = words.iter().map(|word| word.start..word.end).collect();
    let kept: Vec<bool> = words.iter().map(|word| !word.deleted).collect();
    let mut normal = Vec::new();
    let mut filler = Vec::new();
    let mut index = 0;
    while index < words.len() {
        if !words[index].deleted {
            index += 1;
            continue;
        }
        let start = index;
        while index < words.len() && words[index].deleted {
            index += 1;
        }
        if words[start..index].iter().all(|word| word.filler) {
            filler.push(start..index);
        } else {
            normal.push(start..index);
        }
    }
    let mut removed = cuts::plan_word_cuts(&voiced, energy, &kept, &normal);
    removed.extend(cuts::plan_filler_cuts(&voiced, energy, &kept, &filler));
    removed.extend(
        project
            .manual_cuts
            .iter()
            .filter(|span| !span.is_empty())
            .map(|span| span.start..span.end),
    );
    let mut removed = merge_ranges(removed);
    if project.pause_rule.enabled {
        let extra = pause_cuts(&words, &removed, energy, project.pause_rule);
        removed.extend(extra);
        removed = merge_ranges(removed);
    }
    let removed = tidy(removed, duration);
    build(project, duration, removed)
}

fn subtract(range: Range<f64>, removed: &[Range<f64>]) -> Vec<Range<f64>> {
    let mut pieces = Vec::new();
    let mut cursor = range.start;
    for cut in removed {
        if cut.end <= cursor || cut.start >= range.end {
            continue;
        }
        if cut.start > cursor {
            pieces.push(cursor..cut.start);
        }
        cursor = cursor.max(cut.end);
    }
    if cursor < range.end {
        pieces.push(cursor..range.end);
    }
    pieces
}

fn only_silent(range: Range<f64>, energy: Option<&EnergyEnvelope>) -> Vec<Range<f64>> {
    if range.end - range.start < MIN_CUT {
        return Vec::new();
    }
    let Some(energy) = energy.filter(|energy| !energy.is_empty()) else {
        return vec![range];
    };
    energy
        .silences_overlapping(range.clone())
        .iter()
        .filter_map(|silence| {
            let start = range.start.max(silence.start + SILENCE_MARGIN);
            let end = range.end.min(silence.end - SILENCE_MARGIN);
            (end - start >= MIN_CUT).then_some(start..end)
        })
        .collect()
}

/// Long pauses shrink to `keep` seconds. Only stretches the energy envelope
/// calls silent are removed, so laughter or words the recogniser missed stay.
/// Word times drift across long pauses (Whisper stamps words inside them), so
/// when the envelope is available it, not the words, decides where pauses are.
fn pause_cuts(
    words: &[MergedWord],
    removed: &[Range<f64>],
    energy: Option<&EnergyEnvelope>,
    rule: PauseRule,
) -> Vec<Range<f64>> {
    let keep = rule.keep.max(0.0);
    let longer_than = rule.longer_than.max(keep + 0.05);
    let lead = keep * 0.45;
    let trail = keep - lead;
    let mut out = Vec::new();
    if let Some(energy) = energy.filter(|energy| !energy.is_empty()) {
        for silence in energy.silences() {
            let pieces = subtract(silence.clone(), removed);
            let total: f64 = pieces.iter().map(|piece| piece.end - piece.start).sum();
            if total > longer_than {
                out.extend(trim_pieces(
                    &pieces,
                    lead.max(TAIL_GUARD),
                    trail.max(ONSET_GUARD),
                ));
            }
        }
        return out;
    }
    let kept: Vec<&MergedWord> = words.iter().filter(|word| !word.deleted).collect();
    let Some(first) = kept.first() else {
        return out;
    };
    let mut previous_end = first.end;
    for word in kept.iter().skip(1) {
        if word.start - previous_end > longer_than {
            let pieces = subtract(previous_end..word.start, removed);
            let total: f64 = pieces.iter().map(|piece| piece.end - piece.start).sum();
            if total > longer_than {
                for candidate in trim_pieces(&pieces, lead.max(TAIL_GUARD), trail.max(ONSET_GUARD))
                {
                    out.extend(only_silent(candidate, energy));
                }
            }
        }
        previous_end = previous_end.max(word.end);
    }
    out
}

fn trim_pieces(pieces: &[Range<f64>], lead: f64, trail: f64) -> Vec<Range<f64>> {
    let mut out = Vec::new();
    let last = pieces.len().saturating_sub(1);
    for (index, piece) in pieces.iter().enumerate() {
        let start = if index == 0 {
            piece.start + lead
        } else {
            piece.start
        };
        let end = if index == last {
            piece.end - trail
        } else {
            piece.end
        };
        if end - start >= MIN_CUT {
            out.push(start..end);
        }
    }
    out
}

fn tidy(removed: Vec<Range<f64>>, duration: f64) -> Vec<Range<f64>> {
    let mut out: Vec<Range<f64>> = Vec::new();
    for range in removed {
        let start = range.start.max(0.0);
        let end = range.end.min(duration);
        if end - start < MIN_CUT {
            continue;
        }
        match out.last_mut() {
            Some(last) if start - last.end < MIN_KEEP => last.end = last.end.max(end),
            _ => out.push(start..end),
        }
    }
    if let Some(first) = out.first_mut()
        && first.start < MIN_KEEP
    {
        first.start = 0.0;
    }
    if let Some(last) = out.last_mut()
        && duration - last.end < MIN_KEEP
    {
        last.end = duration;
    }
    out
}

fn build(project: &Project, duration: f64, removed: Vec<Range<f64>>) -> Timeline {
    let mut segments = Vec::new();
    let mut cursor = 0.0;
    let mut output = 0.0;
    for cut in &removed {
        if cut.start > cursor {
            segments.push(Segment {
                session_start: cursor,
                session_end: cut.start,
                output_start: output,
            });
            output += cut.start - cursor;
        }
        cursor = cursor.max(cut.end);
    }
    if duration > cursor {
        segments.push(Segment {
            session_start: cursor,
            session_end: duration,
            output_start: output,
        });
        output += duration - cursor;
    }
    let music_end = project
        .tracks
        .iter()
        .flat_map(|track| {
            let speed = track.effective_speed();
            track.clips.iter().map(move |clip| clip.end_at(speed))
        })
        .fold(0.0, f64::max);
    Timeline {
        session_duration: duration,
        removed: removed
            .into_iter()
            .map(|range| Span::new(range.start, range.end))
            .collect(),
        segments,
        voice_duration: output,
        output_duration: output.max(music_end),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Take, Track, VoiceClip, Word};

    fn word(text: &str, start: f64, end: f64, deleted: bool) -> Word {
        Word {
            text: text.into(),
            start,
            end,
            deleted,
            filler: None,
        }
    }

    fn project(words: Vec<Word>) -> Project {
        Project {
            takes: vec![Take {
                id: "k".into(),
                asset: "a.wav".into(),
                duration: 10.0,
                words,
                ..Take::default()
            }],
            tracks: vec![Track {
                id: "a".into(),
                voice_clips: vec![VoiceClip {
                    id: "c".into(),
                    take: "k".into(),
                    source_out: 10.0,
                    ..VoiceClip::default()
                }],
                ..Track::default()
            }],
            ..Project::default()
        }
    }

    #[test]
    fn appended_take_follows_on_the_same_row() {
        let mut project = project(vec![word("a", 1.0, 1.5, false)]);
        project.takes.push(Take {
            id: "k2".into(),
            asset: "b.wav".into(),
            duration: 5.0,
            words: vec![word("b", 0.5, 1.0, false)],
            ..Take::default()
        });
        project.tracks[0].voice_clips.push(VoiceClip {
            id: "c2".into(),
            take: "k2".into(),
            start: 10.0,
            source_out: 5.0,
            ..VoiceClip::default()
        });
        assert!((project.session_duration() - 15.0).abs() < 1e-9);
        let words = merged_words(&project);
        assert_eq!(words.len(), 2);
        assert_eq!((words[1].take, words[1].index), (1, 0));
        assert!((words[1].start - 10.5).abs() < 1e-9);
    }

    #[test]
    fn deleted_word_shortens_output_and_maps_back() {
        let project = project(vec![
            word("hello", 0.5, 1.0, false),
            word("um", 1.2, 1.5, true),
            word("world", 1.7, 2.2, false),
        ]);
        let timeline = compute(&project, None);
        assert_eq!(timeline.removed.len(), 1);
        let cut = timeline.removed[0];
        assert!(cut.start > 1.0 && cut.end < 1.7);
        assert!((timeline.voice_duration - (10.0 - cut.len())).abs() < 1e-9);
        let after = timeline.session_to_output(2.0);
        assert!((timeline.output_to_session(after) - 2.0).abs() < 1e-9);
        assert_eq!(timeline.session_to_output(cut.start + 0.01), cut.start);
    }

    #[test]
    fn pause_rule_shrinks_long_gap() {
        let mut project = project(vec![word("a", 0.0, 0.5, false), word("b", 3.5, 4.0, false)]);
        project.pause_rule = PauseRule {
            enabled: true,
            longer_than: 1.0,
            keep: 0.5,
        };
        let timeline = compute(&project, None);
        assert_eq!(timeline.removed.len(), 1);
        assert!((timeline.removed[0].len() - 2.5).abs() < 1e-6);
    }

    #[test]
    fn manual_cuts_apply_and_merge() {
        let mut project = project(Vec::new());
        project.manual_cuts = vec![Span::new(1.0, 2.0), Span::new(1.5, 3.0)];
        let timeline = compute(&project, None);
        assert_eq!(timeline.removed, vec![Span::new(1.0, 3.0)]);
        assert_eq!(timeline.segments.len(), 2);
        assert!((timeline.voice_duration - 8.0).abs() < 1e-9);
    }

    #[test]
    fn track_speed_scales_duration_and_words() {
        let mut proj = project(vec![word("fast", 2.0, 3.5, false)]);
        proj.tracks[0].speed = 2.0;
        let tl = compute(&proj, None);
        assert!((tl.session_duration - 5.0).abs() < 1e-9);
        assert!((tl.voice_duration - 5.0).abs() < 1e-9);
        let words = merged_words(&proj);
        assert!((words[0].start - 1.0).abs() < 1e-9);
        assert!((words[0].end - 1.75).abs() < 1e-9);
    }
}
