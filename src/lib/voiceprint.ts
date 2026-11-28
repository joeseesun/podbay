/**
 * [INPUT]: 依赖 lib/api 的 api 与 VoiceprintFeatures 类型（由 Rust podcast_core::voiceprint 产出）
 * [OUTPUT]: 导出 VoiceprintStyle、VOICEPRINT_STYLES、DEFAULT_VOICEPRINT_STYLE、TexturePalette、isVoiceprintDark、fallbackTextureFeatures、PaintOp、mulberry32、seedOf、paintOps、drawOps、renderVoiceprint、voiceprintPng、renderVoiceprintCover、voiceprintCoverPng、纹理特征缓存与偏好持久化函数
 * [POS]: 出版级背景纹理（原声纹画，PRODUCT.md §8.2）的纯渲染指令生成与缓存层。特征 → 绘制指令（纯函数，可测）→ Canvas 执行。
 *        提供四套现代杂志/出版级背景纹理：流光丝绸（wave）、弥散光影（mesh）、长虹玻璃（glass）、印刷纸纹（paper）；
 *        支持可选 TexturePalette 覆盖，让封面工作室的纹理跟随当前色板与自定义取色动态生成；
 *        确定性契约：同一特征、纹理、尺寸与色板 → 同一指令序列 → 同一像素。随机只来自 mulberry32，禁用 Math.random。
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { api, type VoiceprintFeatures } from "./api";

/* ============================== 背景纹理风格 ============================== */

export type VoiceprintStyle = "wave" | "mesh" | "glass" | "paper";

export const VOICEPRINT_STYLES: Array<{ id: VoiceprintStyle; label: string }> = [
	{ id: "wave", label: "流光丝绸" },
	{ id: "mesh", label: "弥散光影" },
	{ id: "glass", label: "长虹玻璃" },
	{ id: "paper", label: "印刷纸纹" },
];

export const DEFAULT_VOICEPRINT_STYLE: VoiceprintStyle = "wave";

export interface TexturePalette {
	dark: boolean;
	bgTop: string;
	bgBottom: string;
	ink: string;
	accents: string[];
}

/* 节目库作品墙与独立导出时的默认画廊配色（封面工作室则会传入当前封面色板动态适配） */
const DEFAULT_PALETTE: Record<VoiceprintStyle, TexturePalette> = {
	wave: {
		dark: false,
		bgTop: "#F7F5F0",
		bgBottom: "#ECE8DF",
		ink: "#1A1D21",
		accents: ["#2B5D82", "#C86240", "#2F7D72", "#6A568C"],
	},
	mesh: {
		dark: false,
		bgTop: "#F5F4F8",
		bgBottom: "#EAEBF3",
		ink: "#191B22",
		accents: ["#3E68B0", "#D97B59", "#4B8E82", "#8B6FC2"],
	},
	glass: {
		dark: false,
		bgTop: "#F1EEE8",
		bgBottom: "#E6E0D6",
		ink: "#1C1B19",
		accents: ["#C96B43", "#2D6386", "#5E7B6A", "#B58A4A"],
	},
	paper: {
		dark: false,
		bgTop: "#F6F1E7",
		bgBottom: "#ECE4D5",
		ink: "#1B1814",
		accents: ["#B85B3C", "#48697B", "#7A6A53", "#58705E"],
	},
};

export function isVoiceprintDark(style: VoiceprintStyle, palette?: TexturePalette): boolean {
	return (palette ?? DEFAULT_PALETTE[style] ?? DEFAULT_PALETTE.wave).dark;
}

