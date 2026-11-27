//! Whisper stretches a token's end across the pause that follows it, so word
//! times derived from tokens drift. `Loudness` finds pauses in the audio and
//! `snap_to_pauses` moves each word boundary onto the nearest one. Ported
//! from Capwise `transcription/verbatim.rs`.
use crate::model::Word;

const HOP_SECONDS: f64 = 0.005;
const STATS_BLOCK_SECONDS: f64 = 1.0;
const STATS_SPAN_BLOCKS: usize = 5;
const SILENCE_ABOVE_FLOOR_DB: f32 = 8.0;
const SILENCE_BELOW_PEAK_DB: f32 = 45.0;
const MAX_RUN_EXTENSION_SECONDS: f64 = 2.0;

pub struct Loudness {
    rate: f64,
    levels: Vec<f32>,
    silence_below: Vec<f32>,
}

impl Loudness {
    pub fn new(samples: &[f32], rate: u32) -> Self {
        let hop = ((f64::from(rate) * HOP_SECONDS) as usize).max(1);
        let frames = samples.len().div_ceil(hop);
        let levels: Vec<f32> = (0..frames)
            .map(|frame| {
                let centre = frame * hop;
                let window =
                    &samples[centre.saturating_sub(hop)..(centre + hop).min(samples.len())];
                let power = window.iter().map(|s| s * s).sum::<f32>() / window.len().max(1) as f32;
                10.0 * (power + 1e-12).log10()
            })
            .collect();
        let per_block = (STATS_BLOCK_SECONDS / HOP_SECONDS) as usize;
        let blocks = levels.len().div_ceil(per_block).max(1);
        let silence_below = (0..blocks)
            .map(|block| {
                let first = block.saturating_sub(STATS_SPAN_BLOCKS) * per_block;
                let last = ((block + STATS_SPAN_BLOCKS + 1) * per_block).min(levels.len());
                let mut window: Vec<f32> = levels.get(first..last).unwrap_or_default().to_vec();
                if window.is_empty() {
                    return f32::NEG_INFINITY;
                }
                window.sort_by(f32::total_cmp);
                let at = |q: f32| window[((window.len() - 1) as f32 * q) as usize];
                (at(0.1) + SILENCE_ABOVE_FLOOR_DB).max(at(0.95) - SILENCE_BELOW_PEAK_DB)
            })
            .collect();
        Self {
            rate: 1.0 / HOP_SECONDS,
            levels,
            silence_below,
        }
    }

    pub fn duration(&self) -> f64 {
        self.seconds(self.levels.len())
    }

    fn frame(&self, seconds: f64) -> usize {
        ((seconds * self.rate).round().max(0.0) as usize).min(self.levels.len())
    }

    fn seconds(&self, frame: usize) -> f64 {
        frame as f64 / self.rate
    }

    fn silent(&self, frame: usize) -> bool {
        let block = (frame as f64 / (STATS_BLOCK_SECONDS * self.rate)) as usize;
        let threshold = self
            .silence_below
            .get(block.min(self.silence_below.len().saturating_sub(1)))
            .copied()
            .unwrap_or(f32::NEG_INFINITY);
        self.levels
            .get(frame)
            .is_some_and(|level| *level < threshold)
    }

    pub fn silent_runs(&self, from: f64, to: f64, min_seconds: f64) -> Vec<(f64, f64)> {
        let (first, last) = (self.frame(from), self.frame(to));
        let min_frames = (min_seconds * self.rate).round().max(1.0) as usize;
        let reach = (MAX_RUN_EXTENSION_SECONDS * self.rate) as usize;
        let mut runs = Vec::new();
        let mut frame = first;
        while frame < last {
            if !self.silent(frame) {
                frame += 1;
                continue;
            }
            let mut start = frame;
            if frame == first {
                let floor = first.saturating_sub(reach);
                while start > floor && self.silent(start - 1) {
                    start -= 1;
                }
            }
            let ceiling = (last + reach).min(self.levels.len());
            while frame < ceiling && self.silent(frame) {
                frame += 1;
            }
            if frame - start >= min_frames {
                runs.push((self.seconds(start), self.seconds(frame)));
            }
        }
        runs
    }
}

#[derive(Debug, Clone, Copy)]
pub struct SnapSettings {
    pub search: f64,
    pub end_search: f64,
    pub outer_search: f64,
    pub min_pause: f64,
    pub min_word: f64,
}

pub const SNAP: SnapSettings = SnapSettings {
    search: 0.1,
    end_search: 0.45,
    outer_search: 0.4,
    min_pause: 0.03,
    min_word: 0.04,
};

const EDGE_SLACK_SECONDS: f64 = 0.02;

