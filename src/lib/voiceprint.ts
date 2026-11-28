/**
 * [INPUT]: 依赖 lib/api 的 api 与 VoiceprintFeatures 类型（由 Rust podcast_core::voiceprint 产出）
 * [OUTPUT]: 导出 VoiceprintStyle、VOICEPRINT_STYLES、DEFAULT_VOICEPRINT_STYLE、isVoiceprintDark、PaintOp、mulberry32、seedOf、paintOps、drawOps、renderVoiceprint、voiceprintPng、renderVoiceprintCover、voiceprintCoverPng、声纹缓存与风格持久化函数
 * [POS]: 声纹画（PRODUCT.md §8.2）的画师与前端缓存层。特征 → 绘制指令（纯函数，可测）→ Canvas 执行
 *        提供三套现代极简声学画风：流光声浪（wave）、星环声纹（halo）、极简音律（spectrum）。
 *        确定性契约：同一特征、画风、尺寸 → 同一指令序列 → 同一像素。随机只来自以特征为种子的 mulberry32，禁用 Math.random
 *        纯画不含文字；当附带标题落款时，Canvas 绘制中文前必先按实际文本调用 document.fonts.load 加载「霞鹜文楷」
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { api, type VoiceprintFeatures } from "./api";

/* ============================== 画风定义 ============================== */

export type VoiceprintStyle = "wave" | "halo" | "spectrum";

export const VOICEPRINT_STYLES: Array<{ id: VoiceprintStyle; label: string }> = [
	{ id: "wave", label: "流光声浪" },
	{ id: "halo", label: "星环声纹" },
	{ id: "spectrum", label: "极简音律" },
];

export const DEFAULT_VOICEPRINT_STYLE: VoiceprintStyle = "wave";

/** 与 Rust voiceprint::NOBODY 一致：此分箱无人说话 */
const NOBODY = 255;

interface VoiceprintPalette {
	dark: boolean;
	bgTop: string;
	bgBottom: string;
	ink: string;
	accents: string[];
}

/* 三套画风配色固定，不跟界面主题走：同一期节目在浅色、深色下导出的画保持一致 */
const PALETTE: Record<VoiceprintStyle, VoiceprintPalette> = {
	wave: {
		dark: false,
		bgTop: "#F7F5F0",
		bgBottom: "#ECE8DF",
		ink: "#1A1D21",
		accents: ["#2B5D82", "#C86240", "#2F7D72", "#6A568C"],
	},
	halo: {
		dark: true,
		bgTop: "#0B0F17",
		bgBottom: "#141B29",
		ink: "#F4F6FA",
		accents: ["#56B4F9", "#F5A642", "#3CD3A0", "#F07AA8"],
	},
	spectrum: {
		dark: false,
		bgTop: "#F6F4EF",
		bgBottom: "#EEEAE2",
		ink: "#191B1F",
		accents: ["#1C1E22", "#C45533", "#316382", "#4B7359"],
	},
};

export function isVoiceprintDark(style: VoiceprintStyle): boolean {
	return PALETTE[style]?.dark ?? false;
}

/* ============================== 绘制指令 ============================== */

/** 绘制指令。坐标是 CSS 像素，已取两位小数，序列化后逐字节可比 */
export type PaintOp =
	| { kind: "fill"; color: string; color2?: string }
	| { kind: "wash"; x: number; y: number; r: number; color: string; alpha: number }
	| {
			kind: "curve";
			points: number[];
			color: string;
			alpha: number;
			fill: boolean;
			fillToY?: number;
			fillAlphaBottom?: number;
			closed?: boolean;
			width: number;
	  }
	| { kind: "ring"; x: number; y: number; r: number; color: string; alpha: number; width: number }
	| { kind: "segments"; points: number[]; color: string; alpha: number; width: number };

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

/* ============================== 音频特征采样工具 ============================== */

const r2 = (value: number) => Math.round(value * 100) / 100;

function smooth(values: number[], radius: number): number[] {
	return values.map((_, index) => {
		let sum = 0;
		let weightSum = 0;
		for (let k = index - radius; k <= index + radius; k++) {
			if (k < 0 || k >= values.length) continue;
			const w = radius + 1 - Math.abs(k - index);
			sum += values[k] * w;
			weightSum += w;
		}
		return weightSum > 0 ? sum / weightSum : 0;
	});
}

