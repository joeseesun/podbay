/**
 * [INPUT]: 依赖 lib/api 的 Track、VoicePart 类型
 * [OUTPUT]: 导出 PartRef、voiceParts、partAt、splitPart、patchPart 与 partLabel
 * [POS]: 人声片段的纯函数层。时间线画布（选中、画分界）、片段检查器（改属性）与快捷键 S（拆分）共用；
 *        后端 mixer.rs 只读 Track.parts，拆分与改属性都在这里完成后整体 commit。
 *        时间一律是素材内秒数：选中点 = 录音时间 − track.offset
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { Track, VoicePart } from "./api";

/** 选中的人声片段：哪条轨、哪一段 */
export interface PartRef {
	trackId: string;
	partId: string;
}

/** 拆分点离片段边界至少这么远，避免切出几乎看不见的碎片 */
const MIN_PART = 0.1;

function wholePart(track: Track): VoicePart {
	return { id: "", start: 0, end: Math.max(0, track.duration), gainDb: 0, fadeIn: 0, fadeOut: 0, source: "auto" };
}

/** 片段视图：没拆分过时返回覆盖整轨的一段（id 为空串） */
export function voiceParts(track: Track): VoicePart[] {
	return track.parts.length > 0 ? track.parts : [wholePart(track)];
}

/** 素材内 local 秒落在哪一段。超出两端时归首段或末段 */
export function partAt(track: Track, local: number): VoicePart {
	const parts = voiceParts(track);
	return parts.find((part) => local >= part.start && local < part.end) ?? (local < parts[0].start ? parts[0] : parts[parts.length - 1]);
}

/**
 * 在素材内 local 秒处拆分。离边界太近返回 null。
 * 右半段沿用左半段的设置；淡入留在左半段，淡出归右半段
 */
export function splitPart(track: Track, local: number, newId: () => string): { track: Track; right: VoicePart } | null {
	const parts = voiceParts(track);
	const index = parts.findIndex((part) => local > part.start && local < part.end);
	if (index < 0) return null;
	const part = parts[index];
	if (local - part.start < MIN_PART || part.end - local < MIN_PART) return null;
	const left: VoicePart = { ...part, id: part.id || newId(), end: local, fadeOut: 0 };
	const right: VoicePart = { ...part, id: newId(), start: local, fadeIn: 0 };
	const next = [...parts.slice(0, index), left, right, ...parts.slice(index + 1)];
	return { track: { ...track, parts: next }, right };
}

/** 改一段的属性。未拆分的整轨一段（id 为空）改动后落成显式的一段 */
export function patchPart(track: Track, partId: string, patch: Partial<VoicePart>, newId: () => string): Track {
	const parts = voiceParts(track).map((part) => (part.id === partId ? { ...part, id: part.id || newId(), ...patch } : part));
	return { ...track, parts };
}

/** 「第 2 / 3 段」这样的人话编号 */
export function partLabel(track: Track, partId: string): string {
	const parts = voiceParts(track);
	if (parts.length <= 1) return "整条";
	const index = parts.findIndex((part) => part.id === partId);
	return `第 ${index + 1} / ${parts.length} 段`;
}
