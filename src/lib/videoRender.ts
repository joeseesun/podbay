/**
 * [INPUT]: 依赖 lib/poster（drawCoverPoster、paintBackdrop、drawRoundedRect、paintEpisodePill、POSTER_FONTS、parseHex、resolveTheme、toRgba、wrapCjkText）与 lib/videoCaptions（CaptionPage、findActiveCaption、needsSpaceBefore、OutputWord）；依赖 lib/format 的 clock
 * [OUTPUT]: 导出 VideoRatioId、VideoTemplateId、VIDEO_RATIOS、VIDEO_TEMPLATES、VideoSpec、VideoCompositeLayout、CaptionEvent、PreparedVideoAssets、computeVideoLayout、prepareVideoAssets、drawVideoFrame、renderTurboBaseRgba、buildCaptionEvents、renderCaptionSpriteRgba 与 renderStaticVideoPosterDataUrl
 * [POS]: 分享视频的统一定位与双重渲染引擎：预览 Canvas 与 Rust 极速合成管道（video_turbo.rs）共用 computeVideoLayout 纯几何与色板表，保证零手填样式与逐像素视觉一致
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { CoverLayout, CoverStyle, VoiceprintFeatures } from "./api";
import { clock } from "./format";
import {
	type BgMode,
	drawCoverPoster,
	drawRoundedRect,
	type FontId,
	paintBackdrop,
	paintEpisodePill,
	parseHex,
	POSTER_FONTS,
	type PosterSpec,
	type RatioId,
	resolveTheme,
	toRgba,
	wrapCjkText,
} from "./poster";
import type { VoiceprintStyle } from "./voiceprint";
import { type CaptionPage, findActiveCaption, needsSpaceBefore, type OutputWord } from "./videoCaptions";

export type VideoRatioId = "9:16" | "3:4" | "16:9" | "1:1";
export type VideoTemplateId = "card" | "quote" | "minimal";
export type RgbaTuple = [number, number, number, number];

export interface VideoRatioMeta {
	id: VideoRatioId;
	label: string;
	hint: string;
	w: number;
	h: number;
	maxCaptionChars: number;
	quoteChars: number;
}

export const VIDEO_RATIOS: Record<VideoRatioId, VideoRatioMeta> = {
	"9:16": { id: "9:16", label: "9:16 竖屏", hint: "视频号 / 抖音 / Shorts", w: 1080, h: 1920, maxCaptionChars: 14, quoteChars: 11 },
	"3:4": { id: "3:4", label: "3:4 竖版", hint: "小红书 / 朋友圈", w: 1080, h: 1440, maxCaptionChars: 15, quoteChars: 12 },
	"16:9": { id: "16:9", label: "16:9 横屏", hint: "B站 / YouTube / X", w: 1920, h: 1080, maxCaptionChars: 24, quoteChars: 18 },
	"1:1": { id: "1:1", label: "1:1 方形", hint: "微博 / 微信 / IG", w: 1080, h: 1080, maxCaptionChars: 16, quoteChars: 13 },
};

export interface VideoTemplateMeta {
	id: VideoTemplateId;
	label: string;
	desc: string;
}

export const VIDEO_TEMPLATES: VideoTemplateMeta[] = [
	{ id: "card", label: "杂志封面卡", desc: "1:1 封面 + 声波 + 逐字字幕" },
	{ id: "quote", label: "大字金句卡", desc: "全出血大字逐字高亮，适合切片" },
	{ id: "minimal", label: "极简长视频", desc: "高清静图直出，长节目秒级编码" },
];

export interface VideoSpec {
	ratio: VideoRatioId;
	template: VideoTemplateId;
	layout: CoverLayout;
	themeId: CoverStyle;
	fontId: FontId;
	bgMode: BgMode;
	scrimOpacity: number;
	customBg: string | null;
	customAccent: string | null;
	customInk: string | null;
	vpStyle: VoiceprintStyle;
	vpFeatures: VoiceprintFeatures | null;
	customImage: HTMLImageElement | null;
	episodeTag: string;
	showName: string;
	title: string;
	subtitle: string;
	speakers: string;
	totalDuration: number;
	showCaptions: boolean;
	showWaveform: boolean;
}

export interface VideoFrameState {
	timeSec: number;
	relTimeSec: number;
	clipDuration: number;
	envelope: number[];
	fps: number;
	pages: CaptionPage[];
	showSafeZone: boolean;
}

export interface WaveformLayout {
	x: number;
	centerY: number;
	width: number;
	maxBarHeight: number;
	barCount: number;
	accent: RgbaTuple;
	muted: RgbaTuple;
}

export interface ProgressLayout {
	x: number;
	y: number;
	width: number;
	accent: RgbaTuple;
	track: RgbaTuple;
	text: RgbaTuple;
}

export interface CaptionBoxLayout {
	x: number;
	y: number;
	width: number;
	height: number;
	align: "center" | "left";
	fontSize: number;
	lineHeight: number;
	speakerFontSize: number;
	speakerOffsetY: number;
	maxLines: number;
	pillBg: RgbaTuple | null;
	pillBorder: RgbaTuple | null;
	pillRadius: number;
	paddingY: number;
}

export interface VideoCompositeLayout {
	width: number;
	height: number;
	waveform: WaveformLayout | null;
	progress: ProgressLayout | null;
	caption: CaptionBoxLayout | null;
}

export interface CaptionEvent {
	startFrame: number;
	endFrame: number;
	page: CaptionPage;
	activeWordIndex: number;
}

export interface PreparedVideoAssets {
	ratio: VideoRatioId;
	template: VideoTemplateId;
	width: number;
	height: number;
	backdropCanvas: HTMLCanvasElement;
	coverCanvas: HTMLCanvasElement | null;
}

export function colorToRgbaBytes(color: string, alphaOverride?: number): RgbaTuple {
	const hex = parseHex(color);
	if (hex) {
		const a = alphaOverride !== undefined ? Math.round(Math.max(0, Math.min(1, alphaOverride)) * 255) : 255;
		return [hex[0], hex[1], hex[2], a];
	}
	const m = color.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
	if (m) {
		const r = Math.max(0, Math.min(255, Math.round(Number(m[1]))));
		const g = Math.max(0, Math.min(255, Math.round(Number(m[2]))));
		const b = Math.max(0, Math.min(255, Math.round(Number(m[3]))));
		const rawA = m[4] !== undefined ? Number(m[4]) : 1;
		const a = Math.round(Math.max(0, Math.min(1, alphaOverride ?? rawA)) * 255);
		return [r, g, b, a];
	}
	return [24, 22, 19, 255];
}

/** 根据画幅与版式计算所有动态层几何与色值（预览与 Rust 极速渲染共用） */
export function computeVideoLayout(spec: VideoSpec): VideoCompositeLayout {
	const meta = VIDEO_RATIOS[spec.ratio];
	const w = meta.w;
	const h = meta.h;
	const unit = Math.min(w, h);
	const theme = resolveTheme(spec.themeId, spec.customBg, spec.customAccent, spec.customInk);

	const accentRgba = colorToRgbaBytes(theme.accent);
	const mutedBarRgba = colorToRgbaBytes(theme.ink, 0.26);
	const trackRgba = colorToRgbaBytes(theme.ink, 0.16);
	const textMutedRgba = colorToRgbaBytes(theme.muted);

	if (spec.template === "minimal") {
		const barW = Math.round(w * 0.84);
		const barX = Math.round((w - barW) / 2);
		const padY = Math.round(unit * 0.024);
		const capSize = Math.round(unit * (spec.ratio === "16:9" ? 0.036 : 0.04));
		const lineH = Math.round(capSize * 1.42);
		const spkSize = Math.round(capSize * 0.56);
		const spkOffset = Math.round(capSize * 0.85);
		const maxLines = 2;
		const boxH = maxLines * lineH + padY * 2 + spkOffset + 8;
		const boxY = h - Math.round(h * (spec.ratio === "9:16" ? 0.19 : 0.1)) - boxH;
		return {
			width: w,
			height: h,
			waveform: null,
			progress: null,
			caption: spec.showCaptions
				? {
						x: barX,
						y: boxY,
						width: barW,
						height: boxH,
						align: "center",
						fontSize: capSize,
						lineHeight: lineH,
						speakerFontSize: spkSize,
						speakerOffsetY: spkOffset,
						maxLines,
						pillBg: theme.dark ? [10, 12, 16, 210] : [250, 248, 244, 230],
						pillBorder: colorToRgbaBytes(theme.line),
						pillRadius: Math.round(unit * 0.02),
						paddingY: Math.round(padY * 0.75),
					}
				: null,
		};
	}

	if (spec.template === "card") {
		if (spec.ratio === "16:9") {
			const cardSize = Math.round(h * 0.74);
			const padX = Math.round(w * 0.065);
			const cardY = Math.round((h - cardSize) / 2);
			const rightX = padX + cardSize + Math.round(w * 0.048);
			const rightW = w - rightX - padX;
			const capSize = 38;
			const lineH = Math.round(capSize * 1.44);
			const capY = cardY + cardSize - 196;
			return {
				width: w,
				height: h,
				waveform: spec.showWaveform
					? {
							x: rightX,
							centerY: cardY + Math.round(cardSize * 0.48),
							width: rightW,
							maxBarHeight: 108,
							barCount: 40,
							accent: accentRgba,
							muted: mutedBarRgba,
						}
					: null,
				progress: {
					x: rightX,
					y: cardY + cardSize - 42,
					width: rightW,
					accent: accentRgba,
					track: trackRgba,
					text: textMutedRgba,
				},
				caption: spec.showCaptions
					? {
							x: rightX,
							y: capY,
							width: rightW,
							height: 36 + lineH * 2 + 12,
							align: "left",
							fontSize: capSize,
							lineHeight: lineH,
							speakerFontSize: 22,
							speakerOffsetY: 34,
							maxLines: 2,
							pillBg: null,
							pillBorder: null,
							pillRadius: 0,
							paddingY: 2,
						}
					: null,
			};
		}

		const isSquare = spec.ratio === "1:1";
		const safeTop = Math.round(h * (spec.ratio === "9:16" ? 0.13 : 0.08));
		const safeBot = Math.round(h * (spec.ratio === "9:16" ? 0.18 : spec.ratio === "3:4" ? 0.13 : 0.08));
		const usableH = h - safeTop - safeBot;
		const marginX = Math.round(w * 0.09);
		const contentW = w - marginX * 2;
		const cardSize = Math.round(isSquare ? unit * 0.44 : Math.min(w * 0.64, usableH * 0.46));
		const cardY = Math.round(safeTop + usableH * (isSquare ? 0.02 : 0.04));

		let cursorY = cardY + cardSize + Math.round(usableH * 0.045);
		const waveH = isSquare ? 72 : 96;
		const waveform: WaveformLayout | null = spec.showWaveform
			? {
					x: marginX,
					centerY: Math.round(cursorY + waveH / 2),
					width: contentW,
					maxBarHeight: waveH,
					barCount: 36,
					accent: accentRgba,
					muted: mutedBarRgba,
				}
			: null;
		if (spec.showWaveform) {
			cursorY += waveH + Math.round(usableH * 0.045);
		}
		const capSize = isSquare ? 36 : 44;
		const lineH = Math.round(capSize * 1.44);
		return {
			width: w,
			height: h,
			waveform,
			progress: {
				x: marginX,
				y: h - safeBot - 44,
				width: contentW,
				accent: accentRgba,
				track: trackRgba,
				text: textMutedRgba,
			},
			caption: spec.showCaptions
				? {
						x: marginX,
						y: cursorY,
						width: contentW,
						height: 36 + lineH * 2 + 12,
						align: "center",
						fontSize: capSize,
						lineHeight: lineH,
						speakerFontSize: 22,
						speakerOffsetY: 34,
						maxLines: 2,
						pillBg: null,
						pillBorder: null,
						pillRadius: 0,
						paddingY: 2,
					}
				: null,
		};
	}

	// 大字金句卡 (quote)
	const safeTop = Math.round(h * (spec.ratio === "9:16" ? 0.13 : spec.ratio === "3:4" ? 0.1 : 0.08));
	const safeBot = Math.round(h * (spec.ratio === "9:16" ? 0.19 : spec.ratio === "3:4" ? 0.14 : 0.11));
	const marginX = Math.round(w * (spec.ratio === "16:9" ? 0.08 : 0.095));
	const contentW = w - marginX * 2;
	const pillSize = Math.round(unit * 0.022);
	const pillH = Math.round(pillSize * 1.72);
	const topRuleY = safeTop + pillH + Math.round(unit * 0.028);
	const footerY = h - safeBot - 42;
	const quoteTop = topRuleY + Math.round(unit * 0.04);
	const quoteBot = footerY - (spec.showWaveform ? 120 : 36);
	const qSize = Math.round(unit * (spec.ratio === "16:9" ? 0.058 : spec.ratio === "9:16" ? 0.064 : 0.06));
	const lineH = Math.round(qSize * 1.42);
	const maxLines = 3;
	const capBoxH = 54 + maxLines * lineH + 16;
	const capY = Math.round((quoteTop + quoteBot - capBoxH) / 2);

	return {
		width: w,
		height: h,
		waveform: spec.showWaveform
			? {
					x: marginX,
					centerY: footerY - 62,
					width: contentW,
					maxBarHeight: 64,
					barCount: spec.ratio === "16:9" ? 56 : 36,
					accent: accentRgba,
					muted: mutedBarRgba,
				}
			: null,
		progress: {
			x: marginX,
			y: footerY,
			width: contentW,
			accent: accentRgba,
			track: trackRgba,
			text: textMutedRgba,
		},
		caption: spec.showCaptions
			? {
					x: marginX,
					y: capY,
					width: contentW,
					height: capBoxH,
					align: "left",
					fontSize: qSize,
					lineHeight: lineH,
					speakerFontSize: 26,
					speakerOffsetY: 54,
					maxLines,
					pillBg: null,
					pillBorder: null,
					pillRadius: 0,
					paddingY: 4,
				}
			: null,
	};
}

