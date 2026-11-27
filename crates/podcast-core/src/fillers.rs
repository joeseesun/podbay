//! Filler-word candidates for one track. The Chinese rules are ported from
//! Capwise `caption_review.rs` (`safe_to_hide` and friends); English uses the
//! copied `disfluency` detector.
use std::ops::Range;

use serde::Serialize;

use crate::disfluency::{self, DisfluencyKind, DisfluencyToken, is_hesitation, normalize_word};
use crate::model::Word;

pub const DEFAULT_FILLERS: &[&str] = &["呃", "额", "嗯", "啊", "然后"];
const CJK_HESITATIONS: &[&str] = &["呃", "额", "嗯", "啊", "哎", "哦", "唔", "噢", "呃呃"];
const SENTENCE_PAUSE: f64 = 1.0;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FillerHit {
    pub start: usize,
    pub end: usize,
    pub kind: String,
    pub phrase: String,
}

fn kind_name(kind: DisfluencyKind) -> &'static str {
    match kind {
        DisfluencyKind::Hesitation => "hesitation",
        DisfluencyKind::Repetition => "repetition",
        DisfluencyKind::FalseStart => "falseStart",
        DisfluencyKind::Discourse => "discourse",
    }
}

pub fn detect(words: &[Word], fillers: &[String]) -> Vec<FillerHit> {
    let mut kinds: Vec<Option<&'static str>> = vec![None; words.len()];
    let tokens: Vec<DisfluencyToken<'_>> = words
        .iter()
        .map(|word| DisfluencyToken {
            text: &word.text,
            start: word.start,
            end: word.end,
        })
        .collect();
    for found in disfluency::detect_disfluencies(&tokens) {
        for index in found.words {
            if let Some(slot) = kinds.get_mut(index)
                && slot.is_none()
            {
                *slot = Some(kind_name(found.kind));
            }
        }
    }
    for segment in segments(words) {
        let slice = &words[segment.clone()];
        let terms: Vec<String> = slice
            .iter()
            .map(|word| normalize_word(&word.text))
            .collect();
        for index in 0..slice.len() {
            if kinds[segment.start + index].is_some() {
                continue;
            }
            kinds[segment.start + index] = classify(slice, &terms, index, fillers);
        }
    }

    let mut hits: Vec<FillerHit> = Vec::new();
    let mut index = 0;
    while index < words.len() {
        let Some(kind) = kinds[index] else {
            index += 1;
            continue;
        };
        let start = index;
        index += 1;
        while index < words.len()
            && kinds[index] == Some(kind)
            && words[index].start - words[index - 1].end < SENTENCE_PAUSE
            && kind != "repetition"
        {
            index += 1;
        }
        let phrase = join_words(&words[start..index]);
        hits.push(FillerHit {
            start,
            end: index,
            kind: kind.to_string(),
            phrase,
        });
    }
    hits
}

pub fn join_words(words: &[Word]) -> String {
    let mut out = String::new();
    for word in words {
        let text = word.text.trim();
        if let (Some(last), Some(first)) = (out.chars().last(), text.chars().next())
            && !is_cjk(last)
            && !is_cjk(first)
            && !is_punctuation(first)
        {
            out.push(' ');
        }
        out.push_str(text);
    }
    out
}

pub fn is_cjk(c: char) -> bool {
    matches!(c as u32, 0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xF900..=0xFAFF | 0x3040..=0x30FF | 0xAC00..=0xD7AF)
}

pub fn is_punctuation(c: char) -> bool {
    matches!(
        c,
        '，' | '。'
            | '、'
            | '；'
            | '：'
            | '？'
            | '！'
            | ','
            | '.'
            | ';'
            | ':'
            | '?'
            | '!'
            | '…'
            | '"'
            | '“'
            | '”'
    )
}

fn ends_sentence(text: &str) -> bool {
    text.trim_end().ends_with(['。', '！', '？', '.', '!', '?'])
}

fn segments(words: &[Word]) -> Vec<Range<usize>> {
    let mut out = Vec::new();
    let mut start = 0;
    for index in 0..words.len() {
        let last = index + 1 == words.len();
        let breaks = last
            || ends_sentence(&words[index].text)
            || words[index + 1].start - words[index].end >= SENTENCE_PAUSE;
        if breaks {
            out.push(start..index + 1);
            start = index + 1;
        }
    }
    out
}

fn protected_meaning(text: &str) -> bool {
    text.chars()
        .any(|ch| ch.is_numeric() || matches!(ch, '不' | '没' | '无' | '未' | '非' | '别'))
        || matches!(
            text.trim().to_ascii_lowercase().as_str(),
            "not" | "no" | "never" | "without"
        )
}

fn classify(
    words: &[Word],
    terms: &[String],
    index: usize,
    fillers: &[String],
) -> Option<&'static str> {
    let word = words.get(index)?;
    if terms[index].is_empty()
        || protected_meaning(&word.text)
        || word.text.contains(['?', '？', '!', '！'])
    {
        return None;
    }
    let previous_or_next = index > 0 || index + 1 < terms.len();
    if previous_or_next && is_hesitation(&word.text) {
        return Some("hesitation");
    }
    if in_repeated_phrase(words, terms, index) {
        return Some("repetition");
    }
    fillers.iter().find_map(|filler| {
        let filler = normalize_word(filler);
        in_hideable_filler(words, terms, index, &filler).then(|| {
            if CJK_HESITATIONS.contains(&filler.as_str()) {
                "hesitation"
            } else {
                "discourse"
            }
        })
    })
}

