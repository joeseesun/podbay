/**
 * [INPUT]: 依赖 lib/api 的 api 与 VoiceprintFeatures 类型（由 Rust podcast_core::voiceprint 产出）
 * [OUTPUT]: 导出 VoiceprintStyle、VOICEPRINT_STYLES、DEFAULT_VOICEPRINT_STYLE、PaintOp、mulberry32、seedOf、paintOps、drawOps、renderVoiceprint、voiceprintPng、renderVoiceprintCover、voiceprintCoverPng、声纹缓存与风格持久化函数
 * [POS]: 声纹画（PRODUCT.md §8.2）的画师与前端缓存层。特征 → 绘制指令（纯函数，可测）→ Canvas 执行
 *        确定性契约：同一特征、画风、尺寸 → 同一指令序列 → 同一像素。随机只来自以特征为种子的 mulberry32，禁用 Math.random
 *        纯画不含文字；当附带标题落款时，Canvas 绘制中文前必先按实际文本调用 document.fonts.load 加载「霞鹜文楷」
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { api, type VoiceprintFeatures } from "./api";

/* ============================== 画风 ============================== */

export type VoiceprintStyle = "ink" | "contour" | "seal";

export const VOICEPRINT_STYLES: Array<{ id: VoiceprintStyle; label: string }> = [
	{ id: "ink", label: "水墨晕染" },
	{ id: "contour", label: "等高线" },
	{ id: "seal", label: "印章色块" },
];

export const DEFAULT_VOICEPRINT_STYLE: VoiceprintStyle = "ink";

/** 与 Rust voiceprint::NOBODY 一致：此分箱无人说话 */
const NOBODY = 255;

/* 画的配色固定，不跟界面主题走：同一期节目在浅色、深色下导出的画必须一致。
 * 印章画风用赭石而非朱红：朱红在本产品只代表「正在录」 */
const PALETTE: Record<VoiceprintStyle, { paper: string; inks: string[] }> = {
	ink: { paper: "#f3eee3", inks: ["#1f1e1c", "#2d3b42", "#4a3d33", "#39412f"] },
	contour: { paper: "#eef0ea", inks: ["#24403a", "#5a4632", "#2f4a63", "#5c5a2e"] },
	seal: { paper: "#f1ebdf", inks: ["#9a4b32", "#2f5d73", "#c39a3c", "#3a3935", "#6c7e58"] },
};

/* ============================== 指令 ============================== */

/** 绘制指令。坐标是 CSS 像素，已取两位小数，序列化后逐字节可比 */
export type PaintOp =
	| { kind: "fill"; color: string }
	| { kind: "wash"; x: number; y: number; r: number; color: string; alpha: number }
	| { kind: "poly"; points: number[]; color: string; alpha: number; fill: boolean; width: number }
	| { kind: "segments"; points: number[]; color: string; alpha: number; width: number }
	| { kind: "rect"; x: number; y: number; w: number; h: number; angle: number; color: string; alpha: number; fill: boolean; width: number };

/* ============================== 随机与种子 ============================== */

