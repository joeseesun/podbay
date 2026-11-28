//! 转写模型目录：Whisper（ggml）与 Qwen3-ASR（GGUF）。
//!
//! 优先复用本机已有的模型：泊声自己的目录、SubCast，以及扫描到的其他软件
//! （Application Support、Hugging Face 缓存、App Store 沙盒等）里的副本；不扫「下载」等受隐私保护的文件夹，
//! 验证文件头后原地使用，不复制也不重复下载。
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::Ordering;
use std::time::Instant;

use anyhow::Context;
use futures_util::StreamExt;
use serde::Serialize;
use tokio::io::AsyncWriteExt;

use crate::asr::qwen;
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
        note: "Whisper 里中文最准，Apple 芯片上速度可接受",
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
        note: "最快；也用于提词跟读和 Qwen3-ASR 的逐字定时",
    },
];

/// Qwen3-ASR：单文件 GGUF，由 CrispASR 运行（与 SubCast 相同）。
pub const QWEN_ID: &str = "qwen3-asr-0.6b";
const QWEN_FILE: &str = "qwen3-asr-0.6b-q8_0.gguf";
const QWEN_REPO: &str = "cstr/qwen3-asr-0.6b-GGUF";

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
    /// "whisper" 或 "qwen3"
    pub engine: String,
    pub size_mb: u32,
    pub note: String,
    pub path: Option<String>,
    pub downloadable: bool,
    /// 文件来自哪个软件（复用其他软件已下载的模型时）
    pub source: Option<String>,
}

pub fn is_qwen(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.to_lowercase().starts_with("qwen3-asr") && name.ends_with(".gguf"))
}

pub fn models_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("models")
}

/* ============================== 扫描本机已有模型 ============================== */

fn kind_of(name: &str) -> Option<&'static str> {
    let n = name.to_lowercase();
    if n.starts_with("ggml-") && n.ends_with(".bin") && !n.contains("silero") && !n.contains("vad") {
        Some("whisper")
    } else if n.starts_with("qwen3-asr") && n.ends_with(".gguf") {
        Some("qwen3")
    } else {
        None
    }
}

/// 文件头与体积都对得上才算模型：ggml 以 lmgg/ggjt 开头，GGUF 以 GGUF 开头。
fn looks_like_model(path: &Path, kind: &str) -> bool {
    use std::io::Read;
    let Ok(meta) = std::fs::metadata(path) else { return false };
    let min = if kind == "qwen3" { 300 } else { 30 } * 1_048_576;
    if meta.len() < min {
        return false;
    }
    let mut magic = [0u8; 4];
    std::fs::File::open(path).and_then(|mut f| f.read_exact(&mut magic)).is_ok()
        && if kind == "qwen3" { &magic == b"GGUF" } else { matches!(&magic, b"lmgg" | b"ggjt" | b"GGUF") }
}

/// 其他软件常放语音模型的位置（SubCast、whisper.cpp 前端、录屏软件、Hugging Face 缓存……）。
/// 顺序就是优先级：最可能有模型、又不会弹隐私授权的先查。
/// 不查「下载」「文稿」「桌面」：安装版每次重签名后读它们都会弹授权框并卡住扫描，把后面的软件挤出 3 秒预算
fn roots() -> Vec<(PathBuf, usize)> {
    let home = dirs::home_dir().unwrap_or_default();
    let mut roots = Vec::new();
    if let Some(support) = dirs::data_dir() {
        roots.push((support.join("ai.qiaomu.subcast"), 2));
        // 每个软件单独作为一个根，各自有预算，大目录挤不掉排在后面的软件
        for entry in std::fs::read_dir(&support).into_iter().flatten().flatten() {
            if entry.file_name() != "ai.qiaomu.subcast" {
                roots.push((entry.path(), 2));
            }
        }
    }
    roots.extend([
        (home.join(".cache/huggingface/hub"), 5),
        (home.join(".cache"), 3),
        (home.join("whisper.cpp/models"), 1),
    ]);
    for base in [home.join("Library/Containers"), home.join("Library/Group Containers")] {
        for entry in std::fs::read_dir(&base).into_iter().flatten().flatten() {
            let path = entry.path();
            roots.push((path.join("Data/Library/Application Support"), 3));
            roots.push((path.join("Data/Documents"), 2));
            roots.push((path.join("Library/Application Support"), 3));
        }
    }
    roots
}

