/**
 * [INPUT]: 依赖 Tauri 事件/拖拽/对话框、lib/{api,commands,format,monitor,notify,stores,timeline,useClipEdits,useVoiceClipEdits,useProject}、usePipeline 与工作台各子组件
 * [OUTPUT]: 导出 Editor 工作台组件（打开一期节目时的唯一容器）
 * [POS]: 工作台外壳（DESIGN.md §2）：持有节目、当前台与剪辑视图状态；默认收起左侧章节栏；有音轨就展开底部时间线（录完、导入后同样展开）；未转写也保留右侧 348px「声音工作室」；
 *        选中人声行（voiceFocus）= 打开声音页并定位到该说话人，不直接开跑处理；统一的多选片段（selectedClips）联动画布与单/多片段检查器；
 *        检查器内容由 inspectorContext 按「审阅 → 多选片段 → 音乐片段 → 人声片段 → 行 → 本期」推导；音轨头与工具条的 ● 用 useQuickRecord 在剪辑台里直接录；转写一行时只转还没文稿的录音，已转写段落的删改不被覆盖；标题栏状态由 deriveBar 推导，动作经 useCommand 注册给原生菜单
 *        录音停止后经 usePipeline 自动启动一键成片流水线（对齐 → 转写 → 精简），进度显示在标题栏
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { ask, open } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { newId } from "../lib/useClipEdits";
import { useProject } from "../lib/useProject";
import { useAutoEnhance } from "../lib/useAutoEnhance";
import { useAutoTrackSpeed } from "../lib/useAutoTrackSpeed";
import { useQuickRecord } from "../lib/useQuickRecord";
import {
	closeGap as closeTimelineGap,
	collectEditPoints,
	deleteClips as deleteTimelineClips,
	jumpEditPoint,
	pruneSelection,
	selectAfter,
	selectAllClips,
	selectTrackClips,
	type SelectedClip,
	splitAtPlayhead,
	splitRange,
	type TimelineGap,
	toggleMuteClips as toggleMuteTimelineClips,
	trimClips as trimTimelineClips,
} from "../lib/timelineClips";
import type { TrimSide } from "../lib/voiceClips";
import { EditEmptyState } from "./EditEmptyState";
import { EditorTimeline } from "./EditorTimeline";
import { IconUpload } from "./Icons";
import { OutlinePane } from "./OutlinePane";
import { OverviewStrip } from "./OverviewStrip";
import type { PublishItem } from "./PublishStage";
import type { RecordPhase } from "./RecordStudio";

const PublishStage = lazy(() => import("./PublishStage").then((m) => ({ default: m.PublishStage })));
const RecordStudio = lazy(() => import("./RecordStudio").then((m) => ({ default: m.RecordStudio })));
import { RecoveryModal } from "./RecoveryModal";
import { Inspector, type InspectorContext } from "./Inspector";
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
import { llmReady } from "../lib/ai";
import { processingDefaults, rememberDefaults } from "../lib/defaults";
import { deriveBar, type Stage, WorkbenchBar } from "./WorkbenchBar";

const AUDIO_EXTENSIONS = ["wav", "mp3", "m4a", "aac", "flac", "ogg", "opus", "aiff", "aif", "caf", "mp4", "mov", "webm", "mkv"];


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
	/** 时间线按录音时间排开，音轨波形与加工状态保持直观显示 */
	const mode = "original" as ViewMode;
	const [pps, setPps] = useState(24);
	const [fitSignal, setFitSignal] = useState(0);
	const [selection, setSelection] = useState<Span | null>(null);
	const [snap, setSnap] = useState(true);
	const [ripple, setRipple] = useState(true);
	const [selectedGap, setSelectedGap] = useState<TimelineGap | null>(null);
	const [rawSelectedClips, setRawSelectedClips] = useState<SelectedClip[]>([]);
	const selectedClips = useMemo(() => pruneSelection(project, rawSelectedClips), [project, rawSelectedClips]);
	const [wordSel, setWordSel] = useState<WordSelection | null>(null);
	const [editTrigger, setEditTrigger] = useState(0);
	const [reviewSignal, setReviewSignal] = useState(0);
	/** 正在逐条审阅建议：检查器显示当前建议卡片 */
	const [reviewing, setReviewing] = useState(false);
	const [sideOpen, setSideOpen] = useState(true);
	const [outlineOpen, setOutlineOpen] = useState(false);
	// 有音轨就默认展开时间线：录完、导入后直接看到音轨（用户反馈）
	const [timelineOpen, setTimelineOpen] = useState(() => initial.project.tracks.length > 0);
	/** 选中的人声轨：右侧「声音」页定位到它 */
	const [voiceFocus, setVoiceFocus] = useState<string | null>(null);
	/** 整轨选中态：打开一体化 TrackInspector（含整轨倍速与降噪） */
	const [wholeTrackId, setWholeTrackId] = useState<string | null>(null);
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
		api
			.getSettings()
			.then((loaded) => {
				setSettings(loaded);
				rememberDefaults(loaded);
			})
			.catch(fail);
	}, [fail, settingsVersion]);

	/* ---------- 默认处理：导入后自动整理、转写或一键整理完自动 AI 精修 ---------- */
	const autoAfterImport = useRef(false);
	const autoRef = useRef<{ startPipeline: () => void; aiReview: () => void }>({ startPipeline: () => {}, aiReview: () => {} });
	const maybeAiReview = useCallback(() => {
		if (processingDefaults().autoAiReview) autoRef.current.aiReview();
	}, []);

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
					if (autoAfterImport.current) {
						autoAfterImport.current = false;
						say("已导入，正在按「默认处理」自动整理：对齐、降噪美化、转写、精简…");
						autoRef.current.startPipeline();
					}
					const aligned = Array.isArray(result.aligned) ? (result.aligned as TrackClapResult[]) : [];
					if (aligned.length > 0) {
						const ms = Math.round(aligned[0].lag * 1000);
						say(`已导入并按拍手自动对齐 ${aligned.length} 条音轨（偏移 ${ms >= 0 ? "+" : ""}${ms} ms）`);
					}
				} else if (task.kind === "transcribe") {
					maybeAiReview();
					const crosstalk = Number(result.crosstalk ?? 0);
					const spoken = Number(result.spoken ?? 0);
					say(
						`转写完成，共 ${result.words} 个字词${crosstalk > 0 ? `，已去掉 ${crosstalk} 个串音字` : ""}${spoken > 0 ? `，已处理 ${spoken} 条口头指令` : ""}。口水词已标黄。`,
					);
				} else if (task.kind === "review") {
					say(`AI 精修完成：剪掉 ${result.hidden} 处口水词，修正 ${result.rewritten} 处错字。可随时点字恢复。`);
				} else if (task.kind === "enhance") {
					const reports = Array.isArray(result.reports)
						? (result.reports as Array<{ engine?: string; floorBeforeDb?: number | null; floorAfterDb?: number | null }>)
						: [];
					const first = reports.find((item) => item.engine && item.engine !== "none" && item.floorBeforeDb != null && item.floorAfterDb != null);
					say(
						first
							? `降噪完成：背景音 ${Math.round(first.floorBeforeDb as number)} → ${Math.round(first.floorAfterDb as number)} dB，已应用并更新波形`
							: "声音处理完成，已应用并更新波形。",
					);
				} else if (task.kind === "export") {
					const path = typeof result.path === "string" ? result.path : "";
					const files = Array.isArray(result.files) ? (result.files as string[]) : null;
					const text =
						result.bundle && files
							? `发布包已导出（${files.length} 个文件）：${path}`
							: `已导出到 ${path}`;
					notify(text, {
						action: path ? { label: "在访达中显示", run: () => void revealItemInDir(path).catch(fail) } : undefined,
					});
				} else if (task.kind === "notes") {
					setStage("publish");
					setPublishItem("notes");
				}
			}),
		[project.id, say, maybeAiReview],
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

	// 工程变更或撤销重做后自动清掉失效的空档选中
	useEffect(() => {
		setSelectedGap(null);
	}, [project]);

	const selectClips = useCallback(
		(next: SelectedClip[]) => {
			setWholeTrackId(null);
			setRawSelectedClips(next);
			if (next.length === 0) return;
			setSelectedGap(null);
			setReviewing(false);
			if (next.length === 1 && next[0].kind === "voice") setVoiceFocus(next[0].trackId);
		},
		[],
	);

	const splitClipsAction = useCallback(
		(forceAll = false) => {
			const result = splitAtPlayhead(project, timeline, playback.get().time, selectedClips, forceAll, newId);
			if (result.count === 0) {
				say(
					selectedClips.length > 0 && !forceAll
						? "先把播放头移到选中片段内部（离两端至少 0.15 秒），再拆分。"
						: "当前播放头位置没有可拆分的未锁定片段。",
					"error",
				);
				return;
			}
			commit(result.project);
			setRawSelectedClips(result.nextSelected);
			if (result.count > 1) say(`已在 ${clock(playback.get().time)} 一起拆分 ${result.count} 个片段。`);
			else say(`已在 ${clock(playback.get().time)} 拆分片段。`);
		},
		[commit, project, say, selectedClips, timeline],
	);

	const splitSelectionAction = useCallback(() => {
		if (!selection) return;
		const result = splitRange(project, timeline, selection, mode, newId);
		if (result.count === 0 && result.nextSelected.length === 0) {
			say("选区内没有可切出的未锁定片段。", "error");
			return;
		}
		commit(result.project);
		setSelection(null);
		setRawSelectedClips(result.nextSelected);
		if (result.nextSelected.length > 0) say(`已切出并选中 ${result.nextSelected.length} 个片段。`);
	}, [commit, mode, project, say, selection, timeline]);

	const trimClipsAction = useCallback(
		(side: TrimSide, forceRipple = false) => {
			if (selectedClips.length === 0) return;
			const result = trimTimelineClips(project, timeline, playback.get().time, selectedClips, side, newId, ripple || forceRipple);
			if (result.count === 0) {
				say("先把播放头移到选中片段的内部，再裁剪。", "error");
				return;
			}
			commit(result.project);
			setRawSelectedClips(result.nextSelected);
		},
		[commit, project, ripple, say, selectedClips, timeline],
	);

	const toggleMuteClipsAction = useCallback(() => {
		if (selectedClips.length === 0) return;
		const result = toggleMuteTimelineClips(project, selectedClips);
		commit(result.project);
		say(result.muted ? `已静音 ${selectedClips.length} 个片段。` : `已取消静音 ${selectedClips.length} 个片段。`);
	}, [commit, project, say, selectedClips]);

	const deleteClipsAction = useCallback(
		(forceRipple = false) => {
			if (selectedClips.length === 0) return;
			const result = deleteTimelineClips(project, selectedClips, ripple || forceRipple);
			if (result.count === 0) return;
			commit(result.project);
			setRawSelectedClips([]);
			setSelectedGap(null);
			if (!result.rippled) {
				say(`已删除 ${result.count} 个片段，可撤销（⌘Z）。`);
			} else if (result.syncedAll) {
				say(`已删除 ${result.count} 个片段并自动补位（多轨同步），可撤销（⌘Z）。`);
			} else {
				say(`已删除 ${result.count} 个片段并自动补位（仅当前轨，其他轨该时段有声未联动），可撤销（⌘Z）。`);
			}
		},
		[commit, project, ripple, say, selectedClips],
	);

	const closeGapAction = useCallback(() => {
		if (!selectedGap) return;
		const result = closeTimelineGap(project, selectedGap);
		setSelectedGap(null);
		if (!result.closed) return;
		commit(result.project);
		const secs = (selectedGap.end - selectedGap.start).toFixed(1);
		if (selectedGap.kind === "voice") {
			const gapOut = sessionToOutput(timeline, selectedGap.start);
			if (playback.get().time > gapOut) seek(gapOut);
			say(
				result.syncedAll
					? `已合拢 ${secs}s 空档（多轨同步），可撤销（⌘Z）。`
					: `已合拢 ${secs}s 空档（仅当前轨，其他轨该时段有声未联动），可撤销（⌘Z）。`,
			);
		} else {
			say(`已合拢 ${secs}s 音乐空档，可撤销（⌘Z）。`);
		}
	}, [commit, project, say, seek, selectedGap, timeline]);

	const selectAllClipsAction = useCallback(() => {
		const all = selectAllClips(project);
		selectClips(all);
		if (all.length > 0) say(`已选中全部 ${all.length} 个未锁定片段。`);
	}, [project, say, selectClips]);

	const selectAfterAction = useCallback(() => {
		const after = selectAfter(project, timeline, playback.get().time);
		selectClips(after);
		if (after.length > 0) say(`已选中播放头之后的 ${after.length} 个片段。`);
	}, [project, say, selectClips, timeline]);

	const editPoints = useMemo(() => collectEditPoints(project, timeline), [project, timeline]);
	const jumpEdit = useCallback(
		(dir: -1 | 1) => {
			seek(jumpEditPoint(editPoints, playback.get().time, dir));
		},
		[editPoints, seek],
	);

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
		timelineOpen: timelineOpen && project.tracks.length > 0,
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
		togglePlay: () => (quick.recording ? void quick.stop() : togglePlay()),
		seek,
		jumpEdit,
		setSpeed,
		wordSel,
		setWordSel,
		toggleWords,
		selection,
		setSelection,
		cutSelection,
		selectedClips,
		selectedGap,
		splitClips: splitClipsAction,
		splitSelection: splitSelectionAction,
		trimClips: trimClipsAction,
		toggleMuteClips: toggleMuteClipsAction,
		deleteClips: deleteClipsAction,
		closeGap: closeGapAction,
		clearGap: () => setSelectedGap(null),
		selectAllClips: selectAllClipsAction,
		selectAfterClips: selectAfterAction,
		addMarker,
		holdOriginal: (held) => holdOriginal(project.id, held),
		back: () => (quick.recording ? void quick.stop() : inspectorBack()),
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
		autoAfterImport.current = kind === "voice" && processingDefaults().autoTranscribe;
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
	autoRef.current = {
		startPipeline: () => pipeline.start(),
		// 自动精修只在配好模型时跑，没配就安静跳过
		aiReview: () => {
			if (settings && llmReady(settings)) void api.aiReview(project.id, []).catch(fail);
		},
	};
	// 一键整理跑完（运行中 → 没有未完成记录）也算转写完成
	const pipelineWasRunning = useRef(false);
	useEffect(() => {
		const running = pipeline.facts?.state === "running";
		if (pipelineWasRunning.current && pipeline.facts === null) maybeAiReview();
		pipelineWasRunning.current = running;
	}, [pipeline.facts, maybeAiReview]);

	/** 聚焦一条音轨并显示整轨检查器（画布空白点击时调用，不强制全选片段） */
	const focusTrack = (trackId: string) => {
		setSideOpen(true);
		setReviewing(false);
		setVoiceFocus(trackId);
		setWholeTrackId(trackId);
	};

	/** 一次选中整条音轨：高亮音轨头 + 选中该轨全部未锁定片段 + 打开一体化整轨检查器 */
	const enhanceOne = (trackId: string) => {
		focusTrack(trackId);
		setRawSelectedClips(selectTrackClips(project, trackId));
	};

	const startReview = () => {
		setSideOpen(true);
		setReviewing(true);
		setReviewSignal((n) => n + 1);
	};

	/** 检查器退一层：审阅 → 整轨 → 多选/片段 → 焦点行 */
	const inspectorBack = () => {
		if (reviewing) setReviewing(false);
		else if (wholeTrackId) {
			setWholeTrackId(null);
			setRawSelectedClips([]);
			setVoiceFocus(null);
		} else if (selectedClips.length > 0) setRawSelectedClips([]);
		else setVoiceFocus(null);
	};

	// 退出审阅时文稿不再高亮建议
	useEffect(() => {
		if (!reviewing) setReviewKeys(null);
	}, [reviewing]);

	useAutoEnhance(project, fail);
	useAutoTrackSpeed(project, fail);

	/** 剪辑台里随时录音：录进选中的行，没选就录进第一位说话人 */
	const quick = useQuickRecord({
		project,
		timeline,
		replace: handle.replace,
		onRecorded: (trackId, clipId) => selectClips([{ kind: "voice", trackId, clipId }]),
		say,
		fail,
	});
	const recordRowId = voiceFocus ?? (project.tracks.find((track) => track.voiceClips.length > 0) ?? project.tracks[0])?.id ?? null;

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

	const engineLabel = settings && settings.asrEngine !== "local" ? "云端识别" : settings?.whisperModel?.includes("qwen") ? "Qwen3-ASR" : "本机模型";
	const busy = (kind: string) => running.some((task) => task.kind === kind);

	const pending = useMemo(() => buildQueue(project).length, [project]);
	const focusTrackObj = project.tracks.find((track) => track.id === voiceFocus);
	const wholeTrackObj = wholeTrackId ? project.tracks.find((track) => track.id === wholeTrackId) : undefined;
	const inspectorContext: InspectorContext = useMemo(() => {
		if (reviewing && transcribed) return { kind: "review" };
		if (wholeTrackObj) return { kind: "row", track: wholeTrackObj };
		if (selectedClips.length > 1) {
			const voiceCount = selectedClips.filter((c) => c.kind === "voice").length;
			return { kind: "multiClips", clips: selectedClips, voiceCount, musicCount: selectedClips.length - voiceCount };
		}
		if (selectedClips.length === 1) {
			const only = selectedClips[0];
			const track = project.tracks.find((item) => item.id === only.trackId);
			if (track && only.kind === "music") {
				const clip = track.clips.find((item) => item.id === only.clipId);
				if (clip) return { kind: "music", track, clip };
			} else if (track && only.kind === "voice") {
				const clip = track.voiceClips.find((item) => item.id === only.clipId);
				const take = clip && project.takes.find((item) => item.id === clip.take);
				if (clip && take) return { kind: "voiceClip", track, clip, take };
			}
		}
		if (focusTrackObj) return { kind: "row", track: focusTrackObj };
		return { kind: "episode" };
	}, [focusTrackObj, wholeTrackObj, project.takes, project.tracks, reviewing, selectedClips, transcribed]);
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
			review: startReview,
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
				<Suspense fallback={null}>
					<RecordStudio
						project={project}
						timeline={timeline}
						commit={commit}
						onPhase={onPhase}
						onSettings={() => onSettings("asr")}
						onDialogSettings={() => onSettings("dialog")}
						onManageSounds={() => onSettings("sounds")}
						onClose={() => setStage("edit")}
						onRecorded={(view, options) => {
							setTimelineOpen(true);
							const addedTracks = view.project.tracks.slice(project.tracks.length);
							const addedIds = addedTracks.filter(isVoice).map((t) => t.id);
							if (options.autoTranscribe && addedIds.length > 0) {
								say(`录好了 ${addedIds.length} 条音轨，正在自动整理：对齐、转写、精简…`);
								pipeline.start();
							} else {
								say(`录好了 ${Math.max(1, addedTracks.length)} 条音轨。接下来可以转写文稿。`);
							}
						}}
					/>
				</Suspense>
			)}

			{stage === "publish" && (
				<Suspense fallback={null}>
					<PublishStage
						project={project}
						timeline={timeline}
						settings={settings}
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
				</Suspense>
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
						<Inspector
							context={inspectorContext}
							project={project}
							timeline={timeline}
							commit={commit}
							transcribed={transcribed}
							textSelection={
								wordSel && wordSelInfo
									? {
											count: wordSelInfo.keys.length,
											snippet: wordSelInfo.snippet,
											allDeleted: wordSelInfo.allDeleted,
											onToggle: toggleWords,
											onPlay: playWordSelection,
											onEdit: () => setEditTrigger((n) => n + 1),
											onHighlight: () => {
												addMarker("highlight", wordSelInfo.snippet.slice(0, 18), wordSelInfo.startSession);
												setWordSel(null);
											},
										}
									: null
							}
							pending={pending}
							onBack={inspectorBack}
							onSelectRow={enhanceOne}
							reviewActive={reviewing && sideOpen && !search.open}
							reviewSignal={reviewSignal}
							onReviewFocus={setReviewKeys}
							onStartReview={startReview}
							onDoneReview={() => setReviewing(false)}
							aiBusy={busy("review")}
							onAiReview={aiReview}
							onRedetect={() => api.detectFillers(project.id).catch(fail)}
							onSplitClips={() => splitClipsAction(false)}
							onDeleteClips={deleteClipsAction}
							onImportMusic={() => void importFiles("music", false, null)}
							onInfo={say}
							onError={fail}
						/>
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
					snap={snap}
					ripple={ripple}
					selection={selection}
					selectedClips={selectedClips}
					selectedGap={selectedGap}
					onSelectClips={selectClips}
					onSelectGap={setSelectedGap}
					onCloseGap={closeGapAction}
					onSplit={splitClipsAction}
					onSplitSelection={splitSelectionAction}
					onTrim={(side) => trimClipsAction(side)}
					onToggleMuteClips={toggleMuteClipsAction}
					onDeleteClips={() => deleteClipsAction(false)}
					onRecordInto={(trackId) => quick.toggle(trackId)}
					onRecordGain={quick.setGain}
					onInsertAudio={(trackId) => void importFiles("voice", false, trackId)}
					recordRowId={recordRowId}
					recording={Boolean(quick.recording)}
					liveRecording={quick.recording}
					commit={commit}
					onStartResize={startResize}
					onResetHeight={() => setTimelineHeight(256)}
					onFollow={setFollow}
					onToggleSnap={() => setSnap((v) => !v)}
					onToggleRipple={() => setRipple((v) => !v)}
					onPps={setPps}
					onFit={() => setFitSignal((n) => n + 1)}
					onSelection={(span) => {
						setSelection(span);
						if (span) {
							setWordSel(null);
							setSelectedGap(null);
						}
					}}
					onCutSelection={cutSelection}
					onRestoreSelection={restoreSelection}
					onPlaySelection={playSelection}
					onSeek={seek}
					onRestoreCut={restoreCut}
					onTranscribe={(id) => void transcribe([id])}
					onEnhance={enhanceOne}
					onFocusTrack={focusTrack}
					selectedTrackId={voiceFocus}
					onImportMusic={(id) => void importFiles("music", false, id ?? null)}
					onAlignClap={() => void alignClap()}
				/>
			)}
				</>
			)}

			{/* 剪辑台收起时间线或发布台在 Show Notes 时展示概览条；封面与分享视频自带预览画布与播控，不再重复叠底栏 */}
			{project.tracks.length > 0 &&
				((stage === "edit" && !timelineOpen) || (stage === "publish" && publishItem === "notes")) && (
					<OverviewStrip project={project} timeline={timeline} onSeek={seek} />
				)}
			{(stage === "edit" || (stage === "publish" && publishItem === "notes")) && (
				<TransportBar
					status={status}
					timeline={timeline}
					masterGainDb={project.masterGainDb}
					timelineOpen={timelineOpen}
					showTimelineToggle={stage === "edit"}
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
