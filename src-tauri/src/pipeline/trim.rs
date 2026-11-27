/**
 * [INPUT]: 依赖 podcast_core::model 的 Project、Span、TrackKind；依赖 podcast_core::disfluency::normalize_word 归一字词；
 *          依赖 pipeline::edits 的 Edit 形状；依赖 pipeline::retake 找口误重录；依赖 store::new_id 生成修改编号
 * [OUTPUT]: 导出 plan（规则精简的全部候选修改）、filler_edits、pause_edits 与 Rules
 * [POS]: 精简步骤的纯规则层，只出候选，不改节目。run.rs 按置信度决定执行哪些
 *        分级（PRODUCT.md §2.2）：
 *        - 确定：独立的「呃」「嗯」、长于阈值（默认 2 秒）的静音、能对上前缀的按 R 重录
 *        - 较确定：口吃重复、说一半重说、对不上前缀的按 R 重录
 *        - 需判断：口头禅、「啊」这类可能承载语气的字、AI 标记
 *        口水词的种类来自转写时 commands::remark_fillers 写在字上的 filler 标注，这里不重新识别
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use std::collections::HashSet;
use std::ops::Range;

use podcast_core::disfluency::normalize_word;
use podcast_core::model::{Project, Span, TrackKind};

use serde_json::{Value, json};

use super::edits::{self, Confidence, Edit, EditKind, EditTarget, WordRef};
use super::plan::StepId;
use super::retake;
use crate::store;

/// 独立成词时可以放心剪的语气词。「啊」「哦」常是句末语气，不在此列
const CERTAIN_HESITATIONS: &[&str] = &[
    "呃", "额", "嗯", "呃呃", "嗯嗯", "额额", "唔", "um", "uh", "umm", "uhm", "erm", "er",
];

/// 精简规则的阈值，来自设置里的 PipelinePolicy
#[derive(Clone, Copy, Debug)]
pub struct Rules {
    /// 静音长于它就缩短（秒）
    pub long_pause: f64,
    /// 缩短后保留的静音（秒）
    pub pause_keep: f64,
}

pub fn plan(project: &Project, silences: &[Range<f64>], rules: Rules) -> Vec<Edit> {
    let mut edits = filler_edits(project);
    edits.extend(retake::retake_edits(project));
    edits.extend(pause_edits(silences, &project.manual_cuts, rules));
    edits.sort_by(|a, b| a.span.start.total_cmp(&b.span.start));
    edits
}

pub(super) fn edit(
    kind: EditKind,
    confidence: Confidence,
    reason: String,
    span: Span,
    target: EditTarget,
) -> Edit {
    Edit {
        id: store::new_id(),
        step: StepId::Trim,
        kind,
        confidence,
        reason,
        span,
        target,
        applied: false,
        declined: false,
    }
}

/* ============================== 重跑与执行 ============================== */

/// 精简一次：先收回上次的自动修改，再按规则重新产出并执行。
/// 上次自动执行、而用户已恢复的修改，记为 declined，这次不再自动执行。
/// 「较确定」级按 auto_likely 执行；None（还没问过用户）时先不执行
pub fn rework(
    project: &mut Project,
    previous: &[Edit],
    silences: &[Range<f64>],
    rules: Rules,
    auto_likely: Option<bool>,
) -> Vec<Edit> {
    let mut declined: HashSet<String> = HashSet::new();
    for edit in previous {
        if edit.declined {
            declined.insert(edits::fingerprint(edit));
        } else if edit.applied {
            if edits::is_applied(project, edit) {
                edits::revert(project, edit);
            } else {
                declined.insert(edits::fingerprint(edit));
            }
        }
    }
    let mut out = plan(project, silences, rules);
    for edit in &mut out {
        if declined.contains(&edits::fingerprint(edit)) {
            edit.declined = true;
            continue;
        }
        let run = match edit.confidence {
            Confidence::Certain => true,
            Confidence::Likely => auto_likely == Some(true),
            Confidence::Judgment => false,
        };
        if run {
            edits::apply(project, edit);
            edit.applied = true;
        }
    }
    out
}