function sampleSeries(values: number[], t: number): number {
	if (values.length === 0) return 0;
	if (values.length === 1) return values[0];
	const clamped = Math.max(0, Math.min(1, t));
	const pos = clamped * (values.length - 1);
	const i0 = Math.floor(pos);
	const i1 = Math.min(values.length - 1, i0 + 1);
	const frac = pos - i0;
	return values[i0] * (1 - frac) + values[i1] * frac;
}

function pitchCentroid(pitch: number[]): number {
	if (pitch.length === 0) return 0.5;
	let num = 0;
	let den = 0;
	for (let i = 0; i < pitch.length; i++) {
		num += (i / Math.max(1, pitch.length - 1)) * pitch[i];
		den += pitch[i];
	}
	return den > 0 ? num / den : 0.5;
}

/* ============================== 1. 流光声浪（Wave · 丝绸谐波曲面） ============================== */

function paintWave(f: VoiceprintFeatures, w: number, h: number, rand: () => number): PaintOp[] {
	const { bgTop, bgBottom, accents } = PALETTE.wave;
	const ops: PaintOp[] = [{ kind: "fill", color: bgTop, color2: bgBottom }];
	const bins = f.energy.length;
	if (bins === 0) return ops;

	const unit = Math.min(w, h);
	const env = smooth(smooth(f.energy, 3), 2);
	const pSmooth = smooth(f.pitch.length > 0 ? f.pitch : [0.4, 0.7, 0.5], 2);
	const pMax = Math.max(1e-5, ...pSmooth);
	const centroid = pitchCentroid(f.pitch);
	const speakerCount = Math.max(1, Math.min(3, f.speakers || 1));

	// 柔和画廊环境光（两团大半径低饱和漫反射，干净不浑浊）
	ops.push({
		kind: "wash",
		x: r2(w * (0.22 + centroid * 0.2)),
		y: r2(h * 0.28),
		r: r2(unit * 0.68),
		color: accents[0],
		alpha: 0.12,
	});
	ops.push({
		kind: "wash",
		x: r2(w * (0.76 - centroid * 0.14)),
		y: r2(h * 0.72),
		r: r2(unit * 0.64),
		color: accents[1],
		alpha: 0.11,
	});

	// 三层半透明渐变声浪丝带（由能量包络 + 音高谐波共同塑形）
	const steps = 42;
	const layers = Math.max(3, speakerCount + 1);
	for (let layer = 0; layer < layers; layer++) {
		const ratio = layer / Math.max(1, layers - 1);
		const color = accents[layer % accents.length];
		const baseY = h * (0.34 + ratio * 0.26);
		const amp = h * (0.19 - ratio * 0.03);
		const phase = rand() * Math.PI * 2;
		const freq = 1.6 + ratio * 1.1 + centroid * 0.8;
		const pts: number[] = [];

		for (let s = 0; s <= steps; s++) {
			const t = s / steps;
			const x = -w * 0.03 + t * w * 1.06;
			const e = sampleSeries(env, t);
			const p = sampleSeries(pSmooth, (t * 0.85 + ratio * 0.15) % 1) / pMax;
			const window = 0.35 + 0.65 * Math.sin(t * Math.PI);
			const harmonic = Math.sin(t * Math.PI * freq + phase) * 0.45 + Math.cos(t * Math.PI * (freq * 1.5) - phase * 0.7) * 0.22;
			const y = baseY - (e * 0.68 + p * 0.24) * amp * window + harmonic * amp * 0.36;
			pts.push(r2(x), r2(y));
		}

		// 柔和垂直渐隐填充丝带
		ops.push({
			kind: "curve",
			points: pts,
			color,
			alpha: r2(0.14 + (1 - ratio) * 0.06),
			fill: true,
			fillToY: r2(h),
			fillAlphaBottom: 0.0,
			width: 0,
		});

		// 精细谐波光丝（每层叠加 3 条相移游丝，呈现高端莫尔丝绸质感）
		for (let fIdx = 0; fIdx < 3; fIdx++) {
			const offset = (fIdx - 1) * unit * 0.016;
			const linePts: number[] = [];
			for (let k = 0; k < pts.length; k += 2) {
				const t = k / Math.max(2, pts.length - 2);
				const drift = Math.sin(t * Math.PI * 2 + fIdx * 1.3 + layer) * unit * 0.012;
				linePts.push(pts[k], r2(pts[k + 1] + offset + drift));
			}
			ops.push({
				kind: "curve",
				points: linePts,
				color,
				alpha: r2(fIdx === 1 ? 0.46 : 0.2),
				fill: false,
				width: r2(unit * (fIdx === 1 ? 0.003 : 0.0014)),
			});
		}
	}

	return ops;
}

