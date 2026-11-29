/**
 * [INPUT]: 依赖 lib/posterThemes 的配置与排版工具；依赖 lib/voiceprint 的 drawOps、paintOps、isVoiceprintDark；依赖 lib/format 的 clock
 * [OUTPUT]: 导出 drawCoverPoster、renderPosterDataUrl、paintBackdrop、drawRoundedRect、drawImageCoverRect、paintEpisodePill，并转出 lib/posterThemes 的全部常量与工具
 * [POS]: 播客封面与宣发海报 Canvas 渲染引擎（9 套克制现代版式 × 8 套预设色板 + 自由取色 + 全版式通用声纹画/本地图片底图与护字遮罩）；
 *        绘制中文前按实字精确加载本地开源字体分片（思源黑体 / 思源宋体 / 霞鹜文楷）
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { clock } from "./format";
import {
	type BgMode,
	chooseTitleSize,
	type CoverTheme,
	deriveTexturePalette,
	parseHex,
	POSTER_FONTS,
	POSTER_RATIOS,
	type PosterSpec,
	resolveTheme,
	shiftHex,
	toRgba,
	wrapCjkText,
} from "./posterThemes";
import { drawOps, fallbackTextureFeatures, paintOps } from "./voiceprint";

export * from "./posterThemes";

/* ============================== Canvas 绘制原语 ============================== */

export function drawRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
	if (w <= 0 || h <= 0) return;
	const radius = Math.max(0, Math.min(r, w / 2, h / 2));
	ctx.beginPath();
	ctx.moveTo(x + radius, y);
	ctx.arcTo(x + w, y, x + w, y + h, radius);
	ctx.arcTo(x + w, y + h, x, y + h, radius);
	ctx.arcTo(x, y + h, x, y, radius);
	ctx.arcTo(x, y, x + w, y, radius);
	ctx.closePath();
}

