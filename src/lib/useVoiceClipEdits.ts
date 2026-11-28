/**
 * [INPUT]: 依赖 react；依赖 lib/api 的 Project/Timeline；依赖 lib/stores 的 playback；依赖 lib/timeline 的 outputToSession；
 *          依赖 lib/voiceClips 的片段纯函数；依赖 lib/useClipEdits 的 newId；依赖 lib/format 的 clock
 * [OUTPUT]: 导出 useVoiceClipEdits 钩子（选中人声片段的信息、在播放头拆分、裁到播放头、删除这一段）
 * [POS]: 剪辑台人声片段的编辑动作，与音乐片段的 useClipEdits 对称。时间线、检查器与快捷键 S / Q / W / ⌫ 共用。
 *        拆分点 = 播放头（成片时间）换算到录音时间
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useCallback, useMemo } from "react";
import type { Project, Timeline } from "./api";
import { clock } from "./format";
import { playback } from "./stores";
import { outputToSession } from "./timeline";
import { newId } from "./useClipEdits";
import { type ClipRef, removeClip, splitClip, type TrimSide, trimClip } from "./voiceClips";

interface Options {
	project: Project;
	timeline: Timeline;
	commit: (project: Project) => void;
	selectedVoiceClip: ClipRef | null;
	setSelectedVoiceClip: (clip: ClipRef | null) => void;
	say: (text: string, kind?: "info" | "error") => void;
}

export function useVoiceClipEdits({ project, timeline, commit, selectedVoiceClip, setSelectedVoiceClip, say }: Options) {
	const voiceClipInfo = useMemo(() => {
		if (!selectedVoiceClip) return null;
		const track = project.tracks.find((item) => item.id === selectedVoiceClip.trackId);
		const clip = track?.voiceClips.find((item) => item.id === selectedVoiceClip.clipId);
		const take = clip && project.takes.find((item) => item.id === clip.take);
		return track && clip && take ? { track, clip, take } : null;
	}, [project, selectedVoiceClip]);

	const splitSelectedVoiceClip = useCallback(() => {
		if (!voiceClipInfo) return;
		const { track, clip } = voiceClipInfo;
		const session = outputToSession(timeline, playback.get().time);
		const result = splitClip(track, clip.id, session, newId);
		if (!result) {
			say("先把播放头移到选中片段的内部（离两端至少 0.1 秒），再拆分。", "error");
			return;
		}
		commit({ ...project, tracks: project.tracks.map((item) => (item.id === track.id ? result.track : item)) });
		setSelectedVoiceClip({ trackId: track.id, clipId: result.right.id });
		say(`已在 ${clock(session)} 把这一段拆成两段。`);
	}, [voiceClipInfo, timeline, commit, project, setSelectedVoiceClip, say]);

	/** Q / W：把选中的一段裁到播放头，去掉前面或后面 */
	const trimSelectedVoiceClip = useCallback(
		(side: TrimSide) => {
			if (!voiceClipInfo) return;
			const { track, clip } = voiceClipInfo;
			const result = trimClip(project, track.id, clip.id, outputToSession(timeline, playback.get().time), side, newId);
			if (!result) {
				say("先把播放头移到选中片段的内部（离两端至少 0.1 秒），再裁剪。", "error");
				return;
			}
			commit(result.project);
			setSelectedVoiceClip(result.keep);
		},
		[voiceClipInfo, timeline, commit, project, setSelectedVoiceClip, say],
	);

	const deleteSelectedVoiceClip = useCallback(() => {
		if (!voiceClipInfo) return;
		commit(removeClip(project, voiceClipInfo.track.id, voiceClipInfo.clip.id));
		setSelectedVoiceClip(null);
		say("已删除这一段，可撤销（⌘Z）。");
	}, [voiceClipInfo, commit, project, setSelectedVoiceClip, say]);

	return { voiceClipInfo, splitSelectedVoiceClip, trimSelectedVoiceClip, deleteSelectedVoiceClip };
}