/* ============================== 2. 星环声纹（Halo · 精密极坐标声环） ============================== */

function paintHalo(f: VoiceprintFeatures, w: number, h: number, rand: () => number): PaintOp[] {
	const { bgTop, bgBottom, accents } = PALETTE.halo;
	const ops: PaintOp[] = [{ kind: "fill", color: bgTop, color2: bgBottom }];
	const bins = f.energy.length;
	if (bins === 0) return ops;

	const unit = Math.min(w, h);
	const cx = w / 2;
	const cy = h / 2;
	const env = smooth(f.energy, 1);
	const centroid = pitchCentroid(f.pitch);
	const innerR = unit * 0.21;
	const maxBar = unit * 0.19;

	// 深空中心柔光
	ops.push({
		kind: "wash",
		x: r2(cx - unit * 0.04),
		y: r2(cy - unit * 0.04),
		r: r2(unit * 0.56),
		color: accents[0],
		alpha: 0.2,
	});
	ops.push({
		kind: "wash",
		x: r2(cx + unit * 0.08),
		y: r2(cy + unit * 0.06),
		r: r2(unit * 0.42),
		color: accents[1],
		alpha: 0.12,
	});

	// 两条极细精密轨道参考环
	ops.push({ kind: "ring", x: r2(cx), y: r2(cy), r: r2(innerR * 0.94), color: "#FFFFFF", alpha: 0.12, width: r2(unit * 0.0014) });
	ops.push({ kind: "ring", x: r2(cx), y: r2(cy), r: r2(innerR + maxBar * 0.72), color: "#FFFFFF", alpha: 0.07, width: r2(unit * 0.0012) });

	// 内圈音高封闭平滑谐波环
	const pSmooth = smooth(f.pitch.length > 0 ? f.pitch : [0.5, 0.5, 0.5], 1);
	const pMax = Math.max(1e-5, ...pSmooth);
	const innerLoop: number[] = [];
	const loopSteps = 36;
	const loopPhase = rand() * Math.PI * 2;
	for (let s = 0; s < loopSteps; s++) {
		const angle = (s / loopSteps) * Math.PI * 2 - Math.PI / 2;
		const pVal = sampleSeries(pSmooth, s / loopSteps) / pMax;
		const r = innerR * (0.58 + pVal * 0.24 + Math.sin(angle * 3 + loopPhase) * 0.04);
		innerLoop.push(r2(cx + Math.cos(angle) * r), r2(cy + Math.sin(angle) * r));
	}
	ops.push({
		kind: "curve",
		points: innerLoop,
		color: accents[0],
		alpha: 0.34,
		fill: false,
		closed: true,
		width: r2(unit * 0.0022),
	});

	// 72 根极坐标胶囊声纹针（按说话人着色，能量映射长度与亮度）
	const rays = 72;
	const barWidth = r2(Math.max(1.2, unit * 0.0068));
	const buckets = new Map<string, { color: string; alpha: number; points: number[] }>();

	for (let i = 0; i < rays; i++) {
		const t = i / rays;
		const srcIdx = Math.min(bins - 1, Math.floor(t * bins));
		const who = f.turns[srcIdx];
		const energy = sampleSeries(env, t);
		const active = who !== NOBODY && energy > 0.04;
		const angle = t * Math.PI * 2 - Math.PI / 2;
		const outLen = active ? unit * 0.022 + Math.pow(energy, 0.85) * maxBar : unit * 0.012;
		const inLen = active ? unit * 0.012 + energy * unit * 0.024 : unit * 0.006;

		const r0 = innerR - inLen;
		const r1 = innerR + outLen;
		const x0 = r2(cx + Math.cos(angle) * r0);
		const y0 = r2(cy + Math.sin(angle) * r0);
		const x1 = r2(cx + Math.cos(angle) * r1);
		const y1 = r2(cy + Math.sin(angle) * r1);

		const color = active ? accents[who % accents.length] : "#94A3B8";
		const alphaTier = active ? (energy > 0.55 ? 0.92 : 0.64) : 0.22;
		const key = `${color}@${alphaTier}`;
		const bucket = buckets.get(key) ?? { color, alpha: alphaTier, points: [] };
		bucket.points.push(x0, y0, x1, y1);
		buckets.set(key, bucket);
	}

	for (const bucket of buckets.values()) {
		ops.push({
			kind: "segments",
			points: bucket.points,
			color: bucket.color,
			alpha: bucket.alpha,
			width: barWidth,
		});
	}

	// 音高质心小星点（克制单点呼应）
	const starAngle = centroid * Math.PI * 2 - Math.PI / 2;
	const starR = innerR + maxBar * 0.72;
	ops.push({
		kind: "wash",
		x: r2(cx + Math.cos(starAngle) * starR),
		y: r2(cy + Math.sin(starAngle) * starR),
		r: r2(unit * 0.028),
		color: accents[1],
		alpha: 0.75,
	});

	return ops;
}

