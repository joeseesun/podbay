//! [INPUT]: 依赖 corpus（10 段固定种子测试语料与真实录音接入）、candidates（候选管线注册表）、dsp（BS.1770 响度对齐）、metrics（客观指标打分）与 podcast_core::{ffmpeg, wav}
//! [OUTPUT]: 提供 voice_bench 可执行入口：生成语料、运行全部可用候选、导出同响度样本与 Markdown/JSON 指标报告
//! [POS]: 听感基准集的总控入口，与 dsp/metrics/corpus/candidates 同属 benches/voice 模块
//! [PROTOCOL]: Update this header on change, then check GEMINI.md

mod candidates;
mod corpus;
mod dsp;
mod metrics;

use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::time::Instant;

use anyhow::{Context, bail};
use podcast_core::ffmpeg;
use podcast_core::wav::{AudioAsset, SAMPLE_RATE, write_wav};
use serde::Serialize;

const DEFAULT_TARGET_LUFS: f64 = -16.0;

struct CliArgs {
    out: PathBuf,
    only: Vec<String>,
    candidate_filter: Vec<String>,
    real_dir: Option<PathBuf>,
    no_synth: bool,
    target_lufs: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CandidateInfo {
    id: String,
    label: String,
    status: String,
    reason: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CaseResult {
    candidate_id: String,
    sample_path: String,
    pre_lufs: Option<f64>,
    metrics: metrics::Metrics,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CaseReport {
    id: String,
    label: String,
    method: String,
    duration_sec: f64,
    reference_sample: Option<String>,
    results: Vec<CaseResult>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CandidateSummary {
    id: String,
    label: String,
    evaluated: usize,
    avg_realtime: f64,
    min_realtime: f64,
    avg_noise_floor_db: f64,
    avg_snr_db: f64,
    total_clips: usize,
    avg_si_sdr_db: Option<f64>,
    avg_lsd_db: Option<f64>,
    avg_spread_db: f64,
    avg_lag_ms: Option<f64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BenchReport {
    seed: u64,
    target_lufs: f64,
    source_fingerprint: Option<String>,
    out_dir: String,
    candidates: Vec<CandidateInfo>,
    summaries: Vec<CandidateSummary>,
    cases: Vec<CaseReport>,
}

fn default_out_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("benches/voice/out")
}

fn print_usage() {
    println!(
        "\
用法: cargo run --release -p podcast-core --example voice_bench -- [选项]

选项:
  --out <目录>         输出目录（默认 crates/podcast-core/benches/voice/out）
  --only <子串>        按用例 ID 子串过滤（可多次传入或用逗号分隔）
  --candidate <ID>     按候选 ID 过滤（可多次传入或用逗号分隔）
  --real <目录>        追加真实录音目录（同 corpus::real_cases 约定）
  --no-synth           不生成 10 段合成语料（需配合 --real 使用）
  --lufs <数值>        输出与评测的统一目标响度（默认 -16.0）
  -h, --help           显示帮助"
    );
}

fn push_csv(target: &mut Vec<String>, raw: &str) {
    for part in raw.split(',') {
        let trimmed = part.trim();
        if !trimmed.is_empty() {
            target.push(trimmed.to_string());
        }
    }
}

fn parse_args() -> anyhow::Result<Option<CliArgs>> {
    let mut args = CliArgs {
        out: default_out_dir(),
        only: Vec::new(),
        candidate_filter: Vec::new(),
        real_dir: None,
        no_synth: false,
        target_lufs: DEFAULT_TARGET_LUFS,
    };
    let mut iter = std::env::args().skip(1);
    while let Some(arg) = iter.next() {
        if arg == "--bench" {
            continue;
        }
        if arg == "-h" || arg == "--help" {
            print_usage();
            return Ok(None);
        }
        if arg == "--no-synth" {
            args.no_synth = true;
            continue;
        }
        let (flag, mut inline) = match arg.split_once('=') {
            Some((k, v)) => (k, Some(v.to_string())),
            None => (arg.as_str(), None),
        };
        let mut next_val = || -> anyhow::Result<String> {
            match inline.take() {
                Some(v) => Ok(v),
                None => iter
                    .next()
                    .with_context(|| format!("参数 {flag} 缺少取值")),
            }
        };
        match flag {
            "--out" => args.out = PathBuf::from(next_val()?),
            "--only" => push_csv(&mut args.only, &next_val()?),
            "--candidate" => push_csv(&mut args.candidate_filter, &next_val()?),
            "--real" => args.real_dir = Some(PathBuf::from(next_val()?)),
            "--lufs" => {
                let raw = next_val()?;
                args.target_lufs = raw
                    .parse::<f64>()
                    .with_context(|| format!("无效的 --lufs 数值: {raw}"))?;
                if !args.target_lufs.is_finite() {
                    bail!("--lufs 必须是有限数值");
                }
            }
            other => bail!("未知参数: {other}（传 --help 查看用法）"),
        }
    }
    if args.no_synth && args.real_dir.is_none() {
        bail!("指定 --no-synth 时必须同时提供 --real <目录>");
    }
    Ok(Some(args))
}

fn load_mono_48k(ffmpeg: &Path, path: &Path) -> anyhow::Result<Vec<f32>> {
    let asset = AudioAsset::open(path)?;
    if asset.sample_rate() == SAMPLE_RATE && asset.channels() == 1 {
        Ok(asset.mono_samples())
    } else {
        ffmpeg::decode_f32(ffmpeg, path, SAMPLE_RATE)
    }
}

fn mean(values: &[f64]) -> f64 {
    values.iter().sum::<f64>() / values.len().max(1) as f64
}

fn mean_opt<I: Iterator<Item = Option<f64>>>(iter: I) -> Option<f64> {
    let values: Vec<f64> = iter.flatten().collect();
    if values.is_empty() {
        None
    } else {
        Some(mean(&values))
    }
}

fn fmt_opt(value: Option<f64>, decimals: usize, suffix: &str) -> String {
    match value {
        Some(v) => format!("{v:.decimals$}{suffix}"),
        None => "-".to_string(),
    }
}

fn render_markdown(report: &BenchReport) -> String {
    let mut md = String::new();
    let _ = writeln!(md, "# 泊声听感基准测试报告\n");
    let _ = writeln!(md, "- 随机种子：`{}`", report.seed);
    let _ = writeln!(md, "- 统一响度：`{:.1} LUFS`", report.target_lufs);
    if let Some(fp) = &report.source_fingerprint {
        let _ = writeln!(md, "- 干净源指纹：`{fp}`");
    }
    let _ = writeln!(md, "- 用例数：`{}`", report.cases.len());
    let _ = writeln!(md, "- 输出目录：`{}`\n", report.out_dir);

    let _ = writeln!(md, "## 候选状态\n");
    let _ = writeln!(md, "| 候选 ID | 说明 | 状态 |");
    let _ = writeln!(md, "|---|---|---|");
    for cand in &report.candidates {
        let status = match &cand.reason {
            Some(reason) => format!("跳过（{reason}）"),
            None => "运行".to_string(),
        };
        let _ = writeln!(md, "| `{}` | {} | {} |", cand.id, cand.label, status);
    }

    let _ = writeln!(md, "\n## 候选汇总均值\n");
    let _ = writeln!(
        md,
        "| 候选 | 用例 | 平均倍率 | 最低倍率 | 残余底噪 | 估计 SNR | 总削波 | SI-SDR | LSD | 起伏 | 延迟 |"
    );
    let _ = writeln!(
        md,
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|"
    );
    for s in &report.summaries {
        let _ = writeln!(
            md,
            "| `{}` | {} | {:.1}x | {:.1}x | {:.1} dB | {:.1} dB | {} | {} | {} | {:.1} dB | {} |",
            s.id,
            s.evaluated,
            s.avg_realtime,
            s.min_realtime,
            s.avg_noise_floor_db,
            s.avg_snr_db,
            s.total_clips,
            fmt_opt(s.avg_si_sdr_db, 2, " dB"),
            fmt_opt(s.avg_lsd_db, 2, " dB"),
            s.avg_spread_db,
            fmt_opt(s.avg_lag_ms, 2, " ms"),
        );
    }

    let _ = writeln!(md, "\n## 逐用例详细指标\n");
    let _ = writeln!(
        md,
        "| 用例 | 候选 | 倍率 | 残余底噪 | 估计 SNR | 削波 | SI-SDR | LSD | 起伏 | 延迟 |"
    );
    let _ = writeln!(
        md,
        "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|"
    );
    for case in &report.cases {
        for r in &case.results {
            let m = &r.metrics;
            let _ = writeln!(
                md,
                "| `{}` {} | `{}` | {:.1}x | {:.1} dB | {:.1} dB | {} | {} | {} | {:.1} dB | {} |",
                case.id,
                case.label,
                r.candidate_id,
                m.realtime,
                m.noise_floor_db,
                m.snr_db,
                m.clips,
                fmt_opt(m.si_sdr_db, 2, " dB"),
                fmt_opt(m.lsd_db, 2, " dB"),
                m.spread_db,
                fmt_opt(m.lag_ms, 2, " ms"),
            );
        }
    }

    let _ = writeln!(md, "\n## 用例说明与样本目录\n");
    let _ = writeln!(md, "| 用例 | 时长 | 构造方法 | 参考样本 |");
    let _ = writeln!(md, "|---|---:|---|---|");
    for case in &report.cases {
        let ref_col = case
            .reference_sample
            .as_deref()
            .unwrap_or("-");
        let _ = writeln!(
            md,
            "| `{}` {} | {:.2}s | {} | `{}` |",
            case.id, case.label, case.duration_sec, case.method, ref_col
        );
    }
    md
}

fn build_summaries(
    active: &[Box<dyn candidates::Candidate>],
    cases: &[CaseReport],
) -> Vec<CandidateSummary> {
    active
        .iter()
        .filter_map(|cand| {
            let rows: Vec<&CaseResult> = cases
                .iter()
                .flat_map(|c| c.results.iter())
                .filter(|r| r.candidate_id == cand.id())
                .collect();
            if rows.is_empty() {
                return None;
            }
            let rt: Vec<f64> = rows.iter().map(|r| r.metrics.realtime).collect();
            let floors: Vec<f64> = rows.iter().map(|r| r.metrics.noise_floor_db).collect();
            let snrs: Vec<f64> = rows.iter().map(|r| r.metrics.snr_db).collect();
            let spreads: Vec<f64> = rows.iter().map(|r| r.metrics.spread_db).collect();
            let total_clips = rows.iter().map(|r| r.metrics.clips).sum();
            let min_realtime = rt.iter().copied().fold(f64::INFINITY, f64::min);
            Some(CandidateSummary {
                id: cand.id().to_string(),
                label: cand.label().to_string(),
                evaluated: rows.len(),
                avg_realtime: mean(&rt),
                min_realtime,
                avg_noise_floor_db: mean(&floors),
                avg_snr_db: mean(&snrs),
                total_clips,
                avg_si_sdr_db: mean_opt(rows.iter().map(|r| r.metrics.si_sdr_db)),
                avg_lsd_db: mean_opt(rows.iter().map(|r| r.metrics.lsd_db)),
                avg_spread_db: mean(&spreads),
                avg_lag_ms: mean_opt(rows.iter().map(|r| r.metrics.lag_ms)),
            })
        })
        .collect()
}

fn run() -> anyhow::Result<()> {
    let Some(args) = parse_args()? else {
        return Ok(());
    };
    let ffmpeg = ffmpeg::find_ffmpeg()
        .context("未找到 ffmpeg，请安装 ffmpeg 或设置环境变量 PODCAST_FFMPEG")?;

    let corpus_dir = args.out.join("corpus");
    let samples_dir = args.out.join("samples");
    std::fs::create_dir_all(&corpus_dir)?;
    std::fs::create_dir_all(&samples_dir)?;

    let only_opt = (!args.only.is_empty()).then_some(args.only.as_slice());
    let mut cases = if args.no_synth {
        Vec::new()
    } else {
        corpus::build(&ffmpeg, &corpus_dir, only_opt)?
    };
    if let Some(real_dir) = &args.real_dir {
        let mut real = corpus::real_cases(&ffmpeg, real_dir, &args.out.join("corpus-real"))?;
        if let Some(ids) = only_opt {
            real.retain(|c| ids.iter().any(|id| c.id.contains(id.as_str())));
        }
        cases.extend(real);
    }
    if cases.is_empty() {
        bail!("没有匹配的测试用例");
    }

    let source_fingerprint = {
        let candidate_paths = [
            corpus_dir.join("source/a_00.wav"),
            corpus_dir.join("01-aircon.ref.wav"),
        ];
        candidate_paths
            .into_iter()
            .find(|p| p.is_file())
            .and_then(|p| corpus::fingerprint(&p).ok())
    };

    let mut registry = candidates::registry(Some(&ffmpeg));
    if !args.candidate_filter.is_empty() {
        registry.retain(|c| {
            args.candidate_filter
                .iter()
                .any(|f| c.id().eq_ignore_ascii_case(f))
        });
    }
    if registry.is_empty() {
        bail!("没有匹配的候选方案");
    }

    let mut candidate_infos = Vec::with_capacity(registry.len());
    let mut active = Vec::new();
    for cand in registry {
        match cand.check() {
            Ok(()) => {
                candidate_infos.push(CandidateInfo {
                    id: cand.id().to_string(),
                    label: cand.label().to_string(),
                    status: "ok".to_string(),
                    reason: None,
                });
                active.push(cand);
            }
            Err(reason) => {
                candidate_infos.push(CandidateInfo {
                    id: cand.id().to_string(),
                    label: cand.label().to_string(),
                    status: "skipped".to_string(),
                    reason: Some(reason),
                });
            }
        }
    }
    if active.is_empty() {
        bail!("所有候选均不可用，无法执行基准");
    }

    let mut case_reports = Vec::with_capacity(cases.len());
    for case in &cases {
        let input_asset = AudioAsset::open(&case.input)?;
        let duration_sec = input_asset.frames() as f64 / f64::from(input_asset.sample_rate().max(1));
        let case_sample_dir = samples_dir.join(&case.id);
        std::fs::create_dir_all(&case_sample_dir)?;

        let (ref_norm, reference_sample) = if let Some(ref_path) = &case.reference {
            let mut ref_samples = load_mono_48k(&ffmpeg, ref_path)?;
            dsp::gain_to_lufs(&mut ref_samples, args.target_lufs);
            let rel = format!("samples/{}/reference.wav", case.id);
            write_wav(&args.out.join(&rel), &ref_samples, 1, SAMPLE_RATE)?;
            (Some(ref_samples), Some(rel))
        } else {
            (None, None)
        };

        let mut results = Vec::with_capacity(active.len());
        for cand in &active {
            let raw_path = case_sample_dir.join(format!(".{}.raw.wav", cand.id()));
            let _ = std::fs::remove_file(&raw_path);
            let started = Instant::now();
            cand.process(&case.input, &raw_path)
                .with_context(|| format!("候选 `{}` 处理 `{}` 失败", cand.id(), case.id))?;
            let elapsed = started.elapsed().as_secs_f64().max(1e-9);
            let realtime = duration_sec / elapsed;

            let mut samples = load_mono_48k(&ffmpeg, &raw_path)?;
            let _ = std::fs::remove_file(&raw_path);

            let clips = metrics::count_clips(&samples);
            let pre_lufs = dsp::integrated_lufs(&samples);
            dsp::gain_to_lufs(&mut samples, args.target_lufs);

            let rel_sample = format!("samples/{}/{}.wav", case.id, cand.id());
            write_wav(&args.out.join(&rel_sample), &samples, 1, SAMPLE_RATE)?;

            let measured = metrics::measure(&samples, ref_norm.as_deref(), clips, realtime);
            results.push(CaseResult {
                candidate_id: cand.id().to_string(),
                sample_path: rel_sample,
                pre_lufs,
                metrics: measured,
            });
        }

        case_reports.push(CaseReport {
            id: case.id.clone(),
            label: case.label.clone(),
            method: case.method.clone(),
            duration_sec,
            reference_sample,
            results,
        });
    }

    let summaries = build_summaries(&active, &case_reports);
    let report = BenchReport {
        seed: corpus::SEED,
        target_lufs: args.target_lufs,
        source_fingerprint,
        out_dir: args.out.display().to_string(),
        candidates: candidate_infos,
        summaries,
        cases: case_reports,
    };

    let md = render_markdown(&report);
    let md_path = args.out.join("report.md");
    let json_path = args.out.join("report.json");
    std::fs::write(&md_path, &md)?;
    std::fs::write(&json_path, serde_json::to_string_pretty(&report)?)?;

    print!("{md}");
    println!("\n报告已写入：\n- {}\n- {}", md_path.display(), json_path.display());
    Ok(())
}

fn main() -> anyhow::Result<()> {
    run()
}