function toPosterSpec(spec: VideoSpec, ratio: RatioId): PosterSpec {
	return {
		ratio,
		layout: spec.layout,
		themeId: spec.themeId,
		fontId: spec.fontId,
		episodeTag: spec.episodeTag,
		showName: spec.showName,
		title: spec.title,
		subtitle: spec.subtitle,
		speakers: spec.speakers,
		durationSeconds: spec.totalDuration,
		bgMode: spec.bgMode,
		scrimOpacity: spec.scrimOpacity,
		customBg: spec.customBg,
		customAccent: spec.customAccent,
		customInk: spec.customInk,
		vpStyle: spec.vpStyle,
		vpFeatures: spec.vpFeatures,
		customImage: spec.customImage,
	};
}

export async function ensureVideoFontsLoaded(spec: VideoSpec, extraText = ""): Promise<void> {
	if (typeof document === "undefined" || !document.fonts?.load) return;
	const font = POSTER_FONTS[spec.fontId] ?? POSTER_FONTS.sans;
	const actualText = `${spec.episodeTag}${spec.showName}${spec.title}${spec.subtitle}${spec.speakers}${extraText}0123456789:/·`;
	await Promise.all([
		document.fonts.load(`${font.titleWeight} 88px ${font.family}`, actualText).catch(() => undefined),
		document.fonts.load(`${font.bodyWeight} 44px ${font.family}`, actualText).catch(() => undefined),
		document.fonts.load(`600 32px "JetBrains Mono"`, actualText).catch(() => undefined),
	]);
}

