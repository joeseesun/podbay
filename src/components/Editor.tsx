/**
 * [INPUT]: 依赖 Tauri 事件/拖拽/对话框、lib/{api,commands,format,monitor,notify,stores,timeline,useClipEdits,useVoiceClipEdits,useProject}、usePipeline 与工作台各子组件
 * [OUTPUT]: 导出 Editor 工作台组件（打开一期节目时的唯一容器）
 * [POS]: 工作台外壳（DESIGN.md §2）：持有节目、当前台与剪辑视图状态；默认收起左侧章节栏；有音轨就展开底部时间线（录完、导入后同样展开）；未转写也保留右侧 348px「声音工作室」；
 *        选中人声行（voiceFocus）= 打开声音页并定位到该说话人，不直接开跑处理；选中人声片段（selectedVoiceClip）联动画布与片段检查器；
 *        音轨头「录到这一行」记下 recordTarget 并切到录制台；转写一行时只转还没文稿的录音，已转写段落的删改不被覆盖；标题栏状态由 deriveBar 推导，动作经 useCommand 注册给原生菜单
 *        录音停止后经 usePipeline 自动启动一键成片流水线（对齐 → 转写 → 精简），进度显示在标题栏
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { ask, open } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, errorText, type MarkerKind, type ProjectView, type RecoveryInfo, type Settings, type Span, type TrackClapResult, type TrackKind } from "../lib/api";
import { clock } from "../lib/format";
import { holdOriginal, resetMonitor } from "../lib/monitor";
import { useCommand } from "../lib/commands";
import { notify } from "../lib/notify";
import { buildQueue } from "../lib/review";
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
	wordOf,
} from "../lib/timeline";
import { newId, useClipEdits } from "../lib/useClipEdits";
import { useProject } from "../lib/useProject";
import { useVoiceClipEdits } from "../lib/useVoiceClipEdits";
import type { ClipRef } from "../lib/voiceClips";
import { EditEmptyState } from "./EditEmptyState";
import { EditorTimeline } from "./EditorTimeline";
import { IconUpload } from "./Icons";
import { OutlinePane } from "./OutlinePane";
import { OverviewStrip } from "./OverviewStrip";
import { EnhancePanel } from "./Panels";
import { type PublishItem, PublishStage } from "./PublishStage";
import { type RecordPhase, RecordStudio } from "./RecordStudio";
import { RecoveryModal } from "./RecoveryModal";
import { ReviewPanel } from "./ReviewPanel";
import { SelectionPill } from "./SelectionPill";
import type { SettingsLink } from "./SettingsView";
import { ShortcutsModal } from "./ShortcutsModal";
import { TranscriptSearchBar, useTranscriptSearch } from "./TranscriptSearch";
import { type TranscriptFont, TranscriptToolbar } from "./TranscriptToolbar";
import type { ViewMode } from "./TimelineCanvas";
import { selectionKeys, TranscriptView, type WordSelection } from "./TranscriptView";
import { TransportBar } from "./TransportBar";
import { useEditorShortcuts } from "./useEditorShortcuts";
import { usePipeline } from "./usePipeline";
import { deriveBar, type Stage, WorkbenchBar } from "./WorkbenchBar";

const AUDIO_EXTENSIONS = ["wav", "mp3", "m4a", "aac", "flac", "ogg", "opus", "aiff", "aif", "caf", "mp4", "mov", "webm", "mkv"];

type Tab = "clean" | "enhance";

interface Props {
	initial: ProjectView;
	initialStage?: Stage;
	settingsVersion: number;
	onBack: () => void;
	onSettings: (section?: SettingsLink) => void;
}



export function Editor({ initial, initialStage, settingsVersion, onBack, onSettings }: Props) {
	const handle = useProject(initial);
	const { project, timeline, commit } = handle;
	const [mode, setMode] = useState<ViewMode>("edited");
	const [pps, setPps] = useState(24);
	const [fitSignal, setFitSignal] = useState(0);
	const [selection, setSelection] = useState<Span | null>(null);
	const [selectedClip, setSelectedClip] = useState<string | null>(null);
	/** 选中的人声片段（与音乐片段互斥） */
	const [selectedVoiceClip, setSelectedVoiceClip] = useState<ClipRef | null>(null);
	/** 音轨头「在播放头录到这一行」选中的行，录制台据此录进去 */
	const [recordTarget, setRecordTarget] = useState<string | null>(null);
	const [wordSel, setWordSel] = useState<WordSelection | null>(null);
	const [editTrigger, setEditTrigger] = useState(0);
	const [reviewSignal, setReviewSignal] = useState(0);
	const hasInitialWords = initial.project.takes.some((take) => take.words.length > 0);
	const [tab, setTab] = useState<Tab>(() => (hasInitialWords ? "clean" : "enhance"));
	const [sideOpen, setSideOpen] = useState(true);
	const [outlineOpen, setOutlineOpen] = useState(false);
	// 有音轨就默认展开时间线：录完、导入后直接看到音轨（用户反馈）
	const [timelineOpen, setTimelineOpen] = useState(() => initial.project.tracks.length > 0);
	/** 选中的人声轨：右侧「声音」页定位到它 */
	const [voiceFocus, setVoiceFocus] = useState<string | null>(null);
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
	const pipeline = usePipeline({ projectId: project.id, settings, onSettings: setSettings, say, fail });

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
					setTimelineOpen(true);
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
				const result = (task.result ?? {}) as Record<string, unknown>;
				if (task.status === "error") say(task.error ?? "任务失败", "error");
				if (task.status !== "done") return;
				if (task.kind === "import") {
					const aligned = Array.isArray(result.aligned) ? (result.aligned as TrackClapResult[]) : [];
					if (aligned.length > 0) {
						const ms = Math.round(aligned[0].lag * 1000);
						say(`已导入并按拍手自动对齐 ${aligned.length} 条音轨（偏移 ${ms >= 0 ? "+" : ""}${ms} ms）`);
					}
				} else if (task.kind === "transcribe") {
					const crosstalk = Number(result.crosstalk ?? 0);
					const spoken = Number(result.spoken ?? 0);
					say(
						`转写完成，共 ${result.words} 个字词${crosstalk > 0 ? `，已去掉 ${crosstalk} 个串音字` : ""}${spoken > 0 ? `，已处理 ${spoken} 条口头指令` : ""}。口水词已标黄。`,
					);
				} else if (task.kind === "review") {
					say(`AI 精修完成：剪掉 ${result.hidden} 处口水词，修正 ${result.rewritten} 处错字。可随时点字恢复。`);
				} else if (task.kind === "enhance") {
					say("声音处理完成。按住 A 可临时听原声（同响度），声音面板里还能听被拿掉的声音。");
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
	// 审阅面板的当前建议：映射成文稿里的字序号，复用搜索的高亮与滚动
	const [reviewKeys, setReviewKeys] = useState<Array<[number, number]> | null>(null);
	const reviewHits = useMemo(() => {
		if (!reviewKeys?.length) return { set: null, first: -1 };
		const wanted = new Set(reviewKeys.map(([t, i]) => `${t}:${i}`));
		const set = new Set(merged.flatMap((m, n) => (wanted.has(`${m.track}:${m.index}`) ? [n] : [])));
		return { set, first: Math.min(...set) };
	}, [merged, reviewKeys]);

	const search = useTranscriptSearch({ project, timeline, merged, seek, commit, say });

	const wordSelInfo = useMemo(() => {
		if (!wordSel) return null;
		const keys = selectionKeys(project, wordSel);
		const allDeleted = keys.length > 0 && keys.every(([t, i]) => project.takes[t].words[i].deleted);
		const from = Math.min(wordSel.anchor, wordSel.focus);
		const to = Math.max(wordSel.anchor, wordSel.focus);
		const startSession = merged[from]?.start ?? 0;
		const endSession = merged[to]?.end ?? startSession;
		const snippet = merged
			.slice(from, Math.min(to + 1, from + 14))
			.map((m) => wordOf(project, m).text)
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
			setOutlineOpen(true);
			say(`已在 ${clock(sessionToOutput(timeline, marker.time))} 添加「${marker.label}」`);
		},
		[commit, project, say, timeline],
	);

	const { clipInfo, splitSelectedClip, deleteClip } = useClipEdits({ project, commit, selectedClip, setSelectedClip, say });
	const { voiceClipInfo, splitSelectedVoiceClip, deleteSelectedVoiceClip } = useVoiceClipEdits({
		project,
		timeline,
		commit,
		selectedVoiceClip,
		setSelectedVoiceClip,
		say,
	});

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

	useEditorShortcuts({
		recLocked,
		recording,
		setStage,
		search,
		setSideOpen,
		setOutlineOpen,
		setTimelineOpen,
		setShortcutsOpen,
		setFitSignal,
		setEditTrigger,
		setPps,
		handle,
		togglePlay,
		seek,
		setSpeed,
		wordSel,
		setWordSel,
		toggleWords,
		selection,
		setSelection,
		cutSelection,
		selectedClip,
		setSelectedClip,
		selectedVoiceClip,
		setSelectedVoiceClip,
		splitSelectedVoiceClip,
		deleteSelectedVoiceClip,
		deleteClip,
		splitSelectedClip,
		addMarker,
		holdOriginal: (held) => holdOriginal(project.id, held),
	});

	// 换节目：试听模式回到成片
	useEffect(() => resetMonitor(project.id), [project.id]);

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
		// 音乐、以及插入到指定人声行的音频，都放在播放头处；未指定行的人声从头开始（多机位素材靠拍手对齐）
		const atPlayhead = kind === "music" || trackId !== null;
		api.importAudio({ projectId: project.id, paths, kind, trackId, at: atPlayhead ? playback.get().time : 0, splitChannels }).catch(fail);
	};

	const voiceTracks = project.tracks.filter(isVoice);
	const transcribed = project.takes.some((take) => take.words.length > 0);

	const chapterCount = useMemo(() => (project.markers ?? []).filter((m) => m.kind === "chapter").length, [project.markers]);

	const transcriptStats = useMemo(() => {
		let chars = 0;
		for (const take of project.takes) {
			for (const word of take.words) {
				if (!word.deleted) chars += word.text.replace(/\s+/g, "").length;
			}
		}
		const mins = timeline.voiceDuration / 60;
		return { chars, cpm: mins > 0.05 ? Math.round(chars / mins) : 0 };
	}, [timeline.voiceDuration, project.takes]);

	const transcribe = async (trackIds: string[] = []) => {
		const targets = trackIds.length > 0 ? voiceTracks.filter((track) => trackIds.includes(track.id)) : voiceTracks;
		if (targets.length === 0) return say("先录音或导入人声，再转写。", "error");
		if (pipeline.facts?.state === "running") return say("一键整理正在进行，转写会自动完成。要重来请先在标题栏取消。", "error");
		// 这些行用到的录音；接着录之后只转写还没文稿的新段，已转写段落上的删改保持不动
		const takeIds = new Set(targets.flatMap((track) => track.voiceClips.map((clip) => clip.take)));
		const untranscribed = project.takes.filter((take) => takeIds.has(take.id) && take.words.length === 0).map((take) => take.id);
		let ids = untranscribed;
		if (untranscribed.length === 0) {
			const confirmed = await ask("重新转写会替换现有逐字稿，已删除的字也会恢复。继续吗？", { title: "重新转写", kind: "warning" });
			if (!confirmed) return;
			ids = trackIds;
		}
		const latest = await api.getSettings().catch(() => settings);
		if (latest) setSettings(latest);
		api.transcribe(project.id, ids, latest?.asrEngine).catch((err) => {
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

	/** 先选中、再处理：选中人声轨只打开它的声音卡片，处理由卡片里的按钮或改设置触发 */
	const enhanceOne = (trackId: string) => {
		setSideOpen(true);
		setTab("enhance");
		setVoiceFocus(trackId);
	};

	const alignClap = async () => {
		try {
			const res = await api.alignByClap(project.id);
			handle.replace(res.view);
			if (res.summary.alignedCount > 0) {
				const first = res.summary.results.find((item) => item.applied);
				const ms = first ? Math.round(first.lag * 1000) : 0;
				say(`已按拍手对齐 ${res.summary.alignedCount} 条音轨（偏移 ${ms >= 0 ? "+" : ""}${ms} ms）`);
			} else {
				say("未检测到明显的同步拍手信号，音轨保持原位置。", "error");
			}
		} catch (failure) {
			fail(failure);
		}
	};

	const engineLabel = settings?.asrEngine === "doubao" ? "豆包" : settings?.whisperModel?.includes("qwen") ? "Qwen3-ASR" : "本机模型";
	const busy = (kind: string) => running.some((task) => task.kind === kind);

	const pending = useMemo(() => buildQueue(project).length, [project]);
	const inspectorTabs: Array<{ id: Tab; label: string; title: string; count?: number }> = [
		{ id: "clean", label: "审阅", title: "审阅与精简", count: pending },
		{ id: "enhance", label: "声音", title: "声音美化与降噪" },
	];
	const transcribeTask = running.find((task) => task.kind === "transcribe");
	// 流水线正在转写时，它就是这次转写：进度与取消都走流水线
	const pipelineTranscribing = pipeline.facts?.state === "running" && pipeline.facts.step === "transcribe";
	const transcribing = pipelineTranscribing
		? (pipeline.facts?.progress ?? 0)
		: transcribeTask
			? Math.round(transcribeTask.progress * 100)
			: null;
	const trimmed = Math.max(0, timeline.sessionDuration - timeline.outputDuration);

	const bar = deriveBar(
		{
			stage,
			recording: recLocked,
			voiceTracks: voiceTracks.length,
			transcribed,
			transcribing,
			pending,
			trimmed,
			chars: transcriptStats.chars,
			outputDuration: timeline.outputDuration,
			onAudioItem: publishItem === "audio",
			pipeline: pipeline.facts,
		},
		{
			importVoice: () => void importFiles("voice"),
			transcribe: () => void transcribe(),
			cancelTranscribe: () => (pipelineTranscribing ? pipeline.cancel() : transcribeTask && void api.cancelTask(transcribeTask.id)),
			review: () => {
				setSideOpen(true);
				setTab("clean");
				setReviewSignal((n) => n + 1);
			},
			publish: () => setStage("publish"),
			exportAudio: () => setPublishItem("audio"),
			cancelPipeline: pipeline.cancel,
			retryPipeline: pipeline.retry,
			resumePipeline: pipeline.resume,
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
	useCommand("outline", stage === "edit" ? () => setOutlineOpen((v) => !v) : null);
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
				detail={bar.detail}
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
					targetTrackId={recordTarget}
					onClearTarget={() => setRecordTarget(null)}
					onRecorded={(view, options) => {
						setTimelineOpen(true);
						setRecordTarget(null);
						const addedTracks = view.project.tracks.slice(project.tracks.length);
						const addedIds = addedTracks.filter((t) => t.kind === "voice").map((t) => t.id);
						if (options.autoTranscribe && addedIds.length > 0) {
							say(`录好了 ${addedIds.length} 条音轨，正在自动整理：对齐、转写、精简…`);
							pipeline.start();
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
				{outlineOpen && transcribed && (
					<OutlinePane project={project} timeline={timeline} commit={commit} onSeek={seek} onAdd={(kind) => addMarker(kind)} onInfo={say} />
				)}
				<section className="main-column">
					{transcribed && (
						<TranscriptToolbar
							stats={`${transcriptStats.chars.toLocaleString()} 字${transcriptStats.cpm > 0 ? ` · ${transcriptStats.cpm} 字/分` : ""}`}
							hideDeleted={hideDeleted}
							outlineOpen={outlineOpen}
							chapterCount={chapterCount}
							font={txFont}
							fontSize={txSize}
							searchOpen={search.open}
							onToggleOutline={() => setOutlineOpen((v) => !v)}
							onHideDeleted={setHideDeleted}
							onFont={setTxFont}
							onFontSize={setTxSize}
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
						searchHits={search.open ? search.hits : reviewHits.set}
						activeHit={search.open ? search.activeHit : reviewHits.first}
						editTrigger={editTrigger}
						empty={
							<EditEmptyState
								voiceTracks={voiceTracks.length}
								duration={timeline.sessionDuration}
								engine={engineLabel}
								transcribing={transcribing}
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

				{sideOpen && (transcribed || voiceTracks.length > 0) && (
					<aside className="side-panel">
						<div className="inspector-pane">
							<div className="inspector-head">
								<div className="segmented small inspector-tabs" role="tablist" aria-label="检查器工具">
									{inspectorTabs.map((item) => (
										<button
											key={item.id}
											type="button"
											role="tab"
											aria-selected={tab === item.id}
											className={tab === item.id ? "active" : ""}
											onClick={() => setTab(item.id)}
											title={item.title}
										>
											<span>{item.label}</span>
											{item.count !== undefined && item.count > 0 && <span className="inspector-tab-count">{item.count}</span>}
										</button>
									))}
								</div>
							</div>
							<div className="tab-body">
								{tab === "clean" && !transcribed && <p className="inspector-note">转写后，这里会列出可剪的建议：语气词、重复、说一半重说与长停顿。现在可直接切到右上「声音」做人声美化与配乐。</p>}
								{tab === "clean" && transcribed && (
									<ReviewPanel
										project={project}
										timeline={timeline}
										commit={commit}
										active={sideOpen && !search.open}
										startSignal={reviewSignal}
										reviewing={busy("review")}
										onAiReview={aiReview}
										onRedetect={() => api.detectFillers(project.id).catch(fail)}
										onFocus={setReviewKeys}
									/>
								)}
								{tab === "enhance" && (
									<EnhancePanel
										project={project}
										commit={commit}
										onImportMusic={() => void importFiles("music", false, null)}
										onInfo={say}
										onError={fail}
										focusTrackId={voiceFocus}
									/>
								)}
							</div>
						</div>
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
					selectedVoiceClip={selectedVoiceClip}
					voiceClipInfo={voiceClipInfo}
					onSelectedVoiceClip={setSelectedVoiceClip}
					onSplitVoiceClip={splitSelectedVoiceClip}
					onDeleteVoiceClip={deleteSelectedVoiceClip}
					onRecordInto={(trackId) => {
						setRecordTarget(trackId);
						setStage("record");
					}}
					onInsertAudio={(trackId) => void importFiles("voice", false, trackId)}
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
					selectedTrackId={voiceFocus}
					onImportMusic={(id) => void importFiles("music", false, id ?? null)}
					onAlignClap={() => void alignClap()}
				/>
			)}
				</>
			)}

			{stage !== "record" && project.tracks.length > 0 && <OverviewStrip project={project} timeline={timeline} onSeek={seek} />}
			{stage !== "record" && (
			<TransportBar
				status={status}
				timeline={timeline}
				masterGainDb={project.masterGainDb}
				timelineOpen={timelineOpen}
				onTogglePlay={togglePlay}
				onSeek={seek}
				onSetSpeed={setSpeed}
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
