//! [INPUT]: 依赖 podcast_core::clap（align_by_clap、MIN_CONFIDENCE）、podcast_core::model（Project、TrackKind）与 podcast_core::wav::AudioAsset
//! [OUTPUT]: 导出 TrackClapResult、ClapAlignSummary 与 align_tracks（双系统多轨拍手互相关自动对齐）
//! [POS]: src-tauri 的双系统对齐桥接层。import_audio 导入人声后与 record_commands::align_by_clap 手动对齐共同调用它；
//!        对齐单位是人声行：用行里第一段录音做互相关，挪动时整行片段一起挪。
//!        当副轨比参考轨早开机（lag < 0）时，整体右移全片片段与时间轴标记，确保所有片段从 0 之后开始、不切头
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

use std::path::Path;

use anyhow::Context;
use podcast_core::clap::{MIN_CONFIDENCE, align_by_clap};
use podcast_core::model::{Project, TrackKind};
use podcast_core::wav::AudioAsset;
use serde::Serialize;

/// 互相关最多读取每轨前 3 分钟；足以覆盖开机后拍手校准段落
const ANALYZE_SECONDS: f64 = 180.0;
/// 最多允许两台设备开机相差 ±60 秒
const MAX_LAG_SECONDS: f64 = 60.0;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackClapResult {
    pub track_id: String,
    pub name: String,
    pub offset: f64,
    pub lag: f64,
    pub confidence: f32,
    pub applied: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClapAlignSummary {
    pub results: Vec<TrackClapResult>,
    pub aligned_count: usize,
    pub reference_shifted: f64,
}

fn read_head_mono(asset: &AudioAsset, target_rate: Option<u32>) -> (Vec<f32>, u32) {
    let src_rate = asset.sample_rate().max(1);
    let max_frames = ((ANALYZE_SECONDS * f64::from(src_rate)) as usize).min(asset.frames());
    let mut raw = vec![0.0f32; max_frames];
    asset.read_mono(0, &mut raw);
    match target_rate {
        Some(dst_rate) if dst_rate != src_rate => (resample_linear(&raw, src_rate, dst_rate), dst_rate),
        _ => (raw, src_rate),
    }
}

fn resample_linear(samples: &[f32], src_rate: u32, dst_rate: u32) -> Vec<f32> {
    if samples.is_empty() || src_rate == dst_rate {
        return samples.to_vec();
    }
    let out_len = ((samples.len() as f64) * f64::from(dst_rate) / f64::from(src_rate)).round() as usize;
    let step = f64::from(src_rate) / f64::from(dst_rate);
    let mut out = Vec::with_capacity(out_len);
    for i in 0..out_len {
        let pos = i as f64 * step;
        let idx = pos.floor() as usize;
        if idx >= samples.len() {
            break;
        }
        let frac = (pos - idx as f64) as f32;
        let a = samples[idx];
        let b = samples.get(idx + 1).copied().unwrap_or(a);
        out.push(a + (b - a) * frac);
    }
    out
}

/// 行里第一段录音：文件名与它在录音时间轴上的平移量
fn row_take(project: &Project, index: usize) -> Option<(String, f64)> {
    let clip = project.tracks[index].voice_clips.first()?;
    let take = project.take(&clip.take)?;
    Some((take.asset.clone(), clip.shift()))
}

/// 整行人声片段一起挪 `delta` 秒
fn move_row(project: &mut Project, index: usize, delta: f64) {
    for clip in &mut project.tracks[index].voice_clips {
        clip.start += delta;
    }
}

/// 用拍手互相关把人声轨对齐到参考轨。
/// `targets`: `Some(ids)` 只对齐刚导入的这批音轨（参考轨优先取项目里已有的首条人声轨）；
///            `None` 对齐除首条外的所有人声轨。
pub fn align_tracks(
    project: &mut Project,
    assets_dir: &Path,
    targets: Option<&[String]>,
) -> anyhow::Result<ClapAlignSummary> {
    let voice_indices: Vec<usize> = project
        .tracks
        .iter()
        .enumerate()
        .filter(|(_, t)| t.kind == TrackKind::Voice && !t.voice_clips.is_empty())
        .map(|(i, _)| i)
        .collect();
    if voice_indices.len() < 2 {
        return Ok(ClapAlignSummary {
            results: Vec::new(),
            aligned_count: 0,
            reference_shifted: 0.0,
        });
    }

    let ref_idx = match targets {
        Some(ids) => voice_indices
            .iter()
            .copied()
            .find(|&i| !ids.contains(&project.tracks[i].id))
            .unwrap_or(voice_indices[0]),
        None => voice_indices[0],
    };

    let candidate_indices: Vec<usize> = voice_indices
        .iter()
        .copied()
        .filter(|&i| i != ref_idx)
        .filter(|&i| targets.is_none_or(|ids| ids.contains(&project.tracks[i].id)))
        .collect();
    if candidate_indices.is_empty() {
        return Ok(ClapAlignSummary {
            results: Vec::new(),
            aligned_count: 0,
            reference_shifted: 0.0,
        });
    }

    let (ref_file, ref_offset) = row_take(project, ref_idx).context("参考轨缺少音频")?;
    let ref_asset = AudioAsset::open(&assets_dir.join(ref_file))?;
    let (ref_samples, rate) = read_head_mono(&ref_asset, None);

    struct Pending {
        index: usize,
        track_id: String,
        name: String,
        raw_offset: f64,
        lag: f64,
        confidence: f32,
        applied: bool,
    }

    let mut pending = Vec::with_capacity(candidate_indices.len());
    for idx in candidate_indices {
        let Some((file, current)) = row_take(project, idx) else {
            continue;
        };
        let track = &project.tracks[idx];
        let asset = AudioAsset::open(&assets_dir.join(file))?;
        let (other_samples, _) = read_head_mono(&asset, Some(rate));
        let min_secs = (ref_samples.len().min(other_samples.len()) as f64) / f64::from(rate.max(1));
        let max_lag = (min_secs * 0.85).clamp(0.5, MAX_LAG_SECONDS);
        if let Some(hit) = align_by_clap(&ref_samples, &other_samples, rate, max_lag) {
            let applied = hit.confidence >= MIN_CONFIDENCE;
            let raw_offset = if applied { ref_offset + hit.lag } else { current };
            pending.push(Pending {
                index: idx,
                track_id: track.id.clone(),
                name: track.name.clone(),
                raw_offset,
                lag: hit.lag,
                confidence: hit.confidence,
                applied,
            });
        } else {
            pending.push(Pending {
                index: idx,
                track_id: track.id.clone(),
                name: track.name.clone(),
                raw_offset: current,
                lag: 0.0,
                confidence: 0.0,
                applied: false,
            });
        }
    }

    // 任一已对齐轨道算出负 offset 时，整体右移会话时间轴使最早一轨从 0 起算
    let min_offset = pending
        .iter()
        .filter(|p| p.applied)
        .map(|p| p.raw_offset)
        .fold(ref_offset.min(0.0), f64::min);
    let shift = if min_offset < 0.0 { -min_offset } else { 0.0 };
    if shift > 0.0 {
        for track in &mut project.tracks {
            if track.kind == TrackKind::Voice {
                for clip in &mut track.voice_clips {
                    clip.start += shift;
                }
            } else {
                for clip in &mut track.clips {
                    clip.start += shift;
                }
            }
        }
        for cut in &mut project.manual_cuts {
            cut.start += shift;
            cut.end += shift;
        }
        for marker in &mut project.markers {
            marker.time += shift;
        }
    }

    let mut results = Vec::with_capacity(pending.len());
    let mut aligned_count = 0usize;
    for item in pending {
        let current = row_take(project, item.index).map_or(0.0, |(_, shift)| shift);
        let final_offset = if item.applied {
            aligned_count += 1;
            let offset = (item.raw_offset + shift).max(0.0);
            move_row(project, item.index, offset - current);
            offset
        } else {
            current
        };
        results.push(TrackClapResult {
            track_id: item.track_id,
            name: item.name,
            offset: final_offset,
            lag: item.lag,
            confidence: item.confidence,
            applied: item.applied,
        });
    }

    Ok(ClapAlignSummary {
        results,
        aligned_count,
        reference_shifted: shift,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use podcast_core::model::{Marker, MarkerKind, Take, Track, VoiceClip};
    use podcast_core::wav::{SAMPLE_RATE, write_wav};

    struct ScratchDir(PathBuf);
    impl ScratchDir {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("podbay-clap-{tag}-{}", crate::store::new_id()));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for ScratchDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    struct Noise(u32);
    impl Noise {
        fn next(&mut self) -> f32 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 17;
            self.0 ^= self.0 << 5;
            (self.0 as f32 / u32::MAX as f32) * 2.0 - 1.0
        }
    }

    fn make_room(seconds: f64, seed: u32) -> Vec<f32> {
        let n = (seconds * f64::from(SAMPLE_RATE)) as usize;
        let mut noise = Noise(seed);
        let mut out: Vec<f32> = (0..n).map(|_| noise.next() * 0.002).collect();
        for &at in &[1.2, 1.8, 2.4, 7.5] {
            let start = (at * f64::from(SAMPLE_RATE)) as usize;
            for k in 0..(SAMPLE_RATE as usize / 20) {
                if start + k < n {
                    out[start + k] += noise.next() * 0.8 * (-(k as f32) / 600.0).exp();
                }
            }
        }
        out
    }

    /// 一行一段录音的节目
    fn project(rows: &[(&str, &str, f64)]) -> Project {
        Project {
            takes: rows
                .iter()
                .map(|(id, file, duration)| Take {
                    id: format!("k{id}"),
                    asset: (*file).into(),
                    duration: *duration,
                    ..Take::default()
                })
                .collect(),
            tracks: rows
                .iter()
                .map(|(id, _, duration)| Track {
                    id: (*id).into(),
                    name: (*id).into(),
                    voice_clips: vec![VoiceClip {
                        take: format!("k{id}"),
                        source_out: *duration,
                        ..VoiceClip::default()
                    }],
                    ..Track::default()
                })
                .collect(),
            ..Project::default()
        }
    }

    fn offset(project: &Project, row: usize) -> f64 {
        project.tracks[row].voice_clips[0].start
    }

    #[test]
    fn 晚开机的手机轨导入后自动对齐误差小于一毫秒() {
        let dir = ScratchDir::new("late");
        let room = make_room(12.0, 17);
        let delay = 37_123usize; // 0.773396 s
        let phone = &room[delay..];
        write_wav(&dir.path().join("host.wav"), &room, 1, SAMPLE_RATE).unwrap();
        write_wav(&dir.path().join("phone.wav"), phone, 1, SAMPLE_RATE).unwrap();

        let mut project = project(&[
            ("t1", "host.wav", 12.0),
            ("t2", "phone.wav", phone.len() as f64 / f64::from(SAMPLE_RATE)),
        ]);
        let summary = align_tracks(&mut project, dir.path(), None).unwrap();
        assert_eq!(summary.aligned_count, 1);
        assert_eq!(offset(&project, 0), 0.0);
        let truth = delay as f64 / f64::from(SAMPLE_RATE);
        assert!(
            (offset(&project, 1) - truth).abs() < 0.001,
            "offset {} vs {truth}",
            offset(&project, 1)
        );
    }

    #[test]
    fn 副轨更早开机时整体右移且保持标记同步() {
        let dir = ScratchDir::new("early");
        let room = make_room(12.0, 29);
        let delay = 24_000usize; // 0.500 s：host 晚于 phone 0.5s 开机
        let host = &room[delay..];
        write_wav(&dir.path().join("host.wav"), host, 1, SAMPLE_RATE).unwrap();
        write_wav(&dir.path().join("phone.wav"), &room, 1, SAMPLE_RATE).unwrap();

        let mut project = project(&[
            ("t1", "host.wav", host.len() as f64 / f64::from(SAMPLE_RATE)),
            ("t2", "phone.wav", 12.0),
        ]);
        project.markers = vec![Marker {
            id: "m1".into(),
            time: 4.0,
            label: "重点".into(),
            kind: MarkerKind::Highlight,
        }];
        let summary = align_tracks(&mut project, dir.path(), Some(&["t2".into()])).unwrap();
        assert_eq!(summary.aligned_count, 1);
        assert!(offset(&project, 1).abs() < 1e-6);
        assert!((offset(&project, 0) - 0.5).abs() < 0.001);
        assert!((project.markers[0].time - (4.0 + offset(&project, 0))).abs() < 1e-6);
    }

    #[test]
    fn 无关录音不会强行改偏移() {
        let dir = ScratchDir::new("unrelated");
        let a = make_room(10.0, 3);
        let mut noise = Noise(888);
        let b: Vec<f32> = (0..a.len()).map(|_| noise.next() * 0.05).collect();
        write_wav(&dir.path().join("a.wav"), &a, 1, SAMPLE_RATE).unwrap();
        write_wav(&dir.path().join("b.wav"), &b, 1, SAMPLE_RATE).unwrap();

        let mut project = project(&[("t1", "a.wav", 10.0), ("t2", "b.wav", 10.0)]);
        let summary = align_tracks(&mut project, dir.path(), None).unwrap();
        assert_eq!(summary.aligned_count, 0);
        assert_eq!(offset(&project, 0), 0.0);
        assert_eq!(offset(&project, 1), 0.0);
    }
}
