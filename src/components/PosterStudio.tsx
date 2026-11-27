/**
 * [INPUT]: 依赖 @tauri-apps/plugin-dialog、@tauri-apps/plugin-opener、lib/{api,format,peaks,voiceprint}（含 Show / CoverStyle）与 Icons
 * [OUTPUT]: 导出 PosterStudio 播客封面与金句宣发海报工坊组件；导出 THEMES 主题表（节目设置页的封面风格复用它）
 * [POS]: 发布台（PublishStage）宽版心封面与金句海报工作区，自动带入当前播客（Show）的栏目名、主播与封面风格，支持声纹画底图与本地字体高清 PNG 导出
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { save } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type CoverStyle, type Project, type Timeline, type VoiceprintFeatures } from "../lib/api";
import { clock } from "../lib/format";
import { peaksFor } from "../lib/peaks";
import { isVoice } from "../lib/timeline";
import { DEFAULT_VOICEPRINT_STYLE, drawOps, paintOps, VOICEPRINT_STYLES, type VoiceprintStyle } from "../lib/voiceprint";
import { IconDownload, IconFolder, IconImage } from "./Icons";

type RatioId = "3:4" | "1:1" | "16:9";
type FontId = "wenkai" | "serif" | "sans";
/** 海报主题即节目的封面风格（CoverStyle），节目设置页复用 THEMES 的名称与色值 */
type ThemeId = CoverStyle;

const RATIOS: Record<RatioId, { label: string; w: number; h: number }> = {
	"3:4": { label: "3:4 小红书", w: 1080, h: 1440 },
	"1:1": { label: "1:1 播客封面", w: 1200, h: 1200 },
	"16:9": { label: "16:9 视频封面", w: 1600, h: 900 },
};

const FONTS: Record<FontId, { label: string; family: string; weight: string }> = {
	wenkai: { label: "霞鹜文楷", family: '"LXGW WenKai"', weight: "400" },
	serif: { label: "思源宋体", family: '"Noto Serif SC"', weight: "600" },
	sans: { label: "思源黑体", family: '"Noto Sans SC"', weight: "600" },
};

export const THEMES: Record<
	ThemeId,
	{ label: string; bg1: string; bg2: string; ink: string; muted: string; accent: string; line: string; card: string }
> = {
	paper: {
		label: "温润宣纸",
		bg1: "#f7f3ea",
		bg2: "#ede5d6",
		ink: "#1c1917",
		muted: "#6b6257",
		accent: "#b8432e",
		line: "rgba(28, 25, 23, 0.14)",
		card: "rgba(255, 255, 255, 0.55)",
	},
	obsidian: {
		label: "暗夜播客",
		bg1: "#0c111d",
		bg2: "#162033",
		ink: "#f8fafc",
		muted: "#94a3b8",
		accent: "#2dd4bf",
		line: "rgba(248, 250, 252, 0.14)",
		card: "rgba(255, 255, 255, 0.04)",
	},
	film: {
		label: "焦糖胶片",
		bg1: "#1f1712",
		bg2: "#2e2017",
		ink: "#f7ede2",
		muted: "#c2ab96",
		accent: "#e6a15c",
		line: "rgba(247, 237, 226, 0.16)",
		card: "rgba(255, 240, 224, 0.05)",
	},
	celadon: {
		label: "青瓷留白",
		bg1: "#eef4f0",
		bg2: "#dce7e0",
		ink: "#162b24",
		muted: "#4f6b61",
		accent: "#147a67",
		line: "rgba(22, 43, 36, 0.14)",
		card: "rgba(255, 255, 255, 0.62)",
	},
};