/// 哪个软件的目录：用于在设置里显示「来自 SubCast」。
fn app_of(path: &Path) -> String {
    let text = path.to_string_lossy();
    if text.contains("huggingface") {
        return "Hugging Face 缓存".into();
    }
    if text.contains("ai.qiaomu.subcast") {
        return "SubCast".into();
    }
    for marker in ["Application Support/", "Group Containers/", "Containers/"] {
        if let Some(index) = text.find(marker)
            && let Some(name) = text[index + marker.len()..].split('/').next()
        {
            return name.to_string();
        }
    }
    path.parent().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

static SCANNED: Mutex<Option<(Instant, Vec<PathBuf>)>> = Mutex::new(None);

fn walk(dir: &Path, depth: usize, out: &mut Vec<PathBuf>, budget: &mut usize) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        if *budget == 0 {
            return;
        }
        *budget -= 1;
        let Ok(kind) = entry.file_type() else { continue };
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        // 指向文件的链接照收（SubCast 就是这样复用 Screen Studio 的模型）；目录链接不进，防止循环
        if kind_of(&name).is_some() {
            if !kind.is_dir() {
                out.push(path);
            }
        } else if kind.is_dir() && depth > 0 {
            let hidden = name.starts_with('.') && name != ".cache";
            let noisy = matches!(name.as_str(), "node_modules" | "Caches" | "Logs" | "CrashReporter" | "Photos" | "MobileSync");
            if !hidden && !noisy {
                walk(&path, depth - 1, out, budget);
            }
        }
    }
}

/// 扫描结果缓存一分钟；设置页的「重新查找」会清空它。超时没扫完且一个都没找到时不缓存，下次重扫
fn found(data_dir: &Path) -> Vec<PathBuf> {
    let mut guard = SCANNED.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((at, list)) = guard.as_ref()
        && at.elapsed().as_secs() < 60
    {
        return list.clone();
    }
    let mut raw = Vec::new();
    let started = Instant::now();
    let mut complete = true;
    walk(&models_dir(data_dir), 0, &mut raw, &mut 1_000);
    for (root, depth) in roots() {
        if started.elapsed().as_secs() >= 3 {
            complete = false;
            break;
        }
        walk(&root, depth, &mut raw, &mut 3_000);
    }
    let mut list: Vec<PathBuf> = Vec::new();
    for path in raw {
        let real = path.canonicalize().unwrap_or(path);
        let name = real.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let Some(kind) = kind_of(&name).or_else(|| kind_of(&path_name(&real))) else { continue };
        // llama.cpp 式的 Qwen3-ASR 是「模型 + mmproj」两个文件，CrispASR 读不了
        let split = kind == "qwen3"
            && real.parent().and_then(|d| std::fs::read_dir(d).ok()).is_some_and(|rd| {
                rd.flatten().any(|e| e.file_name().to_string_lossy().to_lowercase().starts_with("mmproj"))
            });
        if !split && !list.contains(&real) && looks_like_model(&real, kind) {
            list.push(real);
        }
    }
    if complete || !list.is_empty() {
        *guard = Some((Instant::now(), list.clone()));
    }
    list
}

