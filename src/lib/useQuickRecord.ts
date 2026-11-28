/**
 * [INPUT]: 依赖 @tauri-apps/api/event 的 listen；依赖 react；依赖 lib/api 的录音、设备与转写调用；依赖 lib/stores 的 playback；依赖 lib/timeline 的 outputToSession
 * [OUTPUT]: 导出 useQuickRecord 钩子、QuickRecording 类型与 rememberSource（录制台开录时记下主麦）
 * [POS]: 剪辑台里的「随时录音」（DESIGN.md §4.6）：不离开剪辑台，从播放头录进一行。
 *        用录制台上次的主麦，没有就用系统默认麦；不边录边放（不保证戴了耳机）。
 *        录完：换上后端返回的节目，「默认处理」开着自动转写时转写新的一段，并把新片段交给调用方选中；补处理由 useAutoEnhance 负责
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { processingDefaults } from "./defaults";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type LevelEvent, type Project, type ProjectView, type SourceSpec, type Timeline } from "./api";
import { playback } from "./stores";
import { outputToSession } from "./timeline";

const LAST_SOURCE = "studio.lastSource";

/** 录制台开录时调用：记下第一路音源，供剪辑台随时录音沿用 */
export function rememberSource(source: SourceSpec | undefined) {
	if (!source) return;
	try {
		localStorage.setItem(LAST_SOURCE, JSON.stringify(source));
	} catch {
		// 存不下就算了：下次用系统默认麦
	}
}

function lastSource(): SourceSpec | null {
	try {
		const raw = localStorage.getItem(LAST_SOURCE);
		return raw ? (JSON.parse(raw) as SourceSpec) : null;
	} catch {
		return null;
	}
}

export interface QuickRecording {
	/** 录进哪一行；null = 按音源名放到同名行或新行 */
	trackId: string | null;
	/** 起点（录音时间） */
	start: number;
	elapsed: number;
	stopping: boolean;
	/** 每 50 毫秒一个电平（0–1），画录音中的实时波形 */
	levels: number[];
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
			const devices = await api.listInputDevices();
			const remembered = lastSource();
			const device = devices.find((item) => item.name === remembered?.device) ?? devices.find((item) => item.isDefault) ?? devices[0];
			if (!device) return say("没有找到麦克风。", "error");
			const source: SourceSpec = {
				device: device.name,
				channel: remembered?.device === device.name ? remembered.channel : null,
				name: row?.name ?? remembered?.name ?? "主持人",
				gainDb: remembered?.device === device.name ? remembered.gainDb : 0,
				muted: false,
			};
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
			setRecording({ trackId, start: outputToSession(timeline, at), elapsed: 0, stopping: false, levels: [] });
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

	return { recording, toggle, stop };
}
