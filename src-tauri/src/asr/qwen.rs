//! 本机 Qwen3-ASR 转写：中文更准、自带标点。
//!
//! 模型是单文件 GGUF，由 CrispASR 识别程序运行（与 SubCast 相同的版本与参数）。
//! Qwen3-ASR 只给约 30 秒一段的时间，泊声需要逐字时间，所以再用本机最快的
//! Whisper 模型跑一遍取时间轴，由 `align` 把 Qwen 的文字按字对齐上去。
//! 识别程序与模型都优先复用本机其他软件已下载的副本，找不到才下载。
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{Context, anyhow};
use futures_util::StreamExt;
use podcast_core::model::Word;
use podcast_core::snap::{Loudness, SNAP, snap_to_pauses};
use tokio::io::AsyncWriteExt;

use super::align::{Segment, retime_segment};
use super::whisper::{self, Builder, Options, RATE};
use crate::tasks::TaskCtx;

/* ============================== 识别程序 ============================== */

pub const CRISPASR_VERSION: &str = "v0.8.54";

fn asset() -> Option<&'static str> {
    if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        Some("crispasr-macos-arm64.tar.gz")
    } else if cfg!(target_os = "macos") {
        Some("crispasr-macos-x86_64.tar.gz")
    } else {
        None
    }
}

fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path).is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
}

fn find_named(dir: &Path, name: &str, depth: usize) -> Option<PathBuf> {
    for entry in std::fs::read_dir(dir).ok()?.flatten() {
        let path = entry.path();
        if path.is_dir() && depth > 0 {
            if let Some(found) = find_named(&path, name, depth - 1) {
                return Some(found);
            }
        } else if path.file_name().is_some_and(|n| n == name) && is_executable(&path) {
            return Some(path);
        }
    }
    None
}

/// 依次查找：泊声自己装的、其他软件（如 SubCast）装的、PATH 与 Homebrew 里的。
pub fn find_crispasr(data_dir: &Path) -> Option<PathBuf> {
    let mut roots = vec![data_dir.join("bin")];
    if let Some(support) = dirs::data_dir()
        && let Ok(apps) = std::fs::read_dir(&support)
    {
        roots.extend(apps.flatten().map(|app| app.path().join("bin")));
    }
    if let Some(found) = roots.iter().find_map(|root| find_named(root, "crispasr", 3)) {
        return Some(found);
    }
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .chain(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from))
        .map(|dir| dir.join("crispasr"))
        .find(|candidate| is_executable(candidate))
}

/// 从 CrispASR 的 GitHub Release 下载并解压到 `<data>/bin/crispasr-<版本>`（约 20 MB）。
pub async fn install_crispasr(data_dir: &Path, ctx: &TaskCtx) -> anyhow::Result<PathBuf> {
    let asset = asset().context("这台电脑暂不支持 Qwen3-ASR")?;
    let bin = data_dir.join("bin");
    tokio::fs::create_dir_all(&bin).await?;
    let archive = bin.join(asset);
    let url = format!("https://github.com/CrispStrobe/CrispASR/releases/download/{CRISPASR_VERSION}/{asset}");
    let response = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .build()?
        .get(&url)
        .send()
        .await
        .context("无法连接 GitHub 下载识别程序")?
        .error_for_status()?;
    let total = response.content_length().unwrap_or(0);
    let mut file = tokio::fs::File::create(&archive).await?;
    let mut stream = response.bytes_stream();
    let mut received = 0u64;
    while let Some(chunk) = stream.next().await {
        anyhow::ensure!(!ctx.cancelled(), "已取消");
        let chunk = chunk.context("下载中断")?;
        file.write_all(&chunk).await?;
        received += chunk.len() as u64;
        if total > 0 {
            ctx.progress(received as f32 / total as f32 * 0.1, "下载识别程序");
        }
    }
    file.flush().await?;
    drop(file);
    let dest = bin.join(format!("crispasr-{CRISPASR_VERSION}"));
    let _ = tokio::fs::remove_dir_all(&dest).await;
    tokio::fs::create_dir_all(&dest).await?;
    let (from, to) = (archive.clone(), dest.clone());
    let status = tokio::task::spawn_blocking(move || Command::new("tar").arg("-xzf").arg(&from).arg("-C").arg(&to).status())
        .await
        .context("解压任务异常退出")??;
    let _ = tokio::fs::remove_file(&archive).await;
    anyhow::ensure!(status.success(), "识别程序解压失败");
    find_named(&dest, "crispasr", 3).context("识别程序安装不完整")
}

