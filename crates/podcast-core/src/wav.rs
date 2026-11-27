//! [INPUT]: 依赖 std 文件 IO、anyhow 与 memmap2::Mmap
//! [OUTPUT]: 导出 SAMPLE_RATE、AudioAsset（只读内存映射）、WavWriter（含 sync_header/sync_to_disk）、write_wav 与 pcm16_wav_bytes
//! [POS]: podcast-core 的 WAV 读写原语；录音写入线程通过 sync_to_disk 真实 fsync 落盘并防止崩溃丢档
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

use std::{
    fs::File,
    io::{BufWriter, Seek, SeekFrom, Write},
    path::Path,
};

use anyhow::{Context, bail};
use memmap2::Mmap;

pub const SAMPLE_RATE: u32 = 48_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Encoding {
    F32,
    I16,
    I24,
    I32,
}

impl Encoding {
    fn bytes(self) -> usize {
        match self {
            Self::F32 | Self::I32 => 4,
            Self::I16 => 2,
            Self::I24 => 3,
        }
    }
}

/// A WAV file mapped into memory, so the mixer and the analysers can read any
/// range of an hour-long track without loading it.
pub struct AudioAsset {
    map: Option<Mmap>,
    data_offset: usize,
    frames: usize,
    channels: u16,
    sample_rate: u32,
    encoding: Encoding,
}

impl AudioAsset {
    pub fn open(path: &Path) -> anyhow::Result<Self> {
        let file = File::open(path).with_context(|| format!("打开音频失败: {}", path.display()))?;
        let len = file.metadata()?.len() as usize;
        if len < 12 {
            bail!("不是有效的 WAV 文件: {}", path.display());
        }
        let map = unsafe { Mmap::map(&file)? };
        let header = parse_header(&map, len)?;
        let frame_bytes = header.encoding.bytes() * usize::from(header.channels);
        let available = len.saturating_sub(header.data_offset);
        let data_len = header.data_len.min(available);
        Ok(Self {
            frames: data_len / frame_bytes.max(1),
            data_offset: header.data_offset,
            channels: header.channels,
            sample_rate: header.sample_rate,
            encoding: header.encoding,
            map: Some(map),
        })
    }

    pub fn frames(&self) -> usize {
        self.frames
    }

    pub fn channels(&self) -> u16 {
        self.channels
    }

    pub fn sample_rate(&self) -> u32 {
        self.sample_rate
    }

    pub fn duration(&self) -> f64 {
        self.frames as f64 / f64::from(self.sample_rate.max(1))
    }

    #[inline]
    pub fn sample(&self, frame: usize, channel: usize) -> f32 {
        let Some(map) = &self.map else {
            return 0.0;
        };
        let bytes = self.encoding.bytes();
        let at = self.data_offset + (frame * usize::from(self.channels) + channel) * bytes;
        let Some(raw) = map.get(at..at + bytes) else {
            return 0.0;
        };
        match self.encoding {
            Encoding::F32 => {
                let value = f32::from_le_bytes([raw[0], raw[1], raw[2], raw[3]]);
                if value.is_finite() { value } else { 0.0 }
            }
            Encoding::I16 => f32::from(i16::from_le_bytes([raw[0], raw[1]])) / 32_768.0,
            Encoding::I24 => {
                let value = i32::from_le_bytes([0, raw[0], raw[1], raw[2]]) >> 8;
                value as f32 / 8_388_608.0
            }
            Encoding::I32 => {
                i32::from_le_bytes([raw[0], raw[1], raw[2], raw[3]]) as f32 / 2_147_483_648.0
            }
        }
    }

    #[inline]
    pub fn mono(&self, frame: usize) -> f32 {
        match self.channels {
            1 => self.sample(frame, 0),
            2 => (self.sample(frame, 0) + self.sample(frame, 1)) * 0.5,
            channels => {
                let sum: f32 = (0..usize::from(channels))
                    .map(|channel| self.sample(frame, channel))
                    .sum();
                sum / f32::from(channels)
            }
        }
    }

