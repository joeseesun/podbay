import { describe, expect, it } from "vitest";
import type { Project, Word } from "./api";
import { acceptKind, acceptSuggestion, buildQueue, rejectSuggestion } from "./review";

function word(text: string, i: number, filler: string | null = null): Word {
	return { text, start: i * 0.3, end: i * 0.3 + 0.25, deleted: false, filler };
}

function project(words: Word[]): Project {
	return {
		version: 1,
		id: "p",
		name: "t",
		createdAt: "",
		updatedAt: "",
		manualCuts: [],
		pauseRule: { enabled: false, longerThan: 1, keep: 0.5 },
		masterGainDb: 0,
		showNotes: null,
		script: "",
		markers: [],
		showId: "",
		tracks: [
			{ id: "t1", name: "主持人", kind: "voice", color: null, gainDb: 0, pan: 0, muted: false, solo: false, asset: "a.wav", enhancedAsset: null, repairedAsset: null, enhanceReport: null, enhance: { denoise: true, strength: 0.5, highpass: true, deess: false, compress: true, leveler: true, normalize: true, targetLufs: -16, timbre: "natural" }, useEnhanced: false, offset: 0, duration: 20, words, language: "zh", clips: [], parts: [], duck: false, duckDb: -12 },
		],
	};
}

const sample = () =>
	project([word("大", 0), word("家", 1), word("嗯", 2, "hesitation"), word("好", 3), word("我", 4, "repetition"), word("我", 5), word("嗯", 6, "hesitation")]);

describe("审阅队列", () => {
	it("按时间列出未处理的建议，并带上前后文", () => {
		const queue = buildQueue(sample());
		expect(queue.map((item) => item.kind)).toEqual(["hesitation", "repetition", "hesitation"]);
		expect(queue[0].context).toEqual(["大家", "嗯", "好我我嗯"]);
	});
	it("接受即剪掉，接受后的建议离开队列", () => {
		const p = sample();
		const next = acceptSuggestion(p, buildQueue(p)[0]);
		expect(next.tracks[0].words[2].deleted).toBe(true);
		expect(buildQueue(next)).toHaveLength(2);
	});
	it("拒绝只去掉标注，不剪字", () => {
		const p = sample();
		const next = rejectSuggestion(p, buildQueue(p)[1]);
		expect(next.tracks[0].words[4]).toMatchObject({ deleted: false, filler: null });
		expect(buildQueue(next).map((item) => item.kind)).toEqual(["hesitation", "hesitation"]);
	});
	it("按类批量接受只动这一类", () => {
		const p = sample();
		const next = acceptKind(p, buildQueue(p), "hesitation");
		expect(buildQueue(next).map((item) => item.kind)).toEqual(["repetition"]);
	});
	it("连续语气词合并为一条建议，保证队列计数稳定", () => {
		const p = project([word("呃", 0, "hesitation"), word("嗯", 1, "hesitation"), word("好", 2)]);
		const queue = buildQueue(p);
		expect(queue).toHaveLength(1);
		expect(queue[0].context[1]).toBe("呃嗯");
	});
});
