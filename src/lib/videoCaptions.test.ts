import { describe, expect, it } from "vitest";
import type { Project, Timeline } from "./api";
import { DEFAULT_ENHANCE } from "./defaults";
import { buildCaptionPages, extractOutputWords, findActiveCaption } from "./videoCaptions";

function makeProject(): Project {
	return {
		version: 1,
		id: "p1",
		name: "测试",
		createdAt: "",
		updatedAt: "",
		takes: [
			{
				id: "t1",
				name: "主持人",
				asset: "v1.wav",
				enhancedAsset: null,
				repairedAsset: null,
				enhanceReport: null,
				duration: 20,
				language: "zh",
				words: [
					{ text: "今", start: 0.2, end: 0.4, deleted: false, filler: null },
					{ text: "天", start: 0.4, end: 0.6, deleted: false, filler: null },
					{ text: "呃", start: 1.5, end: 1.7, deleted: true, filler: "呃" },
					{ text: "AI", start: 3.1, end: 3.4, deleted: false, filler: null },
					{ text: "Tool", start: 3.45, end: 3.8, deleted: false, filler: null },
					{ text: "很", start: 3.85, end: 4.1, deleted: false, filler: null },
					{ text: "强。", start: 4.1, end: 4.5, deleted: false, filler: null },
				],
			},
			{
				id: "t2",
				name: "嘉宾",
				asset: "v2.wav",
				enhancedAsset: null,
				repairedAsset: null,
				enhanceReport: null,
				duration: 20,
				language: "zh",
				words: [
					{ text: "没", start: 4.7, end: 4.9, deleted: false, filler: null },
					{ text: "错！", start: 4.9, end: 5.2, deleted: false, filler: null },
				],
			},
		],
		tracks: [
			{
				id: "tr1",
				name: "主持人",
				kind: "voice",
				color: null,
				gainDb: 0,
				muted: false,
				enhance: DEFAULT_ENHANCE,
				useEnhanced: false,
				voiceClips: [{ id: "vc1", take: "t1", start: 0, sourceIn: 0, sourceOut: 10, gainDb: 0, fadeIn: 0, fadeOut: 0, source: "auto" }],
				clips: [],
				duck: false,
				duckDb: -14,
			},
			{
				id: "tr2",
				name: "嘉宾",
				kind: "voice",
				color: null,
				gainDb: 0,
				muted: false,
				enhance: DEFAULT_ENHANCE,
				useEnhanced: false,
				voiceClips: [{ id: "vc2", take: "t2", start: 0, sourceIn: 0, sourceOut: 10, gainDb: 0, fadeIn: 0, fadeOut: 0, source: "auto" }],
				clips: [],
				duck: false,
				duckDb: -14,
			},
		],
		manualCuts: [{ start: 1.0, end: 3.0 }],
		pauseRule: { enabled: false, longerThan: 1, keep: 0.5 },
		masterGainDb: 0,
		showNotes: null,
		script: "",
		markers: [],
		showId: "default",
	};
}

const timeline: Timeline = {
	sessionDuration: 10,
	removed: [{ start: 1.0, end: 3.0 }],
	segments: [
		{ sessionStart: 0, sessionEnd: 1.0, outputStart: 0 },
		{ sessionStart: 3.0, sessionEnd: 10.0, outputStart: 1.0 },
	],
	voiceDuration: 8.0,
	outputDuration: 8.0,
};

describe("videoCaptions", () => {
	it("maps surviving words across manual cuts to continuous output timeline", () => {
		const words = extractOutputWords(makeProject(), timeline);
		expect(words.map((w) => w.text)).toEqual(["今", "天", "AI", "Tool", "很", "强。", "没", "错！"]);
		// session 3.1 -> output 1.1 because [1.0, 3.0] cut removed 2s
		expect(words[2].start).toBeCloseTo(1.1, 3);
		expect(words[6].speaker).toBe("嘉宾");
	});

	it("splits caption pages on speaker transitions and finds active word", () => {
		const words = extractOutputWords(makeProject(), timeline);
		const pages = buildCaptionPages(words, 14, 2);
		expect(pages.length).toBeGreaterThanOrEqual(2);
		expect(pages[pages.length - 1].speaker).toBe("嘉宾");

		const active = findActiveCaption(pages, 1.5);
		expect(active).not.toBeNull();
		expect(active?.page.words[active.activeWordIndex].text).toBe("Tool");
	});
});
