use crate::wav::{AudioAsset, SAMPLE_RATE};

pub const PEAKS_PER_SECOND: usize = 200;
pub const FRAMES_PER_PEAK: usize = SAMPLE_RATE as usize / PEAKS_PER_SECOND;

/// One (min, max) pair of signed bytes per 5 ms of the mono mixdown.
pub fn compute_peaks(asset: &AudioAsset) -> Vec<u8> {
    let frames = asset.frames();
    let step = (asset.sample_rate() as usize / PEAKS_PER_SECOND).max(1);
    let buckets = frames.div_ceil(step);
    let mut out = Vec::with_capacity(buckets * 2);
    for bucket in 0..buckets {
        let start = bucket * step;
        let end = (start + step).min(frames);
        let mut lo = 0.0f32;
        let mut hi = 0.0f32;
        for frame in start..end {
            let value = asset.mono(frame);
            lo = lo.min(value);
            hi = hi.max(value);
        }
        out.push(((lo.clamp(-1.0, 1.0) * 127.0).round() as i8) as u8);
        out.push(((hi.clamp(-1.0, 1.0) * 127.0).round() as i8) as u8);
    }
    out
}
