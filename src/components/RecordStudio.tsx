/**
 * [INPUT]: 依赖 Tauri 事件与对话框、lib/{api,dialog,format,notify,stores,markdown} 与 AiComposeDialog、DialogStage、LiveWaveformStage、OutlineStage、Prompter、SoundboardBar、StudioSourcesPane；依赖 ui/ 的 Slider
 * [OUTPUT]: 导出 RecordStudio 录制台组件与 RecordedOptions、RecordPhase、RecordPosition 类型
 * [POS]: 工作台第一台（DESIGN.md §5），嵌在工作台标题栏之下。准备态保留纯净全宽舞台，底栏提供麦克风胶囊与直出主麦音量滑块、
 *        按需展开「音效」（10 格，1–9、0）；点击开始即刻开录且保持当前主题，录音态仅在顶部展示 28px 计时器、迷你电平/实时音量滑块与每 5 秒「已安全写入 MM:SS」。
 *        录在哪：默认「接着录」（接在目标行或全部人声末尾），或从播放头；从音轨头「录到这一行」进来时带 targetTrackId，录完进那一行。
 *        第四个舞台「AI 对谈」（DialogStage）：开录改走 api.startDialog，停止照旧；对谈中空格 = 让 AI 接话、不能暂停
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { RecordTracks } from "./RecordTracks";
import { DialogStage } from "./DialogStage";
import { useDialogFeed } from "../lib/dialog";
import { addSourceTo, autoSources, isExternalMic, MirrorWatch, monoDevices, splitStereo, withNewDevices } from "../lib/sources";
import { processingDefaults, updateDefaults } from "../lib/defaults";
import { listen } from "@tauri-apps/api/event";
import { ask } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	api,
	errorText,
	type ChannelProbe,
	type InputDevice,
	type LevelEvent,
	type MarkerKind,
	type Project,
	type ProjectView,
	type PrompterEvent,
	type PrompterStatus,
	type RecordErrorEvent,
	type RecordGainEvent,
	type SoundcheckReport,
	type SourceSpec,
	type Timeline,
} from "../lib/api";
import { clock, db, duration } from "../lib/format";
import { notify } from "../lib/notify";
import { playback } from "../lib/stores";
import { sessionToOutput } from "../lib/timeline";
import { rememberInputs } from "../lib/inputs";
import { IconBookmark, IconChevronDown, IconMic, IconMore, IconMusic, IconSparkles, IconStop, IconVolume, IconX } from "./Icons";
import { type LiveMarker, type LiveSample, LiveWaveformStage } from "./LiveWaveformStage";
import { Markdown } from "../lib/markdown";
import { AiComposeDialog } from "./AiComposeDialog";
import { OutlineStage, parseTopics } from "./OutlineStage";
import { Prompter, type PrompterMode, type PrompterTarget, sentenceStarts } from "./Prompter";
import { SoundboardBar } from "./SoundboardBar";
import { type FollowState, StudioSourcesPane } from "./StudioSourcesPane";
import { Slider } from "../ui/Slider";

export interface RecordedOptions {
	autoTranscribe: boolean;
	keepOpen: boolean;
}

interface Props {
	project: Project;
	timeline: Timeline;
	commit: (next: Project, options?: { coalesce?: string }) => void;
	onClose: () => void;
	onRecorded: (view: ProjectView, options: RecordedOptions) => void;
	onSettings: () => void;
	/** 打开设置 › AI 对谈 */
	onDialogSettings?: () => void;
	/** 打开设置 › 音效 */
	onManageSounds?: () => void;
	onPhase?: (phase: RecordPhase) => void;
	/** 录进哪一行（音轨头「在播放头录到这一行」）；null = 按音源名放到同名行 */
	targetTrackId?: string | null;
	onClearTarget?: () => void;
}

/** 录在哪：接在已有人声之后（默认），或从播放头开始 */
export type RecordPosition = "append" | "playhead";

export type RecordPhase = "setup" | "recording" | "stopping";
type Phase = RecordPhase;
type StageTab = "wave" | "outline" | "prompter" | "dialog";

const MAX_WAVE_HISTORY = 1200; // 60 seconds at 20Hz

function stored<T>(key: string, fallback: T): T {
	try {
		const raw = localStorage.getItem(key);
		return raw === null ? fallback : (JSON.parse(raw) as T);
	} catch {
		return fallback;
	}
}

function store(key: string, value: unknown) {
	try {
		localStorage.setItem(key, JSON.stringify(value));
	} catch {
		// Preference simply will not persist if storage is unavailable.
	}
}

