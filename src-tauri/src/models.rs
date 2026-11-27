use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;

use anyhow::Context;
use futures_util::StreamExt;
use serde::Serialize;
use tokio::io::AsyncWriteExt;

use crate::tasks::TaskCtx;

pub struct Catalog {
    pub id: &'static str,
    pub name: &'static str,
    pub size_mb: u32,
    pub note: &'static str,
}

pub const CATALOG: &[Catalog] = &[
    Catalog {
        id: "large-v3-turbo",
        name: "Large v3 Turbo",
        size_mb: 1620,
        note: "推荐：中文准确率最高，Apple 芯片上速度可接受",
    },
    Catalog {
        id: "large-v3-turbo-q5_0",
        name: "Large v3 Turbo（量化）",
        size_mb: 574,
        note: "体积小三分之二，准确率接近完整版",
    },
    Catalog {
        id: "medium",
        name: "Medium",
        size_mb: 1530,
        note: "准确率较高",
    },
    Catalog {
        id: "small",
        name: "Small",
        size_mb: 488,
        note: "速度快，适合快速粗剪",
    },
    Catalog {
        id: "base-q5_1",
        name: "Base（量化）",
        size_mb: 60,
        note: "最快，仅适合试用",
    },
];

const PREFERENCE: &[&str] = &[
    "large-v3-turbo",
    "large-v3-turbo-q5_0",
    "large-v3",
    "medium",
    "small",
    "base-q5_1",
    "base",
];

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub id: String,
    pub name: String,
    pub size_mb: u32,
    pub note: String,
    pub path: Option<String>,
    pub downloadable: bool,
}

pub fn models_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("models")
}

fn search_dirs(data_dir: &Path) -> Vec<PathBuf> {
    let mut dirs = vec![models_dir(data_dir)];
    if let Some(support) = dirs::data_dir() {
        dirs.push(support.join("ai.qiaomu.subcast").join("models"));
    }
    dirs
}

fn file_name(id: &str) -> String {
    format!("ggml-{id}.bin")
}

fn find(data_dir: &Path, id: &str) -> Option<PathBuf> {
    search_dirs(data_dir)
        .into_iter()
        .map(|dir| dir.join(file_name(id)))
        .find(|path| std::fs::metadata(path).is_ok_and(|meta| meta.len() > 1_000_000))
}

pub fn list(data_dir: &Path) -> Vec<ModelInfo> {
    let mut out: Vec<ModelInfo> = CATALOG
        .iter()
        .map(|model| ModelInfo {
            id: model.id.into(),
            name: model.name.into(),
            size_mb: model.size_mb,
            note: model.note.into(),
            path: find(data_dir, model.id).map(|path| path.to_string_lossy().into_owned()),
            downloadable: true,
        })
        .collect();
    for dir in search_dirs(data_dir) {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let Some(id) = name
                .strip_prefix("ggml-")
                .and_then(|rest| rest.strip_suffix(".bin"))
            else {
                continue;
            };
            if out.iter().any(|model| model.id == id) {
                continue;
            }
            let size = std::fs::metadata(entry.path())
                .map(|meta| meta.len())
                .unwrap_or(0);
            if size < 1_000_000 {
                continue;
            }
            out.push(ModelInfo {
                id: id.into(),
                name: id.into(),
                size_mb: (size / 1_048_576) as u32,
                note: format!("已在 {} 中找到", dir.display()),
                path: Some(entry.path().to_string_lossy().into_owned()),
                downloadable: false,
            });
        }
    }
    out
}

/// The chosen model when it still exists, otherwise the most accurate one
/// installed.
pub fn resolve(data_dir: &Path, chosen: Option<&str>) -> anyhow::Result<PathBuf> {
    if let Some(chosen) = chosen.filter(|chosen| !chosen.trim().is_empty()) {
        let path = PathBuf::from(chosen);
        if path.is_file() {
            return Ok(path);
        }
        if let Some(path) = find(data_dir, chosen) {
            return Ok(path);
        }
    }
    PREFERENCE
        .iter()
        .find_map(|id| find(data_dir, id))
        .or_else(|| {
            list(data_dir)
                .into_iter()
                .find_map(|model| model.path.map(PathBuf::from))
        })
        .context("还没有可用的 Whisper 模型，请先在设置里下载一个")
}

/// The quickest installed model, for live recognition where latency matters
/// more than accuracy.
pub fn resolve_fast(data_dir: &Path) -> anyhow::Result<PathBuf> {
    const FAST: &[&str] = &[
        "base-q5_1",
        "base",
        "small-q5_1",
        "small",
        "large-v3-turbo-q5_0",
        "medium",
        "large-v3-turbo",
    ];
    FAST.iter()
        .find_map(|id| find(data_dir, id))
        .map_or_else(|| resolve(data_dir, None), Ok)
}

pub async fn download(
    data_dir: PathBuf,
    id: String,
    mirror: bool,
    ctx: &TaskCtx,
) -> anyhow::Result<PathBuf> {
    anyhow::ensure!(CATALOG.iter().any(|model| model.id == id), "未知模型 {id}");
    let host = if mirror {
        "https://hf-mirror.com"
    } else {
        "https://huggingface.co"
    };
    let url = format!(
        "{host}/ggerganov/whisper.cpp/resolve/main/{}",
        file_name(&id)
    );
    let dir = models_dir(&data_dir);
    tokio::fs::create_dir_all(&dir).await?;
    let target = dir.join(file_name(&id));
    let partial = dir.join(format!("{}.part", file_name(&id)));
    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(20))
        .build()?;
    let response = client
        .get(&url)
        .send()
        .await
        .with_context(|| format!("无法连接 {host}，可在设置中切换镜像"))?
        .error_for_status()?;
    let total = response.content_length().unwrap_or(0);
    let mut file = tokio::fs::File::create(&partial).await?;
    let mut stream = response.bytes_stream();
    let mut received = 0u64;
    let result: anyhow::Result<()> = async {
        while let Some(chunk) = stream.next().await {
            if ctx.cancel.load(Ordering::Relaxed) {
                anyhow::bail!("已取消");
            }
            let chunk = chunk.context("下载中断")?;
            file.write_all(&chunk).await?;
            received += chunk.len() as u64;
            if total > 0 {
                ctx.progress(
                    received as f32 / total as f32,
                    &format!("{} / {} MB", received / 1_048_576, total / 1_048_576),
                );
            }
        }
        file.flush().await?;
        Ok(())
    }
    .await;
    drop(file);
    if let Err(error) = result {
        let _ = tokio::fs::remove_file(&partial).await;
        return Err(error);
    }
    anyhow::ensure!(total == 0 || received == total, "下载不完整，请重试");
    tokio::fs::rename(&partial, &target).await?;
    Ok(target)
}
