/**
 * [INPUT]: 依赖 @tauri-apps/api/event 的 listen；依赖 react；依赖 lib/api 的录音、设备与转写调用；依赖 lib/inputs 的 savedInput/pickInput；依赖 lib/stores 的 playback；依赖 lib/timeline 的 outputToSession
 * [OUTPUT]: 导出 useQuickRecord 钩子（recording、toggle、stop、setGain）与 QuickRecording 类型
 * [POS]: 剪辑台里的「随时录音」（DESIGN.md §4.6）：不离开剪辑台，从播放头录进一行。
 *        用这一行记下的麦（lib/inputs，按行名），没记过用主麦，再没有用系统默认麦；设备拔了会说一声。
 *        录音中可经 setGain 实时改录音音量。不边录边放（不保证戴了耳机）。
 *        录完：换上后端返回的节目，「默认处理」开着自动转写时转写新的一段，并把新片段交给调用方选中；补处理由 useAutoEnhance 负责
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { processingDefaults } from "./defaults";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type LevelEvent, type Project, type ProjectView, type SourceSpec, type Timeline } from "./api";
import { pickInput, savedInput } from "./inputs";
import { playback } from "./stores";
import { outputToSession } from "./timeline";

export interface QuickRecording {
	/** 录进哪一行；null = 按音源名放到同名行或新行 */
	trackId: string | null;
	/** 起点（录音时间） */
	start: number;
	elapsed: number;
	stopping: boolean;
	/** 每 50 毫秒一个电平（0–1），画录音中的实时波形 */
	levels: number[];
	/** 正在用的麦；录音按钮旁的菜单显示它，改音量时实时生效 */
	source: SourceSpec;
}

interface Options {
	project: Project;
	timeline: Timeline;
	replace: (view: ProjectView) => void;
	/** 录完选中新的一段 */
	onRecorded: (trackId: string, clipId: string) => void;
	say: (text: string, kind?: "info" | "error") => void;
	fail: (error: unknown) => void;
}

export function useQuickRecord({ project, timeline, replace, onRecorded, say, fail }: Options) {
	const [recording, setRecording] = useState<QuickRecording | null>(null);
	const latest = useRef({ project, timeline, replace, onRecorded, say, fail });
	latest.current = { project, timeline, replace, onRecorded, say, fail };

	useEffect(() => {
		if (!recording) return;
		const off = listen<LevelEvent>("record-levels", (event) => {
			const level = event.payload.levels[0] ?? 0;
			setRecording((current) => (current ? { ...current, elapsed: event.payload.elapsed, levels: [...current.levels, level] } : current));
		});
		return () => {
			void off.then((unlisten) => unlisten());
		};
	}, [recording !== null]); // eslint-disable-line react-hooks/exhaustive-deps

	const start = useCallback(async (trackId: string | null) => {
		const { project, timeline, say, fail } = latest.current;
		try {
			const row = project.tracks.find((track) => track.id === trackId);
			const name = row?.name ?? "主持人";
			const picked = pickInput(await api.listInputDevices(), savedInput(name), name);
			if (!picked) return say("没有找到麦克风。", "error");
			const { source, missing } = picked;
			if (missing) say(`没找到「${missing}」，这次用「${source.device}」录`);
			await api.pause();
			const at = playback.get().time;
			await api.startRecording({
				projectId: project.id,
				sources: [source],
				at,
				playAlong: false,
				monitor: false,
				promptSource: 0,
				includeRetro: false,
				trackId,
			});
			setRecording({ trackId, start: outputToSession(timeline, at), elapsed: 0, stopping: false, levels: [], source });
		} catch (error) {
			fail(error);
		}
	}, []);

	const stop = useCallback(async () => {
		const { project, replace, onRecorded, fail } = latest.current;
		setRecording((current) => (current ? { ...current, stopping: true } : current));
		try {
			const view = await api.stopRecording(false);
			setRecording(null);
			if (!view) return;
			replace(view);
			const known = new Set(project.takes.map((take) => take.id));
			const fresh = view.project.takes.filter((take) => !known.has(take.id));
			const row = view.project.tracks.find((track) => track.voiceClips.some((clip) => fresh.some((take) => take.id === clip.take)));
			const clip = row?.voiceClips.find((item) => fresh.some((take) => take.id === item.take));
			if (row && clip) onRecorded(row.id, clip.id);
			if (fresh.length > 0 && processingDefaults().autoTranscribe) {
				void api.transcribe(project.id, fresh.map((take) => take.id)).catch(fail);
			}
		} catch (error) {
			setRecording(null);
			fail(error);
		}
	}, []);

	const toggle = useCallback(
		(trackId: string | null) => {
			if (recording) void stop();
			else void start(trackId);
		},
		[recording, start, stop],
	);

	/** 录音中改录音音量：只有一路，就是第 0 路 */
	const setGain = useCallback((gainDb: number) => {
		setRecording((current) => (current ? { ...current, source: { ...current.source, gainDb } } : current));
		void api.setRecordSource(0, false, gainDb).catch(latest.current.fail);
	}, []);

	return { recording, toggle, stop, setGain };
}
