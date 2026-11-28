/**
 * [INPUT]: 依赖 lib/api 的 Project/Track/VoiceClip 类型；依赖 lib/timeline 的 clipEnd、mergeSpans
 * [OUTPUT]: 导出 ClipRef、clipAt、splitClip、patchClip、removeClip、clipLabel
 * [POS]: 人声片段的纯函数层。时间线画布（选中）、片段检查器（改属性）、快捷键 S / ⌫ 共用；
 *        后端 mixer.rs 只读 Track.voiceClips，拆分、改属性、删除都在这里完成后整体 commit。
 *        时间一律是录音时间（session 秒）：VoiceClip.start 与 splitClip 的拆分点都在这条轴上
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { Project, Track, VoiceClip } from "./api";
import { clipEnd, mergeSpans } from "./timeline";

/** 选中的人声片段：哪一行、哪一段 */
export interface ClipRef {
	trackId: string;
	clipId: string;
}

/** 拆分点离片段两端至少这么远，避免切出几乎看不见的碎片 */
const MIN_CLIP = 0.1;

/** 录音时间 session 落在这一行的哪一段；不在任何一段里返回 undefined */
export function clipAt(track: Track, session: number): VoiceClip | undefined {
	return track.voiceClips.find((clip) => session >= clip.start && session < clipEnd(clip));
}

/**
 * 在录音时间 session 处拆分一段。离两端太近返回 null。
 * 右半段沿用左半段的设置；淡入留在左半段，淡出归右半段
 */
export function splitClip(track: Track, clipId: string, session: number, newId: () => string): { track: Track; right: VoiceClip } | null {
	const clip = track.voiceClips.find((item) => item.id === clipId);
	if (!clip || session - clip.start < MIN_CLIP || clipEnd(clip) - session < MIN_CLIP) return null;
	const cut = clip.sourceIn + (session - clip.start);
	const left: VoiceClip = { ...clip, sourceOut: cut, fadeOut: 0 };
	const right: VoiceClip = { ...clip, id: newId(), start: session, sourceIn: cut, fadeIn: 0 };
	const voiceClips = track.voiceClips.flatMap((item) => (item.id === clipId ? [left, right] : [item]));
	return { track: { ...track, voiceClips }, right };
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
	const span = { start: clip.start, end: clipEnd(clip) };
	const tracks = project.tracks.map((item) =>
		item.id === trackId ? { ...item, voiceClips: item.voiceClips.filter((entry) => entry.id !== clipId) } : item,
	);
	const covered = tracks.some((item) => item.voiceClips.some((entry) => entry.start < span.end && clipEnd(entry) > span.start));
	return {
		...project,
		tracks,
		manualCuts: covered ? project.manualCuts : mergeSpans([...project.manualCuts, span]),
	};
}

/** 「第 2 / 3 段」这样的人话编号 */
export function clipLabel(track: Track, clipId: string): string {
	const count = track.voiceClips.length;
	if (count <= 1) return "整段";
	const index = track.voiceClips.findIndex((clip) => clip.id === clipId);
	return `第 ${index + 1} / ${count} 段`;
}
