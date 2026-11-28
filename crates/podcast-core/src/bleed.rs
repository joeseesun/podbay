//! Each microphone also hears the other speakers, so two tracks can both
//! transcribe the same moment. The word belongs to the track where that
//! moment is clearly loudest; the quieter copies are crosstalk.
//! Two tracks that transcribed the same word at the same moment also keep only
//! the louder copy, even when the gap is under the margin (a mono receiver can
//! hand one mix to both tracks).
use crate::energy::EnergyEnvelope;
use crate::model::Word;
use crate::wav::AudioAsset;

pub struct Source<'a> {
    pub words: &'a [Word],
    pub asset: &'a AudioAsset,
    pub offset: f64,
}

fn level_db(asset: &AudioAsset, offset: f64, start: f64, end: f64) -> f32 {
    let rate = f64::from(asset.sample_rate());
    let from = ((start - offset) * rate).max(0.0) as usize;
    let to = (((end - offset) * rate).max(0.0) as usize).min(asset.frames());
    if to <= from {
        return -120.0;
    }
    let step = ((to - from) / 4000).max(1);
    let mut sum = 0.0f64;
    let mut count = 0usize;
    let mut frame = from;
    while frame < to {
        let value = f64::from(asset.mono(frame));
        sum += value * value;
        count += 1;
        frame += step;
    }
    (10.0 * (sum / count.max(1) as f64).max(1e-12).log10()) as f32
}

fn overlaps(words: &[Word], offset: f64, start: f64, end: f64) -> bool {
    let first = words.partition_point(|word| offset + word.end.max(word.start) <= start);
    words[first..]
        .iter()
        .take_while(|word| offset + word.start < end)
        .any(|word| {
            let overlap = (offset + word.end).min(end) - (offset + word.start).max(start);
            overlap > 0.5 * (end - start).min(word.end - word.start).max(0.02)
        })
}

fn silence_at(envelope: &EnergyEnvelope, t: f64) -> Option<(f64, f64)> {
    envelope
        .silences()
        .iter()
        .find(|run| run.start - 0.05 <= t && t <= run.end + 0.05)
        .map(|run| (run.start, run.end))
}

/// 同一个字在两条音轨上起点相差不超过这么多，算同一次发音
const ECHO_WINDOW: f64 = 0.35;
/// 两边响度差在这以内算一样响：保留靠前的音轨
const TIE_DB: f32 = 0.5;

