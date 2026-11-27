//! [INPUT]: 依赖标准库数值运算，无外部 crate 依赖
//! [OUTPUT]: 导出 TimeStretcher（WSOLA 变速不变调立体声处理器）
//! [POS]: podcast-core 的实时变速播放模块，由 src-tauri/player.rs 在倍速播放时调用
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

/// Analysis/synthesis frame length in stereo frames (~40 ms at 48 kHz).
const WINDOW: usize = 1920;
/// Synthesis hop size in stereo frames (~20 ms at 48 kHz).
const HALF: usize = WINDOW / 2;
/// Search radius in frames around expected analysis offset (~10 ms at 48 kHz).
const SEARCH: usize = 480;
/// Decimation stride for cross-correlation search (keeps CPU cost < 0.2%).
const CORR_STRIDE: usize = 4;

/// Pitch-preserving stereo time-scaler based on WSOLA (Waveform Similarity
/// Overlap-Add) with constant-gain raised-cosine crossfading.
pub struct TimeStretcher {
    speed: f64,
    input: Vec<f32>,
    output: Vec<f32>,
    output_read: usize,
    prev_tail: Vec<f32>,
    has_prev: bool,
    frac_hop: f64,
    fade_in: Vec<f32>,
}

impl Default for TimeStretcher {
    fn default() -> Self {
        Self::new(1.0)
    }
}

impl TimeStretcher {
    pub fn new(speed: f32) -> Self {
        let fade_in = (0..HALF)
            .map(|index| {
                let phase = std::f32::consts::PI * index as f32 / HALF as f32;
                0.5 * (1.0 - phase.cos())
            })
            .collect();
        Self {
            speed: f64::from(speed.clamp(0.5, 2.5)),
            input: Vec::with_capacity(WINDOW * 8),
            output: Vec::with_capacity(WINDOW * 8),
            output_read: 0,
            prev_tail: vec![0.0; HALF * 2],
            has_prev: false,
            frac_hop: 0.0,
            fade_in,
        }
    }

    pub fn set_speed(&mut self, speed: f32) {
        let clamped = if speed.is_finite() {
            f64::from(speed.clamp(0.5, 2.5))
        } else {
            1.0
        };
        self.speed = clamped;
    }

    pub fn speed(&self) -> f32 {
        self.speed as f32
    }

    pub fn reset(&mut self) {
        self.input.clear();
        self.output.clear();
        self.output_read = 0;
        self.prev_tail.fill(0.0);
        self.has_prev = false;
        self.frac_hop = 0.0;
    }

    /// Number of stereo frames currently ready to read.
    pub fn available_frames(&self) -> usize {
        (self.output.len().saturating_sub(self.output_read)) / 2
    }

    /// Pushes interleaved stereo input frames and synthesizes all complete hops.
    pub fn push_interleaved(&mut self, interleaved: &[f32]) {
        self.input.extend_from_slice(interleaved);
        self.process();
    }

    /// Reads up to `out.len() / 2` interleaved stereo frames into `out`.
    /// Returns the number of stereo frames written.
    pub fn pop_interleaved(&mut self, out: &mut [f32]) -> usize {
        let avail_samples = self.output.len().saturating_sub(self.output_read);
        let take_samples = (out.len() / 2 * 2).min(avail_samples);
        if take_samples == 0 {
            return 0;
        }
        out[..take_samples]
            .copy_from_slice(&self.output[self.output_read..self.output_read + take_samples]);
        self.output_read += take_samples;
        if self.output_read >= self.output.len() {
            self.output.clear();
            self.output_read = 0;
        } else if self.output_read > WINDOW * 4 {
            self.output.drain(..self.output_read);
            self.output_read = 0;
        }
        take_samples / 2
    }