function extractQuotes(project: Project): string[] {
	const quotes: string[] = [];
	for (const marker of project.markers ?? []) {
		if (marker.kind === "highlight" && marker.label.trim().length >= 4) {
			quotes.push(marker.label.trim());
		}
	}
	if (project.showNotes) {
		const match = project.showNotes.match(/##\s*[^\n]*金句[^\n]*\n([\s\S]*?)(?:\n##\s|$)/);
		if (match) {
			for (const raw of match[1].split("\n")) {
				const clean = raw
					.trim()
					.replace(/^[-*+>\d.]+\s*/, "")
					.replace(/^[“「"']|[”」"']$/g, "")
					.trim();
				if (clean.length >= 6) quotes.push(clean);
			}
		}
	}
	return [...new Set(quotes)].slice(0, 6);
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
	const lines: string[] = [];
	for (const para of text.split("\n")) {
		if (!para.trim()) {
			lines.push("");
			continue;
		}
		let line = "";
		for (const ch of Array.from(para)) {
			const next = line + ch;
			if (line && ctx.measureText(next).width > maxWidth) {
				lines.push(line);
				line = ch;
			} else {
				line = next;
			}
		}
		if (line) lines.push(line);
	}
	return lines;
}

interface Props {
	project: Project;
	timeline: Timeline;
	onInfo: (text: string) => void;
	onError: (err: unknown) => void;
}

export function PosterStudio({ project, timeline, onInfo, onError }: Props) {
	const quotes = useMemo(() => extractQuotes(project), [project]);
	const speakers = useMemo(
		() =>
			project.tracks
				.filter(isVoice)
				.map((t) => t.name.trim())
				.filter(Boolean)
				.join(" × ") || "播客主理人",
		[project.tracks],
	);

	const [ratio, setRatio] = useState<RatioId>("3:4");
	const [themeId, setThemeId] = useState<ThemeId>("paper");
	const [vpStyle, setVpStyle] = useState<"none" | VoiceprintStyle>(DEFAULT_VOICEPRINT_STYLE);
	const [vpFeatures, setVpFeatures] = useState<VoiceprintFeatures | null>(null);
	const [fontId, setFontId] = useState<FontId>("wenkai");
	const [episodeTag, setEpisodeTag] = useState("EP.01");
	const [title, setTitle] = useState(project.name);
	const [quote, setQuote] = useState(
		quotes[0] ?? "把真实的声音留下来，让每一次真诚对谈都值得被反复回听。",
	);
	const [showName, setShowName] = useState("我的播客");
	const [showHosts, setShowHosts] = useState<string>("");
	const editedShowNameRef = useRef(false);
	const editedThemeRef = useRef(false);
	const [exporting, setExporting] = useState(false);
	const [lastPath, setLastPath] = useState<string | null>(null);
	const canvasRef = useRef<HTMLCanvasElement>(null);

	useEffect(() => {
		let cancelled = false;
		api
			.listShows()
			.then((lib) => {
				if (cancelled) return;
				const show = lib.shows.find((s) => s.id === project.showId) ?? lib.shows.find((s) => s.id === lib.currentId) ?? lib.shows[0];
				if (!show) return;
				if (!editedShowNameRef.current && show.name.trim()) setShowName(show.name);
				if (!editedThemeRef.current && show.coverStyle && show.coverStyle in THEMES) setThemeId(show.coverStyle as ThemeId);
				if (show.hosts.length > 0) setShowHosts(show.hosts.join(" × "));
			})
			.catch(() => undefined);
		return () => {
			cancelled = true;
		};
	}, [project.showId]);

	useEffect(() => {
		let cancelled = false;
		api
			.voiceprint(project.id)
			.then((features) => {
				if (!cancelled) setVpFeatures(features);
			})
			.catch(() => {
				if (!cancelled) setVpFeatures(null);
			});
		return () => {
			cancelled = true;
		};
	}, [project.id, project.updatedAt]);

	const resolvedSpeakers = speakers !== "播客主理人" ? speakers : showHosts || "播客主理人";

	const renderPoster = useCallback(async () => {
		const canvas = canvasRef.current;
		if (!canvas) return;
		const { w, h } = RATIOS[ratio];
		const theme = THEMES[themeId];
		const font = FONTS[fontId];
		const metaLine = `${showName} · ${resolvedSpeakers} · ${clock(timeline.outputDuration)}`;
		const fullText = `${episodeTag}${title}${quote}${metaLine}`;

		// Load exact CJK glyph shards for the active WebFont before painting Canvas.
		if (document.fonts?.load) {
			await Promise.all([
				document.fonts.load(`${font.weight} 64px ${font.family}`, fullText).catch(() => undefined),
				document.fonts.load(`400 42px ${font.family}`, fullText).catch(() => undefined),
			]);
		}

		canvas.width = w;
		canvas.height = h;
		const ctx = canvas.getContext("2d");
		if (!ctx) return;

		// Background: deterministic voiceprint artwork when available & selected, else theme gradient
		const useVp = vpStyle !== "none" && vpFeatures !== null;
		if (useVp && vpFeatures) {
			drawOps(ctx, paintOps(vpFeatures, vpStyle, w, h), w, h);
			ctx.fillStyle = themeId === "obsidian" || themeId === "film" ? "rgba(12, 17, 29, 0.56)" : "rgba(247, 243, 234, 0.52)";
			ctx.fillRect(0, 0, w, h);
		} else {
			const bg = ctx.createLinearGradient(0, 0, w * 0.4, h);
			bg.addColorStop(0, theme.bg1);
			bg.addColorStop(1, theme.bg2);
			ctx.fillStyle = bg;
			ctx.fillRect(0, 0, w, h);

			// Subtle editorial radial accent glow
			const glow = ctx.createRadialGradient(w * 0.85, h * 0.12, 10, w * 0.85, h * 0.12, w * 0.55);
			glow.addColorStop(0, `${theme.accent}22`);
			glow.addColorStop(1, "transparent");
			ctx.fillStyle = glow;
			ctx.fillRect(0, 0, w, h);
		}

		// Outer refined editorial frame
		const pad = Math.round(Math.min(w, h) * 0.068);
		ctx.strokeStyle = theme.line;
		ctx.lineWidth = 2;
		ctx.strokeRect(pad, pad, w - pad * 2, h - pad * 2);

		// Inner content box
		const innerX = pad + Math.round(pad * 0.85);
		const innerW = w - innerX * 2;

		// Top header strip: Episode Tag + Brand
		let cursorY = pad + Math.round(pad * 0.95);
		ctx.fillStyle = theme.accent;
		ctx.font = `600 ${Math.round(w * 0.024)}px "JetBrains Mono", monospace`;
		ctx.textBaseline = "top";
		ctx.fillText(episodeTag.toUpperCase(), innerX, cursorY);

		ctx.fillStyle = theme.muted;
		ctx.textAlign = "right";
		ctx.font = `500 ${Math.round(w * 0.022)}px ${font.family}, "Noto Sans SC", sans-serif`;
		ctx.fillText(showName, w - innerX, cursorY);
		ctx.textAlign = "left";

		cursorY += Math.round(w * 0.052);
		ctx.fillStyle = theme.line;
		ctx.fillRect(innerX, cursorY, innerW, 1.5);
		cursorY += Math.round(h * 0.042);

		// Episode Title
		const titleSize = Math.round(ratio === "16:9" ? w * 0.036 : w * 0.048);
		ctx.fillStyle = theme.ink;
		ctx.font = `${font.weight} ${titleSize}px ${font.family}, "Noto Sans SC", sans-serif`;
		const titleLines = wrapText(ctx, title || project.name, innerW).slice(0, 3);
		for (const line of titleLines) {
			ctx.fillText(line, innerX, cursorY);
			cursorY += Math.round(titleSize * 1.38);
		}

		// Decorative quote mark & quote card
		cursorY += Math.round(h * 0.028);
		const quoteSize = Math.round(ratio === "16:9" ? w * 0.025 : w * 0.034);
		ctx.font = `400 ${quoteSize}px ${font.family}, "Noto Sans SC", sans-serif`;
		const quoteLines = wrapText(ctx, quote, innerW - 72).slice(0, ratio === "16:9" ? 4 : 7);
		const quoteBoxH = Math.max(140, quoteLines.length * Math.round(quoteSize * 1.62) + 84);

		ctx.fillStyle = theme.card;
		ctx.fillRect(innerX, cursorY, innerW, quoteBoxH);
		ctx.fillStyle = theme.accent;
		ctx.fillRect(innerX, cursorY, 6, quoteBoxH);

		ctx.fillStyle = theme.accent;
		ctx.font = `700 ${Math.round(quoteSize * 1.6)}px Georgia, serif`;
		ctx.fillText("“", innerX + 28, cursorY + 14);

		ctx.fillStyle = theme.ink;
		ctx.font = `400 ${quoteSize}px ${font.family}, "Noto Sans SC", sans-serif`;
		let qY = cursorY + 46;
		for (const line of quoteLines) {
			ctx.fillText(line, innerX + 42, qY);
			qY += Math.round(quoteSize * 1.62);
		}

		// Acoustic waveform ribbon near footer (real peaks if available, else graceful signature wave)
		const waveY = h - pad - Math.round(h * 0.145);
		const waveH = Math.round(h * 0.068);
		const bars = 68;
		const barGap = innerW / bars;
		const firstVoice = project.tracks.find(isVoice);
		const asset = firstVoice ? (firstVoice.useEnhanced && firstVoice.enhancedAsset ? firstVoice.enhancedAsset : firstVoice.asset) : null;
		const peaks = asset ? peaksFor(project.id, asset) : undefined;

		ctx.fillStyle = theme.accent;
		for (let i = 0; i < bars; i++) {
			let amp = 0.25 + 0.55 * Math.abs(Math.sin(i * 0.27) * Math.cos(i * 0.13 + 0.8));
			if (peaks && peaks.length > 4) {
				const idx = Math.floor((i / bars) * (peaks.length / 2)) * 2;
				const hi = Math.abs(peaks[idx + 1] ?? 0) / 127;
				const lo = Math.abs(peaks[idx] ?? 0) / 127;
				amp = Math.max(0.14, Math.min(1, Math.pow(Math.max(hi, lo), 0.65)));
			}
			const bh = Math.max(6, amp * waveH);
			const bx = innerX + i * barGap;
			ctx.globalAlpha = 0.35 + amp * 0.65;
			ctx.fillRect(bx, waveY + (waveH - bh) / 2, Math.max(3, barGap * 0.52), bh);
		}
		ctx.globalAlpha = 1;

		// Footer metadata
		const footY = h - pad - Math.round(pad * 0.72);
		ctx.fillStyle = theme.muted;
		ctx.font = `500 ${Math.round(w * 0.02)}px ${font.family}, "Noto Sans SC", sans-serif`;
		ctx.fillText(speakers, innerX, footY);

		ctx.textAlign = "right";
		ctx.font = `500 ${Math.round(w * 0.02)}px "JetBrains Mono", monospace`;
		const durText = timeline.outputDuration > 0 ? `DURATION ${clock(timeline.outputDuration)}` : "PODCAST STUDIO";
		ctx.fillText(durText, w - innerX, footY);
		ctx.textAlign = "left";
	}, [episodeTag, fontId, project, quote, ratio, resolvedSpeakers, showName, themeId, timeline.outputDuration, title, vpFeatures, vpStyle]);

	useEffect(() => {
		void renderPoster();
	}, [renderPoster]);

	const exportPng = async () => {
		const canvas = canvasRef.current;
		if (!canvas) return;
		setExporting(true);
		try {
			await renderPoster();
			const safe = (title || project.name || "podcast").replace(/[\\/:*?"<>|]/g, "_");
			const path = await save({
				defaultPath: `${safe}-${ratio.replace(":", "x")}.png`,
				filters: [{ name: "PNG 海报", extensions: ["png"] }],
			});
			if (!path) return;
			const dataUrl = canvas.toDataURL("image/png");
			await api.savePosterPng(path, dataUrl);
			setLastPath(path);
			onInfo(`高清海报已导出到 ${path}`);
		} catch (failure) {
			onError(failure);
		} finally {
			setExporting(false);
		}
	};

	return (
		<div className="panel poster-panel">
			<div className="poster-preview-wrap">
				<canvas ref={canvasRef} className="poster-canvas" />
			</div>

			<div className="preset-row">
				{(Object.keys(RATIOS) as RatioId[]).map((id) => (
					<button key={id} type="button" className={`chip ${ratio === id ? "active" : ""}`} onClick={() => setRatio(id)}>
						{RATIOS[id].label}
					</button>
				))}
			</div>

			<div className="preset-row">
				{(Object.keys(THEMES) as ThemeId[]).map((id) => (
					<button
						key={id}
						type="button"
						className={`chip ${themeId === id ? "active" : ""}`}
						onClick={() => {
							editedThemeRef.current = true;
							setThemeId(id);
						}}
					>
						{THEMES[id].label}
					</button>
				))}
			</div>

			{vpFeatures && (
				<div className="preset-row">
					<button type="button" className={`chip ${vpStyle === "none" ? "active" : ""}`} onClick={() => setVpStyle("none")}>
						纯色底图
					</button>
					{VOICEPRINT_STYLES.map((item) => (
						<button key={item.id} type="button" className={`chip ${vpStyle === item.id ? "active" : ""}`} onClick={() => setVpStyle(item.id)}>
							声纹 · {item.label}
						</button>
					))}
				</div>
			)}

			<div className="preset-row">
				{(Object.keys(FONTS) as FontId[]).map((id) => (
					<button key={id} type="button" className={`chip ${fontId === id ? "active" : ""}`} onClick={() => setFontId(id)}>
						{FONTS[id].label}
					</button>
				))}
			</div>

			<div className="row">
				<label className="field" style={{ width: 88 }}>
					<span>期号</span>
					<input value={episodeTag} onChange={(e) => setEpisodeTag(e.target.value)} />
				</label>
				<label className="field grow">
					<span>播客栏目名</span>
					<input
						value={showName}
						onChange={(e) => {
							editedShowNameRef.current = true;
							setShowName(e.target.value);
						}}
					/>
				</label>
			</div>

			<label className="field">
				<span>单集标题</span>
				<input value={title} onChange={(e) => setTitle(e.target.value)} />
			</label>

			<label className="field">
				<span>海报金句 / 导语</span>
				<textarea rows={3} value={quote} onChange={(e) => setQuote(e.target.value)} />
			</label>

			{quotes.length > 0 && (
				<div className="field">
					<span>一键选用本集金句 / 高光标记</span>
					<div className="preset-row">
						{quotes.map((q, idx) => (
							<button key={idx} type="button" className="chip" onClick={() => setQuote(q)}>
								{q.length > 16 ? `${q.slice(0, 16)}…` : q}
							</button>
						))}
					</div>
				</div>
			)}

			<button type="button" className="primary icon-btn" disabled={exporting} onClick={() => void exportPng()}>
				{exporting ? <IconImage size={14} /> : <IconDownload size={14} />}
				{exporting ? "渲染导出中…" : `导出高清 PNG（${RATIOS[ratio].w}×${RATIOS[ratio].h}）`}
			</button>

			{lastPath && (
				<button type="button" className="link icon-btn" onClick={() => void revealItemInDir(lastPath)}>
					<IconFolder size={13} /> 在访达中显示海报
				</button>
			)}
		</div>
	);
}
