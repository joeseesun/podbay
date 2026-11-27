//! Follows a reader through a script, karaoke style: the tail of what the
//! recogniser heard is aligned against the text around the current position.
//! Positions are counted in UTF-16 code units so the web view can slice the
//! same string.
use crate::fillers::is_cjk;

#[derive(Clone, Copy, Debug)]
struct Unit {
    ch: char,
    byte_start: usize,
    byte_end: usize,
    utf16_end: usize,
}

#[derive(Clone, Debug, Default)]
pub struct Script {
    text: String,
    units: Vec<Unit>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Match {
    /// Units read so far, i.e. one past the last matched unit.
    pub end: usize,
    /// Share of the heard tail that matched, 0 to 1.
    pub score: f32,
    /// Raw alignment points, two per matching character.
    pub points: i32,
}

const TAIL: usize = 14;
/// How far ahead a match may move the cursor on thin evidence.
const NEAR: usize = 24;
/// Points needed to jump further ahead than `NEAR` (about six clean characters).
const JUMP_POINTS: i32 = 12;
/// Points needed to go back for a retake (about eight clean characters).
const RETAKE_POINTS: i32 = 16;
/// Small backward matches are recognition jitter, not retakes.
const JITTER: usize = 6;
const BEHIND: usize = 40;
const AHEAD: usize = 160;

fn normalize(c: char) -> Option<char> {
    let c = if ('\u{FF01}'..='\u{FF5E}').contains(&c) {
        char::from_u32(c as u32 - 0xFEE0).unwrap_or(c)
    } else {
        c
    };
    // Recognisers write numbers as digits whether the script says 二 or 2.
    if let Some(digit) = "零一二三四五六七八九"
        .chars()
        .position(|numeral| numeral == c)
    {
        return char::from_digit(digit as u32, 10);
    }
    if c == '〇' {
        return Some('0');
    }
    if is_cjk(c) {
        Some(c)
    } else if c.is_alphanumeric() {
        c.to_lowercase().next()
    } else {
        None
    }
}

pub fn spoken(text: &str) -> Vec<char> {
    text.chars().filter_map(normalize).collect()
}

impl Script {
    pub fn new(text: &str) -> Self {
        let mut units = Vec::new();
        let mut utf16 = 0;
        for (byte_start, c) in text.char_indices() {
            utf16 += c.len_utf16();
            if let Some(ch) = normalize(c) {
                units.push(Unit {
                    ch,
                    byte_start,
                    byte_end: byte_start + c.len_utf8(),
                    utf16_end: utf16,
                });
            }
        }
        Self {
            text: text.to_string(),
            units,
        }
    }

    pub fn len(&self) -> usize {
        self.units.len()
    }

    pub fn is_empty(&self) -> bool {
        self.units.is_empty()
    }

    /// UTF-16 offset just after `units` spoken units.
    pub fn to_offset(&self, units: usize) -> usize {
        match units.min(self.units.len()) {
            0 => 0,
            n => self.units[n - 1].utf16_end,
        }
    }

    /// Spoken units that end at or before the UTF-16 `offset`.
    pub fn from_offset(&self, offset: usize) -> usize {
        self.units.partition_point(|unit| unit.utf16_end <= offset)
    }

    /// Script text around the position, used to bias the recogniser toward
    /// the words the reader is about to say.
    pub fn context(&self, units: usize, before: usize, after: usize) -> &str {
        if self.units.is_empty() {
            return "";
        }
        let first = units.saturating_sub(before).min(self.units.len() - 1);
        let last = (units + after).clamp(first + 1, self.units.len()) - 1;
        &self.text[self.units[first].byte_start..self.units[last].byte_end]
    }

