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
});