/** 预渲染静态底图与 1:1 封面卡至离屏画布，导出与实时预览时每帧零重复开销 */
export async function prepareVideoAssets(spec: VideoSpec, extraText = ""): Promise<PreparedVideoAssets> {
	await ensureVideoFontsLoaded(spec, extraText);
	const { w, h } = VIDEO_RATIOS[spec.ratio];
	const theme = resolveTheme(spec.themeId, spec.customBg, spec.customAccent, spec.customInk);

	const backdropCanvas = document.createElement("canvas");
	backdropCanvas.width = w;
	backdropCanvas.height = h;
	const bctx = backdropCanvas.getContext("2d");

	if (bctx) {
		if (spec.template === "minimal") {
			if (spec.ratio === "9:16") {
				paintBackdrop(bctx, toPosterSpec(spec, "1:1"), theme, w, h);
				bctx.fillStyle = toRgba(theme.bg, theme.dark ? 0.25 : 0.18);
				bctx.fillRect(0, 0, w, h);
				const cardCanvas = document.createElement("canvas");
				await drawCoverPoster(cardCanvas, toPosterSpec(spec, "1:1"));
				const cardSize = Math.round(w * 0.8);
				const cx = Math.round((w - cardSize) / 2);
				const cy = Math.round((h - cardSize) * 0.44);
				bctx.save();
				bctx.shadowColor = "rgba(0, 0, 0, 0.22)";
				bctx.shadowBlur = 44;
				bctx.shadowOffsetY = 18;
				drawRoundedRect(bctx, cx, cy, cardSize, cardSize, 28);
				bctx.fillStyle = theme.bg;
				bctx.fill();
				bctx.restore();
				bctx.save();
				drawRoundedRect(bctx, cx, cy, cardSize, cardSize, 28);
				bctx.clip();
				bctx.drawImage(cardCanvas, cx, cy, cardSize, cardSize);
				bctx.restore();
			} else {
				await drawCoverPoster(backdropCanvas, toPosterSpec(spec, spec.ratio));
			}
		} else if (spec.template === "card") {
			paintBackdrop(bctx, toPosterSpec(spec, "1:1"), theme, w, h, 0.55);
			bctx.fillStyle = theme.dark ? "rgba(8, 10, 14, 0.34)" : "rgba(255, 255, 255, 0.24)";
			bctx.fillRect(0, 0, w, h);
		} else {
			paintBackdrop(bctx, toPosterSpec(spec, "1:1"), theme, w, h, 0.5);
			const veil = bctx.createLinearGradient(0, 0, 0, h);
			veil.addColorStop(0, toRgba(theme.bg, 0.35));
			veil.addColorStop(0.3, toRgba(theme.bg, 0.1));
			veil.addColorStop(0.75, toRgba(theme.bg, 0.16));
			veil.addColorStop(1, toRgba(theme.bg, 0.48));
			bctx.fillStyle = veil;
			bctx.fillRect(0, 0, w, h);
		}
	}

	let coverCanvas: HTMLCanvasElement | null = null;
	if (spec.template === "card") {
		coverCanvas = document.createElement("canvas");
		await drawCoverPoster(coverCanvas, toPosterSpec(spec, "1:1"));
	}

	return { ratio: spec.ratio, template: spec.template, width: w, height: h, backdropCanvas, coverCanvas };
}

