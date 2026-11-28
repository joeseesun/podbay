use std::fmt::Write;

use crate::fillers::{is_cjk, is_punctuation};
use crate::model::Project;
use crate::timeline::{Timeline, merged_words};

#[derive(Clone, Debug, PartialEq)]
pub struct Line {
    pub start: f64,
    pub end: f64,
    pub speaker: String,
    pub text: String,
}

struct Placed<'a> {
    start: f64,
    end: f64,
    speaker: &'a str,
    text: &'a str,
}

fn placed<'a>(project: &'a Project, timeline: &Timeline) -> Vec<Placed<'a>> {
    merged_words(project)
        .into_iter()
        .filter(|word| !word.deleted && !timeline.is_removed((word.start + word.end) / 2.0))
        .map(|word| {
            Placed {
                start: timeline.session_to_output(word.start),
                end: timeline.session_to_output(word.end),
                speaker: &project.tracks[word.track].name,
                text: project.takes[word.take].words[word.index].text.trim(),
            }
        })
        .filter(|word| !word.text.is_empty())
        .collect()
}

fn width(text: &str) -> f32 {
    text.chars()
        .map(|c| if is_cjk(c) { 1.0 } else { 0.55 })
        .sum()
}

fn push_word(line: &mut String, text: &str) {
    if let (Some(last), Some(first)) = (line.chars().last(), text.chars().next())
        && !is_cjk(last)
        && !is_cjk(first)
        && !is_punctuation(first)
    {
        line.push(' ');
    }
    line.push_str(text);
}

fn group(
    project: &Project,
    timeline: &Timeline,
    max_width: f32,
    min_width: f32,
    pause: f64,
) -> Vec<Line> {
    let mut lines: Vec<Line> = Vec::new();
    let mut current: Option<Line> = None;
    for word in placed(project, timeline) {
        let breaks = current.as_ref().is_some_and(|line| {
            line.speaker != word.speaker
                || word.start - line.end >= pause
                || width(&line.text) + width(word.text) > max_width
                || (width(&line.text) >= min_width
                    && line
                        .text
                        .ends_with(['。', '！', '？', '.', '!', '?', '，', ',']))
        });
        if breaks && let Some(line) = current.take() {
            lines.push(line);
        }
        let line = current.get_or_insert_with(|| Line {
            start: word.start,
            end: word.end,
            speaker: word.speaker.to_string(),
            text: String::new(),
        });
        push_word(&mut line.text, word.text);
        line.end = word.end;
    }
    lines.extend(current);
    lines
}

pub fn paragraphs(project: &Project, timeline: &Timeline) -> Vec<Line> {
    group(project, timeline, 400.0, 120.0, 2.0)
}

pub fn subtitle_lines(project: &Project, timeline: &Timeline) -> Vec<Line> {
    group(project, timeline, 18.0, 8.0, 0.8)
}

pub fn clock(seconds: f64) -> String {
    let total = seconds.max(0.0) as u64;
    let (hours, minutes, secs) = (total / 3600, total / 60 % 60, total % 60);
    if hours > 0 {
        format!("{hours}:{minutes:02}:{secs:02}")
    } else {
        format!("{minutes:02}:{secs:02}")
    }
}

fn srt_time(seconds: f64) -> String {
    let ms = (seconds.max(0.0) * 1000.0).round() as u64;
    format!(
        "{:02}:{:02}:{:02},{:03}",
        ms / 3_600_000,
        ms / 60_000 % 60,
        ms / 1000 % 60,
        ms % 1000
    )
}

pub fn to_srt(lines: &[Line]) -> String {
    let mut out = String::new();
    for (index, line) in lines.iter().enumerate() {
        let text = line.text.trim_end_matches(['，', ',', '。']);
        let _ = write!(
            out,
            "{}\n{} --> {}\n{}\n\n",
            index + 1,
            srt_time(line.start),
            srt_time(line.end.max(line.start + 0.2)),
            text
        );
    }
    out
}

fn vtt_time(seconds: f64) -> String {
    srt_time(seconds).replace(',', ".")
}

pub fn to_vtt(lines: &[Line]) -> String {
    let mut out = String::from("WEBVTT\n\n");
    for line in lines {
        let text = line.text.trim_end_matches(['，', ',', '。']);
        let _ = write!(
            out,
            "{} --> {}\n{}\n\n",
            vtt_time(line.start),
            vtt_time(line.end.max(line.start + 0.2)),
            text
        );
    }
    out
}

/// Formats chapter markers on the edited timeline (`mm:ss Title`), ready for
/// Xiaoyuzhou, Apple Podcasts and YouTube.
pub fn to_chapters(project: &Project, timeline: &Timeline) -> String {
    let mut items: Vec<(f64, &str)> = project
        .markers
        .iter()
        .filter(|marker| !marker.label.trim().is_empty())
        .map(|marker| (timeline.session_to_output(marker.time), marker.label.trim()))
        .collect();
    items.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut out = String::new();
    for (time, label) in items {
        let _ = writeln!(out, "{} {}", clock(time), label);
    }
    out
}

pub fn to_text(lines: &[Line], with_speakers: bool) -> String {
    let mut out = String::new();
    for line in lines {
        if with_speakers {
            let _ = writeln!(
                out,
                "[{}] {}：{}\n",
                clock(line.start),
                line.speaker,
                line.text
            );
        } else {
            let _ = writeln!(out, "[{}] {}\n", clock(line.start), line.text);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Take, Track, VoiceClip, Word};
    use crate::timeline::compute;

    #[test]
    fn deleted_words_leave_the_transcript() {
        let words = ["大", "家", "好，", "呃", "今", "天"]
            .iter()
            .enumerate()
            .map(|(index, text)| Word {
                text: (*text).into(),
                start: index as f64 * 0.3,
                end: index as f64 * 0.3 + 0.2,
                deleted: index == 3,
                filler: None,
            })
            .collect();
        let project = Project {
            takes: vec![Take {
                id: "k".into(),
                asset: "a".into(),
                duration: 3.0,
                words,
                ..Take::default()
            }],
            tracks: vec![Track {
                name: "主持人".into(),
                voice_clips: vec![VoiceClip {
                    take: "k".into(),
                    source_out: 3.0,
                    ..VoiceClip::default()
                }],
                ..Track::default()
            }],
            ..Project::default()
        };
        let timeline = compute(&project, None);
        let lines = paragraphs(&project, &timeline);
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].text, "大家好，今天");
        assert!(to_srt(&subtitle_lines(&project, &timeline)).contains("00:00:00,000"));
    }
}