/* ============================== 运行 ============================== */

fn write_wav(path: &Path, samples: &[f32]) -> anyhow::Result<()> {
    let mut f = std::io::BufWriter::new(std::fs::File::create(path)?);
    let data_len = (samples.len() * 2) as u32;
    f.write_all(b"RIFF")?;
    f.write_all(&(36 + data_len).to_le_bytes())?;
    f.write_all(b"WAVEfmt ")?;
    f.write_all(&16u32.to_le_bytes())?;
    f.write_all(&1u16.to_le_bytes())?;
    f.write_all(&1u16.to_le_bytes())?;
    f.write_all(&RATE.to_le_bytes())?;
    f.write_all(&(RATE * 2).to_le_bytes())?;
    f.write_all(&2u16.to_le_bytes())?;
    f.write_all(&16u16.to_le_bytes())?;
    f.write_all(b"data")?;
    f.write_all(&data_len.to_le_bytes())?;
    for sample in samples {
        f.write_all(&((sample.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes())?;
    }
    f.flush()?;
    Ok(())
}

/// stderr 里的 `progress = 42%`
fn parse_progress(line: &str) -> Option<i32> {
    let rest = &line[line.find("progress")? + 8..];
    let rest = rest.trim_start().strip_prefix('=')?.trim_start();
    rest.split('%').next()?.trim().parse().ok()
}

fn run_crispasr(
    bin: &Path,
    model: &Path,
    wav: &Path,
    language: &str,
    hints: &[String],
    cancel: &AtomicBool,
    mut progress: impl FnMut(i32),
) -> anyhow::Result<Vec<Segment>> {
    let out = wav.with_extension("");
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).min(8);
    let mut command = Command::new(bin);
    command
        .arg("-m")
        .arg(model)
        .arg("-f")
        .arg(wav)
        .args(["-oj", "-np", "-pp", "-t", &threads.to_string()])
        .arg("-of")
        .arg(&out);
    if language == "auto" {
        command.args(["-l", "auto", "--lid-backend", "off"]);
    } else {
        command.args(["-l", language]);
    }
    let words: Vec<&str> = hints
        .iter()
        .map(|hint| hint.trim())
        .filter(|hint| !hint.is_empty() && !hint.contains(','))
        .take(60)
        .collect();
    if !words.is_empty() {
        command.arg("--hotwords").arg(words.join(","));
    }
    let mut child = command
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .context("无法启动 Qwen3-ASR 识别程序")?;
    let stderr = child.stderr.take().context("识别程序没有输出")?;
    let latest = Arc::new(Mutex::new((None::<i32>, Vec::<String>::new())));
    let reader = {
        let latest = latest.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                let mut guard = latest.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(percent) = parse_progress(&line) {
                    guard.0 = Some(percent);
                } else if !line.starts_with("ggml_") && !line.trim().is_empty() {
                    guard.1.push(line);
                    if guard.1.len() > 6 {
                        guard.1.remove(0);
                    }
                }
            }
        })
    };
    let status = loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill();
            let _ = child.wait();
            anyhow::bail!("已取消");
        }
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if let Some(percent) = latest.lock().unwrap_or_else(|e| e.into_inner()).0.take() {
            progress(percent);
        }
        std::thread::sleep(Duration::from_millis(200));
    };
    let _ = reader.join();
    let json_path = out.with_extension("json");
    if !status.success() || !json_path.is_file() {
        let tail = latest.lock().unwrap_or_else(|e| e.into_inner()).1.last().cloned().unwrap_or_default();
        return Err(anyhow!("Qwen3-ASR 识别失败：{tail}"));
    }
    let value: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&json_path)?)?;
    let _ = std::fs::remove_file(&json_path);
    Ok(value["transcription"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| {
            let text = item["text"].as_str()?.trim().to_string();
            (!text.is_empty()).then(|| Segment {
                start: item["offsets"]["from"].as_f64().unwrap_or(0.0) / 1000.0,
                end: item["offsets"]["to"].as_f64().unwrap_or(0.0) / 1000.0,
                text,
            })
        })
        .collect())
}