/* ============================== 3. 极简音律（Spectrum · 博朗极简胶囊频谱） ============================== */

function paintSpectrum(f: VoiceprintFeatures, w: number, h: number, rand: () => number): PaintOp[] {
	const { bgTop, bgBottom, ink, accents } = PALETTE.spectrum;
	const ops: PaintOp[] = [{ kind: "fill", color: bgTop, color2: bgBottom }];
	const bins = f.energy.length;
	if (bins === 0) return ops;

	const unit = Math.min(w, h);
	const env = smooth(f.energy, 1);
	const padX = w * 0.11;
	const usableW = w - padX * 2;
	const midY = h * 0.5;

	// 极淡暖光托底，让纸面具有层次感
	ops.push({
		kind: "wash",
		x: r2(w * 0.5),
		y: r2(midY),
		r: r2(unit * 0.62),
		color: accents[1],
		alpha: 0.06,
	});

	// 精密中轴地平线
	ops.push({
		kind: "segments",
		points: [r2(padX * 0.7), r2(midY), r2(w - padX * 0.7), r2(midY)],
		color: ink,
		alpha: 0.12,
		width: r2(Math.max(1, unit * 0.0014)),
	});

	// 柔和音高包络线：在胶囊频谱背后优雅起伏
	const pSmooth = smooth(f.pitch.length > 0 ? f.pitch : [0.3, 0.6, 0.3], 2);
	const pMax = Math.max(1e-5, ...pSmooth);
	const pitchPts: number[] = [];
	const phase = rand() * Math.PI;
	for (let s = 0; s <= 32; s++) {
		const t = s / 32;
		const x = padX + t * usableW;
		const p = sampleSeries(pSmooth, t) / pMax;
		const envFade = Math.sin(t * Math.PI);
		const y = midY - (p - 0.38) * h * 0.32 * envFade + Math.sin(t * Math.PI * 2 + phase) * h * 0.025;
		pitchPts.push(r2(x), r2(y));
	}
	ops.push({
		kind: "curve",
		points: pitchPts,
		color: accents[2],
		alpha: 0.28,
		fill: false,
		width: r2(Math.max(1, unit * 0.0022)),
	});

	// 44 根对称圆头胶囊声柱（左右自然收束，无杂乱锯齿）
	const bars = 44;
	const step = usableW / Math.max(1, bars - 1);
	const barW = r2(Math.max(1.5, Math.min(step * 0.44, unit * 0.0115)));
	const maxHalfH = h * 0.3;
	const buckets = new Map<string, { color: string; alpha: number; points: number[] }>();

	for (let i = 0; i < bars; i++) {
		const t = bars > 1 ? i / (bars - 1) : 0.5;
		const srcIdx = Math.min(bins - 1, Math.floor(t * bins));
		const who = f.turns[srcIdx];
		const energy = sampleSeries(env, t);
		const active = who !== NOBODY && energy > 0.05;
		// 柔和窗函数：两端微收，中段舒展
		const taper = 0.42 + 0.58 * Math.sin(t * Math.PI);
		const halfH = active ? Math.max(barW * 0.7, Math.pow(energy, 0.85) * maxHalfH * taper) : barW * 0.32;
		const x = r2(padX + i * step);
		const y0 = r2(midY - halfH);
		const y1 = r2(midY + halfH);

		const color = active ? accents[who % accents.length] : ink;
		const alpha = active ? (energy > 0.55 ? 0.9 : 0.68) : 0.16;
		const key = `${color}@${alpha}`;
		const bucket = buckets.get(key) ?? { color, alpha, points: [] };
		bucket.points.push(x, y0, x, y1);
		buckets.set(key, bucket);
	}

	for (const bucket of buckets.values()) {
		ops.push({
			kind: "segments",
			points: bucket.points,
			color: bucket.color,
			alpha: bucket.alpha,
			width: barW,
		});
	}

	return ops;
}