fn path_name(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

pub fn rescan() {
    *SCANNED.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

fn file_name(id: &str) -> String {
    if id == QWEN_ID { QWEN_FILE.into() } else { format!("ggml-{id}.bin") }
}

/// 按文件名找：自己的目录优先，其次是扫描到的其他软件的副本。
fn find(data_dir: &Path, id: &str) -> Option<PathBuf> {
    let name = file_name(id);
    let own = models_dir(data_dir).join(&name);
    if std::fs::metadata(&own).is_ok_and(|meta| meta.len() > 1_000_000) {
        return Some(own);
    }
    found(data_dir).into_iter().find(|path| path_name(path) == name)
}

fn source_of(data_dir: &Path, path: &Path) -> Option<String> {
    (!path.starts_with(models_dir(data_dir))).then(|| app_of(path))
}

pub fn list(data_dir: &Path) -> Vec<ModelInfo> {
    let qwen_path = find(data_dir, QWEN_ID);
    let mut out = vec![ModelInfo {
        id: QWEN_ID.into(),
        name: "Qwen3-ASR 0.6B（中文推荐）".into(),
        engine: "qwen3".into(),
        size_mb: 960,
        note: "中文更准，自带标点，专有名词好；需要约 20 MB 识别程序，逐字时间借用 Base 模型".into(),
        source: qwen_path.as_deref().and_then(|p| source_of(data_dir, p)),
        path: qwen_path.map(|p| p.to_string_lossy().into_owned()),
        downloadable: true,
    }];
    out.extend(CATALOG.iter().map(|model| {
        let path = find(data_dir, model.id);
        ModelInfo {
            id: model.id.into(),
            name: model.name.into(),
            engine: "whisper".into(),
            size_mb: model.size_mb,
            note: model.note.into(),
            source: path.as_deref().and_then(|p| source_of(data_dir, p)),
            path: path.map(|p| p.to_string_lossy().into_owned()),
            downloadable: true,
        }
    }));
    // 目录外的其他模型文件（例如别的软件下的 large-v3），按原样列出
    for path in found(data_dir) {
        let name = path_name(&path);
        if out.iter().any(|model| file_name(&model.id) == name) {
            continue;
        }
        let Some(kind) = kind_of(&name) else { continue };
        let label = name.trim_start_matches("ggml-").trim_end_matches(".bin").trim_end_matches(".gguf").to_string();
        let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        out.push(ModelInfo {
            id: path.to_string_lossy().into_owned(),
            name: if kind == "qwen3" { format!("Qwen3-ASR（{label}）") } else { format!("Whisper {label}") },
            engine: kind.into(),
            size_mb: (size / 1_048_576) as u32,
            note: String::new(),
            source: source_of(data_dir, &path),
            path: Some(path.to_string_lossy().into_owned()),
            downloadable: false,
        });
    }
    out
}

/// 用户选中的模型（仍然存在时），否则自动挑：有 Qwen3-ASR 和识别程序就用它，
/// 不然用最准的 Whisper。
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
    if let Some(path) = find(data_dir, QWEN_ID)
        && qwen::find_crispasr(data_dir).is_some()
    {
        return Ok(path);
    }
    resolve_whisper(data_dir)
}

fn resolve_whisper(data_dir: &Path) -> anyhow::Result<PathBuf> {
    PREFERENCE
        .iter()
        .find_map(|id| find(data_dir, id))
        .or_else(|| {
            list(data_dir)
                .into_iter()
                .filter(|model| model.engine == "whisper")
                .find_map(|model| model.path.map(PathBuf::from))
        })
        .context("还没有可用的转写模型，请先在设置里下载一个")
}

/// 最快的 Whisper 模型：提词跟读与 Qwen3-ASR 的逐字定时都用它，延迟比准确率重要。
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
        .map_or_else(|| resolve_whisper(data_dir), Ok)
}

pub async fn download(
    data_dir: PathBuf,
    id: String,
    mirror: bool,
    ctx: &TaskCtx,
) -> anyhow::Result<PathBuf> {
    anyhow::ensure!(id == QWEN_ID || CATALOG.iter().any(|model| model.id == id), "未知模型 {id}");
    let host = if mirror {
        "https://hf-mirror.com"
    } else {
        "https://huggingface.co"
    };
    let repo = if id == QWEN_ID { QWEN_REPO } else { "ggerganov/whisper.cpp" };
    let url = format!("{host}/{repo}/resolve/main/{}", file_name(&id));
    // Qwen3-ASR 还需要识别程序：本机没有才装
    if id == QWEN_ID && qwen::find_crispasr(&data_dir).is_none() {
        qwen::install_crispasr(&data_dir, ctx).await?;
    }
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
    rescan();
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 打印这台电脑上能复用的模型，核对扫描范围：cargo test --bin podbay -- --ignored --nocapture lists_models
    #[test]
    #[ignore = "reads this computer's folders"]
    fn lists_models_on_this_machine() {
        let data = std::env::temp_dir().join("podbay-scan-test");
        let started = Instant::now();
        for model in list(&data) {
            println!("{:<8} {:<34} {:<16} {}", model.engine, model.name, model.source.unwrap_or_default(), model.path.unwrap_or_else(|| "—".into()));
        }
        println!("扫描用时 {:?}；识别程序：{:?}", started.elapsed(), qwen::find_crispasr(&data));
    }

    #[test]
    fn recognises_model_files_by_name() {
        assert_eq!(kind_of("ggml-large-v3-turbo.bin"), Some("whisper"));
        assert_eq!(kind_of("ggml-silero-v5.1.2.bin"), None);
        assert_eq!(kind_of("qwen3-asr-0.6b-q8_0.gguf"), Some("qwen3"));
        assert_eq!(kind_of("model.safetensors"), None);
    }
}