function drawWaveformBars(
	ctx: CanvasRenderingContext2D,
	wf: WaveformLayout,
	envelope: number[],
	fps: number,
	relTimeSec: number,
	accentColor: string,
	mutedColor: string,
) {
	const count = Math.max(12, wf.barCount);
	const slotW = wf.width / count;
	const barW = Math.max(4, Math.floor(slotW * 0.56));
	const radius = barW / 2;
	const curIdx = Math.max(0, Math.round(relTimeSec * fps));
	const half = Math.floor(count / 2);

	for (let i = 0; i < count; i++) {
		const offset = i - half;
		const sampleIdx = Math.max(0, Math.min(envelope.length - 1, curIdx + Math.round(offset * 0.7)));
		const raw = envelope.length > 0 ? envelope[sampleIdx] : 0.16 + 0.25 * Math.abs(Math.sin(i * 0.45));
		const edgeWeight = 1 - Math.pow(Math.abs(offset) / Math.max(1, half + 1), 1.8) * 0.48;
		const h = Math.max(6, Math.round(wf.maxBarHeight * raw * edgeWeight));
		const bx = Math.round(wf.x + i * slotW + (slotW - barW) / 2);
		const by = Math.round(wf.centerY - h / 2);
		const dist = Math.abs(offset) / Math.max(1, half);
		ctx.fillStyle = dist < 0.35 ? accentColor : mutedColor;
		drawRoundedRect(ctx, bx, by, barW, h, radius);
		ctx.fill();
	}
}

