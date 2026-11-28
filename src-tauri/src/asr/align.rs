//! 把一份「文字准、时间粗」的识别结果，按字对齐到另一份「时间准」的结果上。
//!
//! Qwen3-ASR 中文更准、自带标点，但只给约 30 秒一段的时间；Whisper 能给逐字
//! 时间。泊声按字剪辑，所以用 Qwen 的文字、借 Whisper 的时间：每段内做一次
//! 最长公共子序列匹配，匹配上的字直接用参考时间，没匹配上的字在相邻锚点之间
//! 按字数插值。整个过程是纯函数，不碰音频。
use podcast_core::fillers::is_punctuation;
use podcast_core::model::Word;

/// 识别器给出的一段：会话时间轴上的区间与这段的文字。
#[derive(Clone, Debug)]
pub struct Segment {
    pub start: f64,
    pub end: f64,
    pub text: String,
}

/// 参与比较的字：忽略空白与标点，拉丁字母不分大小写。
fn keys(text: &str) -> impl Iterator<Item = char> + '_ {
    text.chars()
        .filter(|c| !c.is_whitespace() && !is_punctuation(*c) && !c.is_ascii_punctuation())
        .flat_map(char::to_lowercase)
}

/// 参考结果展开成单字，每个字分到所在词时长里的一份。
struct RefChar {
    key: char,
    start: f64,
    end: f64,
}

fn expand(reference: &[Word], from: f64, to: f64) -> Vec<RefChar> {
    let mut out = Vec::new();
    for word in reference.iter().filter(|w| w.end >= from && w.start <= to) {
        let chars: Vec<char> = keys(&word.text).collect();
        let step = (word.end - word.start).max(0.0) / chars.len().max(1) as f64;
        for (i, key) in chars.into_iter().enumerate() {
            let start = word.start + step * i as f64;
            out.push(RefChar { key, start, end: start + step });
        }
    }
    out
}

/// 超过这个规模就放弃逐字匹配，退回按字数均分（防止异常长段卡住）。
const MAX_CELLS: usize = 4_000_000;

/// 对一段内的目标词重新定时。`words` 是这段文字拆出的词（时间可为任意值）。
pub fn retime_segment(words: &mut [Word], segment_start: f64, segment_end: f64, reference: &[Word]) {
    let (lo, hi) = (segment_start, segment_end.max(segment_start));
    let refs = expand(reference, lo - 1.0, hi + 1.0);
    // 目标字与它所属的词
    let mut target: Vec<(char, usize)> = Vec::new();
    for (index, word) in words.iter().enumerate() {
        target.extend(keys(&word.text).map(|key| (key, index)));
    }
    let mut known: Vec<Option<(f64, f64)>> = vec![None; words.len()];
    let (n, m) = (target.len(), refs.len());
    if n > 0 && m > 0 && n * m <= MAX_CELLS {
        // 最长公共子序列（u16 足够：单段不会超过 65535 字）
        let mut dp = vec![0u16; (n + 1) * (m + 1)];
        let at = |i: usize, j: usize| i * (m + 1) + j;
        for i in (0..n).rev() {
            for j in (0..m).rev() {
                dp[at(i, j)] = if target[i].0 == refs[j].key {
                    dp[at(i + 1, j + 1)] + 1
                } else {
                    dp[at(i + 1, j)].max(dp[at(i, j + 1)])
                };
            }
        }
        let (mut i, mut j) = (0, 0);
        while i < n && j < m {
            if target[i].0 == refs[j].key {
                let owner = target[i].1;
                let (s, e) = (refs[j].start.clamp(lo, hi), refs[j].end.clamp(lo, hi));
                known[owner] = Some(match known[owner] {
                    Some((a, b)) => (a.min(s), b.max(e)),
                    None => (s, e),
                });
                i += 1;
                j += 1;
            } else if dp[at(i + 1, j)] >= dp[at(i, j + 1)] {
                i += 1;
            } else {
                j += 1;
            }
        }
    }
    fill_gaps(words, &known, lo, hi);
}

