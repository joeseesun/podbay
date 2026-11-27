/**
 * [INPUT]: 依赖 podcast_core::model 的 Project、Span、TrackKind；依赖 pipeline::plan::StepId 标出产生修改的步骤
 * [OUTPUT]: 导出 Confidence、EditKind、WordRef、EditTarget、Edit，以及 apply、revert、is_applied、fingerprint
 * [POS]: 流水线「每处修改」的数据形状与非破坏操作。trim.rs 产出 Edit，run.rs 决定执行哪些，
 *        这里负责把 Edit 落到 Project 上、再原样收回。两种落点：
 *        - 字词：把字标为已删（word.deleted），收回即取消删除
 *        - 区间：往 manual_cuts 里加一段，收回即从全部手动剪切里减掉这段（与用户剪切合并过也能收回）
 *        字词落点记下原文。重新转写后原文对不上，就不碰这些字，避免误删
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use podcast_core::model::{Project, Span, TrackKind};
use serde::{Deserialize, Serialize};

use super::plan::StepId;

/* ============================== 数据形状 ============================== */

/// 三级置信度（PRODUCT.md §2.2）
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Confidence {
    /// 确定：自动执行，记入报告
    Certain,
    /// 较确定：按用户的选择自动执行或进审阅队列
    Likely,
    /// 需判断：不执行，只进审阅队列
    #[default]
    Judgment,
}

/// 修改种类。与前端 SuggestionKind 同名，另加 longPause
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EditKind {
    #[default]
    Hesitation,
    Repetition,
    FalseStart,
    Discourse,
    Ai,
    Retake,
    LongPause,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WordRef {
    pub track_id: String,
    pub index: usize,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum EditTarget {
    Words { words: Vec<WordRef> },
    Cut { span: Span },
}

impl Default for EditTarget {
    fn default() -> Self {
        EditTarget::Words { words: Vec::new() }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Edit {
    pub id: String,
    pub step: StepId,
    pub kind: EditKind,
    pub confidence: Confidence,
    /// 一句话理由，审阅队列与报告原样显示
    pub reason: String,
    /// 会话时间轴上的区间，用于定位与试听
    pub span: Span,
    pub target: EditTarget,
    /// 已落到节目上
    pub applied: bool,
    /// 用户恢复过这处自动修改。之后重跑精简不再自动执行它
    pub declined: bool,
}

/* ============================== 落到节目上 ============================== */

const EPS: f64 = 0.01;

/// 用户手动恢复过的修改，下次精简不再自动执行。用种类与起点识别同一处
pub fn fingerprint(edit: &Edit) -> String {
    format!("{:?}@{}", edit.kind, (edit.span.start * 100.0).round() as i64)
}

fn each_word(project: &mut Project, words: &[WordRef], mut visit: impl FnMut(&mut bool)) {
    for word in words {
        let Some(track) = project
            .tracks
            .iter_mut()
            .find(|track| track.id == word.track_id && track.kind == TrackKind::Voice)
        else {
            continue;
        };
        if let Some(target) = track.words.get_mut(word.index)
            && target.text == word.text
        {
            visit(&mut target.deleted);
        }
    }
}

pub fn apply(project: &mut Project, edit: &Edit) {
    match &edit.target {
        EditTarget::Words { words } => each_word(project, words, |deleted| *deleted = true),
        EditTarget::Cut { span } => project.manual_cuts.push(*span),
    }
}

pub fn revert(project: &mut Project, edit: &Edit) {
    match &edit.target {
        EditTarget::Words { words } => each_word(project, words, |deleted| *deleted = false),
        EditTarget::Cut { span } => {
            project.manual_cuts = subtract(&project.manual_cuts, *span);
        }
    }
}

/// 修改仍在节目上：字词全部仍是已删，或区间仍被手动剪切覆盖
pub fn is_applied(project: &Project, edit: &Edit) -> bool {
    match &edit.target {
        EditTarget::Words { words } => {
            !words.is_empty()
                && words.iter().all(|word| {
                    project
                        .tracks
                        .iter()
                        .find(|track| track.id == word.track_id)
                        .and_then(|track| track.words.get(word.index))
                        .is_some_and(|target| target.text == word.text && target.deleted)
                })
        }
        EditTarget::Cut { span } => project
            .manual_cuts
            .iter()
            .any(|cut| cut.start <= span.start + EPS && cut.end >= span.end - EPS),
    }
}

fn subtract(cuts: &[Span], hole: Span) -> Vec<Span> {
    let mut out = Vec::new();
    for cut in cuts {
        if cut.end <= hole.start || cut.start >= hole.end {
            out.push(*cut);
            continue;
        }
        if cut.start < hole.start - EPS {
            out.push(Span::new(cut.start, hole.start));
        }
        if cut.end > hole.end + EPS {
            out.push(Span::new(hole.end, cut.end));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use podcast_core::model::{Track, Word};

    fn project() -> Project {
        let words = ["今天", "呃", "聊聊"]
            .iter()
            .enumerate()
            .map(|(i, text)| Word {
                text: (*text).into(),
                start: i as f64,
                end: i as f64 + 0.5,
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

    fn word_edit(index: usize, text: &str) -> Edit {
        Edit {
            target: EditTarget::Words {
                words: vec![WordRef {
                    track_id: "t1".into(),
                    index,
                    text: text.into(),
                }],
            },
            ..Edit::default()
        }
    }

    #[test]
    fn word_edits_round_trip() {
        let mut p = project();
        let edit = word_edit(1, "呃");
        apply(&mut p, &edit);
        assert!(p.tracks[0].words[1].deleted);
        assert!(is_applied(&p, &edit));
        revert(&mut p, &edit);
        assert!(!p.tracks[0].words[1].deleted);
        assert!(!is_applied(&p, &edit));
    }

    #[test]
    fn stale_word_edits_leave_retranscribed_text_alone() {
        let mut p = project();
        apply(&mut p, &word_edit(1, "嗯"));
        assert!(!p.tracks[0].words[1].deleted);
    }

    #[test]
    fn cut_edits_survive_merging_with_user_cuts() {
        let mut p = project();
        let edit = Edit {
            target: EditTarget::Cut {
                span: Span::new(10.0, 12.0),
            },
            ..Edit::default()
        };
        apply(&mut p, &edit);
        // 用户后来剪了相邻一段，前端把两段合并
        p.manual_cuts = vec![Span::new(9.0, 12.0)];
        assert!(is_applied(&p, &edit));
        revert(&mut p, &edit);
        assert_eq!(p.manual_cuts, vec![Span::new(9.0, 10.0)]);
        assert!(!is_applied(&p, &edit));
    }
}
