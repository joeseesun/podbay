/**
 * [INPUT]: 依赖 lib/api 的 EnhanceOptions、Project、Track、TrackKind 类型；依赖 lib/useClipEdits 的 newId
 * [OUTPUT]: 导出 DEFAULT_ENHANCE（与后端 EnhanceOptions::default 一致）、blankTrack（新建一行）
 * [POS]: 前端新建音轨的唯一出处。音轨头的「+ 新建音轨」、测试夹具与 devMock 都从这里取空行
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { EnhanceOptions, Project, Track, TrackKind } from "./api";
import { newId } from "./useClipEdits";

export const DEFAULT_ENHANCE: EnhanceOptions = {
	denoise: true,
	strength: 0.5,
	highpass: true,
	deess: false,
	compress: true,
	leveler: true,
	normalize: true,
	targetLufs: -16,
	timbre: "natural",
};

/** 新建一行：名字在节目里不重复（「人声」「人声 2」…） */
export function blankTrack(project: Project, kind: TrackKind, id: string = newId()): Track {
	const base = kind === "voice" ? "人声" : "音乐";
	const taken = new Set(project.tracks.map((track) => track.name));
	let name = base;
	for (let n = 2; taken.has(name); n++) name = `${base} ${n}`;
	return {
		id,
		name,
		kind,
		color: null,
		gainDb: kind === "music" ? -6 : 0,
		muted: false,
		enhance: { ...DEFAULT_ENHANCE },
		useEnhanced: true,
		voiceClips: [],
		clips: [],
		duck: kind === "music",
		duckDb: -14,
	};
}