function drawInkCaptionLines(
	ctx: CanvasRenderingContext2D,
	lines: OutputWord[][],
	allPageWords: OutputWord[],
	activeWordIndex: number,
	centerX: number,
	startY: number,
	fontSize: number,
	lineHeight: number,
	fontFamily: string,
	weight: string,
	inkColor: string,
	mutedColor: string,
	accentColor: string,
	align: CanvasTextAlign = "center",
	leftX = centerX,
) {
	ctx.font = `${weight} ${fontSize}px ${fontFamily}, "Noto Sans SC", sans-serif`;
	ctx.textBaseline = "middle";
	ctx.textAlign = "left";

	const wordGlobalIndex = new Map<OutputWord, number>();
	allPageWords.forEach((w, idx) => wordGlobalIndex.set(w, idx));

	lines.forEach((line, lineIdx) => {
		const y = Math.round(startY + lineIdx * lineHeight + lineHeight / 2);
		const tokens = line.map((word, idx) => ({
			word,
			text: `${needsSpaceBefore(line[idx - 1], word) ? " " : ""}${word.text}`,
			width: 0,
		}));
		let totalW = 0;
		for (const tk of tokens) {
			tk.width = ctx.measureText(tk.text).width;
			totalW += tk.width;
		}
		let cursorX = align === "center" ? Math.round(centerX - totalW / 2) : leftX;
		for (const tk of tokens) {
			const globalIdx = wordGlobalIndex.get(tk.word) ?? 0;
			const isActive = globalIdx === activeWordIndex;
			const isSpoken = globalIdx < activeWordIndex;
			if (isActive) {
				const padX = Math.max(4, Math.round(fontSize * 0.14));
				const padY = Math.round(fontSize * 0.2);
				ctx.fillStyle = toRgba(accentColor, 0.22);
				drawRoundedRect(
					ctx,
					Math.round(cursorX - padX * 0.35),
					Math.round(y - fontSize / 2 - padY * 0.5),
					Math.round(tk.width + padX * 0.7),
					Math.round(fontSize + padY),
					Math.round(fontSize * 0.22),
				);
				ctx.fill();
				ctx.fillStyle = inkColor;
			} else if (isSpoken) {
				ctx.fillStyle = inkColor;
			} else {
				ctx.fillStyle = mutedColor;
			}
			ctx.fillText(tk.text, cursorX, y);
			cursorX += tk.width;
		}
	});
}

