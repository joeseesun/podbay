import { describe, expect, it, vi } from "vitest";
import { drawRoundedRect } from "./poster";
import type { CaptionPage } from "./videoCaptions";
import {
	buildCaptionEvents,
	computeVideoLayout,
	VIDEO_RATIOS,
	VIDEO_TEMPLATES,
	type VideoSpec,
} from "./videoRender";
import { DEFAULT_VOICEPRINT_STYLE } from "./voiceprint";

function makeSpec(ratio: VideoSpec["ratio"], template: VideoSpec["template"]): VideoSpec {
	return {
		ratio,
		template,
		layout: "editorial",
		themeId: "paper",
		fontId: "sans",
		bgMode: "voiceprint",
		scrimOpacity: 0.45,
		customBg: null,
		customAccent: null,
		customInk: null,
		vpStyle: DEFAULT_VOICEPRINT_STYLE,
		vpFeatures: null,
		customImage: null,
		episodeTag: "EP.01",
		showName: "播客",
		title: "单集测试",
		subtitle: "",
		speakers: "主播",
		totalDuration: 30,
		showCaptions: true,
		showWaveform: true,
	};
}

describe("videoRender layout & events", () => {
	it("computes valid non-negative layout rects across all ratios and templates", () => {
		for (const ratio of Object.keys(VIDEO_RATIOS) as Array<VideoSpec["ratio"]>) {
			for (const tpl of VIDEO_TEMPLATES) {
				const layout = computeVideoLayout(makeSpec(ratio, tpl.id));
				expect(layout.width).toBe(VIDEO_RATIOS[ratio].w);
				expect(layout.height).toBe(VIDEO_RATIOS[ratio].h);
				if (layout.waveform) {
					expect(layout.waveform.width).toBeGreaterThan(100);
					expect(layout.waveform.maxBarHeight).toBeGreaterThan(20);
					expect(layout.waveform.centerY).toBeGreaterThan(0);
					expect(layout.waveform.centerY).toBeLessThan(layout.height);
				}
				if (layout.progress) {
					expect(layout.progress.width).toBeGreaterThan(100);
					expect(layout.progress.y).toBeGreaterThan(0);
					expect(layout.progress.y).toBeLessThan(layout.height);
				}
				if (layout.caption) {
					expect(layout.caption.width).toBeGreaterThan(100);
					expect(layout.caption.height).toBeGreaterThan(40);
					expect(layout.caption.y).toBeGreaterThanOrEqual(0);
					expect(layout.caption.y + layout.caption.height).toBeLessThanOrEqual(layout.height);
				}
			}
		}
	});

	it("coalesces identical caption states into compact frame spans", () => {
		const w1 = { text: "测试", start: 0.5, end: 1.5, speaker: "A", speakerIndex: 0 };
		const w2 = { text: "字幕", start: 1.5, end: 2.5, speaker: "A", speakerIndex: 0 };
		const pages: CaptionPage[] = [
			{ start: 0.5, end: 2.5, speaker: "A", speakerIndex: 0, words: [w1, w2], lines: [[w1, w2]] },
		];
		const events = buildCaptionEvents(pages, 0, 120, 30);
		expect(events.length).toBeLessThan(10);
		expect(events[0].startFrame).toBeGreaterThanOrEqual(0);
		expect(events[events.length - 1].endFrame).toBeLessThanOrEqual(120);
	});

	it("guards drawRoundedRect against zero/negative dimensions without negative arcTo radii", () => {
		const arcTo = vi.fn();
		const fakeCtx = {
			beginPath: vi.fn(),
			moveTo: vi.fn(),
			arcTo,
			closePath: vi.fn(),
		} as unknown as CanvasRenderingContext2D;
		drawRoundedRect(fakeCtx, 0, 0, 0, 50, 10);
		drawRoundedRect(fakeCtx, 0, 0, 100, -5, 10);
		expect(arcTo).not.toHaveBeenCalled();

		drawRoundedRect(fakeCtx, 10, 20, 40, 20, -4);
		expect(arcTo).toHaveBeenCalled();
		for (const call of arcTo.mock.calls) {
			expect(call[4]).toBeGreaterThanOrEqual(0);
		}
	});
});