function cleanMarkdown(text: string): string {
	return text
		.replace(/^\s{0,3}#{1,6}\s+/gm, "")
		.replace(/^\s*>\s?/gm, "")
		.replace(/^\s*[-*+]\s+/gm, "")
		.replace(/\*\*|__|`/g, "")
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1");
}

function initialStageFor(script: string): StageTab {
	const trimmed = script.trim();
	// 没稿子时显示提词页的空状态（写稿子 / 写提纲）；「实时波形」页已去掉，录音时舞台底部有波形细条
	if (!trimmed) return "prompter";
	if (/^#{1,3}\s+/m.test(trimmed)) return "outline";
	return "prompter";
}

/** 后端某一步若迟迟不返回，就报错而不是让录音队列无声地卡住 */
function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
	return Promise.race([promise, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(message)), ms))]);
}

export function RecordStudio({ project, timeline, commit, onClose, onRecorded, onSettings, onDialogSettings, onManageSounds, onPhase, targetTrackId = null, onClearTarget }: Props) {
	const script = project.script ?? "";
	const hasScript = script.trim().length > 0;
	const [stageTab, setStageTab] = useState<StageTab>(() => initialStageFor(script));
	// 和 AI 对谈：这期的主题按节目记在本机；要在开录前就订阅动态，开场白来得很快
	const dialogMode = stageTab === "dialog";
	const [dialogTopic, setDialogTopic] = useState(() => stored(`dialog.topic.${project.id}`, ""));
	const [dialogFeed, resetDialogFeed] = useDialogFeed(dialogMode);
	const changeDialogTopic = (topic: string) => {
		setDialogTopic(topic);
		try {
			localStorage.setItem(`dialog.topic.${project.id}`, JSON.stringify(topic));
		} catch {
			// 存不下就算了
		}
	};
	const [devices, setDevices] = useState<InputDevice[]>([]);
	const [sources, setSources] = useState<SourceSpec[]>([]);
	const [promptSource, setPromptSource] = useState(0);
	const [phase, setPhase] = useState<Phase>("setup");
	const [displayOpen, setDisplayOpen] = useState(false);
	const [moreOpen, setMoreOpen] = useState(false);
	const [levels, setLevels] = useState<number[]>([]);
	const [clipCounts, setClipCounts] = useState<number[]>([]);
	const [silentSeconds, setSilentSeconds] = useState<number[]>([]);
	/** 同一设备的两条音轨电平一直一样：接收器多半在单声道模式 */
	const [sameSignal, setSameSignal] = useState<[number, number] | null>(null);
	const mirrorWatch = useRef(new MirrorWatch());
	const [elapsed, setElapsed] = useState(0);
	const [paused, setPaused] = useState(false);
	const [starting, setStarting] = useState(false);
	const hasVoice = project.tracks.some((track) => track.voiceClips.length > 0);
	const targetTrack = project.tracks.find((track) => track.id === targetTrackId) ?? null;
	const [position, setPosition] = useState<RecordPosition>(targetTrackId ? "playhead" : "append");
	// 从音轨头点「录到这一行」进来：默认从播放头录
	useEffect(() => {
		if (targetTrackId) setPosition("playhead");
	}, [targetTrackId]);
	const [playAlong, setPlayAlong] = useState(false);
	const [preroll, setPreroll] = useState(false);
	// 录完自动整理：与 设置 › 剪辑 › 默认处理 是同一个开关
	const [autoTranscribe, setAutoTranscribeState] = useState<boolean>(() => processingDefaults().autoTranscribe);
	const [soundboardOpen, setSoundboardOpenState] = useState<boolean>(() => stored("studio.soundboardOpen", false));
	const [audioOpen, setAudioOpen] = useState(false);
	const [countdown, setCountdown] = useState<number | null>(null);
	const [prerollActive, setPrerollActive] = useState(false);

	const [mode, setModeState] = useState<PrompterMode>(() => stored("prompter.mode", "follow"));
	const [fontSize, setFontSizeState] = useState<number>(() => stored("prompter.fontSize", 34));
	const [fontStyle, setFontStyleState] = useState<"sans" | "wenkai">(() => stored("prompter.fontStyle", "wenkai"));
	const [mirrored, setMirroredState] = useState<boolean>(() => stored("prompter.mirrored", false));
	const [cpm, setCpmState] = useState<number>(() => stored("prompter.cpm", 220));
	const [editing, setEditing] = useState(false);
	const [composing, setComposing] = useState(false);
	const [rehearsing, setRehearsing] = useState(false);
	const [follow, setFollow] = useState<FollowState>({ state: "off" });
	const [heard, setHeard] = useState("");
	const [retry, setRetry] = useState(0);
	const [liveMarkers, setLiveMarkers] = useState<LiveMarker[]>([]);
	const [cueCount, setCueCount] = useState(0);
	const [checkingSc, setCheckingSc] = useState(false);
	const [playingSc, setPlayingSc] = useState(false);
	const [scSource, setScSource] = useState(0);
	const [scReport, setScReport] = useState<SoundcheckReport | null>(null);
	const [buffered, setBuffered] = useState(0);
	const [includeRetro, setIncludeRetro] = useState(false);
	const [safeWritten, setSafeWritten] = useState(0);

	const offsetKey = `prompter.offset.${project.id}`;
	const positionRef = useRef(Math.min(stored(offsetKey, 0), script.length));
	const [target, setTarget] = useState<PrompterTarget>({ offset: positionRef.current, snap: true, id: 0 });
	const fileInput = useRef<HTMLInputElement>(null);
	const audioRef = useRef<HTMLDivElement>(null);
	const waveHistoryRef = useRef<LiveSample[]>([]);
	const monitorClockRef = useRef(0);
	const recordOffsetRef = useRef(0);
	const latestSafeRef = useRef(0);

	const chain = useRef<Promise<unknown>>(Promise.resolve());
	const prompterChain = useRef<Promise<unknown>>(Promise.resolve());
	const monitoring = useRef(false);
	const phaseRef = useRef(phase);
	phaseRef.current = phase;
	useEffect(() => {
		onPhase?.(phase);
	}, [onPhase, phase]);
	useEffect(() => () => onPhase?.("setup"), [onPhase]);
	const promptSourceRef = useRef(promptSource);
	promptSourceRef.current = promptSource;
	const scriptRef = useRef(script);
	scriptRef.current = script;
	const followOn = stageTab === "prompter" && mode === "follow" && hasScript && !editing && sources.length > 0;
	const followOnRef = useRef(followOn);
	followOnRef.current = followOn;
	const starts = useMemo(() => sentenceStarts(script), [script]);

	const setMode = (value: PrompterMode) => {
		setModeState(value);
		setRehearsing(false);
		store("prompter.mode", value);
	};
	const setFontSize = (value: number) => {
		setFontSizeState(value);
		store("prompter.fontSize", value);
	};
	const toggleFontStyle = () => {
		const next = fontStyle === "wenkai" ? "sans" : "wenkai";
		setFontStyleState(next);
		store("prompter.fontStyle", next);
	};
	const toggleMirrored = () => {
		const next = !mirrored;
		setMirroredState(next);
		store("prompter.mirrored", next);
	};
	const setCpm = (value: number) => {
		setCpmState(value);
		store("prompter.cpm", value);
	};
	const setAutoTranscribe = (value: boolean) => {
		setAutoTranscribeState(value);
		void updateDefaults({ autoTranscribe: value });
	};
	const toggleSoundboard = () => {
		const next = !soundboardOpen;
		setSoundboardOpenState(next);
		store("studio.soundboardOpen", next);
	};

	const enqueue = useCallback((work: () => Promise<unknown>) => {
		chain.current = chain.current.then(work).catch((failure) => notify(errorText(failure), { kind: "error" }));
		return chain.current;
	}, []);

	const prompterCall = useCallback((work: () => Promise<unknown>) => {
		prompterChain.current = prompterChain.current.then(work).catch(() => undefined);
		return prompterChain.current;
	}, []);

	/** 多声道的外接设备各听 0.8 秒：哪些声道有声音、左右是否一样。听不了的设备按系统声道数处理 */
	const listenTo = useCallback(async (list: InputDevice[]) => {
		const targets = list.filter((device) => device.channels > 1 && isExternalMic(device));
		const results = await Promise.allSettled(targets.map((device) => api.probeInputChannels(device.name)));
		const probes: Record<string, ChannelProbe[]> = {};
		results.forEach((result, index) => {
			if (result.status === "fulfilled") probes[targets[index].name] = result.value;
		});
		return probes;
	}, []);
	const warnMono = useCallback((probes: Record<string, ChannelProbe[]>) => {
		for (const name of monoDevices(probes)) {
			notify(`「${name}」左右声道一模一样：接收器在单声道模式，只配了一条音轨。两个人各录一条，请在接收器上把声道切到「立体声」，再点音源里的「刷新设备」。`);
		}
	}, []);

	/** initDefault：按麦重新配音轨；fresh：不恢复上次的组合（「刷新设备」时重新听一遍） */
	const loadDevices = useCallback((initDefault = false, fresh = false) => {
		api
			.listInputDevices()
			.then((list) => {
				setDevices(list);
				if (initDefault) {
					// 有几支麦就配几条音轨：多声道设备先听一下，静音的跳过、左右一样的合成一条；上次的组合在设备都在且有声音时恢复
					void listenTo(list).then((probes) => {
						const auto = autoSources(list, fresh ? null : stored<SourceSpec[] | null>("studio.sources", null), probes);
						if (auto.length > 0) setSources(auto);
						else notify("没有找到麦克风。请检查系统设置里的输入设备和麦克风权限。", { kind: "error" });
						warnMono(probes);
					});
				}
			})
			.catch((failure) => notify(errorText(failure), { kind: "error" }));
	}, []);

	useEffect(() => {
		loadDevices(true);
		const levelsOff = listen<LevelEvent>("record-levels", (event) => {
			const payload = event.payload;
			setLevels((previous) => payload.levels.map((level, index) => Math.max(level, (previous[index] ?? 0) * 0.72)));
			const pair = mirrorWatch.current.push(sourcesRef.current, payload.levels);
			if (pair) setSameSignal(pair);
			setSilentSeconds(payload.silentSeconds ?? []);
			if (payload.clipped?.some(Boolean)) {
				setClipCounts((prev) =>
					payload.clipped.map((flag, i) => (prev[i] ?? 0) + (flag ? 1 : 0)),
				);
			}
			const isRec = phaseRef.current === "recording";
			latestSafeRef.current = payload.safe ?? 0;
			if (isRec) {
				setElapsed(payload.elapsed);
				setSafeWritten((prev) => (prev === 0 && latestSafeRef.current >= 1 ? latestSafeRef.current : prev));
			} else {
				monitorClockRef.current += 0.05;
				const nextBuf = payload.buffered ?? 0;
				setBuffered((prev) => (Math.abs(nextBuf - prev) >= 0.5 || (nextBuf === 0 && prev !== 0) ? nextBuf : prev));
			}
			if (!payload.paused) {
				const arr = waveHistoryRef.current;
				arr.push({
					time: isRec ? payload.elapsed : monitorClockRef.current,
					levels: payload.levels,
					clipped: payload.clipped ?? [],
				});
				if (arr.length > MAX_WAVE_HISTORY) arr.splice(0, arr.length - MAX_WAVE_HISTORY);
			}
		});
		const errOff = listen<RecordErrorEvent>("record-error", (event) => {
			notify(event.payload.message, { kind: "error" });
		});
		const gainOff = listen<RecordGainEvent>("record-gain", (event) => {
			const { index, gainDb, message } = event.payload;
			setSources((prev) => prev.map((s, i) => (i === index ? { ...s, gainDb } : s)));
			notify(message);
		});
		const prompterOff = listen<PrompterEvent>("prompter", (event) => {
			if (!followOnRef.current) return;
			setHeard(event.payload.heard);
			if (event.payload.moved) {
				setTarget((previous) => ({ offset: event.payload.offset, snap: false, id: previous.id + 1 }));
			}
		});
		const statusOff = listen<PrompterStatus>("prompter-status", (event) => {
			const { ready, model, error } = event.payload;
			setFollow(ready ? { state: "ready", model } : { state: "error", error: error ?? "提词识别不可用" });
		});
		return () => {
			for (const off of [levelsOff, errOff, gainOff, prompterOff, statusOff]) void off.then((unlisten) => unlisten());
			store(offsetKey, Math.round(positionRef.current));
			if (monitoring.current) {
				monitoring.current = false;
				void chain.current.then(() => api.stopRecording(true)).catch(() => undefined);
			}
		};
	}, [loadDevices, offsetKey]);

	// 每 5 秒从写入线程同步一次真实已 fsync 的安全落盘时长
	useEffect(() => {
		if (phase !== "recording") return;
		setSafeWritten(latestSafeRef.current);
		const timer = setInterval(() => {
			setSafeWritten(latestSafeRef.current);
		}, 5000);
		return () => clearInterval(timer);
	}, [phase]);

	// Restart zero-disk monitor whenever setup device topology changes.
	const sourceTopologyKey = useMemo(
		() => sources.map((s) => `${s.device}#${s.channel}`).join("|"),
		[sources],
	);
	const sourcesRef = useRef(sources);
	sourcesRef.current = sources;
	// 准备录音时每 3 秒看一眼设备：新插上的麦自动加音轨（无线麦接收器按发射器拆两条）
	const devicesRef = useRef(devices);
	devicesRef.current = devices;
	useEffect(() => {
		if (phase !== "setup") return;
		const timer = window.setInterval(() => {
			api
				.listInputDevices()
				.then((list) => {
					const known = new Set(devicesRef.current.map((device) => device.name));
					const appeared = list.filter((device) => !known.has(device.name));
					if (list.length !== devicesRef.current.length || appeared.length > 0) setDevices(list);
					if (appeared.length === 0) return;
					void listenTo(appeared).then((probes) => {
						setSources((current) => {
							const next = withNewDevices(current, appeared, probes);
							if (next !== current) notify(`检测到新麦克风「${appeared[0].name}」，已加 ${next.length - current.length} 条音轨`);
							return next;
						});
						warnMono(probes);
					});
				})
				.catch(() => undefined);
		}, 3000);
		return () => window.clearInterval(timer);
	}, [phase]);

	// 记住这次的音源组合，下次进录制台直接恢复
	useEffect(() => {
		if (sources.length > 0) store("studio.sources", sources);
	}, [sources]);
	// 换了音源组合就重新判断「两条一样」
	const sourceLayout = sources.map((s) => `${s.device}#${s.channel}`).join("|");
	useEffect(() => {
		mirrorWatch.current.reset();
		setSameSignal(null);
	}, [sourceLayout]);

	useEffect(() => {
		if (phase !== "setup" || sourcesRef.current.length === 0) return;
		setBuffered(0);
		setIncludeRetro(false);
		const timer = setTimeout(() => {
			void enqueue(async () => {
				if (monitoring.current) {
					monitoring.current = false;
					await api.stopRecording(true).catch(() => null);
				}
				if (phaseRef.current !== "setup") return;
				await api.startRecording({
					projectId: project.id,
					sources: sourcesRef.current,
					at: 0,
					playAlong: false,
					monitor: true,
					promptSource: promptSourceRef.current,
				});
				monitoring.current = true;
			});
		}, 220);
		return () => clearTimeout(timer);
	}, [enqueue, phase, project.id, sourceTopologyKey]);

	useEffect(() => {
		if (!followOn) {
			setFollow({ state: "off" });
			setHeard("");
			return;
		}
		let cancelled = false;
		setFollow({ state: "loading", model: "" });
		void prompterCall(async () => {
			if (cancelled) return;
			try {
				const model = await api.startPrompter(scriptRef.current, Math.round(positionRef.current), promptSourceRef.current);
				if (!cancelled) setFollow((current) => (current.state === "ready" ? current : { state: "loading", model }));
			} catch (failure) {
				if (!cancelled) setFollow({ state: "error", error: errorText(failure) });
			}
		});
		return () => {
			cancelled = true;
			void prompterCall(() => api.stopPrompter());
		};
	}, [followOn, prompterCall, retry]);

	useEffect(() => {
		if (promptSource >= sources.length && sources.length > 0) setPromptSource(0);
		if (scSource >= sources.length && sources.length > 0) setScSource(0);
	}, [promptSource, scSource, sources.length]);

	const choosePromptSource = (index: number) => {
		setPromptSource(index);
		void prompterCall(() => api.updatePrompter({ offset: Math.round(positionRef.current), source: index }));
	};

	const jump = useCallback(
		(offset: number) => {
			setTarget((previous) => ({ offset, snap: true, id: previous.id + 1 }));
			positionRef.current = offset;
			if (followOnRef.current) void prompterCall(() => api.updatePrompter({ offset }));
		},
		[prompterCall],
	);

	const updateSource = (index: number, patch: Partial<SourceSpec>) =>
		setSources((prev) => prev.map((source, i) => (i === index ? { ...source, ...patch } : source)));

	const toggleMute = (index: number) => {
		setSources((prev) => {
			const next = prev.map((s, i) => (i === index ? { ...s, muted: !s.muted } : s));
			const item = next[index];
			if (item) void api.setRecordSource(index, item.muted, item.gainDb).catch(() => undefined);
			return next;
		});
	};

	const changeGain = (index: number, gainDb: number) => {
		setSources((prev) => {
			const next = prev.map((s, i) => (i === index ? { ...s, gainDb } : s));
			const item = next[index];
			if (item) void api.setRecordSource(index, item.muted, item.gainDb).catch(() => undefined);
			return next;
		});
	};

	/** 双声道接收器（大疆 DJI Mic 等）加第二条时自动拆成左右声道，各录一个发射器 */
	const addSource = () => setSources(addSourceTo(sources, devices));
	const splitSource = (index: number) => setSources(splitStereo(sources, index));

	const runSoundcheck = async () => {
		if (sources.length === 0 || checkingSc) return;
		const idx = Math.min(scSource, sources.length - 1);
		setCheckingSc(true);
		try {
			const report = await api.runSoundcheck(project.id, idx, sources[idx].name, 4.0);
			setScReport(report);
			if (report.appliedGainDb !== null && report.appliedGainDb !== undefined) {
				const applied = report.appliedGainDb;
				setSources((prev) => prev.map((s, i) => (i === idx ? { ...s, gainDb: applied } : s)));
				notify(report.advice);
			}
		} catch (failure) {
			notify(errorText(failure), { kind: "error" });
		} finally {
			setCheckingSc(false);
		}
	};

	const playSoundcheck = async () => {
		if (playingSc) return;
		setPlayingSc(true);
		try {
			await api.playSoundcheck(project.id);
		} catch (failure) {
			notify(errorText(failure), { kind: "error" });
		} finally {
			setPlayingSc(false);
		}
	};

	const begin = useCallback(
		() =>
			enqueue(async () => {
				setStarting(true);
				try {
					if (prerollActive) {
						setPrerollActive(false);
						await api.pause().catch(() => undefined);
					}
					if (monitoring.current) {
						monitoring.current = false;
						await withTimeout(api.stopRecording(true), 8000, "停止试音监听超时，请重开录制台再试").catch((failure) => {
							if (String(failure).includes("超时")) throw failure;
							return null;
						});
					}
					// 接着录：接在目标行（没指定就是全部人声）的末尾
					const rowEnd = targetTrack ? Math.max(0, ...targetTrack.voiceClips.map((clip) => clip.start + clip.sourceOut - clip.sourceIn)) : null;
					const at = position === "playhead" ? playback.get().time : rowEnd !== null ? sessionToOutput(timeline, rowEnd) : timeline.voiceDuration;
					const useRetro = includeRetro && (!hasVoice || position === "append") && buffered >= 1;
					const retroSecs = useRetro ? Math.min(60, buffered) : 0;
					rememberInputs(sourcesRef.current);
					const request = {
						projectId: project.id,
						sources: sourcesRef.current,
						at,
						playAlong: playAlong && hasVoice && !dialogMode,
						monitor: false,
						promptSource: promptSourceRef.current,
						includeRetro: useRetro && !dialogMode,
						trackId: targetTrack?.id ?? null,
					};
					if (dialogMode) resetDialogFeed();
					const offset = dialogMode ? await api.startDialog(request, dialogTopic) : await api.startRecording(request);
					recordOffsetRef.current = offset;
					if (useRetro && retroSecs > 0) {
						const keepCount = Math.min(waveHistoryRef.current.length, Math.round(retroSecs * 20));
						const tail = waveHistoryRef.current.slice(-keepCount);
						const base = tail[0]?.time ?? 0;
						waveHistoryRef.current = tail.map((sample, i) => ({
							...sample,
							time: Math.max(0, sample.time - base || i * 0.05),
						}));
					} else {
						waveHistoryRef.current = [];
					}
					latestSafeRef.current = 0;
					setSafeWritten(0);
					setBuffered(0);
					setIncludeRetro(false);
					setClipCounts(sourcesRef.current.map(() => 0));
					setLiveMarkers([]);
					setCueCount(0);
					setElapsed(retroSecs);
					setPaused(false);
					setRehearsing(false);
					setPhase("recording");
				} finally {
					setStarting(false);
				}
			}),
		[buffered, dialogMode, dialogTopic, enqueue, hasVoice, includeRetro, playAlong, position, prerollActive, project.id, resetDialogFeed, targetTrack, timeline],
	);

	useEffect(() => {
		if (countdown === null) return;
		if (countdown <= 0) {
			setCountdown(null);
			void begin();
			return;
		}
		const timer = setTimeout(() => setCountdown(countdown - 1), 1000);
		return () => clearTimeout(timer);
	}, [begin, countdown]);

	const cancelCountdown = useCallback(() => {
		setCountdown(null);
		if (prerollActive) {
			setPrerollActive(false);
			void api.pause().catch(() => undefined);
		}
	}, [prerollActive]);

	const start = () => {
		if (editing && hasScript) setEditing(false);
		setAudioOpen(false);
		const playhead = playback.get().time;
		const usePreroll = hasVoice && position === "playhead" && preroll && playhead > 0.3;
		if (usePreroll) {
			const lead = Math.min(3, Math.ceil(playhead));
			setPrerollActive(true);
			setCountdown(lead);
			void api.play(Math.max(0, playhead - lead)).catch(() => undefined);
		} else {
			void begin();
		}
	};

	const stop = (discard: boolean, keepOpen = false) =>
		enqueue(async () => {
			setPhase("stopping");
			try {
				const view = await api.stopRecording(discard);
				if (view) {
					onRecorded(view, { autoTranscribe: !keepOpen && autoTranscribe, keepOpen });
				}
				if (keepOpen) {
					setPhase("setup");
					setElapsed(0);
					notify("上一条已安全保存到时间线，可以继续录制下一段。");
				} else {
					onClose();
				}
			} catch (failure) {
				setPhase("recording");
				throw failure;
			}
		});

	const togglePause = useCallback(
		() =>
			enqueue(async () => {
				await api.pauseRecording(!paused);
				setPaused(!paused);
			}),
		[enqueue, paused],
	);

	const dropMarker = useCallback(
		(kind: MarkerKind, customLabel?: string) => {
			const existing = project.markers ?? [];
			const count = existing.filter((m) => m.kind === kind).length + 1;
			const fallback = kind === "chapter" ? `章节 ${count}` : kind === "highlight" ? `金句 ${count}` : `口误重录 ${count}`;
			const label = (customLabel ?? fallback).trim() || fallback;
			const id = `rec-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
			const sessionTime = Math.max(0, recordOffsetRef.current + elapsed);
			commit({
				...project,
				markers: [...existing, { id, time: sessionTime, label, kind }].sort((a, b) => a.time - b.time),
			});
			setLiveMarkers((prev) => [...prev, { id, time: elapsed, label, kind }]);
		},
		[commit, elapsed, project],
	);

	const triggerRetake = useCallback(() => {
		dropMarker("todo");
		if (stageTab === "prompter" && hasScript) {
			const at = positionRef.current;
			const sentenceStart = [...starts].reverse().find((s) => s <= at - 1) ?? 0;
			jump(sentenceStart);
		}
	}, [dropMarker, hasScript, jump, stageTab, starts]);

	const triggerSoundboard = useCallback(
		(padId: string) => {
			const at = phase === "recording" ? elapsed : null;
			if (at !== null) setCueCount((n) => n + 1);
			api.triggerSoundboard(project.id, padId, at).catch((failure) => notify(errorText(failure), { kind: "error" }));
		},
		[elapsed, phase, project.id],
	);

	useEffect(() => {
		if (!audioOpen) return;
		const onDown = (event: MouseEvent) => {
			if (audioRef.current && !audioRef.current.contains(event.target as Node)) setAudioOpen(false);
		};
		window.addEventListener("mousedown", onDown);
		return () => window.removeEventListener("mousedown", onDown);
	}, [audioOpen]);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			const el = event.target as HTMLElement | null;
			if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT")) return;
			const key = event.key.toLowerCase();
			if (event.key === "Escape" && countdown !== null) {
				cancelCountdown();
			} else if (event.key === "Escape" && audioOpen) {
				setAudioOpen(false);
			} else if (event.key === " " && phase === "recording" && dialogMode) {
				// 对谈中不能暂停（两条音轨会错开）：空格 = 我说完了，AI 马上接话
				event.preventDefault();
				void api.dialogCommit();
			} else if (event.key === " " && phase === "recording") {
				event.preventDefault();
				void togglePause();
			} else if (key === "m" && phase === "recording") {
				event.preventDefault();
				dropMarker("chapter");
			} else if (key === "h" && phase === "recording") {
				event.preventDefault();
				dropMarker("highlight");
			} else if (key === "r" && phase === "recording") {
				event.preventDefault();
				triggerRetake();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [audioOpen, cancelCountdown, countdown, dialogMode, dropMarker, phase, togglePause, triggerRetake]);

	const importScript = async (file: File) => {
		const raw = await file.text();
		const text = /\.(md|markdown)$/i.test(file.name) ? raw : raw;
		const normalized = text.replace(/\r\n?/g, "\n").trim();
		commit({ ...project, script: stageTab === "prompter" && /\.(md|markdown)$/i.test(file.name) ? cleanMarkdown(normalized) : normalized });
		jump(0);
		setEditing(false);
		if (/^#{1,3}\s+/m.test(normalized)) setStageTab("outline");
		else setStageTab("prompter");
	};

	const finishEditing = () => {
		positionRef.current = Math.min(positionRef.current, script.length);
		setTarget((previous) => ({ offset: positionRef.current, snap: true, id: previous.id + 1 }));
		setEditing(false);
	};

	const recordingNow = phase !== "setup";
	const primaryDb = db(levels[0] ?? 0);
	const primaryPct = Math.max(0, Math.min(100, ((primaryDb + 54) / 54) * 100));
	const primaryTone = primaryDb > -1.5 ? "clip" : primaryDb > -9 ? "hot" : "ok";
	const hasMicIssue = sources.length === 0 || clipCounts.some((c) => c > 0) || sources.some((s) => s.muted);
	const micSummary =
		sources.length === 0
			? "无麦克风"
			: sources.length === 1
				? sources[0].device.replace(/\s*麦克风$/, " 麦")
				: `${sources.length} 路音源`;
	const rolling = stageTab === "prompter" && mode === "steady" && (phase === "recording" ? !paused : rehearsing);
	const progress = script.length > 0 ? Math.min(1, target.offset / script.length) : 0;
	const remainingSecs =
		stageTab === "prompter" && script.length > 0
			? Math.max(0, Math.round(((script.length - target.offset) / Math.max(80, cpm)) * 60))
			: 0;
	const topicCount = useMemo(() => parseTopics(script).length, [script]);

	return (
		<div className={`studio ${recordingNow ? "live" : ""}`} aria-label="录制台">
			<header className="studio-top">
				{recordingNow ? (
					<>
						<div className="rec-timer-group">
							<span className={`rec-timer ${paused ? "paused" : ""}`} aria-live="off">
								<span className="dot" />
								{clock(elapsed, true)}
								{paused && <em>已暂停</em>}
							</span>
							<span className="rec-safe mono" title="录音写入线程每 2 秒真实落盘（fsync），界面每 5 秒同步一次">
								<span className="safe-dot" aria-hidden />
								已安全写入 {clock(safeWritten)}
							</span>
						</div>
						<div className="spacer" />
						<div className="live-mini-meters" aria-label="实时监听与音量调节">
							{sources.map((source, index) => {
								const value = db(levels[index] ?? 0);
								const pct = Math.max(0, Math.min(100, ((value + 54) / 54) * 100));
								const tone = value > -1.5 ? "clip" : value > -9 ? "hot" : "ok";
								const clips = clipCounts[index] ?? 0;
								const silent = !source.muted && (silentSeconds[index] ?? 0) >= 5;
								return (
									<div key={`${index}-${source.device}`} className="live-mini-meter">
										<span className="live-mini-name">{source.name}</span>
										<div className="live-mini-bar" title={source.muted ? "已静音" : `${Math.round(value)} dB`}>
											<div className={`live-mini-fill ${tone}`} style={{ width: `${source.muted ? 0 : pct}%` }} />
										</div>
										<label
											className="live-mini-gain"
											title={`${source.name} 录音音量（当前 ${source.gainDb > 0 ? "+" : ""}${source.gainDb} dB，双击滑块归零）`}
										>
											<IconVolume size={11} />
											<Slider min={-24} max={18} value={source.gainDb} aria-label={`${source.name} 录音音量`} onChange={(gain) => changeGain(index, gain)} onReset={() => changeGain(index, 0)} />
											<span className="value">
												{source.gainDb > 0 ? "+" : ""}
												{source.gainDb}
											</span>
										</label>
										<button
											type="button"
											className={`toggle live-mini-mute ${source.muted ? "on mute" : ""}`}
											onClick={() => toggleMute(index)}
											title={source.muted ? "取消静音" : "临时闭麦"}
										>
											M
										</button>
										{(clips > 0 || silent) && (
											<span className="live-mini-warn">{clips > 0 ? `爆×${clips}` : "无声"}</span>
										)}
									</div>
								);
							})}
						</div>
					</>
				) : (
					<>
						<div className="segmented" role="tablist" aria-label="录音舞台模式">
							<button type="button" className={stageTab === "outline" ? "active" : ""} onClick={() => setStageTab("outline")}>
								提纲卡片{topicCount > 0 ? ` (${topicCount})` : ""}
							</button>
							<button type="button" className={stageTab === "prompter" ? "active" : ""} onClick={() => setStageTab("prompter")}>
								跟读提词
							</button>
							<button type="button" className={dialogMode ? "active" : ""} onClick={() => setStageTab("dialog")}>
								AI 对谈
							</button>
						</div>
						<div className="spacer" />
						{stageTab === "prompter" && hasScript && !editing && mode === "steady" && (
							<button type="button" className="ghost small" onClick={() => setRehearsing(!rehearsing)}>
								{rehearsing ? "停止试滚" : "试滚"}
							</button>
						)}
						{stageTab === "prompter" && hasScript && !editing && (
							<button type="button" className="ghost small" onClick={() => jump(0)}>
								回到开头
							</button>
						)}
						{stageTab === "prompter" && hasScript && !editing && (
							<div className="menu-anchor">
								<button type="button" className={`ghost small ${displayOpen ? "active" : ""}`} aria-expanded={displayOpen} onClick={() => setDisplayOpen(!displayOpen)}>
									Aa 显示
								</button>
								{displayOpen && (
									<div className="menu right display-pop" role="dialog" aria-label="提词显示">
										<div className="segmented small" role="group" aria-label="提词方式">
											{(
												[
													["follow", "跟读", "听你的声音，读到哪里亮到哪里"],
													["steady", "匀速", "按固定语速滚动"],
													["manual", "手动", "点字或按 ↑↓ 切换句子"],
												] as Array<[PrompterMode, string, string]>
											).map(([id, label, title]) => (
												<button key={id} type="button" title={title} className={mode === id ? "active" : ""} onClick={() => setMode(id)}>
													{label}
												</button>
											))}
										</div>
										{mode === "steady" && (
											<label className="inline small-text">
												语速
												<Slider min={100} max={400} step={10} value={cpm} onChange={setCpm} aria-label="语速" />
												<span className="value">{cpm}</span>
											</label>
										)}
										<button type="button" className={`ghost small ${fontStyle === "wenkai" ? "active" : ""}`} onClick={toggleFontStyle}>
											{fontStyle === "wenkai" ? "文楷" : "黑体"}
										</button>
										<button type="button" className={`ghost small ${mirrored ? "active" : ""}`} onClick={toggleMirrored}>
											镜像
										</button>
										<div className="font-size" role="group" aria-label="字号">
											<button type="button" className="ghost small" onClick={() => setFontSize(Math.max(18, fontSize - 4))}>
												A−
											</button>
											<button type="button" className="ghost small" onClick={() => setFontSize(Math.min(72, fontSize + 4))}>
												A+
											</button>
										</div>
									</div>
								)}
							</div>
						)}
						{stageTab !== "wave" && !dialogMode && (
							<>
								<button type="button" className="ghost small icon-btn" onClick={() => setComposing(true)}>
									<IconSparkles size={13} /> {stageTab === "outline" ? "AI 写提纲" : "AI 写稿"}
								</button>
								<button type="button" className="secondary small" onClick={() => (editing ? finishEditing() : setEditing(true))}>
									{editing ? "完成编辑" : "编辑稿/提纲"}
								</button>
								<button type="button" className="ghost small" onClick={() => fileInput.current?.click()}>
									导入文稿
								</button>
							</>
						)}
					</>
				)}
				<input
					ref={fileInput}
					type="file"
					accept=".txt,.md,.markdown,text/plain,text/markdown"
					hidden
					onChange={(event) => {
						const file = event.target.files?.[0];
						event.target.value = "";
						if (file) importScript(file).catch((failure) => notify(errorText(failure), { kind: "error" }));
					}}
				/>
			</header>

			<div className="studio-body">
				<section className="stage">
					{dialogMode ? (
						<DialogStage
							recording={phase !== "setup"}
							starting={starting}
							topic={dialogTopic}
							onTopic={changeDialogTopic}
							feed={dialogFeed}
							onCommit={() => void api.dialogCommit()}
							onSettings={onDialogSettings ?? onSettings}
							bluetoothMic={devices.find((item) => item.name === sources[0]?.device && item.isBluetooth)?.name ?? null}
						/>
					) : editing && stageTab !== "wave" ? (
						<div className="script-edit">
						<textarea
							className="script-editor"
							value={script}
							autoFocus
							placeholder={
								stageTab === "outline"
									? "用 Markdown 编写本期访谈提纲，例如：\n\n# 话题一：开场破冰\n- 要点 1\n- 要点 2\n\n# 话题二：核心讨论\n- 问题 1"
									: "把这期要读的逐字稿粘贴到这里。录音时提词器会听你的声音自动跟读，说错按 R 键可自动回退本句开头重录。"
							}
							onChange={(event) => commit({ ...project, script: event.target.value }, { coalesce: "script" })}
							style={{ fontSize: Math.max(16, Math.round(fontSize * 0.55)) }}
						/>
						{script.trim() && <Markdown className="script-preview" text={script} />}
						</div>
					) : stageTab === "wave" ? (
						<LiveWaveformStage
							sources={sources}
							historyRef={waveHistoryRef}
							markers={liveMarkers}
							phase={phase}
							elapsed={elapsed}
							paused={paused}
						/>
					) : stageTab === "outline" ? (
						<OutlineStage
							script={script}
							recording={phase === "recording"}
							paused={paused}
							elapsed={elapsed}
							onInsertTemplate={(tpl) => commit({ ...project, script: tpl })}
							onChange={(text) => commit({ ...project, script: text })}
							onEditScript={() => setEditing(true)}
							onCompose={() => setComposing(true)}
							onTopicActivate={(title) => dropMarker("chapter", title)}
						/>
					) : hasScript ? (
						<>
							<Prompter
								text={script}
								mode={mode}
								rolling={rolling}
								cpm={cpm}
								fontSize={fontSize}
								fontStyle={fontStyle}
								mirrored={mirrored}
								target={target}
								position={positionRef}
								onJump={jump}
							/>
							{remainingSecs > 0 && (
								<div className="prompter-eta small-text mono">
									进度 {Math.round(progress * 100)}% · 约剩 {duration(remainingSecs)}
								</div>
							)}
							<div className="prompter-progress" aria-hidden="true">
								<div style={{ width: `${progress * 100}%` }} />
							</div>
						</>
					) : (
						<div className="stage-empty">
							<h3>还没有稿子</h3>
							<p className="muted">有稿子可以开 AI 跟读提词；只想自由聊，直接点「开始录音」。下方音轨区能看到每支麦有没有进声。</p>
							<div className="row">
								<button type="button" className="primary icon-btn" onClick={() => setComposing(true)}>
									<IconSparkles size={14} /> AI 写稿
								</button>
								<button type="button" className="secondary" onClick={() => setEditing(true)}>
									自己写
								</button>
								<button type="button" className="secondary" onClick={() => setStageTab("outline")}>
									写提纲
								</button>
							</div>
						</div>
					)}


					{countdown !== null && (
						<button type="button" className="countdown" onClick={cancelCountdown} aria-label="取消倒计时">
							{prerollActive && <div className="badge ok">Pre-roll 前置预听中 — 接住语气准备开讲</div>}
							<span>{countdown}</span>
							<small>点击或按 Esc 取消</small>
						</button>
					)}
				</section>
			</div>

			{/* 像剪辑台一样看得到音轨在走：有几支麦就几条，准备时也在走 */}
			{sources.length > 0 && (
				<RecordTracks
					sources={sources}
					devices={devices}
					levels={levels}
					historyRef={waveHistoryRef}
					markers={liveMarkers}
					phase={phase}
					elapsed={elapsed}
					paused={paused}
				/>
			)}

			<SoundboardBar
				open={soundboardOpen}
				recording={phase === "recording"}
				cueCount={cueCount}
				onTrigger={triggerSoundboard}
				onManage={onManageSounds}
			/>

			<footer className="studio-controls">
				<div className="studio-foot-left">
					{!recordingNow && (
						<div ref={audioRef} className="mic-anchor">
							{audioOpen && (
								<div className="studio-audio-pop" role="dialog" aria-label="音频与录制设置">
									<StudioSourcesPane
										devices={devices}
										sources={sources}
										levels={levels}
										clipCounts={clipCounts}
										silentSeconds={silentSeconds}
										recordingNow={recordingNow}
										hasVoice={hasVoice}
										hasScript={hasScript && stageTab === "prompter"}
										timeline={timeline}
										position={position}
										playAlong={playAlong}
										preroll={preroll}
										autoTranscribe={autoTranscribe}
										promptSource={promptSource}
										mode={mode}
										editing={editing}
										follow={follow}
										checkingSc={checkingSc}
										playingSc={playingSc}
										scSource={scSource}
										scReport={scReport}
										onRefreshDevices={() => loadDevices(!recordingNow, true)}
										onAddSource={addSource}
										onSplitSource={splitSource}
										sameSignal={sameSignal}
										onRemoveSource={(idx) => setSources((prev) => prev.filter((_, i) => i !== idx))}
										onUpdateSource={updateSource}
										onToggleMute={toggleMute}
										onGainChange={changeGain}
										onResetClips={(idx) => setClipCounts((prev) => prev.map((c, i) => (i === idx ? 0 : c)))}
										onChoosePromptSource={choosePromptSource}
										onSelectSoundcheckSource={setScSource}
										onRunSoundcheck={() => void runSoundcheck()}
										onPlaySoundcheck={() => void playSoundcheck()}
										onPosition={setPosition}
										onPlayAlong={setPlayAlong}
										onPreroll={setPreroll}
										onAutoTranscribe={setAutoTranscribe}
										onSettings={onSettings}
										onRetryFollow={() => setRetry((r) => r + 1)}
										onManualMode={() => setMode("manual")}
									/>
								</div>
							)}
							<button
								type="button"
								className={`mic-pill ${audioOpen ? "active" : ""}`}
								aria-expanded={audioOpen}
								onClick={() => setAudioOpen((v) => !v)}
								title={sources.length > 0 ? `音频与录制设置（${sources.map((s) => s.device).join(" / ")}）` : "选择麦克风与音频设置"}
							>
								<IconMic size={13} />
								<span className="mic-pill-label">{micSummary}</span>
								<span className="mic-pill-meter" aria-hidden="true">
									<span className={`mic-pill-fill ${primaryTone}`} style={{ width: `${sources[0]?.muted ? 0 : primaryPct}%` }} />
								</span>
								{hasMicIssue && <span className="mic-pill-warn" title="麦克风已静音、爆音或未连接" />}
								<IconChevronDown size={12} className="mic-pill-caret" />
							</button>
						</div>
					)}
					{!recordingNow && targetTrack && (
						<span className="chip active record-target" title="录完放进这一行">
							录到「{targetTrack.name}」
							<button type="button" className="ghost icon" aria-label="不指定行" onClick={onClearTarget}>
								<IconX size={11} />
							</button>
						</span>
					)}
					{!recordingNow && sources.length > 0 && (
						<label
							className="mic-gain-inline"
							title={
								sources.length > 1
									? "主麦录音音量，双击归零；多麦可点左侧麦克风图标分别调节"
									: "录音音量（拖动实时生效，双击滑块归零）"
							}
						>
							<IconVolume size={13} />
							<Slider min={-24} max={18} value={sources[0].gainDb} aria-label="主麦录音音量" onChange={(gain) => changeGain(0, gain)} onReset={() => changeGain(0, 0)} />
							<span className="value">
								{sources[0].gainDb > 0 ? "+" : ""}
								{sources[0].gainDb} dB
							</span>
						</label>
					)}
					<button
						type="button"
						className={`ghost small icon-btn soundboard-toggle ${soundboardOpen ? "active" : ""}`}
						aria-expanded={soundboardOpen}
						onClick={toggleSoundboard}
						title="展开或收起音效（快捷键 1–9、0 随时可用）"
					>
						<IconMusic size={13} />
						音效
						{phase === "recording" && cueCount > 0 && <span className="sb-count">{cueCount}</span>}
					</button>
					<div className="heard" aria-live="off">
						{stageTab === "prompter" && mode === "follow" && followOn && heard ? (
							<>
								<span className="muted">听到</span> {heard.length > 28 ? `…${heard.slice(-28)}` : heard}
							</>
						) : liveMarkers.length > 0 && phase === "recording" ? (
							<span className="muted small-text">已打点 {liveMarkers.length} 处</span>
						) : null}
					</div>
				</div>
				<div className="studio-buttons">
					{phase === "setup" && (
						<button
							type="button"
							className="record-button big"
							disabled={sources.length === 0 || countdown !== null || checkingSc || starting || (dialogMode && !dialogTopic.trim())}
							onClick={start}
							title={dialogMode && !dialogTopic.trim() ? "先写一句这期想聊的主题" : undefined}
						>
							{dialogMode && starting ? (
								<>
									<span className="voice-spin" aria-hidden />
									{dialogFeed.state === "preparing" ? "正在备课…" : "正在连接…"}
								</>
							) : (
								<>
									<span className="dot" /> {dialogMode ? "开始对谈" : "开始录音"}
								</>
							)}
						</button>
					)}
					{phase === "recording" && (
						<>
							<div className="menu-anchor">
								<button type="button" className="ghost icon" aria-label="更多" aria-expanded={moreOpen} onClick={() => setMoreOpen(!moreOpen)}>
									<IconMore size={16} />
								</button>
								{moreOpen && (
									<div className="menu up" role="menu">
										<button
											type="button"
											role="menuitem"
											onClick={() => {
												setMoreOpen(false);
												void stop(false, true);
											}}
										>
											保存这段，继续录下一段
										</button>
										<button
											type="button"
											role="menuitem"
											className="danger"
											onClick={async () => {
												setMoreOpen(false);
												const confirmed = await ask("这一条录音会被删除，无法恢复。", { title: "放弃这条录音？", kind: "warning", okLabel: "放弃", cancelLabel: "继续录" });
												if (confirmed) void stop(true, false);
											}}
										>
											放弃这条…
										</button>
									</div>
								)}
							</div>
							<button type="button" className="secondary icon-btn" onClick={() => dropMarker("chapter")} title="打章节标记 (M)">
								<IconBookmark size={14} /> 标记 <kbd>M</kbd>
							</button>
							<button type="button" className="secondary" onClick={triggerRetake} title="打口误重录标记并回退当前句 (R)">
								重录 <kbd>R</kbd>
							</button>
							{!dialogMode && (
								<button type="button" className="secondary" onClick={() => void togglePause()} title="暂停 / 继续 (Space)">
									{paused ? "继续" : "暂停"} <kbd>Space</kbd>
								</button>
							)}
							<button type="button" className="primary big icon-btn" onClick={() => void stop(false, false)}>
								<IconStop size={14} /> 停止并保存
							</button>
						</>
					)}
					{phase === "stopping" && <span className="muted">正在写入并对齐音轨…</span>}
				</div>
				<div className="studio-foot-right">
					{
						<span className="studio-hint muted small-text">
							{phase === "recording"
								? dialogMode
									? "Space 让 AI 接话 · M 章节 · H 金句"
									: "Space 暂停 · R 重录 · M 章节 · H 金句"
								: stageTab === "prompter"
									? "点字跳转 · ↑↓ 切句"
									: "准备就绪 · 防丢档已开"}
						</span>
					}
				</div>
			</footer>
			{composing && (
				<AiComposeDialog
					kind={stageTab === "outline" ? "outline" : "script"}
					current={script}
					onApply={(text) => commit({ ...project, script: text })}
					onClose={() => setComposing(false)}
				/>
			)}
		</div>
	);
}
