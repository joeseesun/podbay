//! [INPUT]: 依赖 model 的 Word、Marker、MarkerKind
//! [OUTPUT]: 导出 apply_spoken_commands（口头指令识别）与 SPOKEN_ID_PREFIX
//! [POS]: podcast-core 的纯函数文稿后处理器。src-tauri 在转写结果写入音轨时调用：
//!        把「这段重来」「这里剪掉」「标个重点」变成标记，并把指令本身标为已删（非破坏，点字可恢复）
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

use crate::model::{Marker, MarkerKind, Word};

/// 口头指令生成的标记 id 前缀；同一音轨重转写时按 id 去重
pub const SPOKEN_ID_PREFIX: &str = "spoken";

/// 指令前后至少一侧要有这么长的停顿（或标点、文稿边界），才算是在「下指令」而不是在聊天
const BOUNDARY_GAP: f64 = 0.25;

struct Command {
    kind: MarkerKind,
    label: &'static str,
    phrases: &'static [&'static str],
}

// 只收明显是「对剪辑说话」的短语；「这是重点」「重来一遍」常出现在正文里，故不收
const COMMANDS: &[Command] = &[
    Command {
        kind: MarkerKind::Todo,
        label: "这段重来",
        phrases: &["这段重来", "这段重录", "这句重来", "这句重录", "刚才那段重来", "刚才那句重来"],
    },
    Command {
        kind: MarkerKind::Todo,
        label: "这里剪掉",
        phrases: &["这里剪掉", "这段剪掉", "这句剪掉", "这里删掉", "这段删掉", "这句删掉", "剪掉这段"],
    },
    Command {
        kind: MarkerKind::Highlight,
        label: "标个重点",
        phrases: &["标个重点", "标一下重点", "标记重点", "标个金句", "标一下金句"],
    },
];

/// 文稿压平后的一个字：所属词下标，以及它前面是否有「断点」
struct Glyph {
    ch: char,
    word: usize,
    break_before: bool,
}

/// 识别口头指令。命中的词置为 deleted，返回应加到节目上的标记（时间是录音时间轴秒）。
/// `offset` 是音轨在录音时间轴上的起点；`track_id` 用来生成稳定的标记 id。
pub fn apply_spoken_commands(words: &mut [Word], offset: f64, track_id: &str) -> Vec<Marker> {
    let glyphs = flatten(words);
    let mut markers = Vec::new();
    let mut at = 0;
    while at < glyphs.len() {
        let Some((len, command)) = match_at(&glyphs, at) else {
            at += 1;
            continue;
        };
        let end = at + len;
        let left = glyphs[at].break_before;
        let right = glyphs.get(end).is_none_or(|g| g.break_before);
        if !(left || right) {
            at += 1;
            continue;
        }
        let first = glyphs[at].word;
        let last = glyphs[end - 1].word;
        for word in &mut words[first..=last] {
            word.deleted = true;
        }
        let time = offset + words[first].start;
        markers.push(Marker {
            id: format!("{SPOKEN_ID_PREFIX}-{track_id}-{}", (time * 1000.0).round() as i64),
            time,
            label: format!("口头指令：{}", command.label),
            kind: command.kind,
        });
        at = end;
    }
    markers
}

/// 把未删的词压成字序列，丢掉标点与空白，但把它们记成断点
fn flatten(words: &[Word]) -> Vec<Glyph> {
    let mut glyphs: Vec<Glyph> = Vec::new();
    let mut pending_break = true;
    let mut prev_end: Option<f64> = None;
    for (index, word) in words.iter().enumerate() {
        if word.deleted {
            pending_break = true;
            prev_end = None;
            continue;
        }
        if prev_end.is_some_and(|end| word.start - end >= BOUNDARY_GAP) {
            pending_break = true;
        }
        for ch in word.text.chars() {
            if ch.is_alphanumeric() {
                glyphs.push(Glyph {
                    ch,
                    word: index,
                    break_before: pending_break,
                });
                pending_break = false;
            } else {
                pending_break = true;
            }
        }
        prev_end = Some(word.end);
    }
    glyphs
}

