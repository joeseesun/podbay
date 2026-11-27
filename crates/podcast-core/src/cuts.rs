//! Ported from Capwise `transcript/cuts.rs`: where a cut between two words
//! should land so neither word is clipped and no breath is left hanging.
use std::ops::Range;

use crate::energy::{EnergyEnvelope, HOP_SECONDS};

/// Speech decays after the recognizer's word end, so a cut keeps at least this
/// much of the silence after a kept word when the gap allows it...
pub const TAIL_GUARD: f64 = 0.04;
/// ...and this much before a kept word's onset.
pub const ONSET_GUARD: f64 = 0.02;
/// Where a word has no neighbour (the first or last word), the cut reaches
/// this far into the silence beyond it. A first word this close to the start
/// takes the lead-in with it, so cutting an opening "um" starts the episode on
/// the next word instead of leaving a sliver of silence.
pub const EDGE_REACH: f64 = 0.6;
const TOUCHING_SEARCH: f64 = 0.04;
const EDGE_PENALTY_DB: f32 = 6.0;
const MAX_SEARCH_STEPS: usize = 4_000;
pub const LONG_GAP: f64 = 0.8;

pub fn merge_ranges(mut ranges: Vec<Range<f64>>) -> Vec<Range<f64>> {
    ranges.retain(|range| range.end > range.start);
    ranges.sort_by(|a, b| a.start.total_cmp(&b.start));
    let mut merged: Vec<Range<f64>> = Vec::with_capacity(ranges.len());
    for range in ranges {
        match merged.last_mut() {
            Some(last) if range.start <= last.end => last.end = last.end.max(range.end),
            _ => merged.push(range),
        }
    }
    merged
}