    fn process(&mut self) {
        loop {
            let input_frames = self.input.len() / 2;
            if !self.has_prev {
                if input_frames < WINDOW {
                    break;
                }
                self.output.extend_from_slice(&self.input[..HALF * 2]);
                self.prev_tail
                    .copy_from_slice(&self.input[HALF * 2..WINDOW * 2]);
                self.has_prev = true;
                let exact_hop = HALF as f64 * self.speed + self.frac_hop;
                let step = exact_hop.floor() as usize;
                self.frac_hop = exact_hop - step as f64;
                let drop = step.min(input_frames);
                self.input.drain(..drop * 2);
                continue;
            }

            let min_needed = WINDOW + SEARCH * 2;
            if input_frames < min_needed {
                break;
            }

            let best = self.best_offset(SEARCH, SEARCH * 2);
            let start = best * 2;
            for (index, &w_in) in self.fade_in.iter().enumerate() {
                let w_out = 1.0 - w_in;
                let i2 = index * 2;
                let l = self.prev_tail[i2] * w_out + self.input[start + i2] * w_in;
                let r = self.prev_tail[i2 + 1] * w_out + self.input[start + i2 + 1] * w_in;
                self.output.push(l);
                self.output.push(r);
            }
            let tail_start = (best + HALF) * 2;
            self.prev_tail
                .copy_from_slice(&self.input[tail_start..tail_start + HALF * 2]);

            let exact_hop = HALF as f64 * self.speed + self.frac_hop;
            let step = exact_hop.floor() as usize;
            self.frac_hop = exact_hop - step as f64;
            // Advance relative to the search center so average speed remains exact.
            let drop = (best.saturating_sub(SEARCH) + step).min(input_frames);
            if drop == 0 {
                break;
            }
            self.input.drain(..drop * 2);
        }
    }

    /// Finds the frame offset in `0..=max_offset` whose leading `HALF` frames
    /// correlate most strongly with `self.prev_tail`.
    fn best_offset(&self, center: usize, max_offset: usize) -> usize {
        let mut best_offset = center;
        let mut best_score = f32::NEG_INFINITY;
        for offset in (0..=max_offset).step_by(CORR_STRIDE) {
            let mut dot = 0.0f32;
            let mut energy = 1e-6f32;
            let base = offset * 2;
            let mut index = 0;
            while index < HALF {
                let p = self.prev_tail[index * 2] + self.prev_tail[index * 2 + 1];
                let c = self.input[base + index * 2] + self.input[base + index * 2 + 1];
                dot += p * c;
                energy += c * c;
                index += CORR_STRIDE;
            }
            let score = dot / energy.sqrt();
            if score > best_score {
                best_score = score;
                best_offset = offset;
            }
        }
        best_offset
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_pitch_and_scales_duration() {
        let rate = 48_000.0f32;
        let freq = 220.0f32;
        let input_frames = 48_000 * 2;
        let mut input = Vec::with_capacity(input_frames * 2);
        for index in 0..input_frames {
            let sample = (2.0 * std::f32::consts::PI * freq * index as f32 / rate).sin() * 0.5;
            input.push(sample);
            input.push(sample);
        }
        let mut stretcher = TimeStretcher::new(1.5);
        stretcher.push_interleaved(&input);
        let mut out = vec![0.0f32; input_frames * 2];
        let written = stretcher.pop_interleaved(&mut out);
        let expected = (input_frames as f64 / 1.5) as usize;
        assert!(
            (written as isize - expected as isize).abs() < 4000,
            "written {written}, expected ~{expected}"
        );
        // Count upward zero crossings in the steady middle section to confirm pitch stayed ~220 Hz.
        let start = written / 4;
        let end = written * 3 / 4;
        let mut crossings = 0usize;
        for frame in start..end.saturating_sub(1) {
            if out[frame * 2] <= 0.0 && out[(frame + 1) * 2] > 0.0 {
                crossings += 1;
            }
        }
        let measured_freq = crossings as f32 / ((end - start) as f32 / rate);
        assert!(
            (measured_freq - freq).abs() < 15.0,
            "pitch drifted: measured {measured_freq} Hz vs {freq} Hz"
        );
    }

    #[test]
    fn reset_clears_buffers() {
        let mut stretcher = TimeStretcher::new(2.0);
        stretcher.push_interleaved(&vec![0.25; 20_000]);
        assert!(stretcher.available_frames() > 0);
        stretcher.reset();
        assert_eq!(stretcher.available_frames(), 0);
    }
}