export function drawImageCoverRect(ctx: CanvasRenderingContext2D, img: HTMLImageElement, x: number, y: number, w: number, h: number) {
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

/** 获取当前封面用于生成纹理的特征（优先用本期音频指纹，无音频时按标题生成确定性柔和基底） */
function textureFeaturesOf(spec: PosterSpec) {
	return spec.vpFeatures ?? fallbackTextureFeatures(`${spec.showName}|${spec.title}|${spec.episodeTag}`);
}

/** 绘制全出血背景：支持纯色、随配色生成的背景纹理或用户上传图片 + 遮罩柔化 */
export function paintBackdrop(ctx: CanvasRenderingContext2D, spec: PosterSpec, theme: CoverTheme, w: number, h: number, defaultScrim = 0.45) {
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
	if (mode === "voiceprint") {
		const texPal = deriveTexturePalette(theme);
		drawOps(ctx, paintOps(textureFeaturesOf(spec), spec.vpStyle, w, h, texPal), w, h);
		// 背景纹理已跟随封面配色，遮罩仅作柔和压低纹理强度的轻纱
		if (scrim > 0) {
			ctx.fillStyle = toRgba(theme.bg, scrim * 0.55);
			ctx.fillRect(0, 0, w, h);
		}
		return;
	}
	paintMatte(ctx, theme, w, h);
}

export function paintEpisodePill(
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

/* ============================== 主渲染入口（9 套克制现代版式） ============================== */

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

	/* ---------- 3. 现代色带（Signal） ---------- */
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

		ctx.fillStyle = theme.line;
		ctx.fillRect(m, m, gridW, 2);
		ctx.fillRect(m, splitY, gridW, 2);
		ctx.fillRect(splitX, m, 2, splitY - m);
		ctx.fillRect(m, footLineY, gridW, 2);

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

		ctx.fillStyle = theme.accent;
		ctx.font = monoFont(Math.round(unit * 0.13), "700");
		ctx.textBaseline = "top";
		ctx.fillText((numOnly || tagText || "01").toUpperCase(), m + Math.round(unit * 0.02), m + Math.round(unit * 0.03), splitX - m - 24);

		const rx = splitX + Math.round(unit * 0.035);
		ctx.fillStyle = theme.ink;
		ctx.font = bodyFont(Math.round(unit * 0.032), "600");
		ctx.fillText(showText, rx, m + Math.round(unit * 0.038), w - m - rx);
		if (tagText) {
			ctx.fillStyle = theme.muted;
			ctx.font = monoFont(Math.round(unit * 0.022), "500");
			ctx.fillText(tagText.toUpperCase(), rx, m + Math.round(unit * 0.088));
		}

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

	/* ---------- 5. 杂志特刊（Magazine · 书刊眉脚 + 经典居中） ---------- */
	if (spec.layout === "magazine") {
		paintBackdrop(ctx, spec, theme, w, h);
		const frame = Math.round(unit * 0.065);
		const innerW = w - frame * 2;
		const cx = w / 2;

		ctx.fillStyle = theme.ink;
		ctx.globalAlpha = 0.25;
		ctx.fillRect(frame, frame, innerW, 2);
		ctx.fillRect(frame, frame + 7, innerW, 1);
		ctx.fillRect(frame, h - frame - 7, innerW, 1);
		ctx.fillRect(frame, h - frame, innerW, 2);
		ctx.globalAlpha = 1;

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

	/* ---------- 6. 上下分栏（Split · 顶栏视窗 + 下半净底大字） ---------- */
	if (spec.layout === "split") {
		const topH = Math.round(h * (spec.ratio === "16:9" ? 0.36 : 0.38));
		paintMatte(ctx, theme, w, h);

		const mode: BgMode = spec.bgMode ?? (spec.customImage ? "photo" : "solid");
		ctx.save();
		ctx.beginPath();
		ctx.rect(0, 0, w, topH);
		ctx.clip();
		if (mode === "photo" && spec.customImage) {
			drawImageCoverRect(ctx, spec.customImage, 0, 0, w, topH);
			ctx.fillStyle = toRgba(theme.accent, spec.scrimOpacity ?? 0.45);
			ctx.fillRect(0, 0, w, topH);
		} else if (mode === "voiceprint") {
			const texPal = deriveTexturePalette(theme);
			drawOps(ctx, paintOps(textureFeaturesOf(spec), spec.vpStyle, w, topH, texPal), w, topH);
			ctx.fillStyle = toRgba(theme.accent, (spec.scrimOpacity ?? 0.45) * 0.65);
			ctx.fillRect(0, 0, w, topH);
		} else {
			ctx.fillStyle = theme.accent;
			ctx.fillRect(0, 0, w, topH);
		}
		ctx.restore();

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

	/* ---------- 7. 画廊画框（Gallery · 美术馆级内嵌画窗 + 极简题签） ---------- */
	if (spec.layout === "gallery") {
		paintMatte(ctx, theme, w, h);
		const m = Math.round(unit * 0.085);
		const winW = w - m * 2;
		const winH = Math.round(h * (spec.ratio === "16:9" ? 0.48 : spec.ratio === "3:4" ? 0.5 : 0.52));
		const winR = Math.round(unit * 0.016);

		// 内嵌画窗（优先展示上传图片，其次随配色生成的背景纹理，纯色模式下展示精致渐变压花）
		const galleryMode: BgMode = spec.bgMode ?? (spec.customImage ? "photo" : "voiceprint");
		ctx.save();
		drawRoundedRect(ctx, m, m, winW, winH, winR);
		ctx.clip();
		if (spec.customImage && galleryMode === "photo") {
			drawImageCoverRect(ctx, spec.customImage, m, m, winW, winH);
		} else if (galleryMode === "voiceprint" || (!spec.customImage && galleryMode !== "solid")) {
			const texPal = deriveTexturePalette(theme);
			ctx.translate(m, m);
			drawOps(ctx, paintOps(textureFeaturesOf(spec), spec.vpStyle, winW, winH, texPal), winW, winH);
		} else {
			const g = ctx.createLinearGradient(m, m, m + winW, m + winH);
			g.addColorStop(0, theme.accent);
			g.addColorStop(1, shiftHex(theme.accent, theme.dark ? -32 : -44));
			ctx.fillStyle = g;
			ctx.fillRect(m, m, winW, winH);
			ctx.fillStyle = theme.accentInk;
			ctx.globalAlpha = 0.88;
			ctx.font = monoFont(Math.round(Math.min(winW, winH) * 0.16), "600");
			ctx.textAlign = "center";
			ctx.textBaseline = "middle";
			ctx.fillText((tagText || showText.slice(0, 6)).toUpperCase(), m + winW / 2, m + winH / 2);
		}
		ctx.restore();

		// 极细 1.5px 美术馆画窗描边
		ctx.save();
		ctx.strokeStyle = theme.line;
		ctx.lineWidth = Math.max(1.5, Math.round(unit * 0.0014));
		drawRoundedRect(ctx, m, m, winW, winH, winR);
		ctx.stroke();
		ctx.restore();

		// 下方画册题签区
		const captionTop = m + winH + Math.round(unit * 0.048);
		ctx.fillStyle = theme.muted;
		ctx.font = monoFont(Math.round(unit * 0.021), "500");
		ctx.textAlign = "left";
		ctx.textBaseline = "top";
		ctx.fillText([showText, tagText.toUpperCase()].filter(Boolean).join("  ·  "), m, captionTop, winW);

		const gTitleSize = Math.round(titleSize * 0.88);
		ctx.font = titleFont(gTitleSize);
		const titleLines = wrapCjkText((t) => ctx.measureText(t).width, titleText, winW).slice(0, 2);
		const titleLead = Math.round(gTitleSize * 1.26);
		let y = captionTop + Math.round(unit * 0.04);
		ctx.fillStyle = theme.ink;
		for (const line of titleLines) {
			ctx.fillText(line, m, y);
			y += titleLead;
		}
		if (hasSub) {
			y += Math.round(unit * 0.016);
			ctx.fillStyle = theme.muted;
			ctx.font = bodyFont(Math.round(subSize * 0.92));
			const sLine = wrapCjkText((t) => ctx.measureText(t).width, subtitleText, winW * 0.94)[0];
			if (sLine) ctx.fillText(sLine, m, y);
		}
		drawFooter(ctx, m, w - m, h - m, speakerText, durText, theme.muted, bodyFont, monoFont, metaSize);
		return;
	}

	/* ---------- 8. 柔和光晕（Soft Aurora · Apple 精选氛围光） ---------- */
	if (spec.layout === "aurora") {
		paintBackdrop(ctx, spec, theme, w, h);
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

		const topTag = [tagText.toUpperCase(), showText].filter(Boolean).join(" · ");
		paintEpisodePill(ctx, topTag, pad, pad, Math.round(unit * 0.022), toRgba(theme.ink, theme.dark ? 0.12 : 0.08), theme.ink, false);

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

	/* ---------- 9. 全幅底图（背景纹理 / 自定义摄影底图 · 全出血 + 自适应局部护字渐变） ---------- */
	const hasPhoto = Boolean(spec.customImage) && spec.bgMode !== "voiceprint";
	if (hasPhoto && spec.customImage) {
		drawImageCoverRect(ctx, spec.customImage, 0, 0, w, h);
	} else {
		const texPal = deriveTexturePalette(theme);
		drawOps(ctx, paintOps(textureFeaturesOf(spec), spec.vpStyle, w, h, texPal), w, h);
	}

	const darkScrim = hasPhoto ? true : theme.dark;
	const scrimRgb = darkScrim ? "11, 15, 23" : "246, 244, 239";
	const textInk = spec.customInk && parseHex(spec.customInk) ? spec.customInk : darkScrim ? "#F7F8FA" : theme.ink;
	const textMuted = toRgba(textInk, darkScrim ? 0.76 : 0.66);
	const veilStrength = hasPhoto
		? Math.max(0.25, Math.min(0.95, (spec.scrimOpacity ?? 0.45) + 0.35))
		: Math.max(0.12, Math.min(0.75, (spec.scrimOpacity ?? 0.25) + 0.18));

	const topVeil = ctx.createLinearGradient(0, 0, 0, h * 0.22);
	topVeil.addColorStop(0, `rgba(${scrimRgb}, ${veilStrength * 0.58})`);
	topVeil.addColorStop(1, `rgba(${scrimRgb}, 0)`);
	ctx.fillStyle = topVeil;
	ctx.fillRect(0, 0, w, h * 0.22);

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
