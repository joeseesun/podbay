/**
 * [INPUT]: 依赖 vitest 与 lib/voiceprint
 * [OUTPUT]: 声纹画确定性单测与霞鹜文楷 WebFont 按实字加载校验
 * [POS]: 验证 PRODUCT.md §8.2 与 §11 契约：同一输入两次生成画完全一致、三种画风覆盖、无 NaN 及中文字体按实字加载
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { describe, expect, it, vi } from "vitest";
import type { VoiceprintFeatures } from "./api";
import {
	DEFAULT_VOICEPRINT_STYLE,
	drawOps,
	mulberry32,
	type PaintContext,
	paintOps,
	renderVoiceprintCover,
	seedOf,
	VOICEPRINT_STYLES,
} from "./voiceprint";

const sampleFeatures: VoiceprintFeatures = {
	duration: 1842.5,
	speakers: 2,
	switches: 48,
	energy: Array.from({ length: 96 }, (_, i) => (i % 13 === 0 ? 0.03 : Number((0.25 + 0.6 * Math.abs(Math.sin(i * 0.31))).toFixed(3)))),
	turns: Array.from({ length: 96 }, (_, i) => (i % 13 === 0 ? 255 : Math.floor(i / 6) % 2)),
	pitch: Array.from({ length: 24 }, (_, i) => Number((i === 10 ? 0.3 : 0.7 / 23).toFixed(3))),
};

function recorderContext() {
	const log: unknown[] = [];
	const gradient = {
		addColorStop: (offset: number, color: string) => log.push(["stop", offset, color]),
	} as unknown as CanvasGradient;
	const ctx: PaintContext = {
		fillStyle: "",
		strokeStyle: "",
		lineWidth: 1,
		globalAlpha: 1,
		lineCap: "butt",
		lineJoin: "miter",
		save: () => log.push(["save"]),
		restore: () => log.push(["restore"]),
		fillRect: (x, y, w, h) => log.push(["fillRect", x, y, w, h, ctx.fillStyle, ctx.globalAlpha]),
		beginPath: () => log.push(["beginPath"]),
		moveTo: (x, y) => log.push(["moveTo", x, y]),
		lineTo: (x, y) => log.push(["lineTo", x, y]),
		closePath: () => log.push(["closePath"]),
		fill: () => log.push(["fill", ctx.fillStyle === gradient ? "<radialGradient>" : ctx.fillStyle, ctx.globalAlpha]),
		stroke: () => log.push(["stroke", ctx.strokeStyle, ctx.lineWidth, ctx.globalAlpha]),
		arc: (x, y, r, a0, a1) => log.push(["arc", x, y, r, a0, a1]),
		translate: (x, y) => log.push(["translate", x, y]),
		rotate: (a) => log.push(["rotate", a]),
		createRadialGradient: (x0, y0, r0, x1, y1, r1) => {
			log.push(["grad", x0, y0, r0, x1, y1, r1]);
			return gradient;
		},
	};
	return { ctx, log };
}

describe("声纹画确定性与画风", () => {
	it("默认画风为水墨晕染，且包含水墨/等高线/印章三种画风", () => {
		expect(DEFAULT_VOICEPRINT_STYLE).toBe("ink");
		expect(VOICEPRINT_STYLES.map((item) => item.id)).toEqual(["ink", "contour", "seal"]);
	});

	it("同输入同画风两次生成指令序列与 Canvas 绘制日志完全一致", () => {
		for (const { id: style } of VOICEPRINT_STYLES) {
			expect(seedOf(sampleFeatures, style)).toBe(seedOf(sampleFeatures, style));
			const randA = mulberry32(seedOf(sampleFeatures, style));
			const randB = mulberry32(seedOf(sampleFeatures, style));
			expect(Array.from({ length: 12 }, () => randA())).toEqual(Array.from({ length: 12 }, () => randB()));

			const opsA = paintOps(sampleFeatures, style, 1600, 1600);
			const opsB = paintOps(sampleFeatures, style, 1600, 1600);
			expect(opsA).toEqual(opsB);
			expect(opsA.length).toBeGreaterThan(1);

			const recA = recorderContext();
			const recB = recorderContext();
			drawOps(recA.ctx, opsA, 1600, 1600);
			drawOps(recB.ctx, opsB, 1600, 1600);
			expect(recA.log).toEqual(recB.log);
		}
	});

	it("不同画风与不同音频特征产出不同的声纹画，且全部坐标有限", () => {
		const ink = paintOps(sampleFeatures, "ink", 800, 800);
		const contour = paintOps(sampleFeatures, "contour", 800, 800);
		const seal = paintOps(sampleFeatures, "seal", 800, 800);
		expect(ink).not.toEqual(contour);
		expect(contour).not.toEqual(seal);
		expect(ink).not.toEqual(seal);

		const modified: VoiceprintFeatures = { ...sampleFeatures, switches: 99 };
		expect(paintOps(modified, "ink", 800, 800)).not.toEqual(ink);

		for (const op of [...ink, ...contour, ...seal]) {
			if (op.kind === "poly" || op.kind === "segments") {
				expect(op.points.every(Number.isFinite)).toBe(true);
			} else if (op.kind === "wash") {
				expect([op.x, op.y, op.r, op.alpha].every(Number.isFinite)).toBe(true);
			} else if (op.kind === "rect") {
				expect([op.x, op.y, op.w, op.h, op.angle, op.alpha].every(Number.isFinite)).toBe(true);
			}
		}
	});

	it("空特征下三种画风都能安全退回纸底而不产生 NaN", () => {
		const blank: VoiceprintFeatures = { duration: 0, energy: [], turns: [], pitch: [], speakers: 0, switches: 0 };
		for (const { id: style } of VOICEPRINT_STYLES) {
			const ops = paintOps(blank, style, 200, 200);
			expect(ops[0]).toMatchObject({ kind: "fill" });
			expect(JSON.stringify(ops)).not.toContain("null");
		}
	});

	it("绘制带中文落款的声纹封面时，必先用霞鹜文楷与实际中文文本调用 document.fonts.load", async () => {
		const order: string[] = [];
		const loadMock = vi.fn(async (fontSpec: string, text?: string) => {
			order.push(`load:${fontSpec}:${text ?? ""}`);
			return [];
		});
		const fillTextMock = vi.fn((text: string) => {
			order.push(`fillText:${text}`);
		});

		const rec = recorderContext();
		const fullCtx = {
			...rec.ctx,
			font: "",
			textBaseline: "alphabetic",
			setTransform: () => undefined,
			createLinearGradient: () => ({ addColorStop: () => undefined }),
			fillText: fillTextMock,
		};
		const fakeCanvas = {
			width: 0,
			height: 0,
			getContext: () => fullCtx,
		} as unknown as HTMLCanvasElement;

		const prevDoc = globalThis.document;
		vi.stubGlobal("document", { fonts: { load: loadMock } });
		try {
			await renderVoiceprintCover(fakeCanvas, sampleFeatures, "ink", 1200, 1200, {
				title: "和独立开发者聊出海",
				meta: "46:50 · 2 位说话人",
			});
		} finally {
			vi.stubGlobal("document", prevDoc);
		}

		expect(loadMock).toHaveBeenCalled();
		const [firstSpec, firstText] = loadMock.mock.calls[0];
		expect(firstSpec).toContain("LXGW WenKai");
		expect(firstText).toBe("和独立开发者聊出海46:50 · 2 位说话人");
		expect(fillTextMock).toHaveBeenCalledWith("和独立开发者聊出海", expect.any(Number), expect.any(Number), expect.any(Number));
		const firstLoadIdx = order.findIndex((item) => item.startsWith("load:"));
		const firstDrawIdx = order.findIndex((item) => item.startsWith("fillText:"));
		expect(firstLoadIdx).toBeGreaterThanOrEqual(0);
		expect(firstDrawIdx).toBeGreaterThan(firstLoadIdx);
	});
});