/* ============================== 入口与 Canvas 执行 ============================== */

/** 特征 → 绘制指令。纯函数：同输入同输出 */
export function paintOps(features: VoiceprintFeatures, style: VoiceprintStyle, width: number, height: number): PaintOp[] {
	const rand = mulberry32(seedOf(features, style));
	if (style === "halo") return paintHalo(features, width, height, rand);
	if (style === "spectrum") return paintSpectrum(features, width, height, rand);
	return paintWave(features, width, height, rand);
}

function rgba(hex: string, alpha: number): string {
	const value = Number.parseInt(hex.slice(1), 16);
	return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
}

/** Canvas 执行所需的最小接口，便于单测用记录器替身 */
export type PaintContext = Pick<
	CanvasRenderingContext2D,
	| "save"
	| "restore"
	| "fillRect"
	| "beginPath"
	| "moveTo"
	| "lineTo"
	| "quadraticCurveTo"
	| "closePath"
	| "fill"
	| "stroke"
	| "arc"
	| "createLinearGradient"
	| "createRadialGradient"
	| "fillStyle"
	| "strokeStyle"
	| "lineWidth"
	| "globalAlpha"
	| "lineCap"
	| "lineJoin"
>;

function traceSmoothCurve(ctx: PaintContext, points: number[], closed = false) {
	if (points.length < 4) return;
	if (closed && points.length >= 6) {
		const n = points.length / 2;
		const lastX = points[(n - 1) * 2];
		const lastY = points[(n - 1) * 2 + 1];
		const firstX = points[0];
		const firstY = points[1];
		ctx.moveTo((lastX + firstX) / 2, (lastY + firstY) / 2);
		for (let i = 0; i < n; i++) {
			const cx = points[i * 2];
			const cy = points[i * 2 + 1];
			const nx = points[((i + 1) % n) * 2];
			const ny = points[((i + 1) % n) * 2 + 1];
			ctx.quadraticCurveTo(cx, cy, (cx + nx) / 2, (cy + ny) / 2);
		}
		ctx.closePath();
		return;
	}
	ctx.moveTo(points[0], points[1]);
	if (points.length === 4) {
		ctx.lineTo(points[2], points[3]);
		return;
	}
	for (let i = 2; i < points.length - 2; i += 2) {
		const mx = (points[i] + points[i + 2]) / 2;
		const my = (points[i + 1] + points[i + 3]) / 2;
		ctx.quadraticCurveTo(points[i], points[i + 1], mx, my);
	}
	ctx.lineTo(points[points.length - 2], points[points.length - 1]);
}

