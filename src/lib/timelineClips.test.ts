import { describe, expect, it } from "vitest";
import type { Clip, Project, Timeline, Track, VoiceClip } from "./api";
import {
	clipVisualGain,
	closeGap,
	collectEditPoints,
	dbToGain,
	deleteClips,
	findGapAt,
	jumpEditPoint,
	MUTE_DB,
	moveClips,
	selectAfter,
	selectAllClips,
	selectTrackClips,
	setAllVoiceTracksSpeed,
	setClipsGain,
	setTrackSpeed,
	splitAtPlayhead,
	splitRange,
	toggleMuteClips,
	trimClips,
} from "./timelineClips";

const vclip = (id: string, start: number, len: number, patch: Partial<VoiceClip> = {}): VoiceClip => ({
	id,
	take: "k",
	start,
	sourceIn: 0,
	sourceOut: len,
	gainDb: 0,
	fadeIn: 0,
	fadeOut: 0,
	source: "auto",
	...patch,
});

const mclip = (id: string, start: number, len: number, patch: Partial<Clip> = {}): Clip => ({
	id,
	name: id,
	asset: "bgm.wav",
	assetDuration: 30,
	start,
	sourceIn: 0,
	sourceOut: len,
	gainDb: 0,
	fadeIn: 0,
	fadeOut: 0,
	...patch,
});

const track = (id: string, voiceClips: VoiceClip[], clips: Clip[] = [], locked = false): Track =>
	({
		id,
		name: id,
		kind: voiceClips.length > 0 ? "voice" : "music",
		color: null,
		gainDb: 0,
		muted: false,
		locked,
		enhance: {},
		useEnhanced: false,
		voiceClips,
		clips,
		duck: true,
		duckDb: -14,
	}) as unknown as Track;

const timelineOf = (dur: number): Timeline => ({
	sessionDuration: dur,
	outputDuration: dur,
	voiceDuration: dur,
	segments: [{ sessionStart: 0, sessionEnd: dur, outputStart: 0 }],
	removed: [],
});

let seq = 0;
const newId = () => `n${++seq}`;