/// True when the word belongs to the user's filler, whether the recogniser
/// returned it as one word or one character at a time, in a spot where it can
/// only be a filler candidate. Whether it carries meaning is left to review.
fn in_hideable_filler(words: &[Word], terms: &[String], index: usize, filler: &str) -> bool {
    let size = filler.chars().count();
    if size == 0 || protected_meaning(filler) {
        return false;
    }
    (index.saturating_sub(size - 1)..=index).any(|start| {
        let Some(len) = (1..=size)
            .find(|len| start + len <= terms.len() && terms[start..start + len].concat() == filler)
        else {
            return false;
        };
        let span = &words[start..start + len];
        if index >= start + len
            || span
                .iter()
                .any(|word| word.text.contains(['?', '？', '!', '！']))
        {
            return false;
        }
        let last = span[len - 1].text.trim_end();
        let previous = start
            .checked_sub(1)
            .map_or("", |index| terms[index].as_str());
        // Chinese recognisers return one character per word, so look a few words ahead.
        let following: String = terms[start + len..]
            .iter()
            .take(4)
            .map(String::as_str)
            .collect();
        let opens_clause = start == 0
            || words[start - 1]
                .text
                .trim_end()
                .ends_with(['，', '。', '、', '；', '：', ',', '.', ';', ':']);
        match filler {
            "呃" | "额" => !previous.is_empty() || !following.is_empty(),
            "嗯" => {
                !following.is_empty()
                    && !["可以", "好", "行", "是", "对", "知道", "明白"]
                        .iter()
                        .any(|affirm| following.starts_with(affirm))
            }
            "啊" => {
                !following.is_empty()
                    && !matches!(previous, "对" | "是" | "好" | "行")
                    && !last.ends_with(['。', '.'])
            }
            "哎" | "哦" => previous == filler || following.starts_with(filler),
            "然后" => {
                !following.is_empty()
                    && (start == 0 || last.ends_with(['，', '、', ',']) || opens_clause)
                    && !words[..start]
                        .iter()
                        .rev()
                        .take_while(|word| {
                            !ends_sentence(&word.text)
                                && !word.text.trim_end().ends_with(['；', ';'])
                        })
                        .any(|word| word.text.contains('先'))
            }
            _ => !following.is_empty() && (opens_clause || last.ends_with(['，', '、', ','])),
        }
    })
}

/// True when the word sits in the first copy of a phrase said twice in a row
/// ("整个整个", "然后然后", "the the"); removing that copy reads as said once.
fn in_repeated_phrase(words: &[Word], terms: &[String], index: usize) -> bool {
    (1..=4).any(|len| {
        (index.saturating_sub(len - 1)..=index).any(|start| {
            let end = start + len;
            if end + len > terms.len() || terms[start..end + len].iter().any(String::is_empty) {
                return false;
            }
            let phrase = terms[start..end].concat();
            phrase == terms[end..end + len].concat()
                && stutter_phrase(&phrase)
                && !words[start..end]
                    .iter()
                    .any(|word| word.text.trim_end().ends_with(['。', '.', '；', ';']))
        })
    })
}

fn stutter_phrase(phrase: &str) -> bool {
    if protected_meaning(phrase) || matches!(phrase, "一个" | "讨论" | "看看") {
        return false;
    }
    if phrase
        .chars()
        .all(|ch| ch.is_alphabetic() && !ch.is_ascii())
    {
        // A lone repeated character is usually a real word ("看看", "常常").
        return phrase.chars().count() >= 2
            || matches!(
                phrase,
                "我" | "你" | "他" | "她" | "它" | "这" | "那" | "就" | "把" | "在" | "要"
            );
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(texts: &[&str]) -> Vec<Word> {
        texts
            .iter()
            .enumerate()
            .map(|(index, text)| Word {
                text: (*text).to_string(),
                start: index as f64 * 0.3,
                end: index as f64 * 0.3 + 0.2,
                ..Word::default()
            })
            .collect()
    }

    fn defaults() -> Vec<String> {
        DEFAULT_FILLERS
            .iter()
            .map(|word| (*word).to_string())
            .collect()
    }

    #[test]
    fn finds_chinese_hesitation_and_stutter() {
        let words = words(&["呃", "我", "我", "觉", "得", "可", "以。"]);
        let hits = detect(&words, &defaults());
        assert!(
            hits.iter()
                .any(|hit| hit.kind == "hesitation" && hit.start == 0)
        );
        assert!(
            hits.iter()
                .any(|hit| hit.kind == "repetition" && hit.start == 1)
        );
    }

    #[test]
    fn keeps_affirmative_en() {
        let words = words(&["嗯", "可", "以", "的。"]);
        let hits = detect(&words, &defaults());
        assert!(hits.is_empty(), "{hits:?}");
    }

    #[test]
    fn groups_multi_character_filler() {
        let words = words(&["然", "后，", "我", "们", "开", "始。"]);
        let hits = detect(&words, &defaults());
        assert_eq!(hits.len(), 1, "{hits:?}");
        assert_eq!((hits[0].start, hits[0].end), (0, 2));
    }

    #[test]
    fn keeps_doubled_cjk_words() {
        let words = words(&["谢", "谢", "大", "家", "的", "收", "听。"]);
        let hits = detect(&words, &defaults());
        assert!(hits.is_empty(), "{hits:?}");
    }

    #[test]
    fn finds_english_um() {
        let words = words(&["So", "um", "the", "export", "works."]);
        let hits = detect(&words, &defaults());
        assert!(
            hits.iter()
                .any(|hit| hit.start == 1 && hit.kind == "hesitation")
        );
    }
}
