/**
 * [INPUT]: 依赖 lib/api 的 CoverStyle、CoverLayout、VoiceprintFeatures 类型；依赖 lib/voiceprint 的 VoiceprintStyle
 * [OUTPUT]: 导出 RatioId、FontId、BgMode、POSTER_RATIOS、POSTER_FONTS、THEMES、COVER_LAYOUTS、CoverTheme、PosterSpec、parseHex、toRgba、shiftHex、isDarkColor、resolveTheme、wrapCjkText、chooseTitleSize
 * [POS]: 封面与海报的静态配置与纯排版/色彩工具模块，供 lib/poster.ts 与 PosterStudio / SettingsShow 共享，保持单文件结构清晰
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { CoverLayout, CoverStyle, VoiceprintFeatures } from "./api";
import type { TexturePalette, VoiceprintStyle } from "./voiceprint";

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

/** 9 套精选现代播客版式（3×3 整齐陈列，去掉繁杂复古与大字堆砌） */
export const COVER_LAYOUTS: LayoutMeta[] = [
	{ id: "editorial", label: "报刊网格", desc: "清晰秩序，小图锐利" },
	{ id: "minimal", label: "留白中轴", desc: "大气居中，杂志质感" },
	{ id: "signal", label: "现代色带", desc: "左侧色带，大号水印" },
	{ id: "swiss", label: "瑞士网格", desc: "坐标标尺，理性分栏" },
	{ id: "magazine", label: "杂志特刊", desc: "书刊眉脚，经典优雅" },
	{ id: "split", label: "上下分栏", desc: "顶栏视窗，层次分明" },
	{ id: "gallery", label: "画廊画框", desc: "精致画窗，静谧克制" },
	{ id: "aurora", label: "柔和光晕", desc: "弥散柔光，现代精选" },
	{ id: "voiceprint", label: "全幅底图", desc: "全出血纹理或照片" },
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

export function parseHex(hex: string): [number, number, number] | null {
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

export function toRgba(hex: string, alpha: number): string {
	const rgb = parseHex(hex);
	if (!rgb) return `rgba(24, 22, 19, ${alpha})`;
	return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

export function shiftHex(hex: string, delta: number): string {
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

function mixHex(a: string, b: string, ratio: number): string {
	const ra = parseHex(a);
	const rb = parseHex(b);
	if (!ra || !rb) return a;
	const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
	const out = [0, 1, 2].map((i) => clamp(ra[i] * (1 - ratio) + rb[i] * ratio));
	return `#${out.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

function rotateHueRgb(hex: string, deg: number): string {
	const rgb = parseHex(hex);
	if (!rgb) return hex;
	const r = rgb[0] / 255;
	const g = rgb[1] / 255;
	const b = rgb[2] / 255;
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const l = (max + min) / 2;
	let h = 0;
	let s = 0;
	if (max !== min) {
		const d = max - min;
		s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
		if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
		else if (max === g) h = (b - r) / d + 2;
		else h = (r - g) / d + 4;
		h /= 6;
	}
	// 无彩色（如黑白灰）时给一点柔和冷暖偏移，让纹理依然有层次
	const effS = s < 0.08 ? 0.24 : Math.min(0.75, s);
	const effH = (((s < 0.08 ? 0.58 : h) + deg / 360) % 1 + 1) % 1;
	const hue2rgb = (p: number, q: number, t: number) => {
		const tt = ((t % 1) + 1) % 1;
		if (tt < 1 / 6) return p + (q - p) * 6 * tt;
		if (tt < 1 / 2) return q;
		if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
		return p;
	};
	const q = l < 0.5 ? l * (1 + effS) : l + effS - l * effS;
	const p = 2 * l - q;
	const toHex = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, "0");
	return `#${toHex(hue2rgb(p, q, effH + 1 / 3))}${toHex(hue2rgb(p, q, effH))}${toHex(hue2rgb(p, q, effH - 1 / 3))}`;
}

/** 从当前封面主题派生和谐的背景纹理色板，使纹理始终与用户所选色板/自定义色自然融合 */
export function deriveTexturePalette(theme: CoverTheme): TexturePalette {
	const primary = theme.accent;
	const warmBuddy = rotateHueRgb(primary, 36);
	const coolBuddy = rotateHueRgb(primary, -42);
	const softNeutral = mixHex(primary, theme.ink, 0.35);
	return {
		dark: theme.dark,
		bgTop: theme.bg,
		bgBottom: theme.bg2,
		ink: theme.ink,
		accents: [primary, coolBuddy, warmBuddy, softNeutral],
	};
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