/// 一句话结果与报告用的计数
pub fn summarize(edits: &[Edit]) -> (String, Value) {
    let applied = |kinds: &[EditKind]| {
        edits
            .iter()
            .filter(|edit| edit.applied && kinds.contains(&edit.kind))
            .count()
    };
    let fillers = applied(&[
        EditKind::Hesitation,
        EditKind::Repetition,
        EditKind::FalseStart,
    ]);
    let pauses = applied(&[EditKind::LongPause]);
    let retakes = applied(&[EditKind::Retake]);
    let pending = edits
        .iter()
        .filter(|edit| !edit.applied && !edit.declined)
        .count();
    let mut parts = Vec::new();
    for (count, what) in [(fillers, "口水词"), (pauses, "长停顿"), (retakes, "重录")] {
        if count > 0 {
            parts.push(format!("{count} 处{what}"));
        }
    }
    let mut message = if parts.is_empty() {
        "没有需要自动剪的地方".to_string()
    } else {
        format!("自动剪掉 {}", parts.join("、"))
    };
    if pending > 0 {
        message.push_str(&format!("；{pending} 处待你判断"));
    }
    let summary = json!({ "fillers": fillers, "pauses": pauses, "retakes": retakes, "pending": pending });
    (message, summary)
}

/* ============================== 口水词 ============================== */

fn classify(kind: &str, phrase: &str, texts: &[String]) -> (EditKind, Confidence, String) {
    match kind {
        "hesitation" if texts.iter().all(|text| CERTAIN_HESITATIONS.contains(&normalize_word(text).as_str())) => (
            EditKind::Hesitation,
            Confidence::Certain,
            format!("独立的语气词「{phrase}」，不承载意思"),
        ),
        "hesitation" => (
            EditKind::Hesitation,
            Confidence::Judgment,
            format!("「{phrase}」可能是句末语气，需要你判断"),
        ),
        "repetition" => (
            EditKind::Repetition,
            Confidence::Likely,
            format!("口吃重复「{phrase}」，剪掉多说的一遍"),
        ),
        "falseStart" => (
            EditKind::FalseStart,
            Confidence::Likely,
            format!("说一半重说「{phrase}」，剪掉放弃的半句"),
        ),
        "ai" => (
            EditKind::Ai,
            Confidence::Judgment,
            format!("AI 精修认为「{phrase}」可以剪"),
        ),
        _ => (
            EditKind::Discourse,
            Confidence::Judgment,
            format!("口头禅「{phrase}」有时承担衔接，需要你判断"),
        ),
    }
}

/// 按字上的 filler 标注，把相邻的同类未删字连成一处候选
pub fn filler_edits(project: &Project) -> Vec<Edit> {
    let mut out = Vec::new();
    for track in project
        .tracks
        .iter()
        .filter(|track| track.kind == TrackKind::Voice && track.asset.is_some())
    {
        let words = &track.words;
        let mut index = 0;
        while index < words.len() {
            let Some(kind) = words[index].filler.as_deref().filter(|_| !words[index].deleted) else {
                index += 1;
                continue;
            };
            let start = index;
            while index < words.len()
                && !words[index].deleted
                && words[index].filler.as_deref() == Some(kind)
            {
                index += 1;
            }
            let run = &words[start..index];
            let texts: Vec<String> = run.iter().map(|word| word.text.clone()).collect();
            let phrase = texts.concat();
            let (kind, confidence, reason) = classify(kind, phrase.trim(), &texts);
            let span = Span::new(
                track.offset + run[0].start,
                track.offset + run[run.len() - 1].end.max(run[run.len() - 1].start),
            );
            let target = EditTarget::Words {
                words: (start..index)
                    .map(|i| WordRef {
                        track_id: track.id.clone(),
                        index: i,
                        text: words[i].text.clone(),
                    })
                    .collect(),
            };
            out.push(edit(kind, confidence, reason, span, target));
        }
    }
    out
}

/* ============================== 长静音 ============================== */