/** 未录音或无音频特征时的确定性温和占位特征，确保背景纹理随时可用 */
export function fallbackTextureFeatures(seedText: string): VoiceprintFeatures {
	let hash = 2166136261;
	for (let i = 0; i < seedText.length; i++) {
		hash ^= seedText.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	const rand = mulberry32(hash >>> 0);
	const phase = rand() * Math.PI * 2;
	const energy = Array.from({ length: 64 }, (_, i) => {
		const t = i / 63;
		const v = 0.34 + 0.36 * Math.sin(t * Math.PI * 2.2 + phase) + 0.14 * Math.cos(t * Math.PI * 4.5 - phase);
		return Number(Math.max(0.08, Math.min(0.95, v)).toFixed(3));
	});
	const turns = Array.from({ length: 64 }, (_, i) => Math.floor(i / 16) % 2);
	const pitch = Array.from({ length: 16 }, (_, i) => Number((0.04 + 0.08 * Math.sin((i / 15) * Math.PI + phase * 0.4) ** 2).toFixed(3)));
	return { duration: 1200, speakers: 2, switches: 12, energy, turns, pitch };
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
	| { kind: "flute"; x: number; y: number; w: number; h: number; stops: Array<[number, string, number]> }
	| { kind: "beam"; points: number[]; x0: number; y0: number; x1: number; y1: number; color: string; alpha: number }
	| { kind: "dots"; points: number[]; color: string; alpha: number }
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

/** 特征 + 纹理风格的 FNV-1a 指纹。特征取三位小数，抹掉浮点噪声 */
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

/* ============================== 特征平滑工具 ============================== */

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

/* ============================== 1. 流光丝绸（Wave · 丝绸谐波曲面） ============================== */

function paintWave(f: VoiceprintFeatures, pal: TexturePalette, w: number, h: number, rand: () => number): PaintOp[] {
	const { dark, bgTop, bgBottom, accents } = pal;
	const ops: PaintOp[] = [{ kind: "fill", color: bgTop, color2: bgBottom }];
	if (f.energy.length === 0) return ops;

	const unit = Math.min(w, h);
	const env = smooth(smooth(f.energy, 3), 2);
	const pSmooth = smooth(f.pitch.length > 0 ? f.pitch : [0.4, 0.7, 0.5], 2);
	const pMax = Math.max(1e-5, ...pSmooth);
	const centroid = pitchCentroid(f.pitch);
	const speakerCount = Math.max(1, Math.min(3, f.speakers || 1));

	// 两团柔和画廊环境光
	ops.push({
		kind: "wash",
		x: r2(w * (0.22 + centroid * 0.18)),
		y: r2(h * 0.28),
		r: r2(unit * 0.72),
		color: accents[0],
		alpha: dark ? 0.2 : 0.12,
	});
	ops.push({
		kind: "wash",
		x: r2(w * (0.76 - centroid * 0.14)),
		y: r2(h * 0.74),
		r: r2(unit * 0.66),
		color: accents[1 % accents.length],
		alpha: dark ? 0.16 : 0.11,
	});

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
			const win = 0.35 + 0.65 * Math.sin(t * Math.PI);
			const harmonic = Math.sin(t * Math.PI * freq + phase) * 0.45 + Math.cos(t * Math.PI * (freq * 1.5) - phase * 0.7) * 0.22;
			const y = baseY - (e * 0.68 + p * 0.24) * amp * win + harmonic * amp * 0.36;
			pts.push(r2(x), r2(y));
		}

		ops.push({
			kind: "curve",
			points: pts,
			color,
			alpha: r2((dark ? 0.2 : 0.14) + (1 - ratio) * 0.06),
			fill: true,
			fillToY: r2(h),
			fillAlphaBottom: 0,
			width: 0,
		});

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
				alpha: r2(fIdx === 1 ? (dark ? 0.5 : 0.44) : dark ? 0.22 : 0.18),
				fill: false,
				width: r2(unit * (fIdx === 1 ? 0.0028 : 0.0014)),
			});
		}
	}

	return ops;
}

/* ============================== 2. 弥散光影（Mesh · Apple/Linear 多点柔光氛围） ============================== */