/// 比较用的字：去掉标点与空白，拉丁字母不分大小写
fn key(text: &str) -> String {
    text.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

/// 另一条音轨在差不多同一时刻也转出了同一个字
fn echoed(words: &[Word], offset: f64, text: &str, start: f64) -> bool {
    let first = words.partition_point(|word| offset + word.start < start - ECHO_WINDOW);
    words[first..]
        .iter()
        .take_while(|word| offset + word.start <= start + ECHO_WINDOW)
        .any(|word| key(&word.text) == text)
}

/// The speech the bleed copies can sit this far from the mis-stamped word:
/// DTW stretches quiet crosstalk tokens across the pause that follows.
const DRIFT_TOLERANCE: f64 = 3.0;
/// Nearer own speech than this and a quiet word is real, just stamped early.
const OWN_SPEECH_GUARD: f64 = 0.3;

fn speech_within(envelope: &EnergyEnvelope, lo: f64, hi: f64) -> bool {
    let mut cursor = lo;
    for run in envelope.silences_overlapping(lo..hi) {
        if run.start > cursor {
            return true;
        }
        cursor = cursor.max(run.end);
    }
    cursor < hi
}

/// Indices of words to drop from each source, in source order.
pub fn crosstalk(sources: &[Source<'_>], margin_db: f32) -> Vec<Vec<usize>> {
    let envelopes: Vec<EnergyEnvelope> = sources
        .iter()
        .map(|source| {
            EnergyEnvelope::from_tracks(
                &[(source.asset, source.offset)],
                source.offset + source.asset.duration(),
            )
        })
        .collect();
    let mut drops = vec![Vec::new(); sources.len()];
    for (index, source) in sources.iter().enumerate() {
        for (word_index, word) in source.words.iter().enumerate() {
            let start = source.offset + word.start;
            let end = source.offset + word.end.max(word.start + 0.02);
            let mut own = None;
            let louder_elsewhere = sources.iter().enumerate().any(|(other_index, other)| {
                if other_index == index || !overlaps(other.words, other.offset, start, end) {
                    return false;
                }
                let own =
                    *own.get_or_insert_with(|| level_db(source.asset, source.offset, start, end));
                level_db(other.asset, other.offset, start, end) - own > margin_db
            });
            if louder_elsewhere {
                drops[index].push(word_index);
                continue;
            }
            // 同一个字两条都有：两支麦录到的是同一次发音（串音，或单声道接收器把一份混音给了两条）。
            // 留响的那条；一样响时留靠前的音轨，避免两边都删
            let text = key(&word.text);
            let duplicate = !text.is_empty()
                && sources.iter().enumerate().any(|(other_index, other)| {
                    if other_index == index || !echoed(other.words, other.offset, &text, start) {
                        return false;
                    }
                    let own = *own.get_or_insert_with(|| level_db(source.asset, source.offset, start, end));
                    let theirs = level_db(other.asset, other.offset, start, end);
                    theirs > own + TIE_DB || ((theirs - own).abs() <= TIE_DB && other_index < index)
                });
            if duplicate {
                drops[index].push(word_index);
                continue;
            }
            // A bleed word whose stamped time drifted into the pause after the
            // sound it copies: its own track is silent there, the speech it
            // copies is near, and the track's own speech is not.
            let mid = (start + end) / 2.0;
            let drifted = silence_at(&envelopes[index], mid).is_some_and(|(run_start, run_end)| {
                (mid - run_start).min(run_end - mid) >= OWN_SPEECH_GUARD
                    && sources.iter().enumerate().any(|(other_index, _)| {
                        other_index != index
                            && speech_within(
                                &envelopes[other_index],
                                mid - DRIFT_TOLERANCE,
                                mid + DRIFT_TOLERANCE,
                            )
                    })
            });
            if drifted {
                drops[index].push(word_index);
            }
        }
    }
    drops
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wav::{SAMPLE_RATE, write_wav};

    fn bursts(seconds: f64, amplitude: f32, spans: &[(f64, f64)]) -> Vec<f32> {
        (0..(seconds * f64::from(SAMPLE_RATE)) as usize)
            .map(|index| {
                let t = index as f64 / f64::from(SAMPLE_RATE);
                if spans.iter().any(|(a, b)| t >= *a && t < *b) {
                    (t * 440.0 * std::f64::consts::TAU).sin() as f32 * amplitude
                } else {
                    0.0
                }
            })
            .collect()
    }

    fn word(text: &str, start: f64, end: f64) -> Word {
        Word {
            text: text.into(),
            start,
            end,
            ..Word::default()
        }
    }

    fn write(dir: &tempfile::TempDir, name: &str, samples: &[f32]) -> AudioAsset {
        let path = dir.path().join(name);
        write_wav(&path, samples, 1, SAMPLE_RATE).unwrap();
        AudioAsset::open(&path).unwrap()
    }

    #[test]
    fn identical_copies_keep_one_track() {
        let dir = tempfile::tempdir().unwrap();
        let samples = bursts(1.0, 0.5, &[(0.2, 0.6)]);
        let a = write(&dir, "a.wav", &samples);
        let b = write(&dir, "b.wav", &samples);
        let left = vec![word("喂", 0.2, 0.4), word("，", 0.4, 0.45)];
        let right = vec![word("喂", 0.25, 0.42)];
        let drops = crosstalk(
            &[Source { words: &left, asset: &a, offset: 0.0 }, Source { words: &right, asset: &b, offset: 0.0 }],
            6.0,
        );
        assert_eq!(drops, vec![Vec::<usize>::new(), vec![0]]);
    }

    #[test]
    fn slightly_quieter_duplicate_drops_even_under_margin() {
        let dir = tempfile::tempdir().unwrap();
        let loud = write(&dir, "a.wav", &bursts(1.0, 0.5, &[(0.2, 0.6)]));
        let mix = write(&dir, "b.wav", &bursts(1.0, 0.3, &[(0.2, 0.6)]));
        let host = vec![word("喂", 0.2, 0.4)];
        let other = vec![word("喂", 0.2, 0.4)];
        // 第二条只轻 4 dB（不到 6 dB 门槛），但是同一个字：仍算重复
        let drops = crosstalk(
            &[Source { words: &other, asset: &mix, offset: 0.0 }, Source { words: &host, asset: &loud, offset: 0.0 }],
            6.0,
        );
        assert_eq!(drops, vec![vec![0], Vec::<usize>::new()]);
    }

    #[test]
    fn quieter_copy_is_crosstalk() {
        let dir = tempfile::tempdir().unwrap();
        let loud = write(&dir, "a.wav", &bursts(1.0, 0.5, &[(0.2, 0.6)]));
        let quiet = write(&dir, "b.wav", &bursts(1.0, 0.5, &[(0.8, 0.95)]));
        let host = vec![word("你", 0.2, 0.4), word("好", 0.4, 0.6)];
        let guest = vec![word("你", 0.21, 0.41), word("嗯", 0.8, 0.9)];
        let drops = crosstalk(
            &[
                Source {
                    words: &host,
                    asset: &loud,
                    offset: 0.0,
                },
                Source {
                    words: &guest,
                    asset: &quiet,
                    offset: 0.0,
                },
            ],
            6.0,
        );
        assert_eq!(drops, vec![Vec::<usize>::new(), vec![0]]);
    }

    #[test]
    fn drifted_bleed_drops_but_real_quiet_words_stay() {
        let dir = tempfile::tempdir().unwrap();
        let loud = write(&dir, "a.wav", &bursts(5.0, 0.5, &[(0.2, 1.2)]));
        let quiet = write(&dir, "b.wav", &bursts(5.0, 0.5, &[(2.0, 2.4)]));
        let host = vec![word("你", 0.2, 0.5), word("好", 0.6, 1.1)];
        let guest = vec![
            // The guest's own reply, at its real position.
            word("嗯", 2.0, 2.15),
            // Bleed stamped seconds late, inside the guest's silence.
            word("你", 3.2, 3.4),
            word("好", 3.6, 3.8),
        ];
        let drops = crosstalk(
            &[
                Source {
                    words: &host,
                    asset: &loud,
                    offset: 0.0,
                },
                Source {
                    words: &guest,
                    asset: &quiet,
                    offset: 0.0,
                },
            ],
            6.0,
        );
        assert_eq!(drops, vec![Vec::<usize>::new(), vec![1, 2]]);
    }
}
