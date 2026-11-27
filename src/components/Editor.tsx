/**
 * [INPUT]: 依赖 Tauri 事件/拖拽/对话框、lib/{api,commands,format,notify,stores,timeline,useClipEdits,useProject} 与工作台各子组件
 * [OUTPUT]: 导出 Editor 工作台组件（打开一期节目时的唯一容器）
 * [POS]: 工作台外壳（DESIGN.md §2）：持有节目、当前台与剪辑视图状态；标题栏状态由 deriveBar 推导，动作经 useCommand 注册给原生菜单
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { ask, open } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, errorText, type MarkerKind, type ProjectView, type RecoveryInfo, type Settings, type Span, type TrackKind } from "../lib/api";
import { clock } from "../lib/format";
import { useCommand } from "../lib/commands";
import { notify } from "../lib/notify";
import { onTask, playback, tasks, useStore } from "../lib/stores";
import {
	cutRanges,
	isVoice,
	mergedWords,
	outputRangeToSession,
	outputToSession,
	restoreRange,
	sessionToOutput,
	setWordsDeleted,
} from "../lib/timeline";
import { newId, useClipEdits } from "../lib/useClipEdits";
import { useProject } from "../lib/useProject";
import { EditEmptyState } from "./EditEmptyState";
import { EditorTimeline } from "./EditorTimeline";
import { IconBookmark, IconScissors, IconUpload, IconWand } from "./Icons";
import { CleanPanel, EnhancePanel, MarkersPanel } from "./Panels";
import { type PublishItem, PublishStage } from "./PublishStage";
import { type RecordPhase, RecordStudio } from "./RecordStudio";
import { RecoveryModal } from "./RecoveryModal";
import { SelectionPill } from "./SelectionPill";
import type { SettingsLink } from "./SettingsView";
import { ShortcutsModal } from "./ShortcutsModal";
import { TranscriptSearchBar, useTranscriptSearch } from "./TranscriptSearch";
import { type TranscriptFont, TranscriptToolbar } from "./TranscriptToolbar";
import type { ViewMode } from "./TimelineCanvas";
import { selectionKeys, TranscriptView, type WordSelection } from "./TranscriptView";
import { TransportBar } from "./TransportBar";
import { deriveBar, type Stage, WorkbenchBar } from "./WorkbenchBar";

const AUDIO_EXTENSIONS = ["wav", "mp3", "m4a", "aac", "flac", "ogg", "opus", "aiff", "aif", "caf", "mp4", "mov", "webm", "mkv"];
const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];

type Tab = "clean" | "enhance" | "markers";

interface Props {
	initial: ProjectView;
	initialStage?: Stage;
	settingsVersion: number;
	onBack: () => void;
	onSettings: (section?: SettingsLink) => void;
}

function isTyping(target: EventTarget | null): boolean {
	const element = target as HTMLElement | null;
	if (!element) return false;
	return element.tagName === "INPUT" || element.tagName === "TEXTAREA" || element.tagName === "SELECT" || element.isContentEditable;
}


export function Editor({ initial, initialStage, settingsVersion, onBack, onSettings }: Props) {
	const handle = useProject(initial);
	const { project, timeline, commit } = handle;
	const [mode, setMode] = useState<ViewMode>("edited");
	const [pps, setPps] = useState(24);
	const [fitSignal, setFitSignal] = useState(0);
	const [selection, setSelection] = useState<Span | null>(null);
	const [selectedClip, setSelectedClip] = useState<string | null>(null);
	const [wordSel, setWordSel] = useState<WordSelection | null>(null);
	const [editTrigger, setEditTrigger] = useState(0);
	const [tab, setTab] = useState<Tab>("clean");
	const [sideOpen, setSideOpen] = useState(true);
	const [timelineOpen, setTimelineOpen] = useState(true);
	const [timelineHeight, setTimelineHeight] = useState(256);
	const [splitting, setSplitting] = useState(false);
	// 三台：没有人声轨时先进录制台（DESIGN.md §2）
	const [stage, setStage] = useState<Stage>(() => initialStage ?? (initial.project.tracks.some(isVoice) ? "edit" : "record"));
	const [recLocked, setRecLocked] = useState(false);
	const [publishItem, setPublishItem] = useState<PublishItem>("audio");
	const recording = stage === "record";
	const onPhase = useCallback((phase: RecordPhase) => setRecLocked(phase !== "setup"), []);
	const [follow, setFollow] = useState(true);
	const [hideDeleted, setHideDeleted] = useState(false);
	const [txFont, setTxFont] = useState<TranscriptFont>("sans");
	const [txSize, setTxSize] = useState(17);
	const [shortcutsOpen, setShortcutsOpen] = useState(false);
	const [dropHover, setDropHover] = useState(false);
	const [settings, setSettings] = useState<Settings | null>(null);
	const [recovery, setRecovery] = useState<RecoveryInfo | null>(null);
	const [recovering, setRecovering] = useState(false);
	const status = useStore(playback);
	const running = useStore(tasks).filter((task) => task.projectId === project.id && task.status === "running");
	const stopAt = useRef<number | null>(null);

	const say = useCallback((text: string, kind: "info" | "error" = "info") => void notify(text, { kind }), []);
	const fail = useCallback((error: unknown) => say(errorText(error), "error"), [say]);

	useEffect(() => {
		if (handle.error) notify(handle.error, { kind: "error" });
	}, [handle.error]);

	useEffect(() => {
		api.getSettings().then(setSettings).catch(fail);
	}, [fail, settingsVersion]);

	// Check for interrupted recordings on project open.
	useEffect(() => {
		api
			.pendingRecovery(project.id)
			.then((info) => {
				if (info) setRecovery(info);
			})
			.catch(() => undefined);
	}, [project.id]);

	const handleRecovery = async (keep: boolean) => {
		setRecovering(true);
		try {
			const view = await api.recoverRecording(project.id, keep);
			setRecovery(null);
			if (view) {
				handle.replace(view);
				say("已成功抢救上次异常中断的录音音轨！");
			} else if (!keep) {
				say("已清理残余的未保存录音文件。");
			}
		} catch (err) {
			fail(err);
		} finally {
			setRecovering(false);
		}
	};

	useEffect(() => {
		let active = true;
		const unlistenPromise = getCurrentWebview().onDragDropEvent((event) => {
			if (!active || recLocked) return;
			if (event.payload.type === "over" || event.payload.type === "enter") setDropHover(true);
			else if (event.payload.type === "leave") setDropHover(false);
			else if (event.payload.type === "drop") {
				setDropHover(false);
				const paths = event.payload.paths.filter((p) => AUDIO_EXTENSIONS.includes(p.split(".").pop()?.toLowerCase() ?? ""));
				if (paths.length > 0) {
					setStage("edit");
					api.importAudio({ projectId: project.id, paths, kind: "voice", at: 0 }).catch(fail);
				}
				else if (event.payload.paths.length > 0) say("拖入的文件中没有支持的音频或视频格式。", "error");
			}
		});
		return () => {
			active = false;
			void unlistenPromise.then((off) => off());
		};
	}, [fail, project.id, recLocked, say]);

	useEffect(() => {
		const stop = listen<ProjectView>("project", (event) => handle.replace(event.payload));
		return () => {
			void stop.then((unlisten) => unlisten());
		};
	}, [handle.replace]);

	useEffect(
		() =>
			onTask((task) => {
				if (task.projectId !== project.id) return;
				const result = (task.result ?? {}) as Record<string, number | string>;
				if (task.status === "error") say(task.error ?? "任务失败", "error");
				if (task.status !== "done") return;
				if (task.kind === "transcribe") {
					const crosstalk = Number(result.crosstalk ?? 0);
					say(`转写完成，共 ${result.words} 个字词${crosstalk > 0 ? `，已去掉 ${crosstalk} 个串音字` : ""}。口水词已标黄。`);
				} else if (task.kind === "review") {
					say(`AI 精修完成：剪掉 ${result.hidden} 处口水词，修正 ${result.rewritten} 处错字。可随时点字恢复。`);
				} else if (task.kind === "enhance") {
					say("声音美化完成，已切换到美化声轨。点音轨上的「美化/原声」可实时对比。");
				} else if (task.kind === "export") {
					say(`已导出到 ${result.path}`);
				} else if (task.kind === "notes") {
					setStage("publish");
					setPublishItem("notes");
				}
			}),
		[project.id, say],
	);

	useEffect(
		() =>
			playback.subscribe(() => {
				const current = playback.get();
				if (stopAt.current !== null && current.playing && current.time >= stopAt.current) {
					stopAt.current = null;
					void api.pause();
				}
				if (!current.playing) stopAt.current = null;
			}),
		[],
	);

	const seek = useCallback((output: number) => {
		const time = Math.max(0, output);
		playback.set({ ...playback.get(), time });
		void api.seek(time);
	}, []);

	const togglePlay = useCallback(() => {
		if (playback.get().playing) void api.pause();
		else api.play(playback.get().time).catch(fail);
	}, [fail]);

	const setSpeed = useCallback(
		(next: number) => {
			const clamped = Math.max(0.5, Math.min(2.5, Number(next.toFixed(2))));
			void api
				.setPlaybackSpeed(clamped)
				.then((applied) => playback.set({ ...playback.get(), speed: applied }))
				.catch(fail);
		},
		[fail],
	);

	const cycleSpeed = useCallback(() => {
		const cur = status.speed || 1;
		const idx = SPEEDS.findIndex((s) => s > cur + 0.01);
		setSpeed(SPEEDS[idx >= 0 ? idx : 0]);
	}, [setSpeed, status.speed]);

	const viewSelectionToSession = useCallback(
		(span: Span): Span =>
			mode === "original" ? span : { start: outputToSession(timeline, span.start), end: outputToSession(timeline, span.end) },
		[mode, timeline],
	);

	const cutSelection = useCallback(() => {
		if (!selection) return;
		const ranges = mode === "edited" ? outputRangeToSession(timeline, selection.start, selection.end) : [selection];
		commit(cutRanges(project, ranges));
		setSelection(null);
		seek(mode === "edited" ? selection.start : sessionToOutput(timeline, selection.start));
	}, [commit, mode, project, seek, selection, timeline]);

	const restoreSelection = useCallback(() => {
		if (!selection) return;
		commit(restoreRange(project, viewSelectionToSession(selection)));
		setSelection(null);
	}, [commit, project, selection, viewSelectionToSession]);

	const playSelection = useCallback(() => {
		if (!selection) return;
		const start = mode === "edited" ? selection.start : sessionToOutput(timeline, selection.start);
		const end = mode === "edited" ? selection.end : sessionToOutput(timeline, selection.end);
		stopAt.current = end;
		api.play(start).catch(fail);
	}, [fail, mode, selection, timeline]);

	const merged = useMemo(() => mergedWords(project), [project]);

	const search = useTranscriptSearch({ project, timeline, merged, seek, commit, say });

	const wordSelInfo = useMemo(() => {
		if (!wordSel) return null;
		const keys = selectionKeys(project, wordSel);
		const allDeleted = keys.length > 0 && keys.every(([t, i]) => project.tracks[t].words[i].deleted);
		const from = Math.min(wordSel.anchor, wordSel.focus);
		const to = Math.max(wordSel.anchor, wordSel.focus);
		const startSession = merged[from]?.start ?? 0;
		const endSession = merged[to]?.end ?? startSession;
		const snippet = merged
			.slice(from, Math.min(to + 1, from + 14))
			.map((m) => project.tracks[m.track].words[m.index].text)
			.join("");
		return { keys, allDeleted, startSession, endSession, snippet };
	}, [merged, project, wordSel]);

	const toggleWords = useCallback(() => {
		if (!wordSelInfo) return;
		commit(setWordsDeleted(project, wordSelInfo.keys, !wordSelInfo.allDeleted));
	}, [commit, project, wordSelInfo]);

	const playWordSelection = useCallback(() => {
		if (!wordSelInfo) return;
		const start = sessionToOutput(timeline, wordSelInfo.startSession);
		const end = sessionToOutput(timeline, wordSelInfo.endSession);
		stopAt.current = Math.max(start + 0.15, end + 0.1);
		api.play(start).catch(fail);
	}, [fail, timeline, wordSelInfo]);

	const addMarker = useCallback(
		(kind: MarkerKind = "chapter", customLabel?: string, atSession?: number) => {
			const sessionTime = atSession ?? outputToSession(timeline, playback.get().time);
			const existing = project.markers ?? [];
			const count = existing.filter((m) => m.kind === kind).length + 1;
			const fallback = kind === "chapter" ? `章节 ${count}` : kind === "highlight" ? `金句 ${count}` : `待修 ${count}`;
			const marker = { id: newId(), time: Math.max(0, sessionTime), label: (customLabel ?? fallback).trim() || fallback, kind };
			commit({ ...project, markers: [...existing, marker].sort((a, b) => a.time - b.time) });
			setSideOpen(true);
			setTab("markers");
			say(`已在 ${clock(sessionToOutput(timeline, marker.time))} 添加「${marker.label}」`);
		},
		[commit, project, say, timeline],
	);

	const { clipInfo, splitSelectedClip, deleteClip } = useClipEdits({ project, commit, selectedClip, setSelectedClip, say });

	const restoreCut = useCallback(
		(span: Span) => {
			const next = restoreRange(project, { start: span.start - 0.001, end: span.end + 0.001 });
			if (JSON.stringify(next) === JSON.stringify(project)) {
				say("这处剪辑来自「长停顿」规则，可在右侧「精简」里调整或关闭。");
				return;
			}
			commit(next);
		},
		[commit, project, say],
	);

	useEffect(() => {
		const keydown = (event: KeyboardEvent) => {
			const meta = event.metaKey || event.ctrlKey;
			const key = event.key.toLowerCase();
			// ⌘1/2/3 切台；Tauri 里原生菜单先接住，这里只服务浏览器开发环境
			if (meta && ["1", "2", "3"].includes(key)) {
				event.preventDefault();
				if (!recLocked) setStage(key === "1" ? "record" : key === "2" ? "edit" : "publish");
				return;
			}
			if (recording) return;
			if (meta && key === "f") {
				event.preventDefault();
				search.show();
				return;
			}
			if (meta && key === "\\") {
				event.preventDefault();
				setSideOpen((v) => !v);
				return;
			}
			if (meta && key === "j") {
				event.preventDefault();
				setTimelineOpen((v) => !v);
				return;
			}
			if (meta && key === "0") {
				event.preventDefault();
				setFitSignal((n) => n + 1);
				return;
			}
			if (isTyping(event.target)) {
				if (event.key === "Escape" && search.open) search.hide();
				return;
			}
			if (meta && key === "z") {
				event.preventDefault();
				if (event.shiftKey) handle.redo();
				else handle.undo();
			} else if (meta && key === "y") {
				event.preventDefault();
				handle.redo();
			} else if (event.key === " ") {
				event.preventDefault();
				togglePlay();
			} else if (event.key === "Backspace" || event.key === "Delete") {
				event.preventDefault();
				if (wordSel) toggleWords();
				else if (selection) cutSelection();
				else if (selectedClip) deleteClip();
			} else if (key === "c" && wordSel) {
				event.preventDefault();
				setEditTrigger((n) => n + 1);
			} else if (key === "m") {
				event.preventDefault();
				addMarker("chapter");
			} else if (key === "s" && selectedClip) {
				event.preventDefault();
				splitSelectedClip();
			} else if (event.shiftKey && key === "j") {
				event.preventDefault();
				setSpeed(Math.max(0.75, (playback.get().speed || 1) - 0.25));
			} else if (event.shiftKey && key === "k") {
				event.preventDefault();
				setSpeed(1);
			} else if (event.shiftKey && key === "l") {
				event.preventDefault();
				setSpeed(Math.min(2, (playback.get().speed || 1) + 0.25));
			} else if (event.key === "?") {
				event.preventDefault();
				setShortcutsOpen((v) => !v);
			} else if (event.key === "Escape") {
				setWordSel(null);
				setSelection(null);
				setSelectedClip(null);
				search.hide();
				setShortcutsOpen(false);
			} else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
				event.preventDefault();
				const step = event.shiftKey ? 1 : 5;
				seek(playback.get().time + (event.key === "ArrowLeft" ? -step : step));
			} else if (event.key === "=" || event.key === "+") {
				setPps((value) => Math.min(400, value * 1.5));
			} else if (event.key === "-") {
				setPps((value) => Math.max(2, value / 1.5));
			}
		};
		window.addEventListener("keydown", keydown);
		return () => window.removeEventListener("keydown", keydown);
	}, [
		addMarker,
		cutSelection,
		deleteClip,
		handle,
		recLocked,
		recording,
		search,
		seek,
		selectedClip,
		selection,
		setSpeed,
		splitSelectedClip,
		togglePlay,
		toggleWords,
		wordSel,
	]);

	const startResize = (event: React.MouseEvent) => {
		event.preventDefault();
		const startY = event.clientY;
		const startH = timelineHeight;
		setSplitting(true);
		const onMove = (e: MouseEvent) => setTimelineHeight(Math.max(140, Math.min(Math.min(540, window.innerHeight * 0.62), startH + (startY - e.clientY))));
		const onUp = () => {
			setSplitting(false);
			window.removeEventListener("mousemove", onMove);
			window.removeEventListener("mouseup", onUp);
		};
		window.addEventListener("mousemove", onMove);
		window.addEventListener("mouseup", onUp);
	};

	const importFiles = async (kind: TrackKind, splitChannels = false, trackId: string | null = null) => {
		const picked = await open({
			multiple: true,
			filters: [{ name: kind === "voice" ? "音频或视频" : "音乐/音效", extensions: AUDIO_EXTENSIONS }],
		});
		if (!picked) return;
		const paths = Array.isArray(picked) ? picked : [picked];
		if (paths.length === 0) return;
		if (kind === "voice") setStage("edit");
		api.importAudio({ projectId: project.id, paths, kind, trackId, at: kind === "music" ? playback.get().time : 0, splitChannels }).catch(fail);
	};

	const voiceTracks = project.tracks.filter(isVoice);
	const transcribed = voiceTracks.some((track) => track.words.length > 0);

	const transcriptStats = useMemo(() => {
		let chars = 0;
		for (const track of voiceTracks) {
			for (const word of track.words) {
				if (!word.deleted) chars += word.text.replace(/\s+/g, "").length;
			}
		}
		const mins = timeline.voiceDuration / 60;
		return { chars, cpm: mins > 0.05 ? Math.round(chars / mins) : 0 };
	}, [timeline.voiceDuration, voiceTracks]);

	const transcribe = async (trackIds: string[] = []) => {
		const targets = trackIds.length > 0 ? voiceTracks.filter((track) => trackIds.includes(track.id)) : voiceTracks;
		if (targets.length === 0) return say("先录音或导入人声，再转写。", "error");
		if (targets.some((track) => track.words.length > 0)) {
			const confirmed = await ask("重新转写会替换现有逐字稿，已删除的字也会恢复。继续吗？", { title: "重新转写", kind: "warning" });
			if (!confirmed) return;
		}
		const latest = await api.getSettings().catch(() => settings);
		if (latest) setSettings(latest);
		api.transcribe(project.id, trackIds, latest?.asrEngine).catch((err) => {
			fail(err);
			onSettings("asr");
		});
	};

	const aiReview = () => {
		if (!transcribed) return say("先转写，再让 AI 精修。", "error");
		api.aiReview(project.id, []).catch((error) => {
			fail(error);
			onSettings("ai");
		});
	};

	const enhanceOne = (trackId: string) => {
		setSideOpen(true);
		setTab("enhance");
		api.enhanceTrack(project.id, trackId, { denoise: true, strength: 0.85, highpass: true, deess: false, compress: true, normalize: true, targetLufs: -16 }).catch(fail);
	};

	const engineLabel = settings?.asrEngine === "doubao" ? "豆包" : "Whisper";
	const busy = (kind: string) => running.some((task) => task.kind === kind);
	const markerCount = (project.markers ?? []).length;

	const inspectorTabs: Array<{ id: Tab; label: string; title: string; icon: React.ReactNode; count?: number }> = [
		{ id: "clean", label: "审阅", title: "审阅与精简", icon: <IconScissors size={16} /> },
		{ id: "enhance", label: "声音", title: "声音美化与降噪", icon: <IconWand size={16} /> },
		{ id: "markers", label: "标记", title: "章节与金句标记", icon: <IconBookmark size={16} />, count: markerCount },
	];
	const activeInspector = inspectorTabs.find((item) => item.id === tab) ?? inspectorTabs[0];

	const pending = useMemo(
		() => voiceTracks.reduce((sum, track) => sum + track.words.filter((word) => word.filler && !word.deleted).length, 0),
		[voiceTracks],
	);
	const transcribeTask = running.find((task) => task.kind === "transcribe");
	const trimmed = Math.max(0, timeline.sessionDuration - timeline.outputDuration);

	const bar = deriveBar(
		{
			stage,
			recording: recLocked,
			voiceTracks: voiceTracks.length,
			transcribed,
			transcribing: transcribeTask ? Math.round(transcribeTask.progress * 100) : null,
			pending,
			trimmed,
			chars: transcriptStats.chars,
			outputDuration: timeline.outputDuration,
			onAudioItem: publishItem === "audio",
		},
		{
			importVoice: () => void importFiles("voice"),
			transcribe: () => void transcribe(),
			cancelTranscribe: () => transcribeTask && void api.cancelTask(transcribeTask.id),
			review: () => {
				setSideOpen(true);
				setTab("clean");
			},
			publish: () => setStage("publish"),
			exportAudio: () => setPublishItem("audio"),
		},
	);

	/* ---------- 原生菜单命令：卸载即注销 ---------- */
	const canSwitch = !recLocked;
	useCommand("stage.record", canSwitch ? () => setStage("record") : null);
	useCommand("stage.edit", canSwitch ? () => setStage("edit") : null);
	useCommand("stage.publish", canSwitch ? () => setStage("publish") : null);
	useCommand("import", canSwitch ? () => void importFiles("voice") : null);
	useCommand("importSplit", canSwitch ? () => void importFiles("voice", true) : null);
	useCommand("timeline", stage === "edit" ? () => setTimelineOpen((v) => !v) : null);
	useCommand("inspector", stage === "edit" ? () => setSideOpen((v) => !v) : null);
	useCommand("marker", stage !== "record" ? () => addMarker("chapter") : null);
	useCommand("shortcuts", () => setShortcutsOpen((v) => !v));
	useCommand("find", stage === "edit" && transcribed ? search.show : null);

	return (
		<div className="editor">
			{dropHover && (
				<div className="drop-overlay">
					<div className="drop-overlay-card">
						<IconUpload size={34} />
						<h2>松开即可导入音频 / 视频轨</h2>
						<p className="muted">支持 WAV / MP3 / M4A / FLAC / MP4 / MOV 等格式，自动解码为 48 kHz 制作轨</p>
					</div>
				</div>
			)}

			<WorkbenchBar
				name={project.name}
				stage={stage}
				locked={recLocked}
				status={bar.status}
				primary={bar.primary}
				canUndo={handle.canUndo}
				canRedo={handle.canRedo}
				onBack={onBack}
				onRename={(name) => commit({ ...project, name }, { coalesce: "name" })}
				onStage={setStage}
				onUndo={handle.undo}
				onRedo={handle.redo}
			/>

			{stage === "record" && (
				<RecordStudio
					project={project}
					timeline={timeline}
					commit={commit}
					onPhase={onPhase}
					onSettings={() => onSettings("asr")}
					onClose={() => setStage("edit")}
					onRecorded={(view, options) => {
						const addedTracks = view.project.tracks.slice(project.tracks.length);
						const addedIds = addedTracks.filter((t) => t.kind === "voice").map((t) => t.id);
						if (options.autoTranscribe && addedIds.length > 0) {
							say(`录好了 ${addedIds.length} 条音轨，正在自动转写…`);
							void api.transcribe(project.id, addedIds, settings?.asrEngine).catch(fail);
						} else {
							say(`录好了 ${Math.max(1, addedTracks.length)} 条音轨。接下来可以转写文稿。`);
						}
					}}
				/>
			)}

			{stage === "publish" && (
				<PublishStage
					project={project}
					timeline={timeline}
					item={publishItem}
					notesBusy={busy("notes")}
					onItem={setPublishItem}
					commit={commit}
					onSeek={seek}
					onInfo={say}
					onError={fail}
					onNotesError={(err) => {
						fail(err);
						onSettings("ai");
					}}
				/>
			)}

			{stage === "edit" && (
				<>
			<div className="workspace">
				<section className="main-column">
					{transcribed && (
						<TranscriptToolbar
							stats={`${transcriptStats.chars.toLocaleString()} 字${transcriptStats.cpm > 0 ? ` · ${transcriptStats.cpm} 字/分` : ""}`}
							hideDeleted={hideDeleted}
							font={txFont}
							searchOpen={search.open}
							onHideDeleted={setHideDeleted}
							onFont={setTxFont}
							onBumpSize={() => setTxSize((size) => (size >= 20 ? 15 : size + 1))}
							onSearch={search.toggle}
							onMarker={() => addMarker("chapter")}
						/>
					)}
					{search.open && <TranscriptSearchBar search={search} />}

					<TranscriptView
						project={project}
						timeline={timeline}
						commit={commit}
						onSeek={seek}
						selection={wordSel}
						setSelection={setWordSel}
						follow={follow}
						hideDeleted={hideDeleted}
						fontFamily={txFont}
						fontSize={txSize}
						searchHits={search.hits}
						activeHit={search.activeHit}
						editTrigger={editTrigger}
						empty={
							<EditEmptyState
								voiceTracks={voiceTracks.length}
								duration={timeline.sessionDuration}
								engine={engineLabel}
								transcribing={transcribeTask ? Math.round(transcribeTask.progress * 100) : null}
								onRecord={() => setStage("record")}
								onImport={() => void importFiles("voice")}
								onImportSplit={() => void importFiles("voice", true)}
								onTranscribe={() => void transcribe()}
							/>
						}
					/>

					{wordSel && wordSelInfo && (
						<SelectionPill
							count={wordSelInfo.keys.length}
							allDeleted={wordSelInfo.allDeleted}
							onToggle={toggleWords}
							onPlay={playWordSelection}
							onEdit={() => setEditTrigger((n) => n + 1)}
							onHighlight={() => {
								addMarker("highlight", wordSelInfo.snippet.slice(0, 18), wordSelInfo.startSession);
								setWordSel(null);
							}}
							onClose={() => setWordSel(null)}
						/>
					)}
				</section>

				{sideOpen && voiceTracks.length > 0 && (
					<aside className="side-panel">
						<div className="inspector-pane">
							<div className="inspector-head">
								<h3>{activeInspector.title}</h3>
							</div>
							<div className="tab-body">
								{tab === "clean" && !transcribed && <p className="inspector-note">转写后，这里会列出可剪的建议：语气词、重复、说一半重说与长停顿。</p>}
								{tab === "clean" && transcribed && (
									<CleanPanel
										project={project}
										timeline={timeline}
										commit={commit}
										onSeek={seek}
										onAiReview={aiReview}
										reviewing={busy("review")}
										onRedetect={() => api.detectFillers(project.id).catch(fail)}
									/>
								)}
								{tab === "enhance" && <EnhancePanel project={project} commit={commit} onError={fail} />}
								{tab === "markers" && (
									<MarkersPanel project={project} timeline={timeline} commit={commit} onSeek={seek} onAdd={(kind) => addMarker(kind)} onInfo={say} />
								)}
							</div>
						</div>
						<nav className="inspector-rail" role="tablist" aria-label="检查器工具">
							{inspectorTabs.map((item) => (
								<button
									key={item.id}
									type="button"
									role="tab"
									aria-selected={tab === item.id}
									className={`rail-btn ${tab === item.id ? "active" : ""}`}
									onClick={() => setTab(item.id)}
									title={item.title}
								>
									{item.icon}
									<span>{item.label}</span>
									{item.count !== undefined && item.count > 0 && <span className="rail-badge">{item.count}</span>}
								</button>
							))}
						</nav>
					</aside>
				)}
			</div>

			{timelineOpen && project.tracks.length > 0 && (
				<EditorTimeline
					project={project}
					timeline={timeline}
					height={timelineHeight}
					splitting={splitting}
					mode={mode}
					pps={pps}
					fitSignal={fitSignal}
					follow={follow}
					selection={selection}
					selectedClip={selectedClip}
					clipInfo={clipInfo}
					commit={commit}
					onStartResize={startResize}
					onResetHeight={() => setTimelineHeight(256)}
					onMode={setMode}
					onFollow={setFollow}
					onPps={setPps}
					onFit={() => setFitSignal((n) => n + 1)}
					onSelection={(span) => {
						setSelection(span);
						if (span) setWordSel(null);
					}}
					onSelectedClip={setSelectedClip}
					onCutSelection={cutSelection}
					onRestoreSelection={restoreSelection}
					onPlaySelection={playSelection}
					onSplitClip={splitSelectedClip}
					onDeleteClip={deleteClip}
					onSeek={seek}
					onRestoreCut={restoreCut}
					onTranscribe={(id) => void transcribe([id])}
					onEnhance={enhanceOne}
					onImportMusic={(id) => void importFiles("music", false, id ?? null)}
				/>
			)}
				</>
			)}

			{stage !== "record" && (
			<TransportBar
				status={status}
				timeline={timeline}
				masterGainDb={project.masterGainDb}
				timelineOpen={timelineOpen}
				onTogglePlay={togglePlay}
				onSeek={seek}
				onCycleSpeed={cycleSpeed}
				onToggleTimeline={() => setTimelineOpen((v) => !v)}
				onMasterGain={(masterGainDb) => commit({ ...project, masterGainDb }, { coalesce: "master" })}
			/>
			)}

			{recovery && (
				<RecoveryModal
					info={recovery}
					busy={recovering}
					onRecover={() => void handleRecovery(true)}
					onDiscard={() => void handleRecovery(false)}
				/>
			)}

			{shortcutsOpen && <ShortcutsModal onClose={() => setShortcutsOpen(false)} />}

		</div>
	);
}