export function drawOps(ctx: PaintContext, ops: PaintOp[], width: number, height: number) {
	for (const op of ops) {
		ctx.save();
		switch (op.kind) {
			case "fill":
				if (op.color2) {
					const grad = ctx.createLinearGradient(0, 0, 0, height);
					grad.addColorStop(0, op.color);
					grad.addColorStop(1, op.color2);
					ctx.fillStyle = grad;
				} else {
					ctx.fillStyle = op.color;
				}
				ctx.fillRect(0, 0, width, height);
				break;
			case "wash": {
				const gradient = ctx.createRadialGradient(op.x, op.y, 0, op.x, op.y, Math.max(0.01, op.r));
				gradient.addColorStop(0, rgba(op.color, op.alpha));
				gradient.addColorStop(0.55, rgba(op.color, op.alpha * 0.35));
				gradient.addColorStop(1, rgba(op.color, 0));
				ctx.fillStyle = gradient;
				ctx.beginPath();
				ctx.arc(op.x, op.y, Math.max(0.01, op.r), 0, Math.PI * 2);
				ctx.fill();
				break;
			}
			case "ring":
				ctx.globalAlpha = op.alpha;
				ctx.strokeStyle = op.color;
				ctx.lineWidth = Math.max(0.5, op.width);
				ctx.beginPath();
				ctx.arc(op.x, op.y, Math.max(0.5, op.r), 0, Math.PI * 2);
				ctx.stroke();
				break;
			case "curve": {
				if (op.points.length < 4) break;
				ctx.lineCap = "round";
				ctx.lineJoin = "round";
				ctx.beginPath();
				traceSmoothCurve(ctx, op.points, op.closed);
				if (op.fill) {
					if (op.fillToY !== undefined) {
						ctx.lineTo(op.points[op.points.length - 2], op.fillToY);
						ctx.lineTo(op.points[0], op.fillToY);
						ctx.closePath();
						const minY = op.points.reduce((best, val, idx) => (idx % 2 === 1 ? Math.min(best, val) : best), op.fillToY);
						const grad = ctx.createLinearGradient(0, minY, 0, op.fillToY);
						grad.addColorStop(0, rgba(op.color, op.alpha));
						grad.addColorStop(1, rgba(op.color, op.fillAlphaBottom ?? 0));
						ctx.fillStyle = grad;
					} else {
						ctx.globalAlpha = op.alpha;
						ctx.fillStyle = op.color;
					}
					ctx.fill();
				} else {
					ctx.globalAlpha = op.alpha;
					ctx.strokeStyle = op.color;
					ctx.lineWidth = Math.max(0.5, op.width);
					ctx.stroke();
				}
				break;
			}
			case "segments": {
				ctx.globalAlpha = op.alpha;
				ctx.lineCap = "round";
				ctx.lineJoin = "round";
				ctx.beginPath();
				for (let i = 0; i + 3 < op.points.length; i += 4) {
					ctx.moveTo(op.points[i], op.points[i + 1]);
					ctx.lineTo(op.points[i + 2], op.points[i + 3]);
				}
				ctx.strokeStyle = op.color;
				ctx.lineWidth = Math.max(0.6, op.width);
				ctx.stroke();
				break;
			}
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

	const pal = PALETTE[style] ?? PALETTE.wave;
	const bandH = Math.round(height * 0.25);
	ctx.save();
	ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
	const veil = ctx.createLinearGradient(0, height - bandH, 0, height);
	veil.addColorStop(0, rgba(pal.bgBottom, 0));
	veil.addColorStop(0.45, rgba(pal.bgBottom, 0.78));
	veil.addColorStop(1, rgba(pal.bgBottom, 0.94));
	ctx.fillStyle = veil;
	ctx.fillRect(0, height - bandH, width, bandH);

	const padX = Math.round(unit * 0.065);
	const padY = Math.round(unit * 0.058);
	ctx.fillStyle = pal.ink;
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
	return value === "wave" || value === "halo" || value === "spectrum";
}

export function storedVoiceprintStyle(): VoiceprintStyle {
	try {
		const raw = localStorage.getItem(STYLE_KEY);
		if (isVoiceprintStyle(raw)) return raw;
		// 平滑迁移旧版声纹画风偏好
		if (raw === "contour") return "halo";
		if (raw === "seal") return "spectrum";
	} catch {
		// 存储不可用时回落到默认流光声浪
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