/// 已知时间的词作为锚点；两锚点之间的词按可见字数分配时长，且整体单调。
fn fill_gaps(words: &mut [Word], known: &[Option<(f64, f64)>], lo: f64, hi: f64) {
    let weight = |word: &Word| keys(&word.text).count().max(1) as f64;
    let mut index = 0;
    let mut cursor = lo;
    while index < words.len() {
        if let Some((start, end)) = known[index] {
            let start = start.max(cursor);
            words[index].start = start;
            words[index].end = end.max(start);
            cursor = words[index].end;
            index += 1;
            continue;
        }
        // 一串未知词：从 cursor 到下一个锚点（或段尾）之间均分
        let run_end = (index..words.len()).find(|&k| known[k].is_some()).unwrap_or(words.len());
        let limit = if run_end < words.len() { known[run_end].map_or(hi, |(s, _)| s) } else { hi }.max(cursor);
        let total: f64 = words[index..run_end].iter().map(weight).sum();
        let span = limit - cursor;
        for word in &mut words[index..run_end] {
            let share = span * weight(word) / total;
            word.start = cursor;
            word.end = cursor + share;
            cursor = word.end;
        }
        index = run_end;
    }
}

/// 一组「文字准、时间粗」的段落变成可剪的词：按 Builder 的粒度拆字，再逐段对齐到参考时间。
/// 参考为空时段内按字数均分。Qwen3-ASR 与只给句子时间的云端服务共用
pub fn segments_to_words(segments: &[Segment], reference: &[Word]) -> Vec<Word> {
    let mut words = Vec::new();
    for segment in segments {
        let mut builder = super::whisper::Builder::default();
        builder.piece(&segment.text, segment.start, segment.end);
        let mut piece = builder.words;
        retime_segment(&mut piece, segment.start, segment.end, reference);
        words.extend(piece);
    }
    for index in 1..words.len() {
        if words[index].start < words[index - 1].end {
            words[index].start = words[index - 1].end.min(words[index].end);
        }
    }
    words
}

#[cfg(test)]
mod tests {
    use super::*;

    fn word(text: &str, start: f64, end: f64) -> Word {
        Word { text: text.into(), start, end, ..Word::default() }
    }

    fn untimed(texts: &[&str]) -> Vec<Word> {
        texts.iter().map(|t| word(t, 0.0, 0.0)).collect()
    }

    #[test]
    fn borrows_reference_times_for_matching_characters() {
        let reference = vec![word("大", 1.0, 1.2), word("家", 1.2, 1.4), word("好", 1.4, 1.6), word("Hello", 2.0, 2.5)];
        let mut words = untimed(&["大", "家", "好，", "hello"]);
        retime_segment(&mut words, 0.0, 30.0, &reference);
        assert_eq!((words[0].start, words[2].end), (1.0, 1.6));
        assert_eq!((words[3].start, words[3].end), (2.0, 2.5));
    }

    #[test]
    fn interpolates_characters_the_reference_misheard() {
        // 参考把「泊声」听成了「博生」：两个字落在「听」和「播」之间
        let reference = vec![word("听", 1.0, 1.2), word("博", 1.2, 1.4), word("生", 1.4, 1.6), word("播", 1.6, 1.8)];
        let mut words = untimed(&["听", "泊", "声", "播"]);
        retime_segment(&mut words, 0.0, 10.0, &reference);
        assert_eq!(words[1].start, 1.2);
        assert!((words[2].end - 1.6).abs() < 1e-9);
        assert!(words.windows(2).all(|pair| pair[0].end <= pair[1].start + 1e-9));
    }

    #[test]
    fn spreads_evenly_without_reference() {
        let mut words = untimed(&["一", "二", "三", "四"]);
        retime_segment(&mut words, 10.0, 14.0, &[]);
        assert_eq!((words[0].start, words[3].end), (10.0, 14.0));
        assert!((words[1].start - 11.0).abs() < 1e-9);
    }
}