function paintMesh(f: VoiceprintFeatures, pal: TexturePalette, w: number, h: number, rand: () => number): PaintOp[] {
	const { dark, bgTop, bgBottom, ink, accents } = pal;
	const ops: PaintOp[] = [{ kind: "fill", color: bgTop, color2: bgBottom }];
	if (f.energy.length === 0) return ops;

	const unit = Math.min(w, h);
	const centroid = pitchCentroid(f.pitch);
	const avgEnergy = f.energy.reduce((a, b) => a + b, 0) / Math.max(1, f.energy.length);

	// 5 个黄金分割错落弥散光团，营造立体空气感而不抢文字焦点
	const anchors: Array<[number, number, number, string, number]> = [
		[0.16 + centroid * 0.14 + (rand() - 0.5) * 0.08, 0.18 + (rand() - 0.5) * 0.08, 0.82, accents[0], dark ? 0.36 : 0.25],
		[0.84 - centroid * 0.12 + (rand() - 0.5) * 0.08, 0.24 + (rand() - 0.5) * 0.1, 0.74, accents[1 % accents.length], dark ? 0.3 : 0.22],
		[0.72 + (rand() - 0.5) * 0.12, 0.82 + (rand() - 0.5) * 0.08, 0.8, accents[2 % accents.length], dark ? 0.26 : 0.19],
		[0.24 + (rand() - 0.5) * 0.1, 0.78 + (rand() - 0.5) * 0.08, 0.66, accents[3 % accents.length], dark ? 0.2 : 0.15],
		[0.5 + (rand() - 0.5) * 0.14, 0.46 + (avgEnergy - 0.4) * 0.12, 0.58, dark ? "#FFFFFF" : "#FFFDF8", dark ? 0.09 : 0.38],
	];

	for (const [ax, ay, ar, color, alpha] of anchors) {
		ops.push({
			kind: "wash",
			x: r2(w * ax),
			y: r2(h * ay),
			r: r2(unit * ar),
			color,
			alpha: r2(alpha),
		});
	}

	// 一条极淡的柔雾地平光弧，增加画面秩序
	const arcPts: number[] = [];
	const steps = 28;
	const phase = rand() * Math.PI * 2;
	for (let s = 0; s <= steps; s++) {
		const t = s / steps;
		const x = -w * 0.02 + t * w * 1.04;
		const y = h * (0.56 + Math.sin(t * Math.PI * 1.4 + phase) * 0.12);
		arcPts.push(r2(x), r2(y));
	}
	ops.push({
		kind: "curve",
		points: arcPts,
		color: dark ? "#FFFFFF" : ink,
		alpha: dark ? 0.09 : 0.06,
		fill: false,
		width: r2(unit * 0.002),
	});

	// 细腻防色带微颗粒
	const grainCount = Math.min(260, Math.max(48, Math.round(unit * 0.22)));
	const dotPts: number[] = [];
	const dotSize = r2(Math.max(1, unit * 0.0018));
	for (let i = 0; i < grainCount; i++) {
		dotPts.push(r2(rand() * w), r2(rand() * h), dotSize);
	}
	ops.push({ kind: "dots", points: dotPts, color: dark ? "#FFFFFF" : ink, alpha: dark ? 0.045 : 0.035 });

	return ops;
}

/* ============================== 3. 长虹玻璃（Glass · 建筑竖向磨砂玻璃折射） ============================== */

function paintGlass(f: VoiceprintFeatures, pal: TexturePalette, w: number, h: number, rand: () => number): PaintOp[] {
	const { dark, bgTop, bgBottom, ink, accents } = pal;
	const ops: PaintOp[] = [{ kind: "fill", color: bgTop, color2: bgBottom }];
	if (f.energy.length === 0) return ops;

	const unit = Math.min(w, h);
	const centroid = pitchCentroid(f.pitch);
	const env = smooth(f.energy, 3);

	// 玻璃背后的柔和折射色光（高层次大光斑 + 柔和斜向流光）
	ops.push({
		kind: "wash",
		x: r2(w * (0.28 + centroid * 0.22)),
		y: r2(h * 0.34),
		r: r2(unit * 0.72),
		color: accents[0],
		alpha: dark ? 0.44 : 0.32,
	});
	ops.push({
		kind: "wash",
		x: r2(w * (0.74 - centroid * 0.16)),
		y: r2(h * 0.68),
		r: r2(unit * 0.68),
		color: accents[1 % accents.length],
		alpha: dark ? 0.38 : 0.28,
	});
	ops.push({
		kind: "wash",
		x: r2(w * (0.52 + (rand() - 0.5) * 0.2)),
		y: r2(h * 0.18),
		r: r2(unit * 0.48),
		color: accents[2 % accents.length],
		alpha: dark ? 0.24 : 0.18,
	});

	// 背后一条温和斜向光带，被玻璃竖棱折射出细腻明暗层次
	const tilt = (rand() - 0.5) * 0.18;
	ops.push({
		kind: "beam",
		points: [
			r2(w * (0.1 + tilt)),
			0,
			r2(w * (0.64 + tilt)),
			0,
			r2(w * (0.94 + tilt)),
			h,
			r2(w * (0.34 + tilt)),
			h,
		],
		x0: 0,
		y0: 0,
		x1: w,
		y1: h,
		color: dark ? "#FFFFFF" : accents[0],
		alpha: dark ? 0.11 : 0.09,
	});

	// 建筑级竖向长虹玻璃棱柱（24–28 根，小图清晰、大图精致）
	const flutes = w >= 600 ? 28 : 16;
	const ribW = w / flutes;
	const highlight = "#FFFFFF";
	const shadow = dark ? "#000000" : ink;

	for (let i = 0; i < flutes; i++) {
		const t = i / Math.max(1, flutes - 1);
		const e = sampleSeries(env, t);
		const x = r2(i * ribW);
		const rw = r2(ribW + 0.6);
		const sheen = r2((dark ? 0.1 : 0.24) + e * (dark ? 0.05 : 0.12));
		const depth = r2((dark ? 0.26 : 0.085) + (1 - e) * 0.03);
		const tintAlpha = r2(0.03 + e * 0.045);

		ops.push({
			kind: "flute",
			x,
			y: 0,
			w: rw,
			h: r2(h),
			stops: [
				[0, highlight, sheen],
				[0.14, highlight, r2(sheen * 0.35)],
				[0.48, accents[i % 2 === 0 ? 0 : 1 % accents.length], tintAlpha],
				[0.84, shadow, r2(depth * 0.35)],
				[1, shadow, depth],
			],
		});
	}

	return ops;
}