pub fn snap_to_pauses(words: &mut [Word], loudness: &Loudness, settings: SnapSettings) {
    for index in 0..=words.len() {
        let (left, right) = words.split_at_mut(index);
        match (left.last_mut(), right.first_mut()) {
            (Some(before), Some(after)) => {
                let (end, start) = (before.end, after.start);
                let lower = before.start + settings.min_word;
                let upper = after.end - settings.min_word;
                let after_end = loudness
                    .silent_runs(
                        (end - EDGE_SLACK_SECONDS).max(lower),
                        (end + settings.end_search).min(start.max(end)),
                        settings.min_pause,
                    )
                    .into_iter()
                    .next();
                if let Some((silence_start, _)) = after_end {
                    before.end = silence_start.clamp(lower, upper.max(lower));
                }
                let before_start = loudness
                    .silent_runs(
                        (start - settings.search).max(before.end),
                        (start + EDGE_SLACK_SECONDS).min(upper),
                        settings.min_pause,
                    )
                    .into_iter()
                    .last();
                if let Some((_, silence_end)) = before_start {
                    after.start = silence_end.clamp(before.end, upper.max(lower));
                }
                if after.start < before.end {
                    after.start = before.end;
                }
            }
            (None, Some(first)) => {
                let start = first.start;
                let from = start - settings.outer_search;
                let to = (start + settings.search).min(first.end - settings.min_word);
                if let Some((_, silence_end)) =
                    loudness.silent_runs(from, to, settings.min_pause).last()
                {
                    first.start = silence_end.min(first.end - settings.min_word);
                }
            }
            (Some(last), None) => {
                let end = last.end;
                let from = (end - settings.search).max(last.start + settings.min_word);
                let to = end + settings.outer_search;
                if let Some((silence_start, _)) =
                    loudness.silent_runs(from, to, settings.min_pause).first()
                {
                    last.end = silence_start.max(last.start + settings.min_word);
                }
            }
            (None, None) => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bursts(seconds: f64, spans: &[(f64, f64)], noise: f32) -> Vec<f32> {
        let rate = 16_000.0;
        let mut seed = 0x2545_f491_u32;
        (0..(seconds * rate) as usize)
            .map(|i| {
                seed ^= seed << 13;
                seed ^= seed >> 17;
                seed ^= seed << 5;
                let hiss = (seed as f32 / u32::MAX as f32 - 0.5) * noise;
                let t = i as f64 / rate;
                let voiced = spans.iter().any(|(a, b)| t >= *a && t < *b);
                hiss + if voiced {
                    (t * 180.0 * std::f64::consts::TAU).sin() as f32 * 0.4
                } else {
                    0.0
                }
            })
            .collect()
    }

    fn word(text: &str, start: f64, end: f64) -> Word {
        Word {
            text: text.to_string(),
            start,
            end,
            ..Word::default()
        }
    }

    #[test]
    fn snapping_moves_boundaries_onto_the_pauses() {
        let samples = bursts(4.0, &[(0.5, 1.0), (1.3, 1.8), (2.1, 2.6)], 0.002);
        let loudness = Loudness::new(&samples, 16_000);
        let mut words = vec![
            word("so", 0.42, 1.1),
            word("um", 1.1, 1.95),
            word("yes", 1.95, 2.75),
        ];
        snap_to_pauses(&mut words, &loudness, SNAP);
        let expected = [(0.5, 1.0), (1.3, 1.8), (2.1, 2.6)];
        for (word, (start, end)) in words.iter().zip(expected) {
            assert!((word.start - start).abs() <= 0.006, "{word:?}");
            assert!((word.end - end).abs() <= 0.006, "{word:?}");
        }
    }

    #[test]
    fn snapping_leaves_continuous_speech_alone() {
        let samples = bursts(3.0, &[(0.5, 1.2), (1.215, 2.0)], 0.002);
        let loudness = Loudness::new(&samples, 16_000);
        let mut words = vec![word("one", 0.5, 1.0), word("two", 1.0, 2.0)];
        snap_to_pauses(&mut words, &loudness, SNAP);
        assert_eq!((words[0].end, words[1].start), (1.0, 1.0));
        assert!((words[0].start - 0.5).abs() <= 0.006);
        assert!((words[1].end - 2.0).abs() <= 0.006);
    }

    #[test]
    fn snapping_handles_silence_and_empty_input() {
        let silence = vec![0.0; 16_000];
        let loudness = Loudness::new(&silence, 16_000);
        let mut words = vec![word("hi", 0.2, 0.6)];
        snap_to_pauses(&mut words, &loudness, SNAP);
        assert!(words[0].start < words[0].end);
        snap_to_pauses(&mut [], &loudness, SNAP);
        let empty = Loudness::new(&[], 16_000);
        let mut words = vec![word("hi", 0.2, 0.6)];
        snap_to_pauses(&mut words, &empty, SNAP);
        assert_eq!((words[0].start, words[0].end), (0.2, 0.6));
    }

    #[test]
    fn loudness_threshold_follows_a_changing_noise_floor() {
        let mut samples = bursts(20.0, &[(2.0, 3.0), (15.0, 16.0)], 0.001);
        for (i, sample) in samples.iter_mut().enumerate().skip(10 * 16_000) {
            *sample += ((i as f32 * 0.37).sin()) * 0.02;
        }
        let loudness = Loudness::new(&samples, 16_000);
        assert_eq!(loudness.silent_runs(3.2, 4.0, 0.03).len(), 1);
        assert_eq!(loudness.silent_runs(16.2, 17.0, 0.03).len(), 1);
        assert!(loudness.silent_runs(2.2, 2.8, 0.03).is_empty());
        assert!(loudness.silent_runs(15.2, 15.8, 0.03).is_empty());
    }
}
