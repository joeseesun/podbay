/**
 * [INPUT]: 依赖 @tauri-apps/plugin-opener 的 openUrl；依赖 lib/api 的 AppInfo、Settings；依赖 SettingsControls 的 Block 与 Icons
 * [OUTPUT]: 导出 SettingsAbout 分区组件
 * [POS]: 设置页「关于」分区（参照 SubCast 全面补齐）：版本与定位、项目开源仓库与乔木公开链接、软件内提 Bug / 功能建议表单（自动附无密钥诊断信息，一键拉起 GitHub Issue 或复制）、微信公众号与打赏赞赏双二维码卡片（支持点击放大）
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { openUrl } from "@tauri-apps/plugin-opener";
import { useMemo, useState } from "react";
import type { AppInfo, Settings } from "../lib/api";
import { notify } from "../lib/notify";
import { IconArrowRight, IconCheck, IconCopy, IconX } from "./Icons";
import { Block } from "./SettingsControls";

const REPO_URL = "https://github.com/joeseesun/podbay";
const ISSUES_URL = `${REPO_URL}/issues/new`;

const LINKS: Array<{ title: string; desc: string; url: string; display: string }> = [
	{ title: "项目开源地址", desc: "查看源码、更新日志或点个 Star 支持", url: REPO_URL, display: "github.com/joeseesun/podbay" },
	{ title: "乔木推荐", desc: "向阳乔木精选的 AI 工具与自研作品目录", url: "https://tuijian.qiaomu.ai/", display: "tuijian.qiaomu.ai" },
	{ title: "关注 X（Twitter）", desc: "前沿 AI 观察、工具实测与产品思考", url: "https://x.com/vista8", display: "@vista8" },
	{ title: "作者 GitHub 主页", desc: "SubCast、NotebookLM 工作流等更多开源项目", url: "https://github.com/joeseesun/", display: "github.com/joeseesun" },
	{ title: "向阳乔木博客", desc: "AI 工具深度教程、产品拆解与工作流笔记", url: "https://blog.qiaomu.ai/", display: "blog.qiaomu.ai" },
];

type FeedbackKind = "bug" | "feature";

async function openExternal(url: string) {
	if ((window as { __DEV_MOCK__?: boolean }).__DEV_MOCK__) {
		window.open(url, "_blank", "noopener,noreferrer");
		return;
	}
	try {
		await openUrl(url);
	} catch {
		window.open(url, "_blank", "noopener,noreferrer");
	}
}

export function SettingsAbout({ info, settings }: { info: AppInfo | null; settings: Settings | null }) {
	const [kind, setKind] = useState<FeedbackKind>("bug");
	const [title, setTitle] = useState("");
	const [detail, setDetail] = useState("");
	const [includeDiag, setIncludeDiag] = useState(true);
	const [copied, setCopied] = useState(false);
	const [zoomQr, setZoomQr] = useState<{ src: string; title: string; subtitle: string } | null>(null);

	const diagnosticText = useMemo(() => {
		const ff = info?.ffmpegInfo;
		const ffLine = ff?.path
			? `${ff.version ?? "unknown"} (${ff.source ?? "unknown"}, ${ff.status})`
			: info?.ffmpeg
				? `detected (${info.ffmpeg})`
				: "missing";
		return [
			`- 应用版本: 泊声 Podbay v${info?.version ?? "0.1.0"}`,
			`- 运行平台: ${info?.osArch ?? navigator.platform ?? "macOS"}`,
			`- FFmpeg: ${ffLine}`,
			`- 转写引擎: ${settings?.asrEngine ?? "local"}`,
			`- 默认 AI: ${settings?.llmDefault ?? "未配置"}`,
		].join("\n");
	}, [info, settings]);

	const buildBody = () => {
		const sections: string[] = [];
		if (kind === "bug") {
			sections.push("## 问题描述与复现步骤", detail.trim() || "（请补充你遇到的现象和复现步骤）");
		} else {
			sections.push("## 功能建议", detail.trim() || "（请描述你想解决的播客制作场景）");
		}
		if (includeDiag) {
			sections.push("## 运行环境（自动采集，不含任何密钥）", diagnosticText);
		}
		return sections.join("\n\n");
	};

	const submitGitHubIssue = () => {
		const prefix = kind === "bug" ? "[Bug] " : "[Feature] ";
		const issueTitle = title.trim() ? `${prefix}${title.trim()}` : `${prefix}来自泊声桌面端的反馈`;
		const label = kind === "bug" ? "bug" : "enhancement";
		const params = new URLSearchParams({
			title: issueTitle,
			body: buildBody(),
			labels: label,
		});
		void openExternal(`${ISSUES_URL}?${params.toString()}`);
	};

	const copyFeedback = async () => {
		const prefix = kind === "bug" ? "【Bug 反馈】" : "【功能建议】";
		const full = `${prefix}${title.trim() || "泊声使用反馈"}\n\n${buildBody()}`;
		try {
			await navigator.clipboard.writeText(full);
			setCopied(true);
			notify("已复制反馈与诊断信息，可直接发给作者或粘贴到 Issue");
			window.setTimeout(() => setCopied(false), 1800);
		} catch {
			notify("复制失败，请手动选中复制", { kind: "error" });
		}
	};

	return (
		<div className="about-page">
			{/* 顶部品牌区 */}
			<section className="about-hero">
				<img src="/icon.png" alt="" width={68} height={68} className="about-icon" />
				<div className="about-hero-copy">
					<div className="about-hero-title">
						<h2>泊声</h2>
						<span className="about-en">Podbay</span>
						<span className="tag mono">v{info?.version ?? "0.1.0"}</span>
					</div>
					<p className="about-line">从录音、转写、文稿式精剪到母带与宣发，一台 Mac 上做完一期播客。</p>
					<p className="muted small-text">录音与本地模型均在本机完成；只有你主动启用云端转写或 AI 时，相应数据才会发往所选服务。</p>
				</div>
			</section>

			{/* 开源与链接 */}
			<Block title="开源与主页" desc="由向阳乔木开源打造，欢迎 Star、提 PR 或关注最新动态。">
				<div className="about-link-list">
					{LINKS.map((item) => (
						<button key={item.url} type="button" className="about-link-row" onClick={() => void openExternal(item.url)}>
							<div className="about-link-copy">
								<strong>{item.title}</strong>
								<span>{item.desc}</span>
							</div>
							<span className="about-link-url mono">{item.display}</span>
							<IconArrowRight size={13} className="about-link-arrow" />
						</button>
					))}
				</div>
			</Block>

			{/* 软件内提 Bug / 功能建议 */}
			<Block title="反馈与提 Bug" desc="遇到报错、卡顿或有顺手的新想法？写两句即可带着环境信息一键提交，不包含任何 API Key 或音频内容。">
				<div className="feedback-card">
					<div className="feedback-top">
						<div className="segmented small">
							<button type="button" className={kind === "bug" ? "active" : ""} onClick={() => setKind("bug")}>
								报告 Bug
							</button>
							<button type="button" className={kind === "feature" ? "active" : ""} onClick={() => setKind("feature")}>
								功能建议
							</button>
						</div>
						<label className="pub-check">
							<input type="checkbox" checked={includeDiag} onChange={(e) => setIncludeDiag(e.target.checked)} />
							<span>附带环境诊断信息</span>
						</label>
					</div>

					<label className="s-field">
						<span className="s-label">{kind === "bug" ? "一句话概括问题" : "一句话概括建议"}</span>
						<input
							value={title}
							onChange={(e) => setTitle(e.target.value)}
							placeholder={kind === "bug" ? "例如：导出 MP3 时提示找不到 FFmpeg" : "例如：希望发布台支持自定义 16:9 水印"}
						/>
					</label>

					<label className="s-field">
						<span className="s-label">{kind === "bug" ? "复现步骤 / 期望行为" : "使用场景说明"}</span>
						<textarea
							rows={3}
							value={detail}
							onChange={(e) => setDetail(e.target.value)}
							placeholder={kind === "bug" ? "1. 点击了哪里\n2. 实际发生了什么\n3. 如果有报错提示，贴在这里" : "你在做播客的哪一步遇到不便，希望泊声怎么帮你？"}
						/>
					</label>

					{includeDiag && <pre className="feedback-diag mono">{diagnosticText}</pre>}

					<div className="s-actions">
						<button type="button" className="primary small icon-btn" onClick={submitGitHubIssue}>
							提交到 GitHub Issues
							<IconArrowRight size={12} />
						</button>
						<button type="button" className="secondary small icon-btn" onClick={() => void copyFeedback()}>
							{copied ? <IconCheck size={12} /> : <IconCopy size={12} />}
							{copied ? "已复制" : "复制反馈与诊断"}
						</button>
					</div>
				</div>
			</Block>

			{/* 关注公众号与赞赏支持 */}
			<Block title="关注与赞赏" desc="扫码关注获取泊声迭代与 AI 工作流分享；如果泊声帮到了你，欢迎请作者喝杯咖啡。">
				<div className="about-qr-grid">
					<button
						type="button"
						className="about-qr-card"
						onClick={() =>
							setZoomQr({
								src: "/wechat-qr.jpg",
								title: "微信公众号 · 向阳乔木推荐看",
								subtitle: "微信扫码关注，获取泊声更新、播客工作流与 AI 工具实战",
							})
						}
					>
						<img src="/wechat-qr.jpg" alt="微信公众号 向阳乔木推荐看 二维码" className="about-qr-img" />
						<div className="about-qr-copy">
							<strong>关注公众号</strong>
							<span>向阳乔木推荐看</span>
							<span className="about-qr-tip">点击放大二维码</span>
						</div>
					</button>

					<button
						type="button"
						className="about-qr-card"
						onClick={() =>
							setZoomQr({
								src: "/reward-qr.png",
								title: "请作者喝杯咖啡",
								subtitle: "泊声开源免费，你的打赏会直接支持后续功能打磨与维护",
							})
						}
					>
						<img src="/reward-qr.png" alt="向阳乔木赞赏码" className="about-qr-img" />
						<div className="about-qr-copy">
							<strong>打赏支持</strong>
							<span>请向阳乔木喝杯咖啡</span>
							<span className="about-qr-tip">点击放大赞赏码</span>
						</div>
					</button>
				</div>
			</Block>

			<p className="muted small-text about-credits">
				致谢开源项目：Tauri · whisper.cpp · DeepFilterNet3 · RNNoise · FFmpeg · 霞鹜文楷 · 思源宋体 / 黑体 · JetBrains Mono
			</p>

			{zoomQr && (
				<div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={zoomQr.title} onClick={() => setZoomQr(null)}>
					<div className="modal qr-modal" onClick={(e) => e.stopPropagation()}>
						<div className="modal-head">
							<h3 className="grow">{zoomQr.title}</h3>
							<button type="button" className="ghost icon" aria-label="关闭" onClick={() => setZoomQr(null)}>
								<IconX size={15} />
							</button>
						</div>
						<div className="qr-modal-stage">
							<img src={zoomQr.src} alt={zoomQr.title} />
						</div>
						<p className="muted small-text qr-modal-sub">{zoomQr.subtitle}</p>
					</div>
				</div>
			)}
		</div>
	);
}
