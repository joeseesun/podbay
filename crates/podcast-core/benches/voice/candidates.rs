//! [INPUT]: 依赖 podcast_core::enhance 的现有管线（enhance/denoise/EnhanceOptions）；依赖 podcast_core::ffmpeg 做格式统一；可选依赖外部 `deep-filter` 可执行文件（DeepFilterNet3 官方 Rust CLI）
//! [OUTPUT]: 导出 Candidate 接口与 registry（按固定顺序列出全部候选）
//! [POS]: 听感基准的候选层。每个候选只做「输入 WAV → 输出 WAV」，计时、响度对齐与打分由 voice_bench/metrics 负责
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::AtomicBool;

use anyhow::{Context, bail};
use podcast_core::enhance::{self, EnhanceOptions};
use podcast_core::ffmpeg;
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
        enhance::enhance(ffmpeg, input, output, &self.options, &mut |_, _| {}, &AtomicBool::new(false))
    }
}

// ------------------------------------------------------------------
// DeepFilterNet3：调用外部 `deep-filter` CLI（MIT/Apache-2.0，见 BASELINE.md）
// 不链接 tract 推理库，避免把未评估的大依赖拉进主工程
// ------------------------------------------------------------------

struct DeepFilter {
    /// true：DFN 降噪后接现有管线的整形段（关闭 RNNoise）。即「换掉降噪模型」后的新管线雏形
    chain: bool,
    bin: Option<PathBuf>,
    ffmpeg: Option<PathBuf>,
}

fn find_deep_filter() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("DEEP_FILTER_BIN").map(PathBuf::from) {
        return path.is_file().then_some(path);
    }
    std::env::var_os("PATH").and_then(|paths| {
        std::env::split_paths(&paths)
            .map(|dir| dir.join("deep-filter"))
            .find(|path| path.is_file())
    })
}

impl Candidate for DeepFilter {
    fn id(&self) -> &'static str {
        if self.chain { "dfn3-chain" } else { "dfn3" }
    }
    fn label(&self) -> &'static str {
        if self.chain {
            "DeepFilterNet3 + 现有整形段（高通/压缩/限幅）"
        } else {
            "DeepFilterNet3 单独"
        }
    }
    fn check(&self) -> Result<(), String> {
        if self.bin.is_none() {
            return Err(
                "未找到 deep-filter 可执行文件（从 DeepFilterNet v0.5.6 Release 下载后放进 PATH，或设置 DEEP_FILTER_BIN）"
                    .to_string(),
            );
        }
        need_ffmpeg(self.ffmpeg.as_ref())
    }
    fn process(&self, input: &Path, output: &Path) -> anyhow::Result<()> {
        let bin = self.bin.as_deref().context("未找到 deep-filter")?;
        let ffmpeg = self.ffmpeg.as_deref().context("未找到 ffmpeg")?;
        let dir = output.with_extension("dfn.d");
        std::fs::create_dir_all(&dir)?;
        let result = (|| {
            // -D：补偿模型前瞻延迟，保证与参考对齐
            let status = Command::new(bin)
                .arg("-D")
                .arg("-o")
                .arg(&dir)
                .arg(input)
                .output()
                .context("无法启动 deep-filter")?;
            if !status.status.success() {
                bail!("deep-filter 失败: {}", String::from_utf8_lossy(&status.stderr));
            }
            let produced = dir.join(input.file_name().context("输入没有文件名")?);
            if !self.chain {
                return ffmpeg::decode_to_wav(ffmpeg, &produced, output, 1);
            }
            let staged = dir.join("staged.wav");
            ffmpeg::decode_to_wav(ffmpeg, &produced, &staged, 1)?;
            let options = EnhanceOptions {
                denoise: false,
                ..EnhanceOptions::default()
            };
            enhance::enhance(ffmpeg, &staged, output, &options, &mut |_, _| {}, &AtomicBool::new(false))
        })();
        let _ = std::fs::remove_dir_all(&dir);
        result
    }
}

/// 全部候选，顺序即报告中的列顺序。
pub fn registry(ffmpeg: Option<&Path>) -> Vec<Box<dyn Candidate>> {
    let ffmpeg = ffmpeg.map(Path::to_path_buf);
    let deep_filter = find_deep_filter();
    vec![
        Box::new(Bypass),
        Box::new(Rnnoise),
        Box::new(Baseline {
            id: "baseline",
            label: "现有管线（enhance.rs 默认档）",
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
        Box::new(DeepFilter {
            chain: false,
            bin: deep_filter.clone(),
            ffmpeg: ffmpeg.clone(),
        }),
        Box::new(DeepFilter {
            chain: true,
            bin: deep_filter,
            ffmpeg,
        }),
    ]
}