    /// Where the last words of `heard` sit in the script near `cursor`.
    /// Matching is local and forgiving: homophone mistakes cost a little,
    /// and between equal matches the one nearest the cursor wins.
    pub fn align(&self, cursor: usize, heard: &str) -> Option<Match> {
        let heard = spoken(heard);
        let tail = &heard[heard.len().saturating_sub(TAIL)..];
        let m = tail.len();
        if m < 3 || self.units.is_empty() {
            return None;
        }
        let cursor = cursor.min(self.units.len());
        let lo = cursor.saturating_sub(BEHIND);
        let hi = (cursor + AHEAD).min(self.units.len());
        let window: Vec<char> = self.units[lo..hi].iter().map(|unit| unit.ch).collect();
        let n = window.len();
        let mut previous = vec![0i32; n + 1];
        let mut row = vec![0i32; n + 1];
        // Local on both sides: the start of the heard window may still hold
        // the sentence before a retake or skip, so it can be dropped for free.
        for &h in tail {
            row[0] = 0;
            for j in 1..=n {
                let diagonal = previous[j - 1] + if window[j - 1] == h { 2 } else { -1 };
                row[j] = diagonal.max(previous[j] - 1).max(row[j - 1] - 1).max(0);
            }
            std::mem::swap(&mut previous, &mut row);
        }
        let mut best: Option<(f32, usize, i32)> = None;
        for j in 1..=n {
            if window[j - 1] != tail[m - 1] && previous[j] < 2 * m as i32 - 2 {
                continue;
            }
            let distance = (lo + j).abs_diff(cursor) as f32;
            let ranked = previous[j] as f32 - distance * 0.03;
            if best.is_none_or(|(rank, _, _)| ranked > rank) {
                best = Some((ranked, j, previous[j]));
            }
        }
        let (_, j, score) = best?;
        let needed = (m as i32).clamp(6, 10);
        (score >= needed).then(|| Match {
            end: lo + j,
            score: score as f32 / (2 * m) as f32,
            points: score,
        })
    }
}

/// Moves the karaoke cursor for a new match. Nearby forward moves are taken
/// at once; long jumps ahead (skipped lines) and jumps back (retakes) need
/// enough matched characters that a stray fragment cannot cause them.
pub fn advance(cursor: usize, found: Match) -> usize {
    let accept = if found.end >= cursor {
        found.end - cursor <= NEAR || found.points >= JUMP_POINTS
    } else {
        cursor - found.end > JITTER && found.points >= RETAKE_POINTS
    };
    if accept { found.end } else { cursor }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEXT: &str = "大家好，欢迎收听乔木播客。今天我们聊一聊 AI 工具，以及它怎样改变我们的工作。\n下面进入正题。";

    #[test]
    fn follows_exact_and_misheard_reading() {
        let script = Script::new(TEXT);
        let found = script.align(0, "欢迎收听乔木播客").unwrap();
        assert_eq!(
            &TEXT[..TEXT
                .char_indices()
                .nth(script.to_offset(found.end))
                .unwrap()
                .0],
            "大家好，欢迎收听乔木播客"
        );
        let misheard = script.align(found.end, "今天我们聊一聊爱工具").unwrap();
        assert_eq!(
            script.to_offset(misheard.end),
            TEXT.find("工具")
                .map(|i| TEXT[..i].chars().count() + 2)
                .unwrap()
        );
        assert!(misheard.score < 1.0);
    }

    #[test]
    fn retake_is_found_while_the_window_still_holds_the_old_sentence() {
        let text = "坚持一周，你就会发现自己省下了不少时间。第二个建议，是学会把问题描述清楚。";
        let script = Script::new(text);
        let cursor = script.from_offset(
            text.find("第二")
                .map(|i| text[..i].encode_utf16().count())
                .unwrap(),
        );
        let found = script
            .align(cursor, "省下了不少时间。坚持一周，你就会发")
            .unwrap();
        let resumed = advance(cursor, found);
        assert_eq!(
            script.to_offset(resumed),
            "坚持一周，你就会发".encode_utf16().count()
        );
    }

    #[test]
    fn digits_match_chinese_numerals() {
        let text = "第一个建议是从小事开始。第二个建议是学会把问题描述清楚。";
        let script = Script::new(text);
        let found = script.align(10, "插一句题外话。第2个建议是学会").unwrap();
        assert_eq!(
            script.to_offset(found.end),
            text.find("把")
                .map(|i| text[..i].encode_utf16().count())
                .unwrap()
        );
    }

    #[test]
    fn ignores_unrelated_speech() {
        let script = Script::new(TEXT);
        assert_eq!(script.align(0, "谢谢观看，请订阅"), None);
        assert_eq!(script.align(0, "嗯"), None);
    }

    #[test]
    fn prefers_the_repeat_near_the_cursor() {
        let text = "我们开始吧。第一部分讲录音。我们开始吧。第二部分讲剪辑。";
        let script = Script::new(text);
        let at = |needle: &str| {
            script.from_offset(text[..text.find(needle).unwrap()].encode_utf16().count())
        };
        let found = script.align(at("第二") - 2, "我们开始吧").unwrap();
        assert!(found.end > at("录音"));
        let early = script.align(0, "我们开始吧").unwrap();
        assert_eq!(early.end, at("第一"));
    }

    #[test]
    fn offsets_round_trip_and_cursor_only_retakes_confidently() {
        let script = Script::new(TEXT);
        for units in [0, 1, 5, script.len()] {
            assert_eq!(script.from_offset(script.to_offset(units)), units);
        }
        let at = |end: usize, points: i32| Match {
            end,
            score: 1.0,
            points,
        };
        assert_eq!(advance(20, at(18, 28)), 20, "jitter");
        assert_eq!(advance(60, at(10, 18)), 10, "retake");
        assert_eq!(
            advance(60, at(24, 6)),
            60,
            "a three-character fragment is no retake"
        );
        assert_eq!(advance(10, at(30, 6)), 30, "nearby progress");
        assert_eq!(advance(10, at(90, 8)), 10, "thin evidence for a long jump");
        assert_eq!(advance(10, at(90, 14)), 90, "skipped ahead");
        assert!(script.context(6, 4, 4).contains("收听"));
    }
}
