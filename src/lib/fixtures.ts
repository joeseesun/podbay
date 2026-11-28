/**
 * [INPUT]: 依赖 lib/api 的 Project、Track、Take、Word 类型；依赖 lib/tracks 的 DEFAULT_ENHANCE
 * [OUTPUT]: 导出 voiceTrack、take、oneTakeProject
 * [POS]: 前端的节目样板：单元测试与 devMock 共用。与后端 src-tauri/src/fixtures.rs 的 one_take 同形（一行一段录音）
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { Project, Take, Track, Word } from "./api";
import { DEFAULT_ENHANCE } from "./tracks";

/** 一行人声；clips 为这一行的片段 */
export function voiceTrack(id: string, name: string, voiceClips: Track["voiceClips"] = []): Track {
	return { id, name, kind: "voice", color: null, gainDb: 0, muted: false, enhance: { ...DEFAULT_ENHANCE }, useEnhanced: true, voiceClips, clips: [], duck: false, duckDb: -12 };
}

/** 一段录音：asset 同名 wav，时长默认取最后一个字结束再加 1 秒 */
export function take(id: string, words: Word[], duration?: number): Take {
	const end = words.reduce((max, word) => Math.max(max, word.end), 0) + 1;
	return { id, name: "主持人", asset: `${id}.wav`, enhancedAsset: null, repairedAsset: null, enhanceReport: null, duration: duration ?? end, words, language: "zh" };
}

/** 一行一段录音的节目，片段从录音时间 0 开始 */
export function oneTakeProject(words: Word[], extra: Partial<Project> = {}): Project {
	const recorded = take("k1", words);
	return {
		version: 1,
		id: "p",
		name: "t",
		createdAt: "",
		updatedAt: "",
		manualCuts: [],
		pauseRule: { enabled: false, longerThan: 1, keep: 0.5 },
		masterGainDb: 0,
		showNotes: null,
		script: "",
		markers: [],
		showId: "",
		takes: [recorded],
		tracks: [
			voiceTrack("t1", "主持人", [
				{ id: "c1", take: recorded.id, start: 0, sourceIn: 0, sourceOut: recorded.duration, gainDb: 0, fadeIn: 0, fadeOut: 0, source: "auto" },
			]),
		],
		...extra,
	};
}