/* ============================== 4. 印刷纸纹（Paper · 艺术纸微粒 + 建筑斜向窗影） ============================== */

function paintPaper(f: VoiceprintFeatures, pal: TexturePalette, w: number, h: number, rand: () => number): PaintOp[] {
	const { dark, bgTop, bgBottom, ink, accents } = pal;
	const ops: PaintOp[] = [{ kind: "fill", color: bgTop, color2: bgBottom }];
	if (f.energy.length === 0) return ops;

	const unit = Math.min(w, h);
	const centroid = pitchCentroid(f.pitch);
	const shift = (centroid - 0.5) * 0.14 + (rand() - 0.5) * 0.06;

	// 纸面温润边缘暗角呼吸感
	ops.push({
		kind: "wash",
		x: r2(w * (0.76 + shift)),
		y: r2(h * 0.22),
		r: r2(unit * 0.85),
		color: dark ? accents[0] : "#FFFDF6",
		alpha: dark ? 0.16 : 0.42,
	});
	ops.push({
		kind: "wash",
		x: r2(w * 0.22),
		y: r2(h * 0.84),
		r: r2(unit * 0.78),
		color: accents[0],
		alpha: dark ? 0.12 : 0.08,
	});

	// 午后斜向建筑窗影柔光（三层叠柔，像阳光洒在精装书封上）
	const beamColor = dark ? "#FFFFFF" : "#FFFDF7";
	for (const [spread, alpha] of [
		[0.06, dark ? 0.045 : 0.14],
		[0.02, dark ? 0.055 : 0.16],
	] as const) {
		ops.push({
			kind: "beam",
			points: [
				r2(w * (0.44 + shift - spread)),
				0,
				r2(w * (0.92 + shift + spread)),
				0,
				r2(w * (0.42 + shift + spread)),
				h,
				r2(w * (-0.04 + shift - spread)),
				h,
			],
			x0: r2(w * 0.8),
			y0: 0,
			x1: r2(w * 0.2),
			y1: h,
			color: beamColor,
			alpha,
		});
	}

	// 细微艺术纸纤维短丝（极克制，保留触感不脏画面）
	const fiberCount = Math.min(48, Math.max(12, Math.round(unit * 0.04)));
	const fiberPts: number[] = [];
	for (let i = 0; i < fiberCount; i++) {
		const fx = rand() * w;
		const fy = rand() * h;
		const ang = rand() * Math.PI;
		const len = unit * (0.012 + rand() * 0.024);
		fiberPts.push(r2(fx), r2(fy), r2(fx + Math.cos(ang) * len), r2(fy + Math.sin(ang) * len));
	}
	ops.push({
		kind: "segments",
		points: fiberPts,
		color: dark ? "#FFFFFF" : ink,
		alpha: dark ? 0.04 : 0.038,
		width: r2(Math.max(0.6, unit * 0.001)),
	});

	// 细密印刷微颗粒（深浅双层，消解纯色数码塑料感）
	const grainCount = Math.min(520, Math.max(90, Math.round(unit * 0.45)));
	const darkDots: number[] = [];
	const lightDots: number[] = [];
	const dotSize = r2(Math.max(1, unit * 0.0017));
	for (let i = 0; i < grainCount; i++) {
		const gx = r2(rand() * w);
		const gy = r2(rand() * h);
		if (i % 2 === 0) darkDots.push(gx, gy, dotSize);
		else lightDots.push(gx, gy, dotSize);
	}
	ops.push({ kind: "dots", points: darkDots, color: dark ? "#000000" : ink, alpha: dark ? 0.14 : 0.048 });
	ops.push({ kind: "dots", points: lightDots, color: "#FFFFFF", alpha: dark ? 0.05 : 0.16 });

	return ops;
}