/** 固定种子的 32 位 PRNG。同种子同序列，跨引擎一致（只用整数运算） */
export function mulberry32(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** 特征 + 画风的 FNV-1a 指纹。特征取三位小数，抹掉浮点噪声 */
export function seedOf(features: VoiceprintFeatures, style: VoiceprintStyle): number {
	const text = [
		style,
		features.duration.toFixed(1),
		features.speakers,
		features.switches,
		features.energy.map((value) => value.toFixed(3)).join(","),
		features.turns.join(","),
		features.pitch.map((value) => value.toFixed(3)).join(","),
	].join("|");
	let hash = 2166136261;
	for (let i = 0; i < text.length; i++) {
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	return hash >>> 0;
}

/* ============================== 工具 ============================== */

const r2 = (value: number) => Math.round(value * 100) / 100;

function smooth(values: number[], radius: number): number[] {
	return values.map((_, index) => {
		let sum = 0;
		let count = 0;
		for (let k = index - radius; k <= index + radius; k++) {
			if (k < 0 || k >= values.length) continue;
			sum += values[k];
			count++;
		}
		return count ? sum / count : 0;
	});
}

/** 第 speaker 位说话人的水平带中线（0..1） */
function lane(speaker: number, speakers: number): number {
	const count = Math.max(1, Math.min(4, speakers));
	return (Math.min(speaker, count - 1) + 1) / (count + 1);
}

/** 音高分布的离散程度 0..1（归一化熵）。声音越多变，形状越舒展 */
function spread(pitch: number[]): number {
	let entropy = 0;
	for (const p of pitch) if (p > 0) entropy -= p * Math.log(p);
	return pitch.length > 1 ? entropy / Math.log(pitch.length) : 0;
}

function peakIndex(values: number[]): number {
	let best = 0;
	for (let i = 1; i < values.length; i++) if (values[i] > values[best]) best = i;
	return best;
}

/* ============================== 水墨晕染 ============================== */

function paintInk(f: VoiceprintFeatures, w: number, h: number, rand: () => number): PaintOp[] {
	const { paper, inks } = PALETTE.ink;
	const ops: PaintOp[] = [{ kind: "fill", color: paper }];
	const unit = Math.min(w, h);
	const bins = f.energy.length;

	// 远山：音高分布决定山势，声音越高山越陡
	const ridge = smooth(f.pitch, 2);
	if (ridge.length > 0) {
		const top = Math.max(1e-6, ...ridge);
		for (const [layer, alpha] of [
			[0, 0.07],
			[1, 0.05],
		] as const) {
			const points: number[] = [0, h];
			const steps = 48;
			for (let s = 0; s <= steps; s++) {
				const at = (s / steps) * (ridge.length - 1);
				const value = ridge[Math.round(at)] / top;
				const y = h * (0.66 + layer * 0.08 - 0.3 * value) + (rand() - 0.5) * h * 0.02;
				points.push(r2((s / steps) * w), r2(y));
			}
			points.push(w, h);
			ops.push({ kind: "poly", points, color: inks[1], alpha, fill: true, width: 0 });
		}
	}

	// 墨团：每个有声分箱一团，位置随时间走、随说话人分带，大小随能量
	const flow: number[] = [];
	for (let i = 0; i < bins; i++) {
		const energy = f.energy[i];
		const speaker = f.turns[i];
		if (speaker === NOBODY || energy <= 0.08) continue;
		const x = ((i + 0.5 + (rand() - 0.5) * 0.8) / bins) * w;
		const y = lane(speaker, f.speakers) * h + (rand() - 0.5) * h * 0.12 + (0.5 - energy) * h * 0.08;
		const r = (0.018 + energy * 0.085) * unit * (0.7 + rand() * 0.6);
		const color = inks[speaker % inks.length];
		ops.push({ kind: "wash", x: r2(x), y: r2(y), r: r2(r * 1.9), color, alpha: r2(0.04 + energy * 0.03) });
		ops.push({ kind: "wash", x: r2(x), y: r2(y), r: r2(r), color, alpha: r2(0.06 + energy * 0.14) });
		ops.push({ kind: "wash", x: r2(x + (rand() - 0.5) * r * 0.4), y: r2(y), r: r2(r * 0.42), color, alpha: r2(0.12 + energy * 0.26) });
		flow.push(r2(x), r2(y));
	}

	// 一笔游丝：串起墨团，在说话人之间来回，就是对话的节奏
	if (flow.length >= 4) ops.push({ kind: "poly", points: flow, color: inks[0], alpha: 0.28, fill: false, width: r2(unit * 0.004) });

	// 飞白点：交替越频繁，点越多
	const dots = Math.min(48, Math.round(f.switches / 4));
	for (let d = 0; d < dots; d++) {
		ops.push({ kind: "wash", x: r2(rand() * w), y: r2(rand() * h), r: r2(unit * (0.004 + rand() * 0.01)), color: inks[0], alpha: r2(0.18 + rand() * 0.2) });
	}
	return ops;
}

/* ============================== 等高线 ============================== */

function paintContour(f: VoiceprintFeatures, w: number, h: number, rand: () => number): PaintOp[] {
	const { paper, inks } = PALETTE.contour;
	const ops: PaintOp[] = [{ kind: "fill", color: paper }];
	const bins = f.energy.length;
	if (bins === 0) return ops;

	// 山峰：能量最高的若干分箱。排序以能量为主、序号为辅，结果稳定
	const ranked = f.energy
		.map((energy, index) => ({ energy, index }))
		.filter((item) => f.turns[item.index] !== NOBODY && item.energy > 0.08)
		.sort((a, b) => b.energy - a.energy || a.index - b.index)
		.slice(0, 12);
	const sigma = 0.07 + 0.12 * spread(f.pitch);
	const peaks = ranked.map((item) => ({
		x: (item.index + 0.5) / bins,
		y: lane(f.turns[item.index], f.speakers) + (rand() - 0.5) * 0.25,
		height: item.energy * (0.6 + rand() * 0.4),
		sigma: sigma * (0.7 + rand() * 0.6),
	}));
	const base = smooth(f.energy, 4);

	const cols = 64;
	const rows = Math.max(8, Math.round((cols * h) / w));
	const field: number[] = new Array((cols + 1) * (rows + 1));
	let low = Infinity;
	let high = -Infinity;
	for (let j = 0; j <= rows; j++) {
		for (let i = 0; i <= cols; i++) {
			const x = i / cols;
			const y = j / rows;
			let value = 0.18 * base[Math.min(bins - 1, Math.floor(x * bins))] * (1 - Math.abs(y - 0.5));
			for (const peak of peaks) {
				const dx = (x - peak.x) * (w / Math.max(w, h));
				const dy = (y - peak.y) * (h / Math.max(w, h));
				value += peak.height * Math.exp(-(dx * dx + dy * dy) / (2 * peak.sigma * peak.sigma));
			}
			field[j * (cols + 1) + i] = value;
			low = Math.min(low, value);
			high = Math.max(high, value);
		}
	}
	if (!(high > low)) return ops;

	const levels = 10;
	for (let l = 1; l <= levels; l++) {
		const iso = low + ((high - low) * l) / (levels + 1);
		const points = marchingSquares(field, cols, rows, iso, w / cols, h / rows);
		if (points.length === 0) continue;
		const major = l % 3 === 0;
		ops.push({
			kind: "segments",
			points,
			color: inks[(l + (major ? 1 : 0)) % 2 === 0 ? 0 : Math.min(inks.length - 1, Math.max(1, f.speakers - 1))],
			alpha: major ? 0.85 : 0.5,
			width: r2(Math.min(w, h) * (major ? 0.0045 : 0.0022)),
		});
	}
	return ops;
}

/** 标准 marching squares：返回扁平的线段端点 [x1,y1,x2,y2,...] */
function marchingSquares(field: number[], cols: number, rows: number, iso: number, sx: number, sy: number): number[] {
	const out: number[] = [];
	const at = (i: number, j: number) => field[j * (cols + 1) + i];
	const lerp = (a: number, b: number) => (a === b ? 0.5 : (iso - a) / (b - a));
	for (let j = 0; j < rows; j++) {
		for (let i = 0; i < cols; i++) {
			const a = at(i, j);
			const b = at(i + 1, j);
			const c = at(i + 1, j + 1);
			const d = at(i, j + 1);
			const code = (a > iso ? 8 : 0) | (b > iso ? 4 : 0) | (c > iso ? 2 : 0) | (d > iso ? 1 : 0);
			if (code === 0 || code === 15) continue;
			const top = [i + lerp(a, b), j];
			const right = [i + 1, j + lerp(b, c)];
			const bottom = [i + lerp(d, c), j + 1];
			const left = [i, j + lerp(a, d)];
			const edges: Record<number, number[][]> = {
				1: [left, bottom], 2: [bottom, right], 3: [left, right], 4: [top, right],
				5: [left, top, bottom, right], 6: [top, bottom], 7: [left, top], 8: [left, top],
				9: [top, bottom], 10: [left, bottom, top, right], 11: [top, right], 12: [left, right],
				13: [bottom, right], 14: [left, bottom],
			};
			for (const [x, y] of edges[code]) out.push(r2(x * sx), r2(y * sy));
		}
	}
	return out;
}

/* ============================== 印章色块 ============================== */

function paintSeal(f: VoiceprintFeatures, w: number, h: number, rand: () => number): PaintOp[] {
	const { paper, inks } = PALETTE.seal;
	const ops: PaintOp[] = [{ kind: "fill", color: paper }];
	const unit = Math.min(w, h);
	const margin = unit * 0.09;
	const inner = { x: margin, y: margin, w: w - margin * 2, h: h - margin * 2 };
	const bins = f.energy.length;
	const columns = 8;
	const gap = unit * 0.012;
	const colWidth = (inner.w - gap * (columns - 1)) / columns;

	// 每一列是一段时间；列内按各说话人的占比切成色块，静音留白
	for (let c = 0; c < columns; c++) {
		const from = Math.floor((c * bins) / columns);
		const to = Math.floor(((c + 1) * bins) / columns);
		const share = new Map<number, number>();
		let loud = 0;
		for (let i = from; i < to; i++) {
			const who = f.turns[i];
			loud += f.energy[i];
			share.set(who, (share.get(who) ?? 0) + 1);
		}
		const mean = loud / Math.max(1, to - from);
		const keys = [...share.keys()].sort((a, b) => a - b);
		let y = inner.y;
		for (const who of keys) {
			const height = ((share.get(who) ?? 0) / Math.max(1, to - from)) * inner.h;
			if (who !== NOBODY && height > gap) {
				ops.push({
					kind: "rect",
					x: r2(inner.x + c * (colWidth + gap)),
					y: r2(y + gap / 2),
					w: r2(colWidth),
					h: r2(height - gap),
					angle: r2((rand() - 0.5) * 0.03),
					color: inks[who % inks.length],
					alpha: r2(0.5 + mean * 0.45),
					fill: true,
					width: 0,
				});
			}
			y += height;
		}
	}

	// 圆印：落在音高分布的峰值处，大小随音域宽度
	if (f.pitch.some((value) => value > 0)) {
		const cx = inner.x + ((peakIndex(f.pitch) + 0.5) / f.pitch.length) * inner.w;
		const cy = inner.y + inner.h * (0.25 + rand() * 0.5);
		const radius = unit * (0.07 + 0.08 * spread(f.pitch));
		const ring: number[] = [];
		for (let k = 0; k < 40; k++) {
			const angle = (k / 40) * Math.PI * 2;
			const wobble = 1 + (rand() - 0.5) * 0.06;
			ring.push(r2(cx + Math.cos(angle) * radius * wobble), r2(cy + Math.sin(angle) * radius * wobble));
		}
		ops.push({ kind: "poly", points: ring, color: inks[3], alpha: 0.82, fill: true, width: 0 });
	}

	// 边框与残破：印章的手感
	ops.push({ kind: "rect", x: r2(margin * 0.55), y: r2(margin * 0.55), w: r2(w - margin * 1.1), h: r2(h - margin * 1.1), angle: 0, color: inks[0], alpha: 0.9, fill: false, width: r2(unit * 0.018) });
	const nicks = 18 + (f.switches % 12);
	for (let n = 0; n < nicks; n++) {
		const side = Math.floor(rand() * 4);
		const t = rand();
		const x = side < 2 ? margin * 0.55 + t * (w - margin * 1.1) : side === 2 ? margin * 0.55 : w - margin * 0.55;
		const y = side >= 2 ? margin * 0.55 + t * (h - margin * 1.1) : side === 0 ? margin * 0.55 : h - margin * 0.55;
		const size = unit * (0.006 + rand() * 0.012);
		ops.push({ kind: "rect", x: r2(x - size / 2), y: r2(y - size / 2), w: r2(size), h: r2(size), angle: r2(rand()), color: paper, alpha: 1, fill: true, width: 0 });
	}
	return ops;
}

/* ============================== 入口 ============================== */

/** 特征 → 绘制指令。纯函数：同输入同输出 */
export function paintOps(features: VoiceprintFeatures, style: VoiceprintStyle, width: number, height: number): PaintOp[] {
	const rand = mulberry32(seedOf(features, style));
	if (style === "contour") return paintContour(features, width, height, rand);
	if (style === "seal") return paintSeal(features, width, height, rand);
	return paintInk(features, width, height, rand);
}

function rgba(hex: string, alpha: number): string {
	const value = Number.parseInt(hex.slice(1), 16);
	return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
}

/** Canvas 执行所需的最小接口，便于单测用记录器替身 */
export type PaintContext = Pick<
	CanvasRenderingContext2D,
	| "save" | "restore" | "fillRect" | "beginPath" | "moveTo" | "lineTo" | "closePath" | "fill" | "stroke"
	| "arc" | "translate" | "rotate" | "createRadialGradient" | "fillStyle" | "strokeStyle" | "lineWidth"
	| "globalAlpha" | "lineCap" | "lineJoin"
>;

export function drawOps(ctx: PaintContext, ops: PaintOp[], width: number, height: number) {
	for (const op of ops) {
		ctx.save();
		switch (op.kind) {
			case "fill":
				ctx.fillStyle = op.color;
				ctx.fillRect(0, 0, width, height);
				break;
			case "wash": {
				const gradient = ctx.createRadialGradient(op.x, op.y, 0, op.x, op.y, Math.max(0.01, op.r));
				gradient.addColorStop(0, rgba(op.color, op.alpha));
				gradient.addColorStop(0.6, rgba(op.color, op.alpha * 0.45));
				gradient.addColorStop(1, rgba(op.color, 0));
				ctx.fillStyle = gradient;
				ctx.beginPath();
				ctx.arc(op.x, op.y, Math.max(0.01, op.r), 0, Math.PI * 2);
				ctx.fill();
				break;
			}
			case "poly":
			case "segments": {
				ctx.globalAlpha = op.alpha;
				ctx.lineCap = "round";
				ctx.lineJoin = "round";
				ctx.beginPath();
				const pairs = op.kind === "segments";
				for (let i = 0; i + 1 < op.points.length; i += 2) {
					const isStart = pairs ? (i / 2) % 2 === 0 : i === 0;
					if (isStart) ctx.moveTo(op.points[i], op.points[i + 1]);
					else ctx.lineTo(op.points[i], op.points[i + 1]);
				}
				if (op.kind === "poly" && op.fill) {
					ctx.closePath();
					ctx.fillStyle = op.color;
					ctx.fill();
				} else {
					ctx.strokeStyle = op.color;
					ctx.lineWidth = Math.max(0.5, op.width);
					ctx.stroke();
				}
				break;
			}
			case "rect":
				ctx.globalAlpha = op.alpha;
				ctx.translate(op.x + op.w / 2, op.y + op.h / 2);
				ctx.rotate(op.angle);
				if (op.fill) {
					ctx.fillStyle = op.color;
					ctx.fillRect(-op.w / 2, -op.h / 2, op.w, op.h);
				} else {
					ctx.strokeStyle = op.color;
					ctx.lineWidth = Math.max(0.5, op.width);
					ctx.beginPath();
					ctx.moveTo(-op.w / 2, -op.h / 2);
					ctx.lineTo(op.w / 2, -op.h / 2);
					ctx.lineTo(op.w / 2, op.h / 2);
					ctx.lineTo(-op.w / 2, op.h / 2);
					ctx.closePath();
					ctx.stroke();
				}
				break;
		}
		ctx.restore();
	}
}

/** 在给定画布上按 CSS 尺寸 × 像素比绘制 */
export function renderVoiceprint(canvas: HTMLCanvasElement, features: VoiceprintFeatures, style: VoiceprintStyle, width: number, height: number, ratio = 1) {
	canvas.width = Math.round(width * ratio);
	canvas.height = Math.round(height * ratio);
	const ctx = canvas.getContext("2d");
	if (!ctx) return;
	ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
	drawOps(ctx, paintOps(features, style, width, height), width, height);
}

/** 导出方形 PNG（data URL），供默认封面、切片背景、金句底纹使用。像素比固定为 1，保证同一期两次导出逐像素一致 */
export function voiceprintPng(features: VoiceprintFeatures, style: VoiceprintStyle, size = 1600): string {
	const canvas = document.createElement("canvas");
	renderVoiceprint(canvas, features, style, size, size, 1);
	return canvas.toDataURL("image/png");
}

export interface VoiceprintCoverOptions {
	ratio?: number;
	title?: string;
	meta?: string;
}

/** 声纹画底图 + 可选中文标题落款（霞鹜文楷优先，按实际字符精确加载 WebFont 分片） */
export async function renderVoiceprintCover(
	canvas: HTMLCanvasElement,
	features: VoiceprintFeatures,
	style: VoiceprintStyle,
	width: number,
	height: number,
	options: VoiceprintCoverOptions = {},
) {
	const ratio = options.ratio ?? 1;
	const title = options.title?.trim() ?? "";
	const meta = options.meta?.trim() ?? "";
	const unit = Math.min(width, height);
	const titleSize = Math.max(15, Math.round(unit * 0.044));
	const metaSize = Math.max(11, Math.round(unit * 0.024));
	const actualText = `${title}${meta}`;
	if (actualText && typeof document !== "undefined" && document.fonts?.load) {
		await Promise.all([
			document.fonts.load(`400 ${titleSize}px "LXGW WenKai"`, actualText).catch(() => undefined),
			document.fonts.load(`400 ${metaSize}px "LXGW WenKai"`, actualText).catch(() => undefined),
		]);
	}

	renderVoiceprint(canvas, features, style, width, height, ratio);
	if (!actualText) return;
	const ctx = canvas.getContext("2d");
	if (!ctx) return;

	const { paper, inks } = PALETTE[style];
	const bandH = Math.round(height * 0.24);
	ctx.save();
	ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
	const veil = ctx.createLinearGradient(0, height - bandH, 0, height);
	veil.addColorStop(0, rgba(paper, 0));
	veil.addColorStop(0.45, rgba(paper, 0.78));
	veil.addColorStop(1, rgba(paper, 0.94));
	ctx.fillStyle = veil;
	ctx.fillRect(0, height - bandH, width, bandH);

	const padX = Math.round(unit * 0.065);
	const padY = Math.round(unit * 0.058);
	ctx.fillStyle = inks[0];
	ctx.textBaseline = "bottom";
	if (meta) {
		ctx.globalAlpha = 0.72;
		ctx.font = `400 ${metaSize}px "LXGW WenKai", "Noto Serif SC", "Noto Sans SC", serif`;
		ctx.fillText(meta, padX, height - padY, width - padX * 2);
	}
	if (title) {
		ctx.globalAlpha = 0.94;
		ctx.font = `400 ${titleSize}px "LXGW WenKai", "Noto Serif SC", "Noto Sans SC", serif`;
		const y = meta ? height - padY - Math.round(metaSize * 1.45) : height - padY;
		ctx.fillText(title, padX, y, width - padX * 2);
	}
	ctx.restore();
}

export async function voiceprintCoverPng(
	features: VoiceprintFeatures,
	style: VoiceprintStyle,
	options: { size?: number; title?: string; meta?: string } = {},
): Promise<string> {
	const size = options.size ?? 1600;
	const canvas = document.createElement("canvas");
	await renderVoiceprintCover(canvas, features, style, size, size, {
		ratio: 1,
		title: options.title,
		meta: options.meta,
	});
	return canvas.toDataURL("image/png");
}

/* ============================== 缓存与画风偏好 ============================== */

const STYLE_KEY = "podbay.voiceprintStyle";
const MAX_CONCURRENT = 4;
const cache = new Map<string, VoiceprintFeatures | null>();
const listeners = new Set<() => void>();
const queuedKeys = new Set<string>();
const queue: Array<{ key: string; projectId: string }> = [];
let inflight = 0;

function pumpQueue() {
	while (inflight < MAX_CONCURRENT && queue.length > 0) {
		const next = queue.shift();
		if (!next) break;
		inflight++;
		api
			.voiceprint(next.projectId)
			.then((features) => {
				cache.set(next.key, features);
			})
			.catch(() => {
				cache.set(next.key, null);
			})
			.finally(() => {
				queuedKeys.delete(next.key);
				inflight--;
				for (const listener of listeners) listener();
				pumpQueue();
			});
	}
}

export function voiceprintFor(projectId: string, updatedAt: string): VoiceprintFeatures | null | undefined {
	const key = `${projectId}@${updatedAt}`;
	if (cache.has(key)) return cache.get(key);
	if (!queuedKeys.has(key)) {
		queuedKeys.add(key);
		queue.push({ key, projectId });
		pumpQueue();
	}
	return undefined;
}

export function onVoiceprint(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function isVoiceprintStyle(value: unknown): value is VoiceprintStyle {
	return value === "ink" || value === "contour" || value === "seal";
}

export function storedVoiceprintStyle(): VoiceprintStyle {
	try {
		const raw = localStorage.getItem(STYLE_KEY);
		if (isVoiceprintStyle(raw)) return raw;
	} catch {
		// 存储不可用时回落到默认水墨
	}
	return DEFAULT_VOICEPRINT_STYLE;
}

export function saveVoiceprintStyle(style: VoiceprintStyle) {
	try {
		localStorage.setItem(STYLE_KEY, style);
	} catch {
		// 存储不可用时仅本次会话生效
	}
}