/// 在 at 处找最长的指令短语
fn match_at(glyphs: &[Glyph], at: usize) -> Option<(usize, &'static Command)> {
    let mut best: Option<(usize, &'static Command)> = None;
    for command in COMMANDS {
        for phrase in command.phrases {
            let len = phrase.chars().count();
            let hit = glyphs.len() >= at + len
                && phrase
                    .chars()
                    .zip(&glyphs[at..at + len])
                    .all(|(want, glyph)| want == glyph.ch);
            if hit && best.is_none_or(|(top, _)| len > top) {
                best = Some((len, command));
            }
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 按字建词，每字 0.2 秒；`gaps` 里的下标前插入 0.5 秒停顿
    fn words(text: &str, gaps: &[usize]) -> Vec<Word> {
        let mut t = 0.0;
        text.chars()
            .enumerate()
            .map(|(index, ch)| {
                if gaps.contains(&index) {
                    t += 0.5;
                }
                let word = Word {
                    text: ch.to_string(),
                    start: t,
                    end: t + 0.2,
                    ..Word::default()
                };
                t += 0.2;
                word
            })
            .collect()
    }

    fn kept(words: &[Word]) -> String {
        words.iter().filter(|w| !w.deleted).map(|w| w.text.as_str()).collect()
    }

    #[test]
    fn 停顿后的指令变成标记并被剪掉() {
        // 「今天聊播客」停顿「这段重来」停顿「今天聊播客」
        let mut list = words("今天聊播客这段重来今天聊播客", &[5, 9]);
        let markers = apply_spoken_commands(&mut list, 10.0, "t1");
        assert_eq!(kept(&list), "今天聊播客今天聊播客");
        assert_eq!(markers.len(), 1);
        assert_eq!(markers[0].kind, MarkerKind::Todo);
        assert_eq!(markers[0].label, "口头指令：这段重来");
        assert!((markers[0].time - (10.0 + 1.0 + 0.5)).abs() < 1e-9);
        assert_eq!(markers[0].id, "spoken-t1-11500");
    }

    #[test]
    fn 三种指令都能识别() {
        let mut list = words("开场。这里剪掉。好的，标个重点！这句重录", &[]);
        let markers = apply_spoken_commands(&mut list, 0.0, "t");
        let kinds: Vec<_> = markers.iter().map(|m| (m.kind, m.label.as_str())).collect();
        assert_eq!(
            kinds,
            vec![
                (MarkerKind::Todo, "口头指令：这里剪掉"),
                (MarkerKind::Highlight, "口头指令：标个重点"),
                (MarkerKind::Todo, "口头指令：这段重来"),
            ]
        );
        assert_eq!(kept(&list), "开场。。好的，！");
    }

    #[test]
    fn 正文里连读的短语不当指令() {
        // 没有任何停顿或标点：「我们把这段重来的经历讲讲」
        let mut list = words("我们把这段重来的经历讲讲", &[]);
        let markers = apply_spoken_commands(&mut list, 0.0, "t");
        assert!(markers.is_empty());
        assert!(list.iter().all(|w| !w.deleted));
    }

    #[test]
    fn 已删的词不参与识别() {
        let mut list = words("这段重来", &[]);
        list[1].deleted = true;
        let markers = apply_spoken_commands(&mut list, 0.0, "t");
        assert!(markers.is_empty());
    }

    #[test]
    fn 多字词也能命中并整词剪掉() {
        let mut list = vec![
            Word { text: "好".into(), start: 0.0, end: 0.2, ..Word::default() },
            Word { text: "标个".into(), start: 0.8, end: 1.1, ..Word::default() },
            Word { text: "重点".into(), start: 1.1, end: 1.4, ..Word::default() },
            Word { text: "继续".into(), start: 1.5, end: 1.8, ..Word::default() },
        ];
        let markers = apply_spoken_commands(&mut list, 0.0, "t");
        assert_eq!(markers.len(), 1);
        assert_eq!(markers[0].kind, MarkerKind::Highlight);
        assert_eq!(kept(&list), "好继续");
    }
}
