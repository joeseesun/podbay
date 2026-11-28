import { describe, expect, it } from "vitest";
import type { Project, Word } from "./api";
import { applyAllRetakeCuts, detectRetakes } from "./retakes";

function makeWord(text: string, start: number, end: number): Word {
	return { text, start, end, deleted: false, filler: null };
}

function makeProject(words: Word[], markerTime: number): Project {
	return {
		version: 1,
		id: "p1",
		name: "test",
		createdAt: "",
		updatedAt: "",
		manualCuts: [],
		pauseRule: { enabled: false, longerThan: 1, keep: 0.5 },
		masterGainDb: 0,
		showNotes: null,
		script: "",
		markers: [{ id: "m1", time: markerTime, label: "口误重录 1", kind: "todo" }],
		showId: "",
		tracks: [
			{
				id: "t1",
				name: "主持人",
				kind: "voice",
				color: null,
				gainDb: 0,
				pan: 0,
				muted: false,
				solo: false,
				asset: "a.wav",
				enhancedAsset: null,
			repairedAsset: null,
			enhanceReport: null,
			enhance: { denoise: true, strength: 0.5, highpass: true, deess: false, compress: true, leveler: true, normalize: true, targetLufs: -16, timbre: "natural" },
				useEnhanced: false,
				offset: 0,
				duration: 20,
				words,
				language: "zh",
				clips: [],
				parts: [],
				duck: false,
				duckDb: -14,
			},
		],
	};
}

describe("detectRetakes", () => {
	it("matches the repeated sentence prefix before a retake marker", () => {
		const words = [
			makeWord("大家", 0.0, 0.4),
			makeWord("好。", 0.4, 0.8),
			makeWord("今天", 1.2, 1.6),
			makeWord("我们", 1.6, 2.0),
			makeWord("聊错", 2.0, 2.5),
			// R pressed at t=2.8
			makeWord("今天", 3.4, 3.8),
			makeWord("我们", 3.8, 4.2),
			makeWord("聊聊", 4.2, 4.6),
			makeWord("播客。", 4.6, 5.1),
		];
		const project = makeProject(words, 2.8);
		const found = detectRetakes(project);
		expect(found).toHaveLength(1);
		expect(found[0].matchedByPrefix).toBe(true);
		expect(found[0].snippet).toBe("今天我们聊错");
		expect(found[0].wordKeys).toEqual([
			[0, 2],
			[0, 3],
			[0, 4],
		]);

		const cleaned = applyAllRetakeCuts(project, found);
		expect(cleaned.tracks[0].words.map((w) => w.deleted)).toEqual([
			false,
			false,
			true,
			true,
			true,
			false,
			false,
			false,
			false,
		]);
	});

	it("falls back to sentence boundary when retake uses different wording", () => {
		const words = [
			makeWord("第一句。", 0.0, 0.8),
			makeWord("口误的", 1.0, 1.5),
			makeWord("半截话", 1.5, 2.0),
			// R pressed at 2.3
			makeWord("换一种", 3.0, 3.5),
			makeWord("说法。", 3.5, 4.0),
		];
		const project = makeProject(words, 2.3);
		const found = detectRetakes(project);
		expect(found).toHaveLength(1);
		expect(found[0].matchedByPrefix).toBe(false);
		expect(found[0].snippet).toBe("口误的半截话");
	});

	it("skips deleted spoken-command phrase at marker when pairing with preceding retake", () => {
		const words = [
			makeWord("今天", 0.0, 0.3),
			makeWord("聊错", 0.3, 0.7),
			{ ...makeWord("这段重来", 1.0, 1.8), deleted: true },
			makeWord("今天", 2.2, 2.5),
			makeWord("聊聊", 2.5, 2.9),
		];
		const project = makeProject(words, 1.0);
		project.markers[0].label = "口头指令：这段重来";
		const found = detectRetakes(project);
		expect(found).toHaveLength(1);
		expect(found[0].matchedByPrefix).toBe(true);
		expect(found[0].snippet).toBe("今天聊错");
	});
});