    /// Mono mixdown of `out.len()` frames from `start`; frames outside the file
    /// read as silence, so callers can ask for ranges that hang off either end.
    pub fn read_mono(&self, start: i64, out: &mut [f32]) {
        for (index, value) in out.iter_mut().enumerate() {
            let frame = start + index as i64;
            *value = if frame < 0 || frame as usize >= self.frames {
                0.0
            } else {
                self.mono(frame as usize)
            };
        }
    }

    pub fn read_stereo(&self, start: i64, left: &mut [f32], right: &mut [f32]) {
        for index in 0..left.len().min(right.len()) {
            let frame = start + index as i64;
            if frame < 0 || frame as usize >= self.frames {
                left[index] = 0.0;
                right[index] = 0.0;
                continue;
            }
            let frame = frame as usize;
            if self.channels >= 2 {
                left[index] = self.sample(frame, 0);
                right[index] = self.sample(frame, 1);
            } else {
                let value = self.sample(frame, 0);
                left[index] = value;
                right[index] = value;
            }
        }
    }

    pub fn mono_samples(&self) -> Vec<f32> {
        (0..self.frames).map(|frame| self.mono(frame)).collect()
    }
}

struct Header {
    data_offset: usize,
    data_len: usize,
    channels: u16,
    sample_rate: u32,
    encoding: Encoding,
}

fn parse_header(bytes: &[u8], len: usize) -> anyhow::Result<Header> {
    if &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        bail!("不是 RIFF/WAVE 文件");
    }
    let mut at = 12;
    let mut format: Option<(u16, u16, u32, u16)> = None;
    while at + 8 <= len {
        let id = &bytes[at..at + 4];
        let size = u32::from_le_bytes([bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]])
            as usize;
        let body = at + 8;
        if id == b"fmt " && body + 16 <= len {
            let mut tag = u16::from_le_bytes([bytes[body], bytes[body + 1]]);
            let channels = u16::from_le_bytes([bytes[body + 2], bytes[body + 3]]);
            let rate = u32::from_le_bytes([
                bytes[body + 4],
                bytes[body + 5],
                bytes[body + 6],
                bytes[body + 7],
            ]);
            let bits = u16::from_le_bytes([bytes[body + 14], bytes[body + 15]]);
            if tag == 0xFFFE && size >= 40 && body + 26 <= len {
                tag = u16::from_le_bytes([bytes[body + 24], bytes[body + 25]]);
            }
            format = Some((tag, channels, rate, bits));
        } else if id == b"data" {
            let (tag, channels, sample_rate, bits) = format.context("WAV 缺少 fmt 块")?;
            let encoding = match (tag, bits) {
                (3, 32) => Encoding::F32,
                (1, 16) => Encoding::I16,
                (1, 24) => Encoding::I24,
                (1, 32) => Encoding::I32,
                _ => bail!("不支持的 WAV 编码 (format {tag}, {bits} bit)"),
            };
            if channels == 0 {
                bail!("WAV 声道数为 0");
            }
            let data_len = if size == 0 || size == u32::MAX as usize {
                len - body
            } else {
                size
            };
            return Ok(Header {
                data_offset: body,
                data_len,
                channels,
                sample_rate,
                encoding,
            });
        }
        at = body + size + (size & 1);
    }
    bail!("WAV 缺少 data 块")
}

/// Streams 32-bit float PCM with a fixed 44-byte header, patched with the real
/// sizes on `finish`.
pub struct WavWriter {
    out: BufWriter<File>,
    channels: u16,
    samples: u64,
}

impl WavWriter {
    pub fn create(path: &Path, channels: u16, sample_rate: u32) -> anyhow::Result<Self> {
        let file = File::create(path).with_context(|| format!("无法写入: {}", path.display()))?;
        let mut out = BufWriter::with_capacity(1 << 16, file);
        write_header(&mut out, channels, sample_rate, 0)?;
        Ok(Self {
            out,
            channels,
            samples: 0,
        })
    }

    pub fn write(&mut self, samples: &[f32]) -> anyhow::Result<()> {
        for sample in samples {
            self.out.write_all(&sample.to_le_bytes())?;
        }
        self.samples += samples.len() as u64;
        Ok(())
    }

    pub fn frames(&self) -> u64 {
        self.samples / u64::from(self.channels.max(1))
    }