function paintCaptionBoxContents(
	ctx: CanvasRenderingContext2D,
	box: CaptionBoxLayout,
	originX: number,
	originY: number,
	page: CaptionPage,
	activeWordIndex: number,
	spec: VideoSpec,
) {
	const theme = resolveTheme(spec.themeId, spec.customBg, spec.customAccent, spec.customInk);
	const font = POSTER_FONTS[spec.fontId] ?? POSTER_FONTS.sans;
	const lines = page.lines.slice(0, box.maxLines);

	if (box.pillBg) {
		const [r, g, b, a] = box.pillBg;
		ctx.save();
		ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${a / 255})`;
		drawRoundedRect(ctx, originX, originY, box.width, box.height, box.pillRadius);
		ctx.fill();
		if (box.pillBorder) {
			const [br, bg, bb, ba] = box.pillBorder;
			ctx.strokeStyle = `rgba(${br}, ${bg}, ${bb}, ${ba / 255})`;
			ctx.lineWidth = 2;
			ctx.stroke();
		}
		ctx.restore();
	}

	const speakerY = originY + box.paddingY;
	if (spec.template === "quote") {
		ctx.fillStyle = theme.accent;
		ctx.beginPath();
		ctx.arc(originX + 6, speakerY + 12, 6, 0, Math.PI * 2);
		ctx.fill();
		ctx.fillStyle = theme.muted;
		ctx.font = `600 ${box.speakerFontSize}px ${font.family}, "Noto Sans SC", sans-serif`;
		ctx.textAlign = "left";
		ctx.textBaseline = "top";
		ctx.fillText(page.speaker, originX + 24, speakerY);
	} else {
		ctx.fillStyle = theme.accent;
		ctx.font = `600 ${box.speakerFontSize}px ${font.family}, "Noto Sans SC", sans-serif`;
		ctx.textAlign = box.align;
		ctx.textBaseline = "top";
		ctx.fillText(page.speaker, box.align === "center" ? originX + box.width / 2 : originX, speakerY);
	}

	drawInkCaptionLines(
		ctx,
		lines,
		page.words,
		activeWordIndex,
		originX + box.width / 2,
		speakerY + box.speakerOffsetY,
		box.fontSize,
		box.lineHeight,
		font.family,
		font.titleWeight,
		theme.ink,
		toRgba(theme.ink, spec.template === "quote" ? 0.36 : 0.4),
		theme.accent,
		box.align,
		originX,
	);
}

function drawSafeZoneOverlay(ctx: CanvasRenderingContext2D, w: number, h: number, ratio: VideoRatioId) {
	ctx.save();
	ctx.fillStyle = "rgba(220, 38, 38, 0.12)";
	ctx.strokeStyle = "rgba(220, 38, 38, 0.45)";
	ctx.setLineDash([8, 6]);
	ctx.lineWidth = 2;
	if (ratio === "9:16") {
		const topH = Math.round(h * 0.12);
		const botH = Math.round(h * 0.18);
		const rightW = Math.round(w * 0.14);
		ctx.fillRect(0, 0, w, topH);
		ctx.fillRect(0, h - botH, w, botH);
		ctx.fillRect(w - rightW, Math.round(h * 0.42), rightW, Math.round(h * 0.4));
		ctx.strokeRect(Math.round(w * 0.05), topH, Math.round(w * 0.8), h - topH - botH);
	} else if (ratio === "3:4") {
		const topH = Math.round(h * 0.09);
		const botH = Math.round(h * 0.14);
		ctx.fillRect(0, 0, w, topH);
		ctx.fillRect(0, h - botH, w, botH);
		ctx.strokeRect(Math.round(w * 0.06), topH, Math.round(w * 0.88), h - topH - botH);
	} else if (ratio === "16:9") {
		const botH = Math.round(h * 0.11);
		ctx.fillRect(0, h - botH, w, botH);
		ctx.strokeRect(Math.round(w * 0.05), Math.round(h * 0.06), Math.round(w * 0.9), h - Math.round(h * 0.06) - botH);
	} else {
		const pad = Math.round(w * 0.055);
		ctx.strokeRect(pad, pad, w - pad * 2, h - pad * 2);
	}
	ctx.restore();
}

function drawStaticDecor(ctx: CanvasRenderingContext2D, assets: PreparedVideoAssets, spec: VideoSpec, hasActiveOrPages: boolean) {
	const { width: w, height: h } = assets;
	const unit = Math.min(w, h);
	const theme = resolveTheme(spec.themeId, spec.customBg, spec.customAccent, spec.customInk);
	const font = POSTER_FONTS[spec.fontId] ?? POSTER_FONTS.sans;
	const titleText = spec.title.trim() || "未命名节目";
	const showText = spec.showName.trim() || "我的播客";
	const tagText = spec.episodeTag.trim();

	if (spec.template === "card") {
		if (spec.ratio === "16:9") {
			const cardSize = Math.round(h * 0.74);
			const padX = Math.round(w * 0.065);
			const cardY = Math.round((h - cardSize) / 2);
			if (assets.coverCanvas) {
				ctx.save();
				ctx.shadowColor = "rgba(0, 0, 0, 0.24)";
				ctx.shadowBlur = 40;
				ctx.shadowOffsetY = 16;
				drawRoundedRect(ctx, padX, cardY, cardSize, cardSize, 26);
				ctx.fillStyle = theme.bg;
				ctx.fill();
				ctx.restore();
				ctx.save();
				drawRoundedRect(ctx, padX, cardY, cardSize, cardSize, 26);
				ctx.clip();
				ctx.drawImage(assets.coverCanvas, padX, cardY, cardSize, cardSize);
				ctx.restore();
			}
			const rightX = padX + cardSize + Math.round(w * 0.048);
			const rightW = w - rightX - padX;
			const pillW = paintEpisodePill(ctx, tagText, rightX, cardY + 8, 22, theme.accent, theme.accentInk, false);
			ctx.fillStyle = theme.muted;
			ctx.font = `500 26px ${font.family}, "Noto Sans SC", sans-serif`;
			ctx.textBaseline = "middle";
			ctx.textAlign = "left";
			ctx.fillText(showText, rightX + (pillW ? pillW + 16 : 0), cardY + 28, rightW - pillW - 16);

			const titleSize = 48;
			ctx.font = `${font.titleWeight} ${titleSize}px ${font.family}, "Noto Sans SC", sans-serif`;
			const tLines = wrapCjkText((t) => ctx.measureText(t).width, titleText, rightW).slice(0, 2);
			let ty = cardY + 84;
			ctx.fillStyle = theme.ink;
			ctx.textBaseline = "top";
			for (const line of tLines) {
				ctx.fillText(line, rightX, ty);
				ty += Math.round(titleSize * 1.28);
			}
			return;
		}

		const isSquare = spec.ratio === "1:1";
		const safeTop = Math.round(h * (spec.ratio === "9:16" ? 0.13 : 0.08));
		const safeBot = Math.round(h * (spec.ratio === "9:16" ? 0.18 : spec.ratio === "3:4" ? 0.13 : 0.08));
		const usableH = h - safeTop - safeBot;
		const marginX = Math.round(w * 0.09);
		const contentW = w - marginX * 2;
		const cardSize = Math.round(isSquare ? unit * 0.44 : Math.min(w * 0.64, usableH * 0.46));
		const cardX = Math.round((w - cardSize) / 2);
		const cardY = Math.round(safeTop + usableH * (isSquare ? 0.02 : 0.04));

		if (assets.coverCanvas) {
			ctx.save();
			ctx.shadowColor = "rgba(0, 0, 0, 0.22)";
			ctx.shadowBlur = 36;
			ctx.shadowOffsetY = 14;
			drawRoundedRect(ctx, cardX, cardY, cardSize, cardSize, 24);
			ctx.fillStyle = theme.bg;
			ctx.fill();
			ctx.restore();
			ctx.save();
			drawRoundedRect(ctx, cardX, cardY, cardSize, cardSize, 24);
			ctx.clip();
			ctx.drawImage(assets.coverCanvas, cardX, cardY, cardSize, cardSize);
			ctx.restore();
		}

		if (!hasActiveOrPages && !isSquare) {
			const waveH = spec.showWaveform ? 96 + Math.round(usableH * 0.045) : 0;
			const cursorY = cardY + cardSize + Math.round(usableH * 0.045) + waveH;
			const tSize = 44;
			ctx.font = `${font.titleWeight} ${tSize}px ${font.family}, "Noto Sans SC", sans-serif`;
			ctx.fillStyle = theme.ink;
			ctx.textAlign = "center";
			ctx.textBaseline = "top";
			const lines = wrapCjkText((t) => ctx.measureText(t).width, titleText, contentW).slice(0, 2);
			lines.forEach((line, idx) => ctx.fillText(line, w / 2, cursorY + idx * Math.round(tSize * 1.32)));
			ctx.textAlign = "left";
		}
		return;
	}

	if (spec.template === "quote") {
		const safeTop = Math.round(h * (spec.ratio === "9:16" ? 0.13 : spec.ratio === "3:4" ? 0.1 : 0.08));
		const marginX = Math.round(w * (spec.ratio === "16:9" ? 0.08 : 0.095));
		const contentW = w - marginX * 2;
		const pillSize = Math.round(unit * 0.022);
		const pillH = Math.round(pillSize * 1.72);
		ctx.fillStyle = theme.muted;
		ctx.font = `500 ${Math.round(unit * 0.025)}px ${font.family}, "Noto Sans SC", sans-serif`;
		ctx.textAlign = "left";
		ctx.textBaseline = "middle";
		ctx.fillText(showText, marginX, safeTop + pillH / 2, contentW * 0.68);
		paintEpisodePill(ctx, tagText, w - marginX, safeTop, pillSize, theme.accent, theme.accentInk, true);
		const topRuleY = safeTop + pillH + Math.round(unit * 0.028);
		ctx.fillStyle = theme.line;
		ctx.fillRect(marginX, topRuleY, contentW, 2);

		if (!hasActiveOrPages) {
			const safeBot = Math.round(h * (spec.ratio === "9:16" ? 0.19 : spec.ratio === "3:4" ? 0.14 : 0.11));
			const footerY = h - safeBot - 42;
			const midY = Math.round((topRuleY + Math.round(unit * 0.05) + footerY - (spec.showWaveform ? 120 : 36)) / 2);
			const qSize = Math.round(unit * 0.058);
			const lineH = Math.round(qSize * 1.36);
			ctx.font = `${font.titleWeight} ${qSize}px ${font.family}, "Noto Sans SC", sans-serif`;
			const lines = wrapCjkText((t) => ctx.measureText(t).width, titleText, contentW).slice(0, 3);
			let y = Math.round(midY - (lines.length * lineH) / 2);
			ctx.fillStyle = theme.ink;
			ctx.textAlign = "left";
			ctx.textBaseline = "top";
			for (const line of lines) {
				ctx.fillText(line, marginX, y);
				y += lineH;
			}
		}
	}
}

function drawProgressFooter(
	ctx: CanvasRenderingContext2D,
	prog: ProgressLayout,
	relTime: number,
	duration: number,
	accent: string,
	trackBg: string,
	textColor: string,
) {
	const barH = 6;
	const ratio = duration > 0 ? Math.max(0, Math.min(1, relTime / duration)) : 0;
	ctx.fillStyle = trackBg;
	drawRoundedRect(ctx, prog.x, prog.y, prog.width, barH, barH / 2);
	ctx.fill();
	if (ratio > 0) {
		ctx.fillStyle = accent;
		drawRoundedRect(ctx, prog.x, prog.y, Math.max(barH, Math.round(prog.width * ratio)), barH, barH / 2);
		ctx.fill();
	}
	ctx.font = `500 22px "JetBrains Mono", monospace`;
	ctx.fillStyle = textColor;
	ctx.textBaseline = "top";
	ctx.textAlign = "left";
	ctx.fillText(clock(Math.max(0, relTime)), prog.x, prog.y + 14);
	ctx.textAlign = "right";
	ctx.fillText(clock(Math.max(0, duration)), prog.x + prog.width, prog.y + 14);
	ctx.textAlign = "left";
}

/** 渲染单帧分享视频画面（预览 Canvas 与导出共用）；若传入过期尺寸 assets 自动安全跳过 */
export function drawVideoFrame(
	ctx: CanvasRenderingContext2D,
	assets: PreparedVideoAssets,
	spec: VideoSpec,
	state: VideoFrameState,
): void {
	const layout = computeVideoLayout(spec);
	if (assets.width !== layout.width || assets.height !== layout.height) return;

	const theme = resolveTheme(spec.themeId, spec.customBg, spec.customAccent, spec.customInk);
	const activeCaption = spec.showCaptions ? findActiveCaption(state.pages, state.timeSec) : null;

	ctx.clearRect(0, 0, layout.width, layout.height);
	ctx.drawImage(assets.backdropCanvas, 0, 0, layout.width, layout.height);

	drawStaticDecor(ctx, assets, spec, Boolean(activeCaption));

	if (layout.waveform) {
		drawWaveformBars(
			ctx,
			layout.waveform,
			state.envelope,
			state.fps,
			state.relTimeSec,
			theme.accent,
			toRgba(theme.ink, 0.26),
		);
	}

	if (layout.caption && activeCaption) {
		paintCaptionBoxContents(
			ctx,
			layout.caption,
			layout.caption.x,
			layout.caption.y,
			activeCaption.page,
			activeCaption.activeWordIndex,
			spec,
		);
	}

	if (layout.progress) {
		drawProgressFooter(
			ctx,
			layout.progress,
			state.relTimeSec,
			state.clipDuration,
			theme.accent,
			toRgba(theme.ink, 0.16),
			theme.muted,
		);
	}

	if (state.showSafeZone) drawSafeZoneOverlay(ctx, layout.width, layout.height, spec.ratio);
}

/** 极速模式（Turbo）：只绘制一次全分辨率静态底图（含总时长标签）并导出 RGBA */
export async function renderTurboBaseRgba(
	spec: VideoSpec,
	clipDuration: number,
	hasPages: boolean,
	extraText = "",
): Promise<{ width: number; height: number; rgba: Uint8Array }> {
	const assets = await prepareVideoAssets(spec, extraText);
	const layout = computeVideoLayout(spec);
	const theme = resolveTheme(spec.themeId, spec.customBg, spec.customAccent, spec.customInk);
	const canvas = document.createElement("canvas");
	canvas.width = layout.width;
	canvas.height = layout.height;
	const ctx = canvas.getContext("2d", { willReadFrequently: true });
	if (!ctx) throw new Error("无法创建极速导出底图画布");

	ctx.drawImage(assets.backdropCanvas, 0, 0, layout.width, layout.height);
	drawStaticDecor(ctx, assets, spec, spec.showCaptions && hasPages);

	if (layout.progress) {
		ctx.font = `500 22px "JetBrains Mono", monospace`;
		ctx.fillStyle = theme.muted;
		ctx.textBaseline = "top";
		ctx.textAlign = "right";
		ctx.fillText(clock(Math.max(0, clipDuration)), layout.progress.x + layout.progress.width, layout.progress.y + 14);
		ctx.textAlign = "left";
	}

	const data = ctx.getImageData(0, 0, layout.width, layout.height).data;
	return {
		width: layout.width,
		height: layout.height,
		rgba: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
	};
}

/** 预先合并相邻帧同一高亮状态的字幕区间：15s 片段通常只需 ~30–60 张小贴图，而非 450 帧 */
export function buildCaptionEvents(
	pages: CaptionPage[],
	rangeStart: number,
	totalFrames: number,
	fps: number,
): CaptionEvent[] {
	if (pages.length === 0 || totalFrames <= 0 || fps <= 0) return [];
	const events: CaptionEvent[] = [];
	for (let f = 0; f < totalFrames; f++) {
		const absTime = rangeStart + f / fps;
		const hit = findActiveCaption(pages, absTime);
		if (!hit) continue;
		const last = events[events.length - 1];
		if (last && last.endFrame === f && last.page === hit.page && last.activeWordIndex === hit.activeWordIndex) {
			last.endFrame = f + 1;
		} else {
			events.push({
				startFrame: f,
				endFrame: f + 1,
				page: hit.page,
				activeWordIndex: hit.activeWordIndex,
			});
		}
	}
	return events;
}

/** 只绘制透明字幕局部矩形区域并导出 RGBA 贴图 */
export function renderCaptionSpriteRgba(
	spec: VideoSpec,
	box: CaptionBoxLayout,
	page: CaptionPage,
	activeWordIndex: number,
	canvas: HTMLCanvasElement,
): Uint8Array {
	if (canvas.width !== box.width || canvas.height !== box.height) {
		canvas.width = box.width;
		canvas.height = box.height;
	}
	const ctx = canvas.getContext("2d", { willReadFrequently: true });
	if (!ctx) throw new Error("无法创建字幕贴图画布");
	ctx.clearRect(0, 0, box.width, box.height);
	paintCaptionBoxContents(ctx, box, 0, 0, page, activeWordIndex, spec);
	const data = ctx.getImageData(0, 0, box.width, box.height).data;
	return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

/** 生成「极简长视频」离线封装所需的高清 PNG data URL */
export async function renderStaticVideoPosterDataUrl(spec: VideoSpec): Promise<string> {
	const assets = await prepareVideoAssets({ ...spec, template: "minimal", showCaptions: false });
	return assets.backdropCanvas.toDataURL("image/png");
}
