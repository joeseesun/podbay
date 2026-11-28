import { describe, expect, it } from "vitest";
import type { Project, Track, VoiceClip } from "./api";
import { clipAt, moveClip, removeClip, snapStart, splitClip, trimClip } from "./voiceClips";

const clip = (id: string, start: number, length: number): VoiceClip => ({
	id,
	take: `k-${id}`,
	start,
	sourceIn: 0,
	sourceOut: length,
	gainDb: 0,
	fadeIn: 0,
	fadeOut: 0,
	source: "auto",
});

const row = (id: string, clips: VoiceClip[]) => ({ id, kind: "voice", voiceClips: clips, clips: [] }) as unknown as Track;

let seq = 0;
const newId = () => `n${++seq}`;

describe("voiceClips", () => {
	it("拆分后两段首尾相接，素材时间连续", () => {
		const track = row("r", [{ ...clip("a", 2, 10), fadeIn: 1, fadeOut: 2 }]);
		const result = splitClip(track, "a", 5, newId);
		expect(result).not.toBeNull();
		const [left, right] = result!.track.voiceClips;
		expect(left).toMatchObject({ start: 2, sourceIn: 0, sourceOut: 3, fadeIn: 1, fadeOut: 0 });
		expect(right).toMatchObject({ start: 5, sourceIn: 3, sourceOut: 10, fadeIn: 0, fadeOut: 2 });
		expect(clipAt(result!.track, 6)?.id).toBe(right.id);
		expect(splitClip(track, "a", 2.05, newId)).toBeNull();
	});

	it("删除独占的一段会剪掉那段时间；别的行还有声音就只删片段", () => {
		const project = {
			takes: [],
			manualCuts: [],
			tracks: [row("host", [clip("a", 0, 10), clip("b", 10, 5)]), row("guest", [clip("g", 0, 4)])],
		} as unknown as Project;
		const alone = removeClip(project, "host", "b");
		expect(alone.manualCuts).toEqual([{ start: 10, end: 15 }]);
		const shared = removeClip(project, "host", "a");
		expect(shared.manualCuts).toEqual([]);
		expect(shared.tracks[0].voiceClips.map((item) => item.id)).toEqual(["b"]);
	});

	it("拖到另一行：从原行拿掉，按起点插入目标行", () => {
		const project = {
			takes: [],
			manualCuts: [],
			tracks: [row("host", [clip("a", 0, 10), clip("b", 10, 5)]), row("guest", [clip("g", 20, 4)])],
		} as unknown as Project;
		const moved = moveClip(project, "host", "guest", "b", 2);
		expect(moved.tracks[0].voiceClips.map((item) => item.id)).toEqual(["a"]);
		expect(moved.tracks[1].voiceClips.map((item) => [item.id, item.start])).toEqual([
			["b", 2],
			["g", 20],
		]);
		const same = moveClip(project, "host", "host", "a", 30);
		expect(same.tracks[0].voiceClips.map((item) => item.id)).toEqual(["b", "a"]);
	});

	it("吸附到最近的点：起点或终点都可以", () => {
		expect(snapStart(9.9, 5, [10], 0.2)).toEqual({ start: 10, at: 10 });
		expect(snapStart(4.95, 5, [10], 0.2)).toEqual({ start: 5, at: 10 });
		expect(snapStart(3, 5, [10], 0.2)).toEqual({ start: 3, at: null });
	});

	it("Q 裁掉播放头之前、W 裁掉之后；独占的时间一并剪掉", () => {
		const project = {
			takes: [],
			manualCuts: [],
			tracks: [row("host", [clip("a", 0, 10)])],
		} as unknown as Project;
		const left = trimClip(project, "host", "a", 4, "left", newId)!;
		const [kept] = left.project.tracks[0].voiceClips;
		expect(kept).toMatchObject({ id: left.keep.clipId, start: 4, sourceIn: 4, sourceOut: 10 });
		expect(left.project.manualCuts).toEqual([{ start: 0, end: 4 }]);

		const right = trimClip(project, "host", "a", 4, "right", newId)!;
		expect(right.keep.clipId).toBe("a");
		expect(right.project.tracks[0].voiceClips).toEqual([expect.objectContaining({ id: "a", start: 0, sourceOut: 4 })]);
		expect(right.project.manualCuts).toEqual([{ start: 4, end: 10 }]);
	});

	it("播放头不在片段里面就不裁", () => {
		const project = { takes: [], manualCuts: [], tracks: [row("host", [clip("a", 0, 10)])] } as unknown as Project;
		expect(trimClip(project, "host", "a", 12, "left", newId)).toBeNull();
		expect(trimClip(project, "host", "a", 0.05, "right", newId)).toBeNull();
	});
});
