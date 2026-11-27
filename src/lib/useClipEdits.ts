/**
 * [INPUT]: 依赖 react；依赖 lib/api 的 Project 类型；依赖 lib/stores 的 playback；依赖 lib/format 的 clock
 * [OUTPUT]: 导出 useClipEdits 钩子（选中音乐片段的信息、在播放头分割、删除）与 newId
 * [POS]: 剪辑台音乐片段的编辑动作。从 Editor 抽出，时间线与检查器共用
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useCallback, useMemo } from "react";
import type { Project } from "./api";
import { clock } from "./format";
import { playback } from "./stores";

export function newId(): string {
	return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

interface Options {
	project: Project;
	commit: (project: Project) => void;
	selectedClip: string | null;
	setSelectedClip: (id: string | null) => void;
	say: (text: string, kind?: "info" | "error") => void;
}

export function useClipEdits({ project, commit, selectedClip, setSelectedClip, say }: Options) {
	const clipInfo = useMemo(() => {
		for (const track of project.tracks) {
			const clip = track.clips.find((item) => item.id === selectedClip);
			if (clip) return { track, clip };
		}
		return null;
	}, [project, selectedClip]);

	const splitSelectedClip = useCallback(() => {
		if (!clipInfo) return;
		const { track, clip } = clipInfo;
		const playTime = playback.get().time;
		const clipEnd = clip.start + (clip.sourceOut - clip.sourceIn);
		if (playTime <= clip.start + 0.15 || playTime >= clipEnd - 0.15) {
			say("请先把播放头移到选中音乐片段的内部，再点击分割。", "error");
			return;
		}
		const splitSource = clip.sourceIn + (playTime - clip.start);
		const left = { ...clip, sourceOut: splitSource, fadeOut: Math.min(clip.fadeOut, 0.2) };
		const right = { ...clip, id: newId(), start: playTime, sourceIn: splitSource, fadeIn: Math.min(clip.fadeIn, 0.2) };
		commit({
			...project,
			tracks: project.tracks.map((t) =>
				t.id === track.id ? { ...t, clips: t.clips.flatMap((c) => (c.id === clip.id ? [left, right] : [c])) } : t,
			),
		});
		setSelectedClip(right.id);
		say(`已在 ${clock(playTime)} 分割音乐片段。`);
	}, [clipInfo, commit, project, say]);

	const deleteClip = useCallback(() => {
		if (!selectedClip) return;
		commit({
			...project,
			tracks: project.tracks.map((track) => ({ ...track, clips: track.clips.filter((clip) => clip.id !== selectedClip) })),
		});
		setSelectedClip(null);
	}, [commit, project, selectedClip]);

	return { clipInfo, splitSelectedClip, deleteClip };
}
