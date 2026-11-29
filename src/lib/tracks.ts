/**
 * [INPUT]: 依赖 lib/api 的 EnhanceOptions、Project、Track、TrackKind 类型；依赖 lib/useClipEdits 的 newId
 * [OUTPUT]: 导出 DEFAULT_ENHANCE（与后端 EnhanceOptions::default 一致）、blankTrack（新建一行，不分人声音乐，处理设置取「默认处理」）
 * [POS]: 前端新建音轨的唯一出处。音轨头的「+ 新建音轨」、测试夹具与 devMock 都从这里取空行
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { ProcessingDefaults, Project, Track } from "./api";
import { processingDefaults } from "./defaults";
import { newId } from "./useClipEdits";

export { DEFAULT_ENHANCE } from "./defaults";

/** 新建一行：名字在节目里不重复（「音轨 1」「音轨 2」…）。任何一行都能录音、放人声音频和音乐 */
export function blankTrack(project: Project, id: string = newId(), defaults: Pick<ProcessingDefaults, "enhance" | "useEnhanced" | "duck" | "duckDb"> = processingDefaults()): Track {
	const taken = new Set(project.tracks.map((track) => track.name));
	let n = project.tracks.length + 1;
	while (taken.has(`音轨 ${n}`)) n++;
	return {
		id,
		name: `音轨 ${n}`,
		kind: "voice",
		color: null,
		gainDb: 0,
		muted: false,
		locked: false,
		speed: 1,
		enhance: { ...defaults.enhance },
		useEnhanced: defaults.useEnhanced,
		voiceClips: [],
		clips: [],
		// 闪避只作用于这一行里的音乐片段
		duck: defaults.duck,
		duckDb: defaults.duckDb,
	};
}
