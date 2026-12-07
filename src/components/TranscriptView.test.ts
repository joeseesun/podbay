import { describe, expect, it } from "vitest";
import type { Project } from "../lib/api";
import type { MergedWord } from "../lib/timeline";
import { paragraphs } from "./TranscriptView";

const words = (texts: string[]) => texts.map((text) => ({ text, start: 0, end: 0 }));
const project = { takes: [{ words: words(["大", "家", "好", "今", "天", "聊"]) }, { words: words(["嗯", "对"]) }] } as unknown as Project;
const at = (track: number, take: number, index: number, start: number, end: number): MergedWord => ({ track, take, index, start, end });

describe("paragraphs", () => {
	it("a short interjection stays inside the speaker's paragraph", () => {
		const merged = [at(0, 0, 0, 0, 0.2), at(0, 0, 1, 0.2, 0.4), at(0, 0, 2, 0.4, 0.6), at(1, 1, 0, 0.7, 0.9), at(0, 0, 3, 1.0, 1.2), at(0, 0, 4, 1.2, 1.4)];
		expect(paragraphs(project, merged)).toEqual([{ track: 0, from: 0, to: 6 }]);
	});

	it("a real turn change still starts a new paragraph", () => {
		const merged = [at(0, 0, 0, 0, 0.2), at(1, 1, 0, 0.5, 0.7), at(1, 1, 1, 0.7, 0.9)];
		expect(paragraphs(project, merged).map((p) => p.track)).toEqual([0, 1]);
	});

	it("deleted words of the other speaker do not split a paragraph", () => {
		// 外放录进的 AI 声音被删掉后夹在用户的字之间：用户这句仍是一段
		const withDeleted = {
			takes: [
				{ words: words(["好", "我", "是", "向", "乔"]) },
				{ words: words(["欢", "迎", "乔"]).map((word) => ({ ...word, deleted: true })) },
			],
		} as unknown as Project;
		const merged = [
			at(0, 0, 0, 13.0, 13.2),
			at(1, 1, 0, 13.3, 13.5),
			at(0, 0, 1, 13.6, 13.8),
			at(1, 1, 1, 13.9, 14.1),
			at(0, 0, 2, 14.2, 14.4),
			at(1, 1, 2, 14.5, 14.7),
			at(0, 0, 3, 14.8, 15.0),
			at(0, 0, 4, 15.1, 15.3),
		];
		expect(paragraphs(withDeleted, merged)).toEqual([{ track: 0, from: 0, to: 8 }]);
	});

	it("a long run of deleted words does not count as a pause", () => {
		const gap = {
			takes: [{ words: words(["一", "二", "删", "删", "三"]).map((word, i) => ({ ...word, deleted: i === 2 || i === 3 })) }],
		} as unknown as Project;
		const merged = [at(0, 0, 0, 0, 0.2), at(0, 0, 1, 0.3, 0.5), at(0, 0, 2, 1.0, 1.2), at(0, 0, 3, 1.4, 1.6), at(0, 0, 4, 1.8, 2.0)];
		expect(paragraphs(gap, merged)).toHaveLength(1);
	});

	it("stays O(N) on 20,000 words with thousands of leading deleted words", () => {
		const total = 20_000;
		const leadingDeleted = 4_000;
		const takeWords = Array.from({ length: total }, (_, i) => ({
			text: i % 20 === 19 ? "。" : "字",
			start: i * 0.2,
			end: i * 0.2 + 0.18,
			deleted: i < leadingDeleted,
			filler: null,
		}));
		const big = { takes: [{ words: takeWords }] } as unknown as Project;
		const merged = takeWords.map((w, i) => at(i < leadingDeleted ? 1 : 0, 0, i, w.start, w.end));
		const t0 = performance.now();
		const result = paragraphs(big, merged);
		const elapsed = performance.now() - t0;
		expect(result.length).toBeGreaterThan(0);
		expect(result[0].track).toBe(0);
		expect(elapsed).toBeLessThan(200);
	});
});
