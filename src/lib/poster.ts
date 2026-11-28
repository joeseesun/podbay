/**
 * [INPUT]: 依赖 lib/api 的 CoverStyle、CoverLayout、VoiceprintFeatures 类型；依赖 lib/voiceprint 的 drawOps、paintOps、VoiceprintStyle；依赖 lib/format 的 clock
 * [OUTPUT]: 导出 THEMES、COVER_LAYOUTS、POSTER_RATIOS、POSTER_FONTS、PosterSpec、BgMode、isDarkColor、resolveTheme、wrapCjkText、chooseTitleSize、drawCoverPoster、renderPosterDataUrl
 * [POS]: 播客封面与宣发海报的纯渲染引擎（发布台 PosterStudio 与设置页 SettingsShow 共用色板与版式定义）。
 *        内置 12 套主流头部播客风格（报刊网格、留白中轴、现代色块、瑞士网格、包豪斯、杂志特刊、复古黑胶、撞色分割、拍立得、大字海报、柔和光晕、艺术底图），
 *        支持 8 套预设色板 + 自定义背景/强调/文字色 + 任意版式叠加声纹画或用户上传图片（含护字遮罩调节）；绘制中文前按实字精确加载本地开源字体分片
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { CoverLayout, CoverStyle, VoiceprintFeatures } from "./api";
import { clock } from "./format";
import { drawOps, paintOps, type VoiceprintStyle } from "./voiceprint";

export type RatioId = "1:1" | "3:4" | "16:9";
export type FontId = "sans" | "serif" | "wenkai";
export type BgMode = "solid" | "voiceprint" | "photo";

export interface RatioSpec {
	id: RatioId;
	label: string;
	hint: string;
	w: number;
	h: number;
}

export const POSTER_RATIOS: Record<RatioId, RatioSpec> = {
	"1:1": { id: "1:1", label: "1:1 播客封面", hint: "小宇宙 / Apple Podcasts", w: 1600, h: 1600 },
	"3:4": { id: "3:4", label: "3:4 社媒海报", hint: "小红书 / 朋友圈", w: 1200, h: 1600 },
	"16:9": { id: "16:9", label: "16:9 视频封面", hint: "B站 / YouTube", w: 1920, h: 1080 },
};

export interface FontSpec {
	id: FontId;
	label: string;
	family: string;
	titleWeight: string;
	bodyWeight: string;
}

export const POSTER_FONTS: Record<FontId, FontSpec> = {
	sans: { id: "sans", label: "思源黑体", family: '"Noto Sans SC"', titleWeight: "700", bodyWeight: "400" },
	serif: { id: "serif", label: "思源宋体", family: '"Noto Serif SC"', titleWeight: "700", bodyWeight: "400" },
	wenkai: { id: "wenkai", label: "霞鹜文楷", family: '"LXGW WenKai"', titleWeight: "400", bodyWeight: "400" },
};

export interface CoverTheme {
	label: string;
	dark: boolean;
	bg: string;
	bg2: string;
	ink: string;
	muted: string;
	accent: string;
	accentInk: string;
	line: string;
}

/** 八套克制高对比色板：每套严格控制在 2–3 色内，兼顾 55px 手机小图辨识度 */
export const THEMES: Record<CoverStyle, CoverTheme> = {
	paper: {
		label: "温润宣纸",
		dark: false,
		bg: "#F6F2E9",
		bg2: "#ECE5D7",
		ink: "#181613",
		muted: "#6B645A",
		accent: "#B8432E",
		accentInk: "#FAF7F2",
		line: "rgba(24, 22, 19, 0.13)",
	},
	slate: {
		label: "极简纯白",
		dark: false,
		bg: "#FAFAFA",
		bg2: "#F0F1F3",
		ink: "#111214",
		muted: "#646872",
		accent: "#111214",
		accentInk: "#FFFFFF",
		line: "rgba(17, 18, 20, 0.12)",
	},
	obsidian: {
		label: "深空黑曜",
		dark: true,
		bg: "#0F1115",
		bg2: "#171B22",
		ink: "#F7F7F5",
		muted: "#959BA6",
		accent: "#38BDF8",
		accentInk: "#07131D",
		line: "rgba(247, 247, 245, 0.14)",
	},
	celadon: {
		label: "青瓷留白",
		dark: false,
		bg: "#ECF2EE",
		bg2: "#DCE7E0",
		ink: "#142721",
		muted: "#4F6A60",
		accent: "#147A67",
		accentInk: "#F3FAF7",
		line: "rgba(20, 39, 33, 0.13)",
	},
	film: {
		label: "焦糖暗房",
		dark: true,
		bg: "#1C1613",
		bg2: "#291F19",
		ink: "#F6EDE2",
		muted: "#B8A28E",
		accent: "#E39B53",
		accentInk: "#1B130D",
		line: "rgba(246, 237, 226, 0.15)",
	},
	vermilion: {
		label: "杂志丹红",
		dark: true,
		bg: "#9B2922",
		bg2: "#7E1F1A",
		ink: "#FAF5EE",
		muted: "rgba(250, 245, 238, 0.74)",
		accent: "#F3CA7A",
		accentInk: "#2B140C",
		line: "rgba(250, 245, 238, 0.2)",
	},
	cobalt: {
		label: "克莱因蓝",
		dark: true,
		bg: "#153268",
		bg2: "#0E234B",
		ink: "#F5F8FC",
		muted: "rgba(245, 248, 252, 0.72)",
		accent: "#93C5FD",
		accentInk: "#0B1B3B",
		line: "rgba(245, 248, 252, 0.2)",
	},
	forest: {
		label: "复古墨绿",
		dark: true,
		bg: "#152B24",
		bg2: "#0E1E19",
		ink: "#F3EFE6",
		muted: "rgba(243, 239, 230, 0.72)",
		accent: "#D9A85B",
		accentInk: "#1B160D",
		line: "rgba(243, 239, 230, 0.18)",
	},
};

export interface LayoutMeta {
	id: CoverLayout;
	label: string;
	desc: string;
}

export const COVER_LAYOUTS: LayoutMeta[] = [
	{ id: "editorial", label: "报刊网格", desc: "清晰秩序，小图锐利" },
	{ id: "minimal", label: "留白中轴", desc: "大气居中，杂志质感" },
	{ id: "signal", label: "现代色块", desc: "左侧色带，大号水印" },
	{ id: "swiss", label: "瑞士网格", desc: "坐标标尺，理性分栏" },
	{ id: "bauhaus", label: "包豪斯", desc: "撞色几何，极强辨识" },
	{ id: "magazine", label: "杂志特刊", desc: "书刊眉脚，经典优雅" },
	{ id: "vinyl", label: "复古黑胶", desc: "唱片封套，同心圆标" },
	{ id: "split", label: "撞色分割", desc: "上下二分，视觉冲击" },
	{ id: "polaroid", label: "拍立得", desc: "相纸留白，纪实松弛" },
	{ id: "boldtype", label: "大字海报", desc: "满幅粗字，小图最强" },
	{ id: "aurora", label: "柔和光晕", desc: "弥散柔光，现代精选" },
	{ id: "voiceprint", label: "艺术底图", desc: "全出血声纹或照片" },
];