describe("timelineClips", () => {
	it("MUTE_DB 以下彻底静音且缩放波形为 0", () => {
		expect(dbToGain(MUTE_DB)).toBe(0);
		expect(dbToGain(-72)).toBe(0);
		expect(dbToGain(0)).toBeCloseTo(1, 5);
		const row = track("t1", []);
		expect(clipVisualGain(row, vclip("a", 0, 5, { gainDb: -60 }))).toBe(0);
		expect(clipVisualGain(row, vclip("a", 0, 5, { muted: true }))).toBe(0);
		expect(clipVisualGain({ ...row, muted: true }, vclip("a", 0, 5))).toBe(0);
		expect(clipVisualGain(row, vclip("a", 0, 5, { gainDb: -6 }))).toBeCloseTo(0.501, 2);
	});

	it("未选中按 S 一刀切所有未锁定轨，锁定轨不动；选区按 S 两头切出并选中中间段", () => {
		const project = {
			takes: [],
			manualCuts: [],
			markers: [],
			tracks: [
				track("host", [vclip("v1", 0, 10)]),
				track("guest", [vclip("v2", 0, 10)]),
				track("bgm", [], [mclip("m1", 0, 10)], true),
			],
		} as unknown as Project;
		const tl = timelineOf(10);

		const all = splitAtPlayhead(project, tl, 4, [], false, newId);
		expect(all.count).toBe(2);
		expect(all.project.tracks[0].voiceClips).toHaveLength(2);
		expect(all.project.tracks[1].voiceClips).toHaveLength(2);
		expect(all.project.tracks[2].clips).toHaveLength(1);
		expect(all.nextSelected).toEqual([]);

		// 选区 2..6 两头切出，自动选中中间 2..6 的两段人声
		const ranged = splitRange(project, tl, { start: 2, end: 6 }, "original", newId);
		expect(ranged.count).toBe(4);
		expect(ranged.nextSelected).toHaveLength(2);
		const midClips = ranged.project.tracks.slice(0, 2).map((t) => t.voiceClips[1]);
		expect(midClips[0]).toMatchObject({ start: 2, sourceIn: 2, sourceOut: 6 });
		expect(midClips[1]).toMatchObject({ start: 2, sourceIn: 2, sourceOut: 6 });
	});

	it("多选批量删除仅在全轨空白时收拢时间，批量静音与设音量保持一致", () => {
		const project = {
			takes: [],
			manualCuts: [],
			markers: [],
			tracks: [track("host", [vclip("v1", 0, 4), vclip("v2", 4, 4)]), track("guest", [vclip("g1", 0, 4)])],
		} as unknown as Project;
		const tl = timelineOf(8);
		const all = selectAllClips(project);
		expect(all).toHaveLength(3);

		const muted = toggleMuteClips(project, [{ kind: "voice", trackId: "host", clipId: "v1" }]);
		expect(muted.muted).toBe(true);
		const unmuted = toggleMuteClips(muted.project, [{ kind: "voice", trackId: "host", clipId: "v1" }]);
		expect(unmuted.muted).toBe(false);

		const gained = setClipsGain(muted.project, [{ kind: "voice", trackId: "host", clipId: "v1" }], -3);
		expect(gained.tracks[0].voiceClips[0]).toMatchObject({ gainDb: -3, muted: false });

		// 删 host.v1 和 host.v2：0..4 还有 guest.g1，不应进 manualCuts；4..8 全空，应剪掉
		const deleted = deleteClips(project, [
			{ kind: "voice", trackId: "host", clipId: "v1" },
			{ kind: "voice", trackId: "host", clipId: "v2" },
		]);
		expect(deleted.count).toBe(2);
		expect(deleted.project.manualCuts).toEqual([{ start: 4, end: 8 }]);

		// 同步拖动不丢相对间隔
		const moved = moveClips(
			project,
			[
				{ kind: "voice", trackId: "host", clipId: "v1" },
				{ kind: "voice", trackId: "host", clipId: "v2" },
			],
			3,
			3,
		);
		expect(moved.tracks[0].voiceClips.map((c) => c.start)).toEqual([3, 7]);

		// 多选 Q 裁剪、向右全选与跳切点
		const trimmed = trimClips(project, tl, 2, [{ kind: "voice", trackId: "host", clipId: "v1" }], "left", newId);
		expect(trimmed.count).toBe(1);
		expect(selectAfter(project, tl, 5)).toHaveLength(1);
		const points = collectEditPoints(project, tl);
		expect(jumpEditPoint(points, 0, 1)).toBe(4);
		expect(jumpEditPoint(points, 4, -1)).toBe(0);
	});

	it("支持整轨全选、非破坏性倍速往返缩放以及倍速下拆分裁剪", () => {
		const project = {
			takes: [],
			manualCuts: [],
			markers: [],
			tracks: [
				track("host", [vclip("v1", 0, 4), vclip("v2", 4, 4)]),
				track("guest", [vclip("g1", 0, 8)]),
			],
		} as unknown as Project;

		// 一次选中整条轨的所有片段
		expect(selectTrackClips(project, "host")).toEqual([
			{ kind: "voice", trackId: "host", clipId: "v1" },
			{ kind: "voice", trackId: "host", clipId: "v2" },
		]);

		// 设整轨 2.0x：v2 起点从 4 缩到 2，有效时长从 4 缩到 2，原 sourceIn/Out 不变
		const doubled = setTrackSpeed(project, "host", 2.0);
		expect(doubled.tracks[0].speed).toBe(2);
		expect(doubled.tracks[0].voiceClips[1]).toMatchObject({ start: 2, sourceIn: 0, sourceOut: 4 });

		// 在 2.0x 的第 1 秒处切一刀：对应源时间应为 2.0s
		const split = splitAtPlayhead(doubled, timelineOf(8), 1, [{ kind: "voice", trackId: "host", clipId: "v1" }], false, newId);
		expect(split.count).toBe(1);
		expect(split.project.tracks[0].voiceClips[0]).toMatchObject({ sourceIn: 0, sourceOut: 2 });
		expect(split.project.tracks[0].voiceClips[1]).toMatchObject({ start: 1, sourceIn: 2, sourceOut: 4 });

		// 恢复到 1.0x：起点精确恢复且无间隙
		const restored = setTrackSpeed(doubled, "host", 1.0);
		expect(restored.tracks[0].speed).toBe(1);
		expect(restored.tracks[0].voiceClips[1].start).toBeCloseTo(4, 6);

		// 一键同步全人声轨倍速
		const synced = setAllVoiceTracksSpeed(project, 1.25);
		expect(synced.tracks.map((t) => t.speed)).toEqual([1.25, 1.25]);
	});

	it("波纹删除（自动补位）支持多轨同步防错位，他轨有声时仅补当前轨", () => {
		// 1. 两人同时空白时段 [4..8]：删除中间段，主持人、小泊与后续标记同步向左拉齐，不进 manualCuts，锁轨不动
		const base = {
			takes: [],
			manualCuts: [],
			markers: [
				{ id: "mk1", time: 5, label: "废弃", kind: "chapter" },
				{ id: "mk2", time: 10, label: "下一章", kind: "chapter" },
			],
			tracks: [
				track("host", [vclip("h1", 0, 4), vclip("h2", 4, 4), vclip("h3", 8, 4)]),
				track("guest", [vclip("g1", 0, 4), vclip("g2", 8, 4)]),
				track("bgm", [], [mclip("m1", 0, 20)]),
				track("locked", [vclip("l1", 0, 4), vclip("l2", 8, 4)], [], true),
			],
		} as unknown as Project;

		const synced = deleteClips(base, [{ kind: "voice", trackId: "host", clipId: "h2" }], true);
		expect(synced.rippled).toBe(true);
		expect(synced.syncedAll).toBe(true);
		expect(synced.project.manualCuts).toEqual([]);
		expect(synced.project.tracks[0].voiceClips.map((c) => c.start)).toEqual([0, 4]);
		expect(synced.project.tracks[1].voiceClips.map((c) => c.start)).toEqual([0, 4]);
		// 背景音乐不随人声波纹拉扯，锁定轨不动；[4..8] 内标记丢弃，10s 标记左移到 6s
		expect(synced.project.tracks[2].clips[0].start).toBe(0);
		expect(synced.project.tracks[3].voiceClips.map((c) => c.start)).toEqual([0, 8]);
		expect(synced.project.markers).toEqual([{ id: "mk2", time: 6, label: "下一章", kind: "chapter" }]);

		// 2. 仅删除 host 的 [0..4]，此时 guest 在 [0..4] 正在说话：只移 host，不拉扯 guest，防止对话错位
		const overlap = deleteClips(base, [{ kind: "voice", trackId: "host", clipId: "h1" }], true);
		expect(overlap.rippled).toBe(true);
		expect(overlap.syncedAll).toBe(false);
		expect(overlap.project.tracks[0].voiceClips.map((c) => c.start)).toEqual([0, 4]);
		expect(overlap.project.tracks[1].voiceClips.map((c) => c.start)).toEqual([0, 8]);
	});

	it("支持多段离散波纹删除、Q/W 波纹裁剪、音乐轨波纹及点击空档合拢", () => {
		const project = {
			takes: [],
			manualCuts: [],
			markers: [],
			tracks: [
				track("host", [vclip("h1", 0, 3), vclip("h2", 3, 2), vclip("h3", 5, 3), vclip("h4", 8, 2), vclip("h5", 10, 3)]),
				track("bgm", [], [mclip("m1", 0, 4), mclip("m2", 4, 3), mclip("m3", 7, 5)]),
			],
		} as unknown as Project;
		const tl = timelineOf(13);

		// 同时波纹删掉两段不相邻片段 h2 (3..5) 与 h4 (8..10)：h3 移至 3，h5 移至 6
		const multi = deleteClips(
			project,
			[
				{ kind: "voice", trackId: "host", clipId: "h2" },
				{ kind: "voice", trackId: "host", clipId: "h4" },
			],
			true,
		);
		expect(multi.project.tracks[0].voiceClips.map((c) => [c.id, c.start])).toEqual([
			["h1", 0],
			["h3", 3],
			["h5", 6],
		]);

		// Q 波纹左裁：对 h1 (0..3) 在播放头 1.5s 处向左裁，保留段自己回到 0，后续也左移 1.5s
		const trimmedLeft = trimClips(project, tl, 1.5, [{ kind: "voice", trackId: "host", clipId: "h1" }], "left", newId, true);
		expect(trimmedLeft.rippled).toBe(true);
		expect(trimmedLeft.project.tracks[0].voiceClips[0]).toMatchObject({ start: 0, sourceIn: 1.5, sourceOut: 3 });
		expect(trimmedLeft.project.tracks[0].voiceClips[1].start).toBeCloseTo(1.5, 5);
		expect(trimmedLeft.project.manualCuts).toEqual([]);

		// 音乐轨波纹删除 m2 (4..7)：m3 移至 4，人声不受影响
		const musicRippled = deleteClips(project, [{ kind: "music", trackId: "bgm", clipId: "m2" }], true);
		expect(musicRippled.project.tracks[1].clips.map((c) => [c.id, c.start])).toEqual([
			["m1", 0],
			["m3", 4],
		]);
		expect(musicRippled.project.tracks[0].voiceClips[2].start).toBe(5);

		// findGapAt + closeGap：先原地留空删除 h3 (5..8)，再点空白处定位并一键合拢
		const leftGap = deleteClips(project, [{ kind: "voice", trackId: "host", clipId: "h3" }], false).project;
		expect(findGapAt(leftGap, "host", 1.0)).toBeNull();
		expect(findGapAt(leftGap, "host", 15.0)).toBeNull();
		const gap = findGapAt(leftGap, "host", 6.5);
		expect(gap).toEqual({ trackId: "host", kind: "voice", start: 5, end: 8 });
		const closed = closeGap(leftGap, gap!);
		expect(closed.closed).toBe(true);
		expect(closed.project.tracks[0].voiceClips.map((c) => c.start)).toEqual([0, 3, 5, 7]);
	});
});
