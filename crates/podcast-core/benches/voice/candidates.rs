//! [INPUT]: 依赖 podcast_core::enhance 的现有管线（enhance/denoise/EnhanceOptions）；依赖 podcast_core::dfn 的进程内 DeepFilterNet3；依赖 podcast_core::ffmpeg 做格式统一
//! [OUTPUT]: 导出 Candidate 接口与 registry（按固定顺序列出全部候选）
//! [POS]: 听感基准的候选层。每个候选只做「输入 WAV → 输出 WAV」，计时、响度对齐与打分由 voice_bench/metrics 负责
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use anyhow::Context;
use podcast_core::dfn;
use podcast_core::enhance::{self, EnhanceOptions};
use podcast_core::wav::AudioAsset;

/// 一个可评测的处理方案。新增候选 = 实现这个 trait 并登记到 `registry`。
pub trait Candidate {
    /// 稳定的短标识，用作样本文件名与表格列。
    fn id(&self) -> &'static str;
    fn label(&self) -> &'static str;
    /// `Err(原因)` 表示本机不可用：基准跳过它并把原因写进报告，不算失败。
    fn check(&self) -> Result<(), String>;
    /// 输入为 48 kHz 单声道 WAV；输出须为 WAV（任意采样率，由调用方统一到 48 kHz）。
    fn process(&self, input: &Path, output: &Path) -> anyhow::Result<()>;
}

fn need_ffmpeg(ffmpeg: Option<&PathBuf>) -> Result<(), String> {
    ffmpeg.map(|_| ()).ok_or_else(|| "未找到 ffmpeg（设置 PODCAST_FFMPEG）".to_string())
}

// ------------------------------------------------------------------
// 锚点：原始输入，只做响度对齐。盲听时用来判断「处理是否比不处理好」
// ------------------------------------------------------------------

struct Bypass;

impl Candidate for Bypass {
    fn id(&self) -> &'static str {
        "bypass"
    }
    fn label(&self) -> &'static str {
        "原始输入（仅响度对齐，锚点）"
    }
    fn check(&self) -> Result<(), String> {
        Ok(())
    }
    fn process(&self, input: &Path, output: &Path) -> anyhow::Result<()> {
        std::fs::copy(input, output)?;
        Ok(())
    }
}

// ------------------------------------------------------------------
// RNNoise 单独：录音时实时监听的快速档
// ------------------------------------------------------------------

struct Rnnoise;

impl Candidate for Rnnoise {
    fn id(&self) -> &'static str {
        "rnnoise"
    }
    fn label(&self) -> &'static str {
        "RNNoise 单独（强度 1.0，快速档）"
    }
    fn check(&self) -> Result<(), String> {
        Ok(())
    }
    fn process(&self, input: &Path, output: &Path) -> anyhow::Result<()> {
        let source = AudioAsset::open(input)?;
        enhance::denoise(&source, output, 1.0, &mut |_| {}, &AtomicBool::new(false))
    }
}

// ------------------------------------------------------------------
// 现有管线：enhance.rs（RNNoise → 高通 → [去齿音] → 压缩 → 限幅）
// ------------------------------------------------------------------

struct Baseline {
    id: &'static str,
    label: &'static str,
    options: EnhanceOptions,
    ffmpeg: Option<PathBuf>,
}

impl Candidate for Baseline {
    fn id(&self) -> &'static str {
        self.id
    }
    fn label(&self) -> &'static str {
        self.label
    }
    fn check(&self) -> Result<(), String> {
        need_ffmpeg(self.ffmpeg.as_ref())
    }
    fn process(&self, input: &Path, output: &Path) -> anyhow::Result<()> {
        let ffmpeg = self.ffmpeg.as_deref().context("未找到 ffmpeg")?;
        enhance::enhance(ffmpeg, input, output, None, &self.options, &mut |_, _| {}, &AtomicBool::new(false))
            .map(|_| ())
    }
}

// ------------------------------------------------------------------
// DeepFilterNet3：进程内推理（podcast_core::dfn，模型编进二进制），按衰减上限分档
// ------------------------------------------------------------------

struct Dfn {
    id: &'static str,
    label: &'static str,
    atten_lim_db: f32,
}

impl Candidate for Dfn {
    fn id(&self) -> &'static str {
        self.id
    }
    fn label(&self) -> &'static str {
        self.label
    }
    fn check(&self) -> Result<(), String> {
        Ok(())
    }
    fn process(&self, input: &Path, output: &Path) -> anyhow::Result<()> {
        let source = AudioAsset::open(input)?;
        dfn::denoise(&source, output, self.atten_lim_db, &mut |_| {}, &AtomicBool::new(false))
    }
}

/// 全部候选，顺序即报告中的列顺序。
pub fn registry(ffmpeg: Option<&Path>) -> Vec<Box<dyn Candidate>> {
    let ffmpeg = ffmpeg.map(Path::to_path_buf);
    vec![
        Box::new(Bypass),
        Box::new(Rnnoise),
        Box::new(Baseline {
            id: "baseline",
            label: "现有管线（enhance.rs 默认档：DFN3 目标底噪 + 按需骑行 + 原味）",
            options: EnhanceOptions::default(),
            ffmpeg: ffmpeg.clone(),
        }),
        Box::new(Baseline {
            id: "baseline-deess",
            label: "现有管线 + 去齿音",
            options: EnhanceOptions {
                deess: true,
                ..EnhanceOptions::default()
            },
            ffmpeg: ffmpeg.clone(),
        }),
        Box::new(Dfn {
            id: "dfn3",
            label: "DeepFilterNet3 单独（不设衰减上限）",
            atten_lim_db: 100.0,
        }),
        Box::new(Dfn {
            id: "dfn3-40",
            label: "DeepFilterNet3 单独（衰减上限 40 dB）",
            atten_lim_db: 40.0,
        }),
    ]
}
