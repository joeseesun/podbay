/**
 * [INPUT]: 依赖 react；依赖 lib/api 的 Project/Timeline；依赖 lib/stores 的 playback；依赖 lib/timeline 的 outputToSession/cutRanges；
 *          依赖 lib/voiceParts 的片段纯函数；依赖 lib/useClipEdits 的 newId；依赖 lib/format 的 clock
 * [OUTPUT]: 导出 useVoicePartEdits 钩子（选中人声片段的信息、在播放头拆分、剪掉这一段）
 * [POS]: 剪辑台人声片段的编辑动作，与音乐片段的 useClipEdits 对称。时间线、检查器与快捷键 S / ⌫ 共用。
 *        拆分点由播放头（成片时间）换算到录音时间再减去轨道偏移，落在素材内秒数上
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useCallback, useMemo } from "react";
import type { Project, Timeline } from "./api";
import { clock } from "./format";
import { playback } from "./stores";
import { cutRanges, outputToSession } from "./timeline";
import { newId } from "./useClipEdits";
import { type PartRef, splitPart, voiceParts } from "./voiceParts";

interface Options {
	project: Project;
	timeline: Timeline;
	commit: (project: Project) => void;
	selectedPart: PartRef | null;
	setSelectedPart: (part: PartRef | null) => void;
	say: (text: string, kind?: "info" | "error") => void;
}

export function useVoicePartEdits({ project, timeline, commit, selectedPart, setSelectedPart, say }: Options) {
	const partInfo = useMemo(() => {
		if (!selectedPart) return null;
		const track = project.tracks.find((item) => item.id === selectedPart.trackId && item.kind === "voice");
		const part = track && voiceParts(track).find((item) => item.id === selectedPart.partId);
		return track && part ? { track, part } : null;
	}, [project, selectedPart]);

	const splitSelectedPart = useCallback(() => {
		if (!partInfo) return;
		const { track } = partInfo;
		const session = outputToSession(timeline, playback.get().time);
		const result = splitPart(track, session - track.offset, newId);
		if (!result) {
			say("先把播放头移到选中片段的内部（离两端至少 0.1 秒），再拆分。", "error");
			return;
		}
		commit({ ...project, tracks: project.tracks.map((item) => (item.id === track.id ? result.track : item)) });
		setSelectedPart({ trackId: track.id, partId: result.right.id });
		say(`已在 ${clock(session)} 把「${track.name}」拆成两段。`);
	}, [partInfo, timeline, commit, project, setSelectedPart, say]);

	/** 剪掉片段的时间：多轨共用剪辑表，所有人声在这段时间一起剪，保持同步 */
	const cutSelectedPart = useCallback(() => {
		if (!partInfo) return;
		const { track, part } = partInfo;
		// 没拆分过的整条不一键剪掉：点一下波形就会选中它，误按 ⌫ 会剪光整期
		if (voiceParts(track).length <= 1) {
			say("先按 S 把要剪的部分拆出来，再剪掉那一段。", "error");
			return;
		}
		commit(cutRanges(project, [{ start: track.offset + part.start, end: track.offset + part.end }]));
		setSelectedPart(null);
		say("已剪掉这一段，可撤销（⌘Z）。");
	}, [partInfo, commit, project, setSelectedPart, say]);

	return { partInfo, splitSelectedPart, cutSelectedPart };
}
