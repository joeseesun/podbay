/**
 * [INPUT]: 依赖 podcast_core::model 的 Project、MarkerKind、Span；依赖 podcast_core::timeline::merged_words 按说话顺序排列全部字；
 *          依赖 pipeline::trim::edit 构造修改
 * [OUTPUT]: 导出 retake_edits：每个口误重录标记前「说错的一遍」
 * [POS]: 前端 src/lib/retakes.ts detectRetakes 的 Rust 移植，供流水线在后端自动剪重录。两边算法必须一致：
 *        前端审阅队列看到这些字已删，就把这条重录当作已处理，不再列出
 *        先用标记后重说的前 2–3 个字，在标记前 22 秒内找最近的同样开头（能对上 = 确定）；
 *        对不上时退到最近的句末标点或 0.7 秒停顿，最多回退 15 秒（= 较确定）
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use podcast_core::model::{MarkerKind, Project, Span};
use podcast_core::timeline::{MergedWord, merged_words};

use super::edits::{Confidence, Edit, EditKind, EditTarget, WordRef};
use super::trim::edit;

const PUNCT: &str = "，。！？、,.!?;:：；“”\"'（）()";
const SENTENCE_END: &[char] = &['。', '！', '？', '.', '!', '?'];

fn normalize(text: &str) -> String {
    text.chars()
        .filter(|c| !c.is_whitespace() && !PUNCT.contains(*c))
        .flat_map(char::to_lowercase)
        .collect()
}

fn is_retake_label(kind: MarkerKind, label: &str) -> bool {
    kind == MarkerKind::Todo
        || label.contains("重录")
        || label.contains("口误")
        || label.to_lowercase().contains("retake")
}

pub fn retake_edits(project: &Project) -> Vec<Edit> {
    let merged = merged_words(project);
    if merged.is_empty() {
        return Vec::new();
    }
    let text = |word: &MergedWord| project.tracks[word.track].words[word.index].text.as_str();
    let mut markers: Vec<_> = project
        .markers
        .iter()
        .filter(|marker| is_retake_label(marker.kind, &marker.label))
        .collect();
    markers.sort_by(|a, b| a.time.total_cmp(&b.time));

    let mut out = Vec::new();
    for marker in markers {
        let at = marker.time;
        let Some(before_end) = merged.iter().rposition(|word| word.start <= at + 0.15) else {
            continue;
        };

        // 标记后重说的开头
        let mut after = String::new();
        for word in merged.iter().skip(before_end + 1).take(14) {
            if word.deleted {
                continue;
            }
            after.push_str(&normalize(text(word)));
            if after.chars().count() >= 6 {
                break;
            }
        }

        let mut window_start = before_end;
        while window_start > 0 && at - merged[window_start - 1].start <= 22.0 {
            window_start -= 1;
        }

        // 策略一：在标记前的窗口里找同样的开头，离标记最近的胜出
        let mut start = None;
        let after_len = after.chars().count();
        let prefix_len = if after_len >= 3 { 3 } else if after_len >= 2 { 2 } else { 0 };
        if prefix_len >= 2 {
            let prefix: String = after.chars().take(prefix_len).collect();
            'search: for i in (window_start..=before_end).rev() {
                let mut chunk = String::new();
                for word in &merged[i..=before_end] {
                    if chunk.chars().count() >= prefix_len + 2 {
                        break;
                    }
                    chunk.push_str(&normalize(text(word)));
                    if chunk.starts_with(&prefix) {
                        start = Some(i);
                        break 'search;
                    }
                }
            }
        }
        let matched = start.is_some();

        // 策略二：退到最近的句末或停顿
        let start = start.unwrap_or_else(|| {
            let mut start = before_end;
            for i in (window_start + 1..=before_end).rev() {
                let (prev, curr) = (&merged[i - 1], &merged[i]);
                if at - prev.start > 15.0 {
                    break;
                }
                if text(prev).ends_with(SENTENCE_END) || curr.start - prev.end >= 0.7 {
                    start = i;
                    break;
                }
                start = i - 1;
            }
            start
        });

        let slice = &merged[start..=before_end];
        if slice.iter().all(|word| word.deleted) {
            continue;
        }
        let snippet: String = slice.iter().map(text).collect::<String>().trim().to_string();
        let (confidence, reason) = if matched {
            (
                Confidence::Certain,
                format!("录音时按 R 标记了重录，剪掉说错的一遍「{snippet}」"),
            )
        } else {
            (
                Confidence::Likely,
                format!("按 R 标记了重录，但没对上重说的开头；按停顿剪掉「{snippet}」"),
            )
        };
        let span = Span::new(slice[0].start, slice[slice.len() - 1].end.max(at));
        let words = slice
            .iter()
            .map(|word| WordRef {
                track_id: project.tracks[word.track].id.clone(),
                index: word.index,
                text: text(word).to_string(),
            })
            .collect();
        out.push(edit(
            EditKind::Retake,
            confidence,
            reason,
            span,
            EditTarget::Words { words },
        ));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use podcast_core::model::{Marker, Track, Word};

    fn project(script: &[(&str, f64)], marker_at: f64) -> Project {
        let words = script
            .iter()
            .map(|(text, start)| Word {
                text: (*text).into(),
                start: *start,
                end: start + 0.3,
                ..Word::default()
            })
            .collect();
        Project {
            tracks: vec![Track {
                id: "t1".into(),
                asset: Some("a.wav".into()),
                words,
                ..Track::default()
            }],
            markers: vec![Marker {
                id: "m1".into(),
                time: marker_at,
                label: "口误重录 1".into(),
                kind: MarkerKind::Todo,
            }],
            ..Project::default()
        }
    }

    fn indices(edit: &Edit) -> Vec<usize> {
        let EditTarget::Words { words } = &edit.target else {
            panic!("重录应落在字上");
        };
        words.iter().map(|word| word.index).collect()
    }

    #[test]
    fn prefix_match_cuts_the_flubbed_take_with_certainty() {
        // 「大家好。今天我们聊」说错，按 R，重说「今天我们聊声音」
        let p = project(
            &[
                ("大家好。", 0.0),
                ("今天", 1.0),
                ("我们", 1.4),
                ("聊", 1.8),
                ("今天", 3.0),
                ("我们", 3.4),
                ("聊声音", 3.8),
            ],
            2.5,
        );
        let edits = retake_edits(&p);
        assert_eq!(edits.len(), 1);
        assert_eq!(edits[0].confidence, Confidence::Certain);
        assert_eq!(indices(&edits[0]), vec![1, 2, 3]);
    }

    #[test]
    fn no_prefix_falls_back_to_the_last_pause_as_likely() {
        let p = project(
            &[("开场", 0.0), ("说错的", 2.0), ("句子", 2.4), ("完全不同", 4.0)],
            3.0,
        );
        let edits = retake_edits(&p);
        assert_eq!(edits[0].confidence, Confidence::Likely);
        assert_eq!(indices(&edits[0]), vec![1, 2]);
    }

    #[test]
    fn already_cut_retakes_are_skipped() {
        let mut p = project(&[("错", 0.0), ("对", 2.0)], 1.0);
        p.tracks[0].words[0].deleted = true;
        assert!(retake_edits(&p).is_empty());
    }
}