/* ============================== 入口与 Canvas 执行 ============================== */

/** 特征 → 绘制指令。纯函数：同输入同输出，支持可选色板覆盖 */
export function paintOps(
	features: VoiceprintFeatures,
	style: VoiceprintStyle,
	width: number,
	height: number,
	palette?: TexturePalette,
): PaintOp[] {
	const pal = palette ?? DEFAULT_PALETTE[style] ?? DEFAULT_PALETTE.wave;
	const rand = mulberry32(seedOf(features, style));
	if (style === "mesh") return paintMesh(features, pal, width, height, rand);
	if (style === "glass") return paintGlass(features, pal, width, height, rand);
	if (style === "paper") return paintPaper(features, pal, width, height, rand);
	return paintWave(features, pal, width, height, rand);
}

function rgba(hex: string, alpha: number): string {
	const clean = hex.trim().replace(/^#/, "");
	if (clean.length === 3) {
		const r = Number.parseInt(clean[0] + clean[0], 16);
		const g = Number.parseInt(clean[1] + clean[1], 16);
		const b = Number.parseInt(clean[2] + clean[2], 16);
		return `rgba(${r}, ${g}, ${b}, ${alpha})`;
	}
	const value = Number.parseInt(clean.slice(0, 6), 16);
	if (Number.isNaN(value)) return `rgba(24, 22, 19, ${alpha})`;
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
			case "flute": {
				const grad = ctx.createLinearGradient(op.x, op.y, op.x + op.w, op.y);
				for (const [offset, color, alpha] of op.stops) {
					grad.addColorStop(offset, rgba(color, alpha));
				}
				ctx.fillStyle = grad;
				ctx.fillRect(op.x, op.y, op.w, op.h);
				break;
			}
			case "beam": {
				if (op.points.length < 6) break;
				const grad = ctx.createLinearGradient(op.x0, op.y0, op.x1, op.y1);
				grad.addColorStop(0, rgba(op.color, op.alpha));
				grad.addColorStop(0.6, rgba(op.color, op.alpha * 0.5));
				grad.addColorStop(1, rgba(op.color, 0));
				ctx.fillStyle = grad;
				ctx.beginPath();
				ctx.moveTo(op.points[0], op.points[1]);
				for (let i = 2; i + 1 < op.points.length; i += 2) {
					ctx.lineTo(op.points[i], op.points[i + 1]);
				}
				ctx.closePath();
				ctx.fill();
				break;
			}
			case "dots": {
				ctx.fillStyle = op.color;
				ctx.globalAlpha = op.alpha;
				for (let i = 0; i + 2 < op.points.length; i += 3) {
					const s = op.points[i + 2];
					ctx.fillRect(op.points[i], op.points[i + 1], s, s);
				}
				break;
			}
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
				ctx.lineWidth = Math.max(0.5, op.width);
				ctx.stroke();
				break;
			}
		}
		ctx.restore();
	}
}

/** 在给定画布上按 CSS 尺寸 × 像素比绘制 */
export function renderVoiceprint(
	canvas: HTMLCanvasElement,
	features: VoiceprintFeatures,
	style: VoiceprintStyle,
	width: number,
	height: number,
	ratio = 1,
	palette?: TexturePalette,
) {
	canvas.width = Math.round(width * ratio);
	canvas.height = Math.round(height * ratio);
	const ctx = canvas.getContext("2d");
	if (!ctx) return;
	ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
	drawOps(ctx, paintOps(features, style, width, height, palette), width, height);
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

/** 背景纹理底图 + 可选中文标题落款（霞鹜文楷优先，按实际字符精确加载 WebFont 分片） */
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

	const pal = DEFAULT_PALETTE[style] ?? DEFAULT_PALETTE.wave;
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

/* ============================== 缓存与纹理偏好 ============================== */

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
	return value === "wave" || value === "mesh" || value === "glass" || value === "paper";
}

export function storedVoiceprintStyle(): VoiceprintStyle {
	try {
		const raw = localStorage.getItem(STYLE_KEY);
		if (isVoiceprintStyle(raw)) return raw;
		// 平滑迁移旧版偏好
		if (raw === "contour" || raw === "halo") return "mesh";
		if (raw === "seal" || raw === "spectrum") return "glass";
	} catch {
		// 存储不可用时回落到默认流光丝绸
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
