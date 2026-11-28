/**
 * [INPUT]: 依赖 react 的 useEffect、useRef；依赖 lib/api 的 enhanceTrack；依赖 lib/stores 的 runningTask、tasks；依赖 lib/voiceRows 的 rowState；依赖 lib/timeline 的 isVoice
 * [OUTPUT]: 导出 useAutoEnhance 钩子
 * [POS]: 剪辑台层的自动补处理。处理过的行接着录了新段、或改了处方，稍等片刻按这一行的处方补处理（后端只重做过期的录音）；
 *        「默认处理」开着自动降噪时，新录进来、从没处理过的行也自动处理（用原声的行除外）。
 *        放在 Editor 而不是声音卡片里：不管检查器正在显示什么都生效。同一份「处方 + 录音集合」只自动试一次，失败不反复重试
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect, useRef } from "react";
import { api, type Project } from "./api";
import { runningTask, tasks, useStore } from "./stores";
import { isVoice } from "./timeline";
import { processingDefaults } from "./defaults";
import { rowState } from "./voiceRows";

/** 改完设置后等这么久再重算，拖滑块时不会连发任务 */
const RERUN_DELAY_MS = 900;

export function useAutoEnhance(project: Project, onError: (error: unknown) => void) {
	useStore(tasks);
	const attempted = useRef(new Map<string, string>());
	const busy = Boolean(runningTask(project.id, "pipeline"));
	const due = busy
		? []
		: project.tracks
				.filter(isVoice)
				.filter((track) => !runningTask(project.id, "enhance", track.id))
				.map((track) => ({ track, state: rowState(project, track) }))
				// 处理过的行接着录了或改了处方 → 补处理；「默认处理」开着自动降噪时，从没处理过的行也处理（选了原声的行除外）
				.filter(({ track, state }) => state.stale || (state.untouched && track.useEnhanced && processingDefaults().autoEnhance))
				.map(({ track, state }) => ({ track, signature: `${JSON.stringify(track.enhance)}|${state.takes.map((take) => take.id).join(",")}` }))
				.filter(({ track, signature }) => attempted.current.get(track.id) !== signature);
	const key = due.map(({ track, signature }) => `${track.id}:${signature}`).join(";");

	useEffect(() => {
		if (due.length === 0) return;
		const timer = window.setTimeout(() => {
			for (const { track, signature } of due) {
				attempted.current.set(track.id, signature);
				void api.enhanceTrack(project.id, track.id, track.enhance).catch(onError);
			}
		}, RERUN_DELAY_MS);
		return () => window.clearTimeout(timer);
		// key 代表 due 的内容
	}, [key, project.id]); // eslint-disable-line react-hooks/exhaustive-deps
}
