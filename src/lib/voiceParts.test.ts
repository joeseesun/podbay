import { describe, expect, it } from "vitest";
import type { Track } from "./api";
import { partAt, patchPart, splitPart, voiceParts } from "./voiceParts";

const track = {
	id: "t",
	duration: 10,
	parts: [],
} as unknown as Track;

let seq = 0;
const id = () => `p${++seq}`;

describe("voiceParts", () => {
	it("未拆分时是整轨一段", () => {
		expect(voiceParts(track)).toEqual([{ id: "", start: 0, end: 10, gainDb: 0, fadeIn: 0, fadeOut: 0, source: "auto" }]);
	});

	it("拆分保留设置，淡入留左、淡出归右", () => {
		const styled = patchPart(track, "", { gainDb: -3, fadeIn: 1, fadeOut: 2 }, id);
		const result = splitPart(styled, 4, id);
		expect(result).not.toBeNull();
		const parts = result!.track.parts;
		expect(parts).toHaveLength(2);
		expect(parts[0]).toMatchObject({ start: 0, end: 4, gainDb: -3, fadeIn: 1, fadeOut: 0 });
		expect(parts[1]).toMatchObject({ start: 4, end: 10, gainDb: -3, fadeIn: 0, fadeOut: 2 });
		expect(result!.right.id).toBe(parts[1].id);
		expect(partAt(result!.track, 5).id).toBe(parts[1].id);
	});

	it("离边界太近不拆", () => {
		expect(splitPart(track, 0.05, id)).toBeNull();
		expect(splitPart(track, 9.95, id)).toBeNull();
	});
});