/// Qwen3-ASR 出文字，`timing`（本机最快的 Whisper）出时间，按字对齐后返回可剪的词。
/// 没有 Whisper 模型时退回段内按字数均分。
#[allow(clippy::too_many_arguments)]
pub fn transcribe(
    bin: &Path,
    model: &Path,
    timing: Option<&Path>,
    scratch: &Path,
    samples: &[f32],
    options: Options<'_>,
    progress: impl Fn(i32) + Clone + 'static,
    cancel: &AtomicBool,
) -> anyhow::Result<(Vec<Word>, String)> {
    std::fs::create_dir_all(scratch)?;
    let wav = scratch.join(format!("qwen-{}.wav", uuid::Uuid::new_v4()));
    write_wav(&wav, samples)?;
    let report = progress.clone();
    let segments = run_crispasr(bin, model, &wav, options.language, options.hints, cancel, move |p| report(p * 7 / 10));
    let _ = std::fs::remove_file(&wav);
    let segments = segments?;

    let (reference, language) = match timing {
        Some(timing) => {
            let report = progress.clone();
            whisper::transcribe(
                timing,
                samples,
                Options { language: options.language, hints: options.hints, verbatim: true },
                move |p| report(70 + p * 3 / 10),
                cancel,
            )?
        }
        None => (Vec::new(), if options.language == "auto" { "zh".into() } else { options.language.to_string() }),
    };

    let mut words = Vec::new();
    for segment in &segments {
        let mut builder = Builder::default();
        builder.piece(&segment.text, segment.start, segment.end);
        let mut piece = builder.words;
        retime_segment(&mut piece, segment.start, segment.end, &reference);
        words.extend(piece);
    }
    for index in 1..words.len() {
        if words[index].start < words[index - 1].end {
            words[index].start = words[index - 1].end.min(words[index].end);
        }
    }
    snap_to_pauses(&mut words, &Loudness::new(samples, RATE), SNAP);
    progress(100);
    Ok((words, language))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 端到端：QWEN_MODEL、TIMING_MODEL、QWEN_AUDIO（16 kHz 单声道 WAV）都要给；
    /// 识别程序按 find_crispasr 的规则在本机查找。
    #[test]
    #[ignore = "needs QWEN_MODEL, TIMING_MODEL and QWEN_AUDIO"]
    fn transcribes_with_per_character_times() {
        let model = PathBuf::from(std::env::var("QWEN_MODEL").expect("QWEN_MODEL"));
        let timing = PathBuf::from(std::env::var("TIMING_MODEL").expect("TIMING_MODEL"));
        let audio = std::env::var("QWEN_AUDIO").expect("QWEN_AUDIO");
        let samples = podcast_core::wav::AudioAsset::open(Path::new(&audio)).unwrap().mono_samples();
        let bin = find_crispasr(&std::env::temp_dir()).expect("本机没有 CrispASR");
        let hints = vec!["泊声".to_string(), "DeepSeek".to_string()];
        let cancel = AtomicBool::new(false);
        let (words, language) = transcribe(
            &bin,
            &model,
            Some(&timing),
            &std::env::temp_dir(),
            &samples,
            Options { language: "zh", hints: &hints, verbatim: true },
            |_| {},
            &cancel,
        )
        .unwrap();
        let text: String = words.iter().map(|w| w.text.as_str()).collect();
        println!("{language} {text}");
        for word in &words {
            println!("{:>6.2}–{:>6.2} {}", word.start, word.end, word.text);
        }
        assert!(words.len() > 20);
        assert!(words.windows(2).all(|pair| pair[0].start <= pair[1].start));
        assert!(words.iter().all(|w| w.end >= w.start));
    }

    #[test]
    fn reads_progress_lines() {
        assert_eq!(parse_progress("crispasr: progress = 42%"), Some(42));
        assert_eq!(parse_progress("ggml_metal_init: loaded"), None);
    }
}