/// 静音长于阈值时，只剪中段，前后各留一点呼吸（与 timeline 的长停顿规则同一比例）
pub fn pause_edits(silences: &[Range<f64>], existing: &[Span], rules: Rules) -> Vec<Edit> {
    let keep = rules.pause_keep.max(0.0);
    let lead = keep * 0.45;
    let trail = keep - lead;
    silences
        .iter()
        .filter(|silence| silence.end - silence.start >= rules.long_pause.max(keep + 0.05))
        .filter_map(|silence| {
            let cut = Span::new(silence.start + lead, silence.end - trail);
            let covered = existing
                .iter()
                .any(|span| span.start <= cut.start + 0.01 && span.end >= cut.end - 0.01);
            (!covered).then(|| {
                edit(
                    EditKind::LongPause,
                    Confidence::Certain,
                    format!(
                        "静音 {:.1} 秒，缩短到 {:.1} 秒",
                        silence.end - silence.start,
                        keep
                    ),
                    Span::new(silence.start, silence.end),
                    EditTarget::Cut { span: cut },
                )
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use podcast_core::model::{Track, Word};

    const RULES: Rules = Rules {
        long_pause: 2.0,
        pause_keep: 0.5,
    };

    fn track(words: &[(&str, Option<&str>)]) -> Project {
        let words = words
            .iter()
            .enumerate()
            .map(|(i, (text, filler))| Word {
                text: (*text).into(),
                start: i as f64 * 0.4,
                end: i as f64 * 0.4 + 0.3,
                filler: filler.map(str::to_string),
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
            ..Project::default()
        }
    }

    fn tiers(project: &Project) -> Vec<(EditKind, Confidence)> {
        filler_edits(project)
            .iter()
            .map(|edit| (edit.kind, edit.confidence))
            .collect()
    }

    #[test]
    fn standalone_uh_is_certain_but_ah_needs_judgment() {
        let p = track(&[
            ("今天", None),
            ("呃", Some("hesitation")),
            ("聊", None),
            ("啊", Some("hesitation")),
        ]);
        assert_eq!(
            tiers(&p),
            vec![
                (EditKind::Hesitation, Confidence::Certain),
                (EditKind::Hesitation, Confidence::Judgment)
            ]
        );
    }

    #[test]
    fn stutters_are_likely_and_discourse_needs_judgment() {
        let p = track(&[
            ("我", Some("repetition")),
            ("我", Some("repetition")),
            ("觉得", None),
            ("然后", Some("discourse")),
        ]);
        let edits = filler_edits(&p);
        assert_eq!(
            tiers(&p),
            vec![
                (EditKind::Repetition, Confidence::Likely),
                (EditKind::Discourse, Confidence::Judgment)
            ]
        );
        let EditTarget::Words { words } = &edits[0].target else {
            panic!("口吃应落在字上");
        };
        assert_eq!(words.len(), 2);
        assert!(edits[0].reason.contains("我我"));
    }

    #[test]
    fn deleted_words_are_not_proposed_again() {
        let mut p = track(&[("呃", Some("hesitation"))]);
        p.tracks[0].words[0].deleted = true;
        assert!(filler_edits(&p).is_empty());
    }

    #[test]
    fn only_pauses_of_two_seconds_or_more_are_cut_keeping_breath() {
        let silences = vec![1.0..2.5, 10.0..13.0, 20.0..22.0];
        let edits = pause_edits(&silences, &[], RULES);
        assert_eq!(edits.len(), 2);
        assert!(edits.iter().all(|edit| edit.confidence == Confidence::Certain));
        let EditTarget::Cut { span } = edits[0].target else {
            panic!("长静音应是区间剪切");
        };
        assert!((span.start - 10.225).abs() < 1e-9);
        assert!((span.end - 12.725).abs() < 1e-9);
        assert!((span.end - span.start - 2.5).abs() < 1e-9, "剪后留 0.5 秒");
    }

    #[test]
    fn rework_runs_certain_only_until_the_user_decides_on_likely() {
        let mut p = track(&[
            ("呃", Some("hesitation")),
            ("我", Some("repetition")),
            ("我", Some("repetition")),
            ("然后", Some("discourse")),
        ]);
        let edits = rework(&mut p, &[], &[], RULES, None);
        let deleted: Vec<bool> = p.tracks[0].words.iter().map(|w| w.deleted).collect();
        assert_eq!(deleted, vec![true, false, false, false]);
        assert_eq!(edits.iter().filter(|e| e.applied).count(), 1);

        let mut q = track(&[("我", Some("repetition")), ("我", Some("repetition"))]);
        rework(&mut q, &[], &[], RULES, Some(true));
        assert!(q.tracks[0].words.iter().all(|w| w.deleted));
    }

    #[test]
    fn rerunning_is_idempotent_and_respects_restored_edits() {
        let mut p = track(&[
            ("呃", Some("hesitation")),
            ("好", None),
            ("嗯", Some("hesitation")),
        ]);
        let first = rework(&mut p, &[], &[10.0..13.0], RULES, None);
        assert_eq!(p.manual_cuts.len(), 1);
        let again = rework(&mut p, &first, &[10.0..13.0], RULES, None);
        assert_eq!(p.manual_cuts.len(), 1, "重跑不叠加剪切");
        assert!(p.tracks[0].words[0].deleted && p.tracks[0].words[2].deleted);

        // 用户点回了第一个「呃」
        p.tracks[0].words[0].deleted = false;
        let third = rework(&mut p, &again, &[10.0..13.0], RULES, None);
        assert!(!p.tracks[0].words[0].deleted, "用户恢复的不再自动剪");
        assert!(p.tracks[0].words[2].deleted);
        assert!(third.iter().any(|e| e.declined));
        let (message, _) = summarize(&third);
        assert_eq!(message, "自动剪掉 1 处口水词、1 处长停顿");
    }

    #[test]
    fn pauses_already_cut_are_skipped() {
        let edits = pause_edits(&[10.0..13.0], &[Span::new(9.0, 14.0)], RULES);
        assert!(edits.is_empty());
    }
}