    /// Flushes buffered PCM and patches the WAV header sizes in place, then
    /// seeks back to EOF so recording can continue safely if the process dies.
    pub fn sync_header(&mut self) -> anyhow::Result<()> {
        self.out.flush()?;
        let data_bytes = (self.samples * 4).min(u64::from(u32::MAX - 36)) as u32;
        let file = self.out.get_mut();
        file.seek(SeekFrom::Start(4))?;
        file.write_all(&(36 + data_bytes).to_le_bytes())?;
        file.seek(SeekFrom::Start(40))?;
        file.write_all(&data_bytes.to_le_bytes())?;
        file.seek(SeekFrom::End(0))?;
        file.flush()?;
        Ok(())
    }

    /// 在 sync_header 之后再要求操作系统把数据写到磁盘（fsync）。
    /// 录音写入线程用它给出「已安全写入」时长：断电也不丢这部分。
    pub fn sync_to_disk(&mut self) -> anyhow::Result<()> {
        self.sync_header()?;
        self.out.get_ref().sync_data()?;
        Ok(())
    }

    pub fn finish(mut self) -> anyhow::Result<u64> {
        self.sync_header()?;
        Ok(self.samples / u64::from(self.channels.max(1)))
    }
}

fn write_header(out: &mut impl Write, channels: u16, rate: u32, data: u32) -> anyhow::Result<()> {
    out.write_all(b"RIFF")?;
    out.write_all(&(36 + data).to_le_bytes())?;
    out.write_all(b"WAVEfmt ")?;
    out.write_all(&16u32.to_le_bytes())?;
    out.write_all(&3u16.to_le_bytes())?;
    out.write_all(&channels.to_le_bytes())?;
    out.write_all(&rate.to_le_bytes())?;
    out.write_all(&(rate * 4 * u32::from(channels)).to_le_bytes())?;
    out.write_all(&(4 * channels).to_le_bytes())?;
    out.write_all(&32u16.to_le_bytes())?;
    out.write_all(b"data")?;
    out.write_all(&data.to_le_bytes())?;
    Ok(())
}

pub fn write_wav(path: &Path, samples: &[f32], channels: u16, rate: u32) -> anyhow::Result<()> {
    let mut writer = WavWriter::create(path, channels, rate)?;
    writer.write(samples)?;
    writer.finish()?;
    Ok(())
}

/// 16-bit PCM WAV bytes, the format cloud recognisers accept everywhere.
pub fn pcm16_wav_bytes(samples: &[f32], rate: u32) -> Vec<u8> {
    let data_len = (samples.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + data_len as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&rate.to_le_bytes());
    out.extend_from_slice(&(rate * 2).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    for sample in samples {
        out.extend_from_slice(&((sample.clamp(-1.0, 1.0) * 32_767.0) as i16).to_le_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_float_wav() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.wav");
        let samples: Vec<f32> = (0..9_600).map(|i| (i as f32 * 0.01).sin() * 0.5).collect();
        write_wav(&path, &samples, 2, SAMPLE_RATE).unwrap();
        let asset = AudioAsset::open(&path).unwrap();
        assert_eq!(asset.frames(), 4_800);
        assert_eq!(asset.channels(), 2);
        assert!((asset.sample(10, 1) - samples[21]).abs() < 1e-7);
        let mut out = vec![1.0; 4];
        asset.read_mono(-2, &mut out);
        assert_eq!(out[0], 0.0);
        assert!((out[2] - (samples[0] + samples[1]) / 2.0).abs() < 1e-7);
    }

    #[test]
    fn sync_header_keeps_partial_recording_readable() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("crash.wav");
        let mut writer = WavWriter::create(&path, 1, SAMPLE_RATE).unwrap();
        writer.write(&vec![0.25f32; 4_800]).unwrap();
        writer.sync_header().unwrap();
        writer.write(&vec![-0.25f32; 4_800]).unwrap();
        writer.sync_header().unwrap();
        // Simulate abrupt drop without calling finish().
        drop(writer);
        let asset = AudioAsset::open(&path).unwrap();
        assert_eq!(asset.frames(), 9_600);
        assert!((asset.sample(0, 0) - 0.25).abs() < 1e-6);
        assert!((asset.sample(4_800, 0) + 0.25).abs() < 1e-6);
    }
}
