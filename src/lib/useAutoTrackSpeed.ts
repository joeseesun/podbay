/**
 * [INPUT]: 依赖 react 的 useEffect、useRef；依赖 lib/api 的 Project、prepareTrackSpeed；依赖 lib/stores 的 runningTask、tasks；依赖 lib/timeline 的 trackSpeed
 * [OUTPUT]: 导出 useAutoTrackSpeed 钩子
 * [POS]: 剪辑台层的非破坏性整轨倍速缓存控制器：监听任意非 1.0x 轨道及其素材变化，防抖 350 ms 后后台渲染变速不变调缓存并热刷新播放器，同一签名不重复执行
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect, useRef } from "react";
import { api, type Project } from "./api";
import { runningTask, tasks, useStore } from "./stores";
import { trackSpeed } from "./timeline";

const SPEED_RENDER_DEBOUNCE_MS = 350;

function speedSignature(project: Project, trackId: string, speed: number): string {
	const track = project.tracks.find((item) => item.id === trackId);
	if (!track) return "";
	const takeAssets = [...new Set(track.voiceClips.map((c) => c.take))]
		.map((id) => {
			const take = project.takes.find((t) => t.id === id);
			return take ? `${take.id}:${take.asset}:${take.enhancedAsset ?? ""}` : id;
		})
		.join(",");
	const musicAssets = [...new Set(track.clips.map((c) => c.asset))].join(",");
	return `${speed.toFixed(2)}|${takeAssets}|${musicAssets}`;
}

export function useAutoTrackSpeed(project: Project, onError: (error: unknown) => void) {
	useStore(tasks);
	const attempted = useRef(new Map<string, string>());
	const due = project.tracks
		.map((track) => ({ track, speed: trackSpeed(track) }))
		.filter(({ track, speed }) => speed !== 1 && (track.voiceClips.length > 0 || track.clips.length > 0))
		.filter(({ track }) => !runningTask(project.id, "speed", track.id))
		.map(({ track, speed }) => ({ track, signature: speedSignature(project, track.id, speed) }))
		.filter(({ track, signature }) => signature.length > 0 && attempted.current.get(track.id) !== signature);
	const key = due.map(({ track, signature }) => `${track.id}:${signature}`).join(";");

	useEffect(() => {
		if (due.length === 0) return;
		const timer = window.setTimeout(() => {
			for (const { track, signature } of due) {
				attempted.current.set(track.id, signature);
				void api.prepareTrackSpeed(project.id, track.id).catch(onError);
			}
		}, SPEED_RENDER_DEBOUNCE_MS);
		return () => window.clearTimeout(timer);
		// key 精确代表当前所有待渲染的倍速轨道与素材签名
	}, [key, project.id]); // eslint-disable-line react-hooks/exhaustive-deps
}
