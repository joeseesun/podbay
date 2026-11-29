/**
 * [INPUT]: 依赖 lib/api 的 Project/Track/VoiceClip 类型；依赖 lib/timeline 的 clipEnd、mergeSpans
 * [OUTPUT]: 导出 ClipRef、TrimSide、clipAt、splitClip、trimClip、patchClip、moveClip、snapStart、removeClip、clipLabel
 * [POS]: 人声片段的纯函数层。时间线画布（选中）、片段检查器（改属性）、快捷键 S / Q / W / ⌫ 共用；
 *        后端 mixer.rs 只读 Track.voiceClips，拆分、改属性、删除都在这里完成后整体 commit。
 *        时间一律是录音时间（session 秒）：VoiceClip.start 与 splitClip 的拆分点都在这条轴上
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { Project, Track, VoiceClip } from "./api";
import { clipEnd, mergeSpans, trackSpeed } from "./timeline";

/** 选中的人声片段：哪一行、哪一段 */
export interface ClipRef {
	trackId: string;
	clipId: string;
}

/** 拆分点离片段两端至少这么远，避免切出几乎看不见的碎片 */
const MIN_CLIP = 0.1;

/** 录音时间 session 落在这一行的哪一段；不在任何一段里返回 undefined */
export function clipAt(track: Track, session: number): VoiceClip | undefined {
	const speed = trackSpeed(track);
	return track.voiceClips.find((clip) => session >= clip.start && session < clipEnd(clip, speed));
}

/**
 * 在录音时间 session 处拆分一段。离两端太近返回 null。
 * 右半段沿用左半段的设置；淡入留在左半段，淡出归右半段
 */
export function splitClip(track: Track, clipId: string, session: number, newId: () => string): { track: Track; right: VoiceClip } | null {
	const clip = track.voiceClips.find((item) => item.id === clipId);
	const speed = trackSpeed(track);
	if (!clip || session - clip.start < MIN_CLIP || clipEnd(clip, speed) - session < MIN_CLIP) return null;
	const cut = clip.sourceIn + (session - clip.start) * speed;
	const left: VoiceClip = { ...clip, sourceOut: cut, fadeOut: 0 };
	const right: VoiceClip = { ...clip, id: newId(), start: session, sourceIn: cut, fadeIn: 0 };
	const voiceClips = track.voiceClips.flatMap((item) => (item.id === clipId ? [left, right] : [item]));
	return { track: { ...track, voiceClips }, right };
}

/** 裁掉播放头哪一边：left = 去掉播放头之前（Q），right = 去掉播放头之后（W） */
export type TrimSide = "left" | "right";

/**
 * 把一段裁到录音时间 session（剪映「向左/向右裁剪」、Premiere Q/W）。
 * 等于在 session 拆分再删掉一边：删掉的那段时间里别的行也没有人声时，后面的内容往前补，与 removeClip 同一规则。
 * 离两端太近返回 null；留下的那一段 id 不变时沿用原 id
 */
export function trimClip(
	project: Project,
	trackId: string,
	clipId: string,
	session: number,
	side: TrimSide,
	newId: () => string,
): { project: Project; keep: ClipRef } | null {
	const track = project.tracks.find((item) => item.id === trackId);
	const result = track && splitClip(track, clipId, session, newId);
	if (!result) return null;
	const split = { ...project, tracks: project.tracks.map((item) => (item.id === trackId ? result.track : item)) };
	const [drop, keep] = side === "left" ? [clipId, result.right.id] : [result.right.id, clipId];
	return { project: removeClip(split, trackId, drop), keep: { trackId, clipId: keep } };
}

export function patchClip(track: Track, clipId: string, patch: Partial<VoiceClip>): Track {
	return { ...track, voiceClips: track.voiceClips.map((clip) => (clip.id === clipId ? { ...clip, ...patch } : clip)) };
}

/**
 * 删除一段。这段时间里其他行也没有人声时，同时把这段时间剪掉，后面的内容往前补，不留空白。
 * 录音文件留在 project.takes 里，撤销时原样回来
 */
export function removeClip(project: Project, trackId: string, clipId: string): Project {
	const track = project.tracks.find((item) => item.id === trackId);
	const clip = track?.voiceClips.find((item) => item.id === clipId);
	if (!track || !clip) return project;
	const span = { start: clip.start, end: clipEnd(clip, trackSpeed(track)) };
	const tracks = project.tracks.map((item) =>
		item.id === trackId ? { ...item, voiceClips: item.voiceClips.filter((entry) => entry.id !== clipId) } : item,
	);
	const covered = tracks.some((item) => {
		const s = trackSpeed(item);
		return item.voiceClips.some((entry) => entry.start < span.end && clipEnd(entry, s) > span.start);
	});
	return {
		...project,
		tracks,
		manualCuts: covered ? project.manualCuts : mergeSpans([...project.manualCuts, span]),
	};
}

/**
 * 把一段挪到 start（录音时间），可换到另一行人声。行内按起点重新排序。
 * 不处理重叠：重叠的片段在混音时相加，由用户自己摆
 */
export function moveClip(project: Project, fromTrackId: string, toTrackId: string, clipId: string, start: number): Project {
	const from = project.tracks.find((track) => track.id === fromTrackId);
	const clip = from?.voiceClips.find((item) => item.id === clipId);
	const to = project.tracks.find((track) => track.id === toTrackId);
	if (!from || !clip || !to) return project;
	const moved = { ...clip, start: Math.max(0, start) };
	const byStart = (a: VoiceClip, b: VoiceClip) => a.start - b.start;
	return {
		...project,
		tracks: project.tracks.map((track) => {
			if (track.id === fromTrackId && track.id === toTrackId) {
				return { ...track, voiceClips: track.voiceClips.map((item) => (item.id === clipId ? moved : item)).sort(byStart) };
			}
			if (track.id === fromTrackId) return { ...track, voiceClips: track.voiceClips.filter((item) => item.id !== clipId) };
			if (track.id === toTrackId) return { ...track, voiceClips: [...track.voiceClips, moved].sort(byStart) };
			return track;
		}),
	};
}

/**
 * 拖动吸附：片段的起点或终点离某个吸附点（别的片段两端、播放头、0）不到 tolerance 秒时，贴上去。
 * 返回吸附后的起点与吸到的点（画吸附线用）
 */
export function snapStart(start: number, length: number, points: number[], tolerance: number): { start: number; at: number | null } {
	let best: { start: number; at: number; gap: number } | null = null;
	for (const point of points) {
		for (const [edge, offset] of [
			[start, 0],
			[start + length, length],
		] as const) {
			const gap = Math.abs(edge - point);
			if (gap <= tolerance && (!best || gap < best.gap)) best = { start: point - offset, at: point, gap };
		}
	}
	return best ? { start: Math.max(0, best.start), at: best.at } : { start: Math.max(0, start), at: null };
}

/** 「第 2 / 3 段」这样的人话编号 */
export function clipLabel(track: Track, clipId: string): string {
	const count = track.voiceClips.length;
	if (count <= 1) return "整段";
	const index = track.voiceClips.findIndex((clip) => clip.id === clipId);
	return `第 ${index + 1} / ${count} 段`;
}