pub fn quietest_point(energy: Option<&EnergyEnvelope>, lo: f64, hi: f64) -> f64 {
    let (lo, hi) = if lo <= hi { (lo, hi) } else { (hi, lo) };
    let centre = (lo + hi) / 2.0;
    let Some(energy) = energy else {
        return centre;
    };
    let half = (hi - lo) / 2.0;
    if half < HOP_SECONDS / 2.0 {
        return centre;
    }
    let step = HOP_SECONDS.max((hi - lo) / MAX_SEARCH_STEPS as f64);
    let steps = ((hi - lo) / step).floor() as usize;
    let mut best: Option<(f32, f64)> = None;
    for index in 0..=steps {
        let time = (lo + index as f64 * step).min(hi);
        let Some(db) = energy.smoothed_db(time) else {
            continue;
        };
        let score = db + EDGE_PENALTY_DB * ((time - centre).abs() / half) as f32;
        if best.is_none_or(|(best_score, _)| score < best_score) {
            best = Some((score, time));
        }
    }
    best.map_or(centre, |(_, time)| time)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Removing {
    Before,
    After,
}

/// The cut point between word `index - 1` and word `index` (`index` may be 0
/// or `voiced.len()` for the edges). Up to `LONG_GAP` the point is the same
/// whichever side is removed, so cutting two neighbours one at a time lands
/// where cutting them together does. In a longer silence the removed word
/// takes at most `LONG_GAP / 2` of it, and the rest stays for the pause rule.
pub fn gap_cut(
    voiced: &[Range<f64>],
    energy: Option<&EnergyEnvelope>,
    index: usize,
    removing: Removing,
) -> f64 {
    let previous = index.checked_sub(1).and_then(|at| voiced.get(at));
    let next = voiced.get(index);
    let (previous_end, next_start) = match (previous, next) {
        (Some(previous), Some(next)) => (previous.end, next.start),
        (None, Some(next)) if next.start <= EDGE_REACH * 2.0 => return 0.0,
        (None, Some(next)) => ((next.start - EDGE_REACH).max(0.0), next.start),
        (Some(previous), None) => (previous.end, previous.end + EDGE_REACH),
        (None, None) => return 0.0,
    };
    let gap = next_start - previous_end;
    let (lo, hi) = if gap > LONG_GAP && previous.is_some() && next.is_some() {
        match removing {
            Removing::After => (next_start - LONG_GAP / 2.0, next_start - ONSET_GUARD),
            Removing::Before => (previous_end + TAIL_GUARD, previous_end + LONG_GAP / 2.0),
        }
    } else if gap > 0.0 {
        (
            previous_end + TAIL_GUARD.min(gap * 0.3),
            next_start - ONSET_GUARD.min(gap * 0.2),
        )
    } else {
        let centre = (previous_end + next_start) / 2.0;
        let floor = previous.map_or(f64::NEG_INFINITY, |word| (word.start + word.end) / 2.0);
        let ceiling = next.map_or(f64::INFINITY, |word| (word.start + word.end) / 2.0);
        (
            (centre - TOUCHING_SEARCH).max(floor).min(centre),
            (centre + TOUCHING_SEARCH).min(ceiling).max(centre),
        )
    };
    quietest_point(energy, lo, hi)
}

pub fn plan_word_cuts(
    voiced: &[Range<f64>],
    energy: Option<&EnergyEnvelope>,
    kept: &[bool],
    runs: &[Range<usize>],
) -> Vec<Range<f64>> {
    let is_kept = |word: usize| kept.get(word).copied().unwrap_or(true);
    let mut runs: Vec<Range<usize>> = runs
        .iter()
        .filter(|run| run.start < run.end && run.end <= voiced.len())
        .cloned()
        .collect();
    runs.sort_by_key(|run| run.start);
    let mut joined: Vec<Range<usize>> = Vec::with_capacity(runs.len());
    for run in runs {
        match joined.last_mut() {
            Some(last) if run.start <= last.end => last.end = last.end.max(run.end),
            _ => joined.push(run),
        }
    }
    merge_ranges(
        joined
            .iter()
            .map(|run| {
                let start = if run.start > 0 && !is_kept(run.start - 1) {
                    Removing::Before
                } else {
                    Removing::After
                };
                let end = if run.end < voiced.len() && !is_kept(run.end) {
                    Removing::After
                } else {
                    Removing::Before
                };
                gap_cut(voiced, energy, run.start, start)..gap_cut(voiced, energy, run.end, end)
            })
            .collect(),
    )
}

/// ASR gives a hesitation a sliver of time and leaves the rest of the sound in
/// the gap after it: on real footage "呃" is stamped 0.04s long and rings for
/// 0.2s more. So a filler's cut runs up to the next word instead of stopping at
/// the quietest point, which would leave that tail audible.
pub fn plan_filler_cuts(
    voiced: &[Range<f64>],
    energy: Option<&EnergyEnvelope>,
    kept: &[bool],
    runs: &[Range<usize>],
) -> Vec<Range<f64>> {
    let mut cuts = plan_word_cuts(voiced, energy, kept, runs);
    for run in runs {
        if run.end == 0 {
            continue;
        }
        let (Some(last), Some(next)) = (voiced.get(run.end - 1), voiced.get(run.end)) else {
            continue;
        };
        let gap = next.start - last.end;
        if gap <= 0.0 {
            continue;
        }
        let end = next.start - ONSET_GUARD.min(gap * 0.2);
        if let Some(cut) = cuts
            .iter_mut()
            .find(|cut| cut.start <= last.end && cut.end >= last.start)
        {
            cut.end = cut.end.max(end);
        }
    }
    merge_ranges(cuts)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deleting_a_middle_word_cuts_between_its_neighbours() {
        let voiced = vec![0.0..0.5, 0.7..0.9, 1.1..1.6];
        let kept = [true, false, true];
        let cuts = plan_word_cuts(&voiced, None, &kept, std::slice::from_ref(&(1..2)));
        assert_eq!(cuts.len(), 1);
        assert!(cuts[0].start > 0.5 && cuts[0].start < 0.7);
        assert!(cuts[0].end > 0.9 && cuts[0].end < 1.1);
    }

    #[test]
    fn filler_cut_reaches_the_next_word() {
        let voiced = vec![0.0..0.5, 0.7..0.74, 1.2..1.6];
        let kept = [true, false, true];
        let cuts = plan_filler_cuts(&voiced, None, &kept, std::slice::from_ref(&(1..2)));
        assert!(cuts[0].end > 1.15);
    }
}
