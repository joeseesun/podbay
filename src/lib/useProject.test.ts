import { describe, expect, it } from "vitest";
import { oneTakeProject } from "./fixtures";
import { computeProjectPatch } from "./useProject";

describe("computeProjectPatch", () => {
	it("emits compact wordsDeleted patch when only word deletion flags change", () => {
		const prev = oneTakeProject([
			{ text: "嗯", start: 0, end: 0.2, deleted: false, filler: "嗯" },
			{ text: "你好", start: 0.3, end: 0.6, deleted: false, filler: null },
		]);
		const next = {
			...prev,
			takes: prev.takes.map((t, ti) =>
				ti === 0
					? { ...t, words: t.words.map((w, wi) => (wi === 0 ? { ...w, deleted: true } : w)) }
					: t,
			),
		};
		expect(computeProjectPatch(prev, next)).toEqual({
			kind: "wordsDeleted",
			changes: [[0, 0, true]],
		});
	});

	it("emits tracks patch when only track properties change", () => {
		const prev = oneTakeProject([{ text: "你好", start: 0, end: 0.3, deleted: false, filler: null }]);
		const next = {
			...prev,
			tracks: prev.tracks.map((tr) => ({ ...tr, gainDb: -3, muted: true })),
		};
		const patch = computeProjectPatch(prev, next);
		expect(patch?.kind).toBe("tracks");
	});

	it("falls back to full update when text or metadata changes", () => {
		const prev = oneTakeProject([{ text: "错字", start: 0, end: 0.3, deleted: false, filler: null }]);
		const textChanged = {
			...prev,
			takes: [{ ...prev.takes[0], words: [{ ...prev.takes[0].words[0], text: "正字" }] }],
		};
		expect(computeProjectPatch(prev, textChanged)).toBeNull();
		expect(computeProjectPatch(prev, { ...prev, name: "新标题" })).toBeNull();
	});
});