export interface PosterSpec {
	ratio: RatioId;
	layout: CoverLayout;
	themeId: CoverStyle;
	fontId: FontId;
	episodeTag: string;
	showName: string;
	title: string;
	subtitle: string;
	speakers: string;
	durationSeconds: number;
	bgMode?: BgMode;
	scrimOpacity?: number;
	customBg?: string | null;
	customAccent?: string | null;
	customInk?: string | null;
	vpStyle: VoiceprintStyle;
	vpFeatures: VoiceprintFeatures | null;
	customImage: HTMLImageElement | null;
}

/* ============================== 色彩与对比度工具 ============================== */

function parseHex(hex: string): [number, number, number] | null {
	const clean = hex.trim().replace(/^#/, "");
	if (clean.length === 3) {
		const r = Number.parseInt(clean[0] + clean[0], 16);
		const g = Number.parseInt(clean[1] + clean[1], 16);
		const b = Number.parseInt(clean[2] + clean[2], 16);
		return Number.isNaN(r + g + b) ? null : [r, g, b];
	}
	if (clean.length === 6) {
		const r = Number.parseInt(clean.slice(0, 2), 16);
		const g = Number.parseInt(clean.slice(2, 4), 16);
		const b = Number.parseInt(clean.slice(4, 6), 16);
		return Number.isNaN(r + g + b) ? null : [r, g, b];
	}
	return null;
}

function toRgba(hex: string, alpha: number): string {
	const rgb = parseHex(hex);
	if (!rgb) return `rgba(24, 22, 19, ${alpha})`;
	return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

function shiftHex(hex: string, delta: number): string {
	const rgb = parseHex(hex);
	if (!rgb) return hex;
	const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
	const [r, g, b] = rgb.map((c) => clamp(c + delta));
	return `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

/** 按相对亮度判断颜色是否偏深，用于自定义背景/强调色时自动保证文字高对比度 */
export function isDarkColor(hex: string): boolean {
	const rgb = parseHex(hex);
	if (!rgb) return false;
	const [r, g, b] = rgb.map((c) => {
		const n = c / 255;
		return n <= 0.03928 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.36;
}

/** 合并预设主题与用户自定义背景/强调/文字色，保持 muted / line / accentInk 视觉和谐 */
export function resolveTheme(
	themeId: CoverStyle,
	customBg?: string | null,
	customAccent?: string | null,
	customInk?: string | null,
): CoverTheme {
	const base = THEMES[themeId] ?? THEMES.paper;
	const bg = customBg && parseHex(customBg) ? customBg : base.bg;
	const dark = customBg && parseHex(customBg) ? isDarkColor(bg) : base.dark;
	const bg2 = customBg && parseHex(customBg) ? shiftHex(bg, dark ? 14 : -12) : base.bg2;
	const accent = customAccent && parseHex(customAccent) ? customAccent : base.accent;
	const accentInk = customAccent && parseHex(customAccent) ? (isDarkColor(accent) ? "#FAF9F6" : "#141414") : base.accentInk;
	const ink = customInk && parseHex(customInk) ? customInk : customBg && parseHex(customBg) ? (dark ? "#F7F6F2" : "#181613") : base.ink;
	const muted = customInk || customBg ? toRgba(ink, dark ? 0.7 : 0.64) : base.muted;
	const line = customInk || customBg ? toRgba(ink, dark ? 0.16 : 0.13) : base.line;
	return { ...base, dark, bg, bg2, ink, muted, accent, accentInk, line };
}

/* ============================== 排版折行工具 ============================== */

const NO_LINE_START = new Set(["，", "。", "！", "？", "、", "；", "：", "”", "」", "』", "》", "）", ".", ",", "!", "?", ";", ":", ")"]);

/** 按宽度折行，避免标点孤立出现在行首 */
export function wrapCjkText(measure: (text: string) => number, text: string, maxWidth: number): string[] {
	const lines: string[] = [];
	for (const para of text.split("\n")) {
		const trimmed = para.trim();
		if (!trimmed) {
			if (lines.length > 0 && lines[lines.length - 1] !== "") lines.push("");
			continue;
		}
		let line = "";
		for (const ch of Array.from(trimmed)) {
			const next = line + ch;
			if (line && measure(next) > maxWidth) {
				if (NO_LINE_START.has(ch) && line.length > 1) {
					lines.push(next);
					line = "";
				} else {
					lines.push(line);
					line = ch;
				}
			} else {
				line = next;
			}
		}
		if (line) lines.push(line);
	}
	return lines;
}

/** 按标题长度自动匹配主标题字号：短标题大而锐利，长标题克制不溢出 */
export function chooseTitleSize(title: string, baseWidth: number, ratio: RatioId, hasSubtitle: boolean): number {
	const len = Array.from(title.trim()).length;
	const scale = ratio === "16:9" ? 0.72 : ratio === "3:4" ? 0.94 : 1.0;
	let factor = 0.072;
	if (len <= 8) factor = 0.098;
	else if (len <= 14) factor = 0.084;
	else if (len <= 22) factor = 0.072;
	else factor = 0.062;
	if (hasSubtitle) factor *= 0.88;
	return Math.round(baseWidth * factor * scale);
}

/* ============================== Canvas 绘制原语 ============================== */

function drawRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
	const radius = Math.min(r, w / 2, h / 2);
	ctx.beginPath();
	ctx.moveTo(x + radius, y);
	ctx.arcTo(x + w, y, x + w, y + h, radius);
	ctx.arcTo(x + w, y + h, x, y + h, radius);
	ctx.arcTo(x, y + h, x, y, radius);
	ctx.arcTo(x, y, x + w, y, radius);
	ctx.closePath();
}

function drawImageCoverRect(ctx: CanvasRenderingContext2D, img: HTMLImageElement, x: number, y: number, w: number, h: number) {
	const iw = img.naturalWidth || img.width;
	const ih = img.naturalHeight || img.height;
	if (!iw || !ih) return;
	const scale = Math.max(w / iw, h / ih);
	const sw = w / scale;
	const sh = h / scale;
	const sx = (iw - sw) / 2;
	const sy = (ih - sh) / 2;
	ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

function paintMatte(ctx: CanvasRenderingContext2D, theme: CoverTheme, w: number, h: number) {
	const grad = ctx.createLinearGradient(0, 0, 0, h);
	grad.addColorStop(0, theme.bg);
	grad.addColorStop(1, theme.bg2);
	ctx.fillStyle = grad;
	ctx.fillRect(0, 0, w, h);
}

/** 绘制全出血背景：支持纯色、声纹画或用户上传图片 + 护字遮罩 */
function paintBackdrop(ctx: CanvasRenderingContext2D, spec: PosterSpec, theme: CoverTheme, w: number, h: number, defaultScrim = 0.48) {
	const mode: BgMode = spec.bgMode ?? (spec.customImage ? "photo" : spec.layout === "voiceprint" ? "voiceprint" : "solid");
	const scrim = spec.scrimOpacity ?? defaultScrim;
	if (mode === "photo" && spec.customImage) {
		drawImageCoverRect(ctx, spec.customImage, 0, 0, w, h);
		if (scrim > 0) {
			ctx.fillStyle = toRgba(theme.bg, scrim);
			ctx.fillRect(0, 0, w, h);
		}
		return;
	}
	if (mode === "voiceprint" && spec.vpFeatures) {
		drawOps(ctx, paintOps(spec.vpFeatures, spec.vpStyle, w, h), w, h);
		if (scrim > 0) {
			ctx.fillStyle = toRgba(theme.bg, scrim);
			ctx.fillRect(0, 0, w, h);
		}
		return;
	}
	paintMatte(ctx, theme, w, h);
}

function paintEpisodePill(
	ctx: CanvasRenderingContext2D,
	text: string,
	x: number,
	y: number,
	size: number,
	bg: string,
	fg: string,
	alignRight = false,
): number {
	const clean = text.trim().toUpperCase();
	if (!clean) return 0;
	ctx.font = `600 ${size}px "JetBrains Mono", monospace`;
	const tw = ctx.measureText(clean).width;
	const padX = Math.round(size * 0.65);
	const boxW = Math.round(tw + padX * 2);
	const boxH = Math.round(size * 1.72);
	const bx = alignRight ? x - boxW : x;
	ctx.fillStyle = bg;
	drawRoundedRect(ctx, bx, y, boxW, boxH, Math.round(boxH * 0.28));
	ctx.fill();
	ctx.fillStyle = fg;
	ctx.textAlign = "left";
	ctx.textBaseline = "middle";
	ctx.fillText(clean, bx + padX, y + boxH / 2 + 1);
	return boxW;
}

function drawFooter(
	ctx: CanvasRenderingContext2D,
	leftX: number,
	rightX: number,
	footY: number,
	speakerText: string,
	durText: string,
	color: string,
	bodyFont: (size: number, weight?: string) => string,
	monoFont: (size: number, weight?: string) => string,
	metaSize: number,
) {
	ctx.fillStyle = color;
	ctx.font = bodyFont(metaSize, "500");
	ctx.textAlign = "left";
	ctx.textBaseline = "bottom";
	const maxW = (rightX - leftX) * 0.72;
	if (speakerText) ctx.fillText(speakerText, leftX, footY, maxW);
	if (durText) {
		ctx.textAlign = "right";
		ctx.font = monoFont(metaSize, "500");
		ctx.fillText(durText, rightX, footY);
	}
	ctx.textAlign = "left";
}

/* ============================== 主渲染入口（12 套风格） ============================== */

export async function drawCoverPoster(canvas: HTMLCanvasElement, spec: PosterSpec): Promise<void> {
	const { w, h } = POSTER_RATIOS[spec.ratio];
	const theme = resolveTheme(spec.themeId, spec.customBg, spec.customAccent, spec.customInk);
	const font = POSTER_FONTS[spec.fontId] ?? POSTER_FONTS.sans;
	const unit = Math.min(w, h);
	const titleText = spec.title.trim() || "未命名节目";
	const subtitleText = spec.subtitle.trim();
	const showText = spec.showName.trim() || "我的播客";
	const tagText = spec.episodeTag.trim();
	const speakerText = spec.speakers.trim();
	const durText = spec.durationSeconds > 0 ? clock(spec.durationSeconds) : "";
	const actualText = `${tagText}${showText}${titleText}${subtitleText}${speakerText}${durText}`;

	if (typeof document !== "undefined" && document.fonts?.load) {
		await Promise.all([
			document.fonts.load(`${font.titleWeight} 96px ${font.family}`, actualText).catch(() => undefined),
			document.fonts.load(`${font.bodyWeight} 44px ${font.family}`, actualText).catch(() => undefined),
			document.fonts.load(`700 40px "JetBrains Mono"`, actualText).catch(() => undefined),
		]);
	}

	canvas.width = w;
	canvas.height = h;
	const ctx = canvas.getContext("2d");
	if (!ctx) return;

	const titleFont = (size: number) => `${font.titleWeight} ${size}px ${font.family}, "Noto Sans SC", sans-serif`;
	const bodyFont = (size: number, weight = font.bodyWeight) => `${weight} ${size}px ${font.family}, "Noto Sans SC", sans-serif`;
	const monoFont = (size: number, weight = "500") => `${weight} ${size}px "JetBrains Mono", monospace`;

	const pad = Math.round(unit * 0.095);
	const contentW = w - pad * 2;
	const hasSub = subtitleText.length > 0;
	const titleSize = chooseTitleSize(titleText, unit, spec.ratio, hasSub);
	const subSize = Math.round(unit * (spec.ratio === "3:4" ? 0.036 : 0.03));
	const metaSize = Math.round(unit * 0.025);
	const maxTitleLines = spec.ratio === "16:9" ? 2 : 3;
	const maxSubLines = spec.ratio === "3:4" ? 5 : spec.ratio === "16:9" ? 2 : 3;
	const numOnly = tagText.match(/\d+/)?.[0] ?? "";

	/* ---------- 1. 报刊网格（Editorial） ---------- */
	if (spec.layout === "editorial") {
		paintBackdrop(ctx, spec, theme, w, h);
		const topY = pad;
		const pillH = Math.round(metaSize * 1.72);
		ctx.fillStyle = theme.muted;
		ctx.font = bodyFont(Math.round(unit * 0.027), "500");
		ctx.textBaseline = "middle";
		ctx.fillText(showText, pad, topY + pillH / 2, contentW * 0.7);
		paintEpisodePill(ctx, tagText, w - pad, topY, Math.round(unit * 0.022), theme.accent, theme.accentInk, true);

		const ruleY = topY + pillH + Math.round(unit * 0.032);
		ctx.fillStyle = theme.line;
		ctx.fillRect(pad, ruleY, contentW, Math.max(2, Math.round(unit * 0.0016)));

		const footY = h - pad;
		const footLineY = footY - Math.round(metaSize * 1.9);
		ctx.fillRect(pad, footLineY, contentW, Math.max(2, Math.round(unit * 0.0014)));
		drawFooter(ctx, pad, w - pad, footY, speakerText, durText, theme.muted, bodyFont, monoFont, metaSize);

		ctx.font = titleFont(titleSize);
		const titleLines = wrapCjkText((t) => ctx.measureText(t).width, titleText, contentW).slice(0, maxTitleLines);
		const titleLead = Math.round(titleSize * 1.28);
		let subLines: string[] = [];
		const subLead = Math.round(subSize * 1.62);
		if (hasSub) {
			ctx.font = bodyFont(subSize);
			subLines = wrapCjkText((t) => ctx.measureText(t).width, subtitleText, contentW * 0.94).slice(0, maxSubLines);
		}
		const subGap = hasSub ? Math.round(unit * 0.045) : 0;
		const totalH = titleLines.length * titleLead + subGap + subLines.length * subLead;
		let y = Math.round(ruleY + Math.round(unit * 0.04) + (footLineY - ruleY - Math.round(unit * 0.09) - totalH) * 0.48);

		ctx.fillStyle = theme.ink;
		ctx.font = titleFont(titleSize);
		ctx.textBaseline = "top";
		for (const line of titleLines) {
			ctx.fillText(line, pad, y);
			y += titleLead;
		}
		if (subLines.length > 0) {
			y += subGap;
			ctx.fillStyle = theme.muted;
			ctx.font = bodyFont(subSize);
			for (const line of subLines) {
				ctx.fillText(line, pad, y);
				y += subLead;
			}
		}
		return;
	}

	/* ---------- 2. 留白中轴（Minimal） ---------- */
	if (spec.layout === "minimal") {
		paintBackdrop(ctx, spec, theme, w, h);
		const cx = w / 2;
		const topLabel = [showText, tagText.toUpperCase()].filter(Boolean).join("  ·  ");
		ctx.fillStyle = theme.muted;
		ctx.font = bodyFont(Math.round(unit * 0.025), "500");
		ctx.textAlign = "center";
		ctx.textBaseline = "top";
		ctx.fillText(topLabel, cx, pad, contentW);

		ctx.font = titleFont(titleSize);
		const titleLines = wrapCjkText((t) => ctx.measureText(t).width, titleText, contentW * 0.9).slice(0, maxTitleLines);
		const titleLead = Math.round(titleSize * 1.3);
		let subLines: string[] = [];
		const subLead = Math.round(subSize * 1.65);
		if (hasSub) {
			ctx.font = bodyFont(subSize);
			subLines = wrapCjkText((t) => ctx.measureText(t).width, subtitleText, contentW * 0.84).slice(0, maxSubLines);
		}
		const barGap = Math.round(unit * 0.048);
		const blockH = titleLines.length * titleLead + Math.round(unit * 0.036) + (subLines.length > 0 ? barGap + subLines.length * subLead : 0);
		let y = Math.round((h - blockH) * 0.47);

		ctx.fillStyle = theme.ink;
		ctx.font = titleFont(titleSize);
		for (const line of titleLines) {
			ctx.fillText(line, cx, y);
			y += titleLead;
		}
		const ruleW = Math.round(unit * 0.075);
		y += Math.round(unit * 0.022);
		ctx.fillStyle = theme.accent;
		ctx.fillRect(Math.round(cx - ruleW / 2), y, ruleW, Math.max(4, Math.round(unit * 0.004)));
		if (subLines.length > 0) {
			y += barGap;
			ctx.fillStyle = theme.muted;
			ctx.font = bodyFont(subSize);
			for (const line of subLines) {
				ctx.fillText(line, cx, y);
				y += subLead;
			}
		}
		const footLabel = [speakerText, durText].filter(Boolean).join("  ·  ");
		if (footLabel) {
			ctx.fillStyle = theme.muted;
			ctx.font = bodyFont(Math.round(unit * 0.023), "400");
			ctx.textBaseline = "bottom";
			ctx.fillText(footLabel, cx, h - pad, contentW);
		}
		ctx.textAlign = "left";
		return;
	}

	/* ---------- 3. 现代色块（Signal） ---------- */
	if (spec.layout === "signal") {
		paintBackdrop(ctx, spec, theme, w, h);
		const spineW = Math.round(w * 0.042);
		ctx.fillStyle = theme.accent;
		ctx.fillRect(0, 0, spineW, h);
		const leftX = spineW + Math.round(unit * 0.08);
		const usableW = w - leftX - pad;

		if (numOnly) {
			ctx.save();
			ctx.fillStyle = theme.ink;
			ctx.globalAlpha = theme.dark ? 0.06 : 0.055;
			ctx.font = `700 ${Math.round(unit * 0.36)}px "JetBrains Mono", monospace`;
			ctx.textAlign = "right";
			ctx.textBaseline = "top";
			ctx.fillText(numOnly, w - Math.round(pad * 0.55), Math.round(pad * 0.35));
			ctx.restore();
		}

		let topY = pad;
		ctx.textAlign = "left";
		ctx.textBaseline = "top";
		if (tagText) {
			ctx.fillStyle = theme.accent;
			ctx.font = monoFont(Math.round(unit * 0.028), "700");
			ctx.fillText(tagText.toUpperCase(), leftX, topY);
			topY += Math.round(unit * 0.042);
		}
		ctx.fillStyle = theme.muted;
		ctx.font = bodyFont(Math.round(unit * 0.028), "500");
		ctx.fillText(showText, leftX, topY, usableW);

		ctx.font = titleFont(titleSize);
		const titleLines = wrapCjkText((t) => ctx.measureText(t).width, titleText, usableW).slice(0, maxTitleLines);
		const titleLead = Math.round(titleSize * 1.24);
		let subLines: string[] = [];
		const subLead = Math.round(subSize * 1.58);
		if (hasSub) {
			ctx.font = bodyFont(subSize);
			subLines = wrapCjkText((t) => ctx.measureText(t).width, subtitleText, usableW * 0.92).slice(0, maxSubLines);
		}
		const footY = h - pad;
		let y = footY - Math.round(unit * 0.065) - (subLines.length > 0 ? Math.round(unit * 0.032) + subLines.length * subLead : 0) - titleLines.length * titleLead;
		ctx.fillStyle = theme.ink;
		ctx.font = titleFont(titleSize);
		for (const line of titleLines) {
			ctx.fillText(line, leftX, y);
			y += titleLead;
		}
		if (subLines.length > 0) {
			y += Math.round(unit * 0.032);
			ctx.fillStyle = theme.muted;
			ctx.font = bodyFont(subSize);
			for (const line of subLines) {
				ctx.fillText(line, leftX, y);
				y += subLead;
			}
		}
		drawFooter(ctx, leftX, w - pad, footY, speakerText, durText, theme.muted, bodyFont, monoFont, metaSize);
		return;
	}

	/* ---------- 4. 瑞士网格（Swiss Grid · 国际主义坐标秩序） ---------- */
	if (spec.layout === "swiss") {
		paintBackdrop(ctx, spec, theme, w, h);
		const m = Math.round(unit * 0.075);
		const gridW = w - m * 2;
		const splitY = Math.round(h * 0.34);
		const splitX = Math.round(m + gridW * 0.42);
		const footLineY = h - m - Math.round(metaSize * 2.1);

		// 细网格线
		ctx.fillStyle = theme.line;
		ctx.fillRect(m, m, gridW, 2);
		ctx.fillRect(m, splitY, gridW, 2);
		ctx.fillRect(splitX, m, 2, splitY - m);
		ctx.fillRect(m, footLineY, gridW, 2);

		// 四角精密十字刻度
		const tick = Math.round(unit * 0.018);
		ctx.strokeStyle = theme.accent;
		ctx.lineWidth = 2.5;
		for (const [cx, cy] of [
			[m, m],
			[w - m, m],
			[m, h - m],
			[w - m, h - m],
		]) {
			ctx.beginPath();
			ctx.moveTo(cx - tick, cy);
			ctx.lineTo(cx + tick, cy);
			ctx.moveTo(cx, cy - tick);
			ctx.lineTo(cx, cy + tick);
			ctx.stroke();
		}

		// 左上格：超大瑞士等宽数字期号
		ctx.fillStyle = theme.accent;
		ctx.font = monoFont(Math.round(unit * 0.13), "700");
		ctx.textBaseline = "top";
		ctx.fillText((numOnly || tagText || "01").toUpperCase(), m + Math.round(unit * 0.02), m + Math.round(unit * 0.03), splitX - m - 24);

		// 右上格：播客名 + 强调小色块
		const rx = splitX + Math.round(unit * 0.035);
		ctx.fillStyle = theme.ink;
		ctx.font = bodyFont(Math.round(unit * 0.032), "600");
		ctx.fillText(showText, rx, m + Math.round(unit * 0.038), w - m - rx);
		if (tagText) {
			ctx.fillStyle = theme.muted;
			ctx.font = monoFont(Math.round(unit * 0.022), "500");
			ctx.fillText(tagText.toUpperCase(), rx, m + Math.round(unit * 0.088));
		}

		// 主区域：强对齐粗体大标题
		const swissTitleSize = Math.round(titleSize * 1.04);
		ctx.font = titleFont(swissTitleSize);
		const titleLines = wrapCjkText((t) => ctx.measureText(t).width, titleText, gridW - 16).slice(0, maxTitleLines);
		const titleLead = Math.round(swissTitleSize * 1.24);
		let y = splitY + Math.round(unit * 0.048);
		ctx.fillStyle = theme.ink;
		for (const line of titleLines) {
			ctx.fillText(line, m + 4, y);
			y += titleLead;
		}
		if (hasSub) {
			y += Math.round(unit * 0.028);
			ctx.fillStyle = theme.muted;
			ctx.font = bodyFont(subSize);
			const subLines = wrapCjkText((t) => ctx.measureText(t).width, subtitleText, gridW * 0.9).slice(0, maxSubLines);
			for (const line of subLines) {
				ctx.fillText(line, m + 4, y);
				y += Math.round(subSize * 1.56);
			}
		}
		drawFooter(ctx, m + 4, w - m - 4, h - m - Math.round(unit * 0.01), speakerText, durText, theme.muted, bodyFont, monoFont, metaSize);
		return;
	}

	/* ---------- 5. 包豪斯几何（Bauhaus · 3 个干净几何图形锚点） ---------- */
	if (spec.layout === "bauhaus") {
		paintBackdrop(ctx, spec, theme, w, h);
		// 右上几何构成：半圆 + 实心圆 + 细色条（55px 剪影极强）
		const gx = w - pad;
		const gy = pad;
		const r1 = Math.round(unit * 0.16);
		ctx.save();
		ctx.fillStyle = theme.accent;
		ctx.beginPath();
		ctx.arc(gx - r1, gy + r1, r1, Math.PI, Math.PI * 2);
		ctx.closePath();
		ctx.fill();

		ctx.fillStyle = theme.ink;
		ctx.globalAlpha = 0.88;
		ctx.beginPath();
		ctx.arc(gx - r1 * 0.55, gy + r1 * 1.48, r1 * 0.42, 0, Math.PI * 2);
		ctx.fill();

		ctx.fillStyle = theme.accent;
		ctx.globalAlpha = 0.22;
		ctx.fillRect(gx - r1 * 2.15, gy + r1 * 1.06, r1 * 1.15, r1 * 0.84);
		ctx.restore();

		// 左上：播客名 + 期号胶囊
		ctx.fillStyle = theme.muted;
		ctx.font = bodyFont(Math.round(unit * 0.028), "600");
		ctx.textBaseline = "top";
		ctx.fillText(showText, pad, pad, contentW * 0.52);
		paintEpisodePill(ctx, tagText, pad, pad + Math.round(unit * 0.048), Math.round(unit * 0.022), theme.accent, theme.accentInk, false);

		// 左下：锐利大标题
		ctx.font = titleFont(titleSize);
		const titleLines = wrapCjkText((t) => ctx.measureText(t).width, titleText, contentW).slice(0, maxTitleLines);
		const titleLead = Math.round(titleSize * 1.25);
		let subLines: string[] = [];
		const subLead = Math.round(subSize * 1.56);
		if (hasSub) {
			ctx.font = bodyFont(subSize);
			subLines = wrapCjkText((t) => ctx.measureText(t).width, subtitleText, contentW * 0.9).slice(0, maxSubLines);
		}
		const footY = h - pad;
		let y = footY - Math.round(unit * 0.075) - (subLines.length > 0 ? Math.round(unit * 0.026) + subLines.length * subLead : 0) - titleLines.length * titleLead;
		ctx.fillStyle = theme.ink;
		ctx.font = titleFont(titleSize);
		for (const line of titleLines) {
			ctx.fillText(line, pad, y);
			y += titleLead;
		}
		if (subLines.length > 0) {
			y += Math.round(unit * 0.026);
			ctx.fillStyle = theme.muted;
			ctx.font = bodyFont(subSize);
			for (const line of subLines) {
				ctx.fillText(line, pad, y);
				y += subLead;
			}
		}
		drawFooter(ctx, pad, w - pad, footY, speakerText, durText, theme.muted, bodyFont, monoFont, metaSize);
		return;
	}

	/* ---------- 6. 杂志特刊（Magazine · 书刊眉脚 + 经典居中） ---------- */
	if (spec.layout === "magazine") {
		paintBackdrop(ctx, spec, theme, w, h);
		const frame = Math.round(unit * 0.065);
		const innerW = w - frame * 2;
		const cx = w / 2;

		// 经典杂志上下双发丝线
		ctx.fillStyle = theme.ink;
		ctx.globalAlpha = 0.25;
		ctx.fillRect(frame, frame, innerW, 2);
		ctx.fillRect(frame, frame + 7, innerW, 1);
		ctx.fillRect(frame, h - frame - 7, innerW, 1);
		ctx.fillRect(frame, h - frame, innerW, 2);
		ctx.globalAlpha = 1;

		// 顶部大间距刊头
		const mastY = frame + Math.round(unit * 0.032);
		ctx.fillStyle = theme.ink;
		ctx.font = bodyFont(Math.round(unit * 0.036), "600");
		ctx.textAlign = "center";
		ctx.textBaseline = "top";
		ctx.fillText(Array.from(showText).join(" "), cx, mastY, innerW * 0.9);

		const issueLine = [tagText ? `ISSUE ${tagText.toUpperCase()}` : "SPECIAL ISSUE", durText].filter(Boolean).join("  ·  ");
		ctx.fillStyle = theme.accent;
		ctx.font = monoFont(Math.round(unit * 0.021), "600");
		ctx.fillText(issueLine, cx, mastY + Math.round(unit * 0.056));

		// 中央主标题
		ctx.font = titleFont(titleSize);
		const titleLines = wrapCjkText((t) => ctx.measureText(t).width, titleText, innerW * 0.86).slice(0, maxTitleLines);
		const titleLead = Math.round(titleSize * 1.32);
		let subLines: string[] = [];
		const subLead = Math.round(subSize * 1.65);
		if (hasSub) {
			ctx.font = bodyFont(subSize);
			subLines = wrapCjkText((t) => ctx.measureText(t).width, subtitleText, innerW * 0.8).slice(0, maxSubLines);
		}
		const blockH = titleLines.length * titleLead + (subLines.length > 0 ? Math.round(unit * 0.04) + subLines.length * subLead : 0);
		let y = Math.round((h - blockH) * 0.52);

		ctx.fillStyle = theme.ink;
		ctx.font = titleFont(titleSize);
		for (const line of titleLines) {
			ctx.fillText(line, cx, y);
			y += titleLead;
		}
		if (subLines.length > 0) {
			y += Math.round(unit * 0.04);
			ctx.fillStyle = theme.muted;
			ctx.font = bodyFont(subSize);
			for (const line of subLines) {
				ctx.fillText(line, cx, y);
				y += subLead;
			}
		}

		if (speakerText) {
			ctx.fillStyle = theme.muted;
			ctx.font = bodyFont(Math.round(unit * 0.024), "500");
			ctx.textBaseline = "bottom";
			ctx.fillText(speakerText, cx, h - frame - Math.round(unit * 0.028), innerW);
		}
		ctx.textAlign = "left";
		return;
	}

	/* ---------- 7. 复古黑胶（Vinyl Sleeve · 唱片同心圆封套） ---------- */
	if (spec.layout === "vinyl") {
		paintBackdrop(ctx, spec, theme, w, h);
		const cx = w / 2;
		const discR = Math.round(unit * (spec.ratio === "16:9" ? 0.25 : 0.24));
		const discY = Math.round(h * (spec.ratio === "3:4" ? 0.34 : 0.36));

		// 黑胶唱片主体与细腻同心音轨
		ctx.save();
		ctx.fillStyle = theme.dark ? "#070709" : "#181716";
		ctx.beginPath();
		ctx.arc(cx, discY, discR, 0, Math.PI * 2);
		ctx.fill();

		ctx.strokeStyle = "rgba(255, 255, 255, 0.09)";
		ctx.lineWidth = Math.max(1.5, unit * 0.0014);
		for (let f = 0.44; f <= 0.92; f += 0.08) {
			ctx.beginPath();
			ctx.arc(cx, discY, discR * f, 0, Math.PI * 2);
			ctx.stroke();
		}

		// 唱片中心强调色圆标 + 期号
		const labelR = Math.round(discR * 0.36);
		ctx.fillStyle = theme.accent;
		ctx.beginPath();
		ctx.arc(cx, discY, labelR, 0, Math.PI * 2);
		ctx.fill();

		ctx.fillStyle = theme.bg;
		ctx.beginPath();
		ctx.arc(cx, discY, Math.round(discR * 0.05), 0, Math.PI * 2);
		ctx.fill();

		if (tagText) {
			ctx.fillStyle = theme.accentInk;
			ctx.font = monoFont(Math.round(discR * 0.085), "700");
			ctx.textAlign = "center";
			ctx.textBaseline = "bottom";
			ctx.fillText(tagText.toUpperCase(), cx, discY - Math.round(discR * 0.09), labelR * 1.6);
		}
		ctx.restore();

		// 顶部小栏目标
		ctx.fillStyle = theme.muted;
		ctx.font = bodyFont(Math.round(unit * 0.025), "500");
		ctx.textAlign = "center";
		ctx.textBaseline = "top";
		ctx.fillText(showText, cx, Math.round(pad * 0.72), contentW);

		// 下半部分标题与副标
		const vinylTitle = Math.round(titleSize * 0.88);
		ctx.font = titleFont(vinylTitle);
		const titleLines = wrapCjkText((t) => ctx.measureText(t).width, titleText, contentW * 0.9).slice(0, 2);
		const titleLead = Math.round(vinylTitle * 1.28);
		let y = discY + discR + Math.round(unit * 0.055);
		ctx.fillStyle = theme.ink;
		for (const line of titleLines) {
			ctx.fillText(line, cx, y);
			y += titleLead;
		}
		if (hasSub) {
			y += Math.round(unit * 0.018);
			ctx.fillStyle = theme.muted;
			ctx.font = bodyFont(Math.round(subSize * 0.92));
			const subLines = wrapCjkText((t) => ctx.measureText(t).width, subtitleText, contentW * 0.84).slice(0, 2);
			for (const line of subLines) {
				ctx.fillText(line, cx, y);
				y += Math.round(subSize * 1.5);
			}
		}
		const foot = [speakerText, durText].filter(Boolean).join("  ·  ");
		if (foot) {
			ctx.fillStyle = theme.muted;
			ctx.font = bodyFont(Math.round(unit * 0.023));
			ctx.textBaseline = "bottom";
			ctx.fillText(foot, cx, h - Math.round(pad * 0.78), contentW);
		}
		ctx.textAlign = "left";
		return;
	}

	/* ---------- 8. 撞色分割（Split Duotone · 上半强调色或照片 + 下半净底大字） ---------- */
	if (spec.layout === "split") {
		const topH = Math.round(h * (spec.ratio === "16:9" ? 0.36 : 0.38));
		paintMatte(ctx, theme, w, h);

		// 上半区：若用户传了照片或选了声纹画则嵌入上半区，否则为纯强调色块
		const mode: BgMode = spec.bgMode ?? (spec.customImage ? "photo" : "solid");
		ctx.save();
		ctx.beginPath();
		ctx.rect(0, 0, w, topH);
		ctx.clip();
		if (mode === "photo" && spec.customImage) {
			drawImageCoverRect(ctx, spec.customImage, 0, 0, w, topH);
			ctx.fillStyle = toRgba(theme.accent, spec.scrimOpacity ?? 0.45);
			ctx.fillRect(0, 0, w, topH);
		} else if (mode === "voiceprint" && spec.vpFeatures) {
			drawOps(ctx, paintOps(spec.vpFeatures, spec.vpStyle, w, topH), w, topH);
			ctx.fillStyle = toRgba(theme.accent, spec.scrimOpacity ?? 0.55);
			ctx.fillRect(0, 0, w, topH);
		} else {
			ctx.fillStyle = theme.accent;
			ctx.fillRect(0, 0, w, topH);
		}
		ctx.restore();

		// 上半区文字（高对比 accentInk）
		ctx.fillStyle = theme.accentInk;
		ctx.font = bodyFont(Math.round(unit * 0.032), "600");
		ctx.textAlign = "left";
		ctx.textBaseline = "top";
		ctx.fillText(showText, pad, pad, contentW * 0.7);
		if (tagText) {
			ctx.font = monoFont(Math.round(unit * 0.088), "700");
			ctx.textBaseline = "bottom";
			ctx.fillText(tagText.toUpperCase(), pad, topH - Math.round(unit * 0.042));
		}

		// 下半区：超大锐利标题 + 副标 + 页脚
		const splitTitle = Math.round(titleSize * 0.98);
		ctx.font = titleFont(splitTitle);
		const titleLines = wrapCjkText((t) => ctx.measureText(t).width, titleText, contentW).slice(0, maxTitleLines);
		const titleLead = Math.round(splitTitle * 1.26);
		let y = topH + Math.round(unit * 0.068);
		ctx.fillStyle = theme.ink;
		ctx.textBaseline = "top";
		for (const line of titleLines) {
			ctx.fillText(line, pad, y);
			y += titleLead;
		}
		if (hasSub) {
			y += Math.round(unit * 0.028);
			ctx.fillStyle = theme.muted;
			ctx.font = bodyFont(subSize);
			const subLines = wrapCjkText((t) => ctx.measureText(t).width, subtitleText, contentW * 0.94).slice(0, maxSubLines);
			for (const line of subLines) {
				ctx.fillText(line, pad, y);
				y += Math.round(subSize * 1.56);
			}
		}
		drawFooter(ctx, pad, w - pad, h - pad, speakerText, durText, theme.muted, bodyFont, monoFont, metaSize);
		return;
	}

	/* ---------- 9. 拍立得相纸（Polaroid · 照片/声纹嵌进相纸窗，白边题字） ---------- */
	if (spec.layout === "polaroid") {
		paintMatte(ctx, theme, w, h);
		const cardW = Math.round(w * (spec.ratio === "16:9" ? 0.56 : 0.78));
		const cardH = Math.round(h * 0.84);
		const cardX = Math.round((w - cardW) / 2);
		const cardY = Math.round((h - cardH) / 2);
		const border = Math.round(Math.min(cardW, cardH) * 0.068);
		const photoH = Math.round(cardH * 0.62);

		// 相纸阴影与纯白相纸卡
		ctx.save();
		ctx.shadowColor = "rgba(0, 0, 0, 0.22)";
		ctx.shadowBlur = Math.round(unit * 0.036);
		ctx.shadowOffsetY = Math.round(unit * 0.015);
		ctx.fillStyle = "#FAF9F6";
		drawRoundedRect(ctx, cardX, cardY, cardW, cardH, Math.round(unit * 0.012));
		ctx.fill();
		ctx.restore();

		// 相纸画窗
		const px = cardX + border;
		const py = cardY + border;
		const pw = cardW - border * 2;
		const ph = photoH;
		ctx.save();
		ctx.beginPath();
		ctx.rect(px, py, pw, ph);
		ctx.clip();
		if (spec.customImage) {
			drawImageCoverRect(ctx, spec.customImage, px, py, pw, ph);
		} else if (spec.vpFeatures) {
			ctx.translate(px, py);
			drawOps(ctx, paintOps(spec.vpFeatures, spec.vpStyle, pw, ph), pw, ph);
		} else {
			const g = ctx.createLinearGradient(px, py, px + pw, py + ph);
			g.addColorStop(0, theme.accent);
			g.addColorStop(1, shiftHex(theme.accent, -46));
			ctx.fillStyle = g;
			ctx.fillRect(px, py, pw, ph);
			// 无照片时在相纸窗内放干净期号徽标
			ctx.fillStyle = theme.accentInk;
			ctx.globalAlpha = 0.9;
			ctx.font = monoFont(Math.round(pw * 0.14), "700");
			ctx.textAlign = "center";
			ctx.textBaseline = "middle";
			ctx.fillText((tagText || showText.slice(0, 4)).toUpperCase(), px + pw / 2, py + ph / 2);
		}
		ctx.restore();

		// 相纸下方白边区：黑色墨字写标题 + 播客与期号
		const capTop = py + ph + Math.round(border * 0.72);
		const capW = pw;
		const pTitleSize = Math.round(chooseTitleSize(titleText, cardW, "1:1", hasSub) * 0.74);
		ctx.fillStyle = "#1B1917";
		ctx.font = titleFont(pTitleSize);
		ctx.textAlign = "left";
		ctx.textBaseline = "top";
		const pLines = wrapCjkText((t) => ctx.measureText(t).width, titleText, capW).slice(0, 2);
		let cy = capTop;
		for (const line of pLines) {
			ctx.fillText(line, px, cy);
			cy += Math.round(pTitleSize * 1.28);
		}
		if (hasSub) {
			ctx.fillStyle = "#6B655D";
			ctx.font = bodyFont(Math.round(pTitleSize * 0.54));
			const sLine = wrapCjkText((t) => ctx.measureText(t).width, subtitleText, capW)[0];
			if (sLine) ctx.fillText(sLine, px, cy + 6);
		}
		const pMeta = [showText, tagText.toUpperCase(), durText].filter(Boolean).join(" · ");
		ctx.fillStyle = "#7A736A";
		ctx.font = monoFont(Math.round(unit * 0.02), "500");
		ctx.textBaseline = "bottom";
		ctx.fillText(pMeta, px, cardY + cardH - Math.round(border * 0.72), capW);
		return;
	}

	/* ---------- 10. 大字海报（Blackout Type · 巨型满幅字体，55px 最强） ---------- */
	if (spec.layout === "boldtype") {
		paintBackdrop(ctx, spec, theme, w, h);
		const m = Math.round(unit * 0.075);
		const usableW = w - m * 2;

		// 顶部极细强调色条 + 小字栏目名
		ctx.fillStyle = theme.accent;
		ctx.fillRect(m, m, Math.round(unit * 0.14), Math.max(8, Math.round(unit * 0.008)));
		ctx.fillStyle = theme.muted;
		ctx.font = monoFont(Math.round(unit * 0.024), "600");
		ctx.textAlign = "right";
		ctx.textBaseline = "top";
		ctx.fillText([showText, tagText.toUpperCase()].filter(Boolean).join(" / "), w - m, m, usableW * 0.72);
		ctx.textAlign = "left";

		// 超大紧排主标题（首行强调色或纯高对比）
		const huge = Math.round(chooseTitleSize(titleText, unit, spec.ratio, false) * 1.32);
		ctx.font = titleFont(huge);
		const lines = wrapCjkText((t) => ctx.measureText(t).width, titleText, usableW).slice(0, 3);
		const lead = Math.round(huge * 1.15);
		let y = Math.round((h - lines.length * lead) * 0.46);
		ctx.textBaseline = "top";
		lines.forEach((line, idx) => {
			ctx.fillStyle = idx === 0 ? theme.accent : theme.ink;
			ctx.fillText(line, m, y);
			y += lead;
		});
		if (hasSub) {
			ctx.fillStyle = theme.muted;
			ctx.font = bodyFont(subSize);
			const sLines = wrapCjkText((t) => ctx.measureText(t).width, subtitleText, usableW * 0.92).slice(0, 2);
			y += Math.round(unit * 0.025);
			for (const sl of sLines) {
				ctx.fillText(sl, m, y);
				y += Math.round(subSize * 1.5);
			}
		}
		drawFooter(ctx, m, w - m, h - m, speakerText, durText, theme.muted, bodyFont, monoFont, metaSize);
		return;
	}

	/* ---------- 11. 柔和光晕（Soft Aurora · Apple 精选氛围光） ---------- */
	if (spec.layout === "aurora") {
		paintBackdrop(ctx, spec, theme, w, h);
		// 两团克制弥散柔光
		const g1 = ctx.createRadialGradient(w * 0.82, h * 0.18, 0, w * 0.82, h * 0.18, unit * 0.62);
		g1.addColorStop(0, toRgba(theme.accent, theme.dark ? 0.42 : 0.3));
		g1.addColorStop(1, toRgba(theme.accent, 0));
		ctx.fillStyle = g1;
		ctx.fillRect(0, 0, w, h);

		const g2 = ctx.createRadialGradient(w * 0.18, h * 0.86, 0, w * 0.18, h * 0.86, unit * 0.56);
		g2.addColorStop(0, toRgba(theme.accent, theme.dark ? 0.24 : 0.18));
		g2.addColorStop(1, toRgba(theme.accent, 0));
		ctx.fillStyle = g2;
		ctx.fillRect(0, 0, w, h);

		// 顶部半透明胶囊
		const topTag = [tagText.toUpperCase(), showText].filter(Boolean).join(" · ");
		paintEpisodePill(ctx, topTag, pad, pad, Math.round(unit * 0.022), toRgba(theme.ink, theme.dark ? 0.12 : 0.08), theme.ink, false);

		// 主标题自然落于中下
		ctx.font = titleFont(titleSize);
		const titleLines = wrapCjkText((t) => ctx.measureText(t).width, titleText, contentW).slice(0, maxTitleLines);
		const titleLead = Math.round(titleSize * 1.28);
		let subLines: string[] = [];
		const subLead = Math.round(subSize * 1.6);
		if (hasSub) {
			ctx.font = bodyFont(subSize);
			subLines = wrapCjkText((t) => ctx.measureText(t).width, subtitleText, contentW * 0.92).slice(0, maxSubLines);
		}
		const footY = h - pad;
		let y = footY - Math.round(unit * 0.08) - (subLines.length > 0 ? Math.round(unit * 0.032) + subLines.length * subLead : 0) - titleLines.length * titleLead;
		ctx.fillStyle = theme.ink;
		ctx.font = titleFont(titleSize);
		ctx.textBaseline = "top";
		for (const line of titleLines) {
			ctx.fillText(line, pad, y);
			y += titleLead;
		}
		if (subLines.length > 0) {
			y += Math.round(unit * 0.032);
			ctx.fillStyle = theme.muted;
			ctx.font = bodyFont(subSize);
			for (const line of subLines) {
				ctx.fillText(line, pad, y);
				y += subLead;
			}
		}
		drawFooter(ctx, pad, w - pad, footY, speakerText, durText, theme.muted, bodyFont, monoFont, metaSize);
		return;
	}

	/* ---------- 12. 艺术底图（Voiceprint / 自定义摄影底图 · 全出血 + 局部渐变遮罩） ---------- */
	const hasPhoto = Boolean(spec.customImage);
	if (spec.customImage) {
		drawImageCoverRect(ctx, spec.customImage, 0, 0, w, h);
	} else if (spec.vpFeatures) {
		drawOps(ctx, paintOps(spec.vpFeatures, spec.vpStyle, w, h), w, h);
	} else {
		paintMatte(ctx, theme, w, h);
	}

	const darkScrim = hasPhoto || (!spec.vpFeatures && theme.dark);
	const scrimRgb = darkScrim ? "12, 14, 18" : "245, 240, 231";
	const textInk = spec.customInk && parseHex(spec.customInk) ? spec.customInk : darkScrim ? "#FAF9F6" : "#181613";
	const textMuted = toRgba(textInk, darkScrim ? 0.78 : 0.66);
	const veilStrength = Math.max(0.2, Math.min(0.95, (spec.scrimOpacity ?? 0.48) + 0.35));

	const topVeil = ctx.createLinearGradient(0, 0, 0, h * 0.2);
	topVeil.addColorStop(0, `rgba(${scrimRgb}, ${veilStrength * 0.55})`);
	topVeil.addColorStop(1, `rgba(${scrimRgb}, 0)`);
	ctx.fillStyle = topVeil;
	ctx.fillRect(0, 0, w, h * 0.2);

	const botVeil = ctx.createLinearGradient(0, h * 0.42, 0, h);
	botVeil.addColorStop(0, `rgba(${scrimRgb}, 0)`);
	botVeil.addColorStop(0.48, `rgba(${scrimRgb}, ${veilStrength * 0.78})`);
	botVeil.addColorStop(1, `rgba(${scrimRgb}, ${veilStrength})`);
	ctx.fillStyle = botVeil;
	ctx.fillRect(0, h * 0.42, w, h * 0.58);

	ctx.fillStyle = textMuted;
	ctx.font = bodyFont(Math.round(unit * 0.026), "500");
	ctx.textBaseline = "top";
	ctx.fillText(showText, pad, pad, contentW * 0.7);
	if (tagText) {
		ctx.textAlign = "right";
		ctx.font = monoFont(Math.round(unit * 0.025), "600");
		ctx.fillStyle = textInk;
		ctx.fillText(tagText.toUpperCase(), w - pad, pad);
	}
	ctx.textAlign = "left";

	ctx.font = titleFont(titleSize);
	const titleLines = wrapCjkText((t) => ctx.measureText(t).width, titleText, contentW).slice(0, maxTitleLines);
	const titleLead = Math.round(titleSize * 1.26);
	let subLines: string[] = [];
	const subLead = Math.round(subSize * 1.56);
	if (hasSub) {
		ctx.font = bodyFont(subSize);
		subLines = wrapCjkText((t) => ctx.measureText(t).width, subtitleText, contentW * 0.94).slice(0, maxSubLines);
	}

	const footY = h - pad;
	let y = footY - Math.round(unit * 0.062) - (subLines.length > 0 ? Math.round(unit * 0.026) + subLines.length * subLead : 0) - titleLines.length * titleLead;
	ctx.fillStyle = textInk;
	ctx.font = titleFont(titleSize);
	for (const line of titleLines) {
		ctx.fillText(line, pad, y);
		y += titleLead;
	}
	if (subLines.length > 0) {
		y += Math.round(unit * 0.026);
		ctx.fillStyle = textMuted;
		ctx.font = bodyFont(subSize);
		for (const line of subLines) {
			ctx.fillText(line, pad, y);
			y += subLead;
		}
	}
	drawFooter(ctx, pad, w - pad, footY, speakerText, durText, textMuted, bodyFont, monoFont, metaSize);
}

/** 离屏渲染并返回高清 PNG data URL，供音频嵌入 ID3 封面与一键发布包复用 */
export async function renderPosterDataUrl(spec: PosterSpec): Promise<string> {
	const canvas = document.createElement("canvas");
	await drawCoverPoster(canvas, spec);
	return canvas.toDataURL("image/png");
}
