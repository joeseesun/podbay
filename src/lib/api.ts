/**
 * [INPUT]: 依赖 @tauri-apps/api/core 的 invoke；与 src-tauri/{commands,record_commands,show_commands,pipeline,recorder,soundcheck,clap_align}.rs 及 podcast_core 模型字段一一对应（camelCase）
 * [OUTPUT]: 导出全套前端数据类型（Project、CoverCopy、CoverCopyOption、HighlightClip、Show、ShowLibrary、CoverStyle、VoiceTimbre、EnhanceOptions、EnhanceReport、MonitorMode、Take、VoiceClip、PartSource、Settings、PipelineRecord、VoiceprintFeatures、视频导出载荷等）、api IPC 调用表与 errorText 工具
 * [POS]: 前后端 IPC 边界的唯一契约文件，供各组件与 store 调用，由 devMock.ts 在浏览器开发环境提供替身
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { invoke } from "@tauri-apps/api/core";

export type TrackKind = "voice" | "music";

export interface Word {
	text: string;
	start: number;
	end: number;
	deleted: boolean;
	filler: string | null;
}

export interface Clip {
	id: string;
	name: string;
	asset: string;
	assetDuration: number;
	sourceIn: number;
	sourceOut: number;
	start: number;
	gainDb: number;
	fadeIn: number;
	fadeOut: number;
	muted?: boolean;
}

/** 时间线上的一行：人声行放 voiceClips，音乐行放 clips */
export interface Track {
	id: string;
	name: string;
	kind: TrackKind;
	color: string | null;
	gainDb: number;
	muted: boolean;
	locked?: boolean;
	/** 整轨非破坏性播放/导出倍速（0.5–2.0），默认 1.0 */
	speed?: number;
	/** 这位说话人的美化处方，这一行的所有录音共用 */
	enhance: EnhanceOptions;
	/** 成片默认用处理后的声音；单个片段可用 PartSource 改 */
	useEnhanced: boolean;
	voiceClips: VoiceClip[];
	clips: Clip[];
	duck: boolean;
	duckDb: number;
}

/** 一次录音或导入的人声文件。文稿与降噪结果跟着文件走 */
export interface Take {
	id: string;
	/** 录音时的音源名 */
	name: string;
	asset: string;
	enhancedAsset: string | null;
	/** 降噪后、整形前的中间结果；原声减去它 = 被拿掉的声音 */
	repairedAsset: string | null;
	enhanceReport: EnhanceReport | null;
	duration: number;
	/** 逐字文稿，时间是文件内秒数 */
	words: Word[];
	language: string | null;
}

/** 人声片段用哪一版声音："auto" 跟随这一行的设置 */
export type PartSource = "auto" | "original" | "enhanced";

/**
 * 一段录音放在某一行上。
 * start 是录音时间（session 秒，剪辑表在它之上涟漪）；音乐 Clip.start 是成片时间，两者不同。
 * sourceIn/sourceOut 是文件内秒数
 */
export interface VoiceClip {
	id: string;
	take: string;
	start: number;
	sourceIn: number;
	sourceOut: number;
	gainDb: number;
	fadeIn: number;
	fadeOut: number;
	source: PartSource;
	muted?: boolean;
}

export interface Span {
	start: number;
	end: number;
}

export interface PauseRule {
	enabled: boolean;
	longerThan: number;
	keep: number;
}

export type MarkerKind = "chapter" | "highlight" | "todo";

export interface Marker {
	id: string;
	time: number;
	label: string;
	kind: MarkerKind;
}

export type ShowNotesStyle = "xiaoyuzhou" | "deep" | "social" | "brief";

export interface CoverCopyOption {
	title: string;
	subtitle: string;
	tag: string;
}

export interface HighlightClip {
	title: string;
	start: number;
	end: number;
	quote: string;
}

export interface CoverCopy {
	options: CoverCopyOption[];
	highlights: HighlightClip[];
	generatedAt: string;
}

export interface Project {
	version: number;
	id: string;
	name: string;
	createdAt: string;
	updatedAt: string;
	/** 所有人声录音文件；位置由 Track.voiceClips 决定 */
	takes: Take[];
	tracks: Track[];
	manualCuts: Span[];
	pauseRule: PauseRule;
	masterGainDb: number;
	showNotes: string | null;
	/** AI 自动提炼的封面文案选项与高光切片 */
	coverCopy?: CoverCopy | null;
	script: string;
	markers: Marker[];
	/** 所属节目（Show）的 id。旧数据为空串，后端迁移时归入默认节目 */
	showId: string;
}

export interface Segment {
	sessionStart: number;
	sessionEnd: number;
	outputStart: number;
}

export interface Timeline {
	sessionDuration: number;
	removed: Span[];
	segments: Segment[];
	voiceDuration: number;
	outputDuration: number;
}

export type ProjectPatch =
	| { kind: "wordsDeleted"; changes: Array<[number, number, boolean]> }
	| { kind: "tracks"; tracks: Track[] };

export interface ProjectView {
	project: Project;
	timeline: Timeline;
}

/** 「最近删除」里的一期：摘要 + 删除时间（RFC 3339） */
export interface TrashedProject extends ProjectSummary {
	deletedAt: string;
}

export interface ProjectSummary {
	id: string;
	name: string;
	createdAt: string;
	updatedAt: string;
	duration: number;
	tracks: number;
	transcribed: boolean;
	showId: string;
}

/* ---------- 节目（Show）：一档节目，下有多期 Project。字段与 src-tauri/src/show.rs 一一对应 ---------- */

/** 封面风格与发布台海报工坊的主题 id 一致 */
export type CoverStyle = "paper" | "obsidian" | "celadon" | "film" | "vermilion" | "cobalt" | "slate" | "forest";

/** 封面版式：9 套克制现代播客视觉风格 */
export type CoverLayout =
	| "editorial"
	| "minimal"
	| "signal"
	| "swiss"
	| "magazine"
	| "split"
	| "gallery"
	| "aurora"
	| "voiceprint";

export interface SoundIdentity {
	source: "library" | "generated" | null;
	mood: string | null;
	seed: number | null;
	intro: string | null;
	bed: string | null;
	transition: string | null;
	outro: string | null;
}

export interface ShowScripts {
	opening: string;
	closing: string;
}

export interface GlossaryTerm {
	term: string;
	misheard: string[];
}

export interface Show {
	id: string;
	name: string;
	description?: string;
	hosts: string[];
	coverStyle: CoverStyle | string;
	coverLayout?: CoverLayout | string;
	episodePrefix?: string;
	footerCta?: string;
	soundIdentity: SoundIdentity;
	scripts: ShowScripts;
	glossary: GlossaryTerm[];
	createdAt: string;
	updatedAt: string;
}

export interface ShowLibrary {
	shows: Show[];
	currentId: string;
}

/** 声纹画特征（Rust podcast_core::voiceprint::Voiceprint）。turns 中 255 表示无人说话 */
export interface VoiceprintFeatures {
	duration: number;
	energy: number[];
	turns: number[];
	pitch: number[];
	speakers: number;
	switches: number;
}

export interface TaskEvent {
	id: string;
	kind: string;
	projectId: string;
	trackId: string | null;
	status: "running" | "done" | "error" | "cancelled";
	progress: number;
	message: string;
	result: unknown;
	error: string | null;
}

export interface Settings {
	projectsDir: string | null;
	ffmpegPath?: string | null;
	asrEngine: string;
	whisperModel: string | null;
	language: string;
	verbatim: boolean;
	hints: string[];
	fillers: string[];
	/** 云端转写服务：按服务 id 存地址、模型与 Key。asrEngine 为 "local" 或其中一个 id */
	asrServices: ServiceStore;
	/** 大模型服务商：按服务 id 存地址、模型与 Key */
	llmServices: ServiceStore;
	/** 默认大模型：服务商 id，或本机助手 "acp:{助手}:{模型}" */
	llmDefault: string | null;
	agents: AgentConnection[];
	agentsDisconnected: string[];
	hfMirror: boolean;
	/** 一键成片分级自动策略；autoLikely 为 null 表示还没问过用户 */
	pipeline?: PipelinePolicy;
	/** 默认处理：新录音、新音轨与转写后的自动动作 */
	defaults: ProcessingDefaults;
	/** 和 AI 对谈：AI 的名字、音色、主持风格；key 留空用转写里豆包的 Key */
	dialog: DialogSettings;
	/** 允许命令行工具（podbay）通过本机套接字操控泊声 */
	cliEnabled?: boolean;
}

export type CliInstallState =
	| { kind: "notInstalled" }
	| { kind: "installed" }
	| { kind: "pointsElsewhere"; destination: string }
	| { kind: "blockedByFile" }
	| { kind: "temporaryLocation" }
	| { kind: "binaryMissing" };

export interface CliInstallInfo {
	commandName: string;
	linkPath: string;
	binaryPath: string | null;
	socketPath: string;
	inPath: boolean;
	isDebug: boolean;
	state: CliInstallState;
	cliEnabled: boolean;
	serverRunning: boolean;
	pathExportLine: string;
}

/** 和 AI 对谈的一种主持风格（提示词可改） */
export interface DialogStyle {
	id: string;
	name: string;
	prompt: string;
}

export interface DialogSettings {
	botName: string;
	voice: string;
	style: string;
	styles: DialogStyle[];
	key: string;
	prep: boolean;
	director: boolean;
}

/** 开录参数（start_recording 与 start_dialog 共用） */
export interface RecordRequest {
	projectId: string;
	sources: SourceSpec[];
	at: number;
	playAlong: boolean;
	monitor: boolean;
	promptSource: number;
	includeRetro?: boolean;
	/** 录进哪一行；不给 = 按音源名放到同名行 */
	trackId?: string | null;
}

/** 对谈中后端推来的动态（dialog-event） */
export type DialogEvent =
	| { kind: "state"; state: "preparing" | "listening" | "user" | "ai" | "reconnecting" | "ended"; message: string | null }
	| { kind: "user"; text: string; done: boolean }
	| { kind: "ai"; text: string; done: boolean }
	| { kind: "outline"; text: string }
	| { kind: "cue"; text: string }
	| { kind: "tokens"; total: number };

export interface ProcessingDefaults {
	/** 录完或导入人声后自动整理（对齐、降噪美化、转写、精简） */
	autoTranscribe: boolean;
	/** 新录音自动降噪美化 */
	autoEnhance: boolean;
	/** 新音轨默认播放处理后的声音；false 用原声 */
	useEnhanced: boolean;
	/** 新音轨的处理处方 */
	enhance: EnhanceOptions;
	/** 音乐在有人说话时压低 */
	duck: boolean;
	duckDb: number;
	/** 转写完成后自动 AI 精修 */
	autoAiReview: boolean;
}

/* ============================== AI 服务 ============================== */

export interface Endpoint {
	baseUrl: string;
	model: string;
}

export interface ServiceStore {
	endpoints: Record<string, Endpoint>;
	keys: Record<string, string>;
}

export interface AgentModel {
	id: string;
	name: string;
}

/** 已连接的本机 AI 助手（ACP） */
export interface AgentConnection {
	id: string;
	name: string;
	command: string;
	args: string[];
	models: AgentModel[];
	/** 用户选的模型；空串表示助手自己的默认模型 */
	model: string;
}

export type LlmGroup = "relay" | "provider" | "local";

export interface LlmProvider {
	id: string;
	name: string;
	group: LlmGroup;
	protocol: "openai" | "anthropic" | "gemini" | "ollama";
	baseUrl: string;
	keyUrl: string | null;
	models: string[];
}

export interface AsrService {
	id: string;
	name: string;
	note: string;
	protocol: "doubao" | "openAiTranscriptions" | "chatAudio" | "deepSeek";
	baseUrl: string;
	models: string[];
	/** 与 models 一一对应的中文名，可为空 */
	modelLabels: string[];
	keyUrl: string | null;
	/** 设置 › AI 里同一家服务商的 id：转写没填 Key 时沿用那边的 */
	llmKey: string | null;
	needsKey: boolean;
	/** 服务自己给逐字时间；否则由本机 Whisper 对齐 */
	wordTimes: boolean;
}

export interface AiCatalog {
	llm: LlmProvider[];
	asr: AsrService[];
	agents: Array<{ id: string; name: string; canPrepare: boolean }>;
}

export interface DiscoveredModel {
	id: string;
	name: string | null;
}

/* ============================== 一键成片流水线 ============================== */

export interface PipelinePolicy {
	autoLikely: boolean | null;
	longPause: number;
	pauseKeep: number;
}

export type PipelineStepId = "align" | "repair" | "transcribe" | "trim" | "package";
export type PipelineStepStatus = "pending" | "running" | "done" | "skipped" | "failed" | "cancelled";

export interface PipelineStep {
	id: PipelineStepId;
	status: PipelineStepStatus;
	startedAt: string | null;
	finishedAt: string | null;
	/** 一句话结果；失败时是原因与修复方法 */
	message: string;
	summary: unknown;
	rerun: boolean;
}

/** 确定 / 较确定 / 需判断（PRODUCT.md §2.2） */
export type EditConfidence = "certain" | "likely" | "judgment";
export type EditKind = "hesitation" | "repetition" | "falseStart" | "discourse" | "ai" | "retake" | "longPause";

export type EditTarget =
	| { type: "words"; words: Array<{ takeId: string; index: number; text: string }> }
	| { type: "cut"; span: Span };

/** 流水线的一处修改或建议，审阅队列与成片报告读它 */
export interface PipelineEdit {
	id: string;
	step: PipelineStepId;
	kind: EditKind;
	confidence: EditConfidence;
	reason: string;
	/** 会话时间轴上的区间 */
	span: Span;
	target: EditTarget;
	applied: boolean;
	/** 用户恢复过这处自动修改，重跑不再自动执行 */
	declined: boolean;
}

export interface PipelineRecord {
	version: number;
	active: boolean;
	steps: PipelineStep[];
	edits: PipelineEdit[];
	askLikely: boolean;
	updatedAt: string;
}

export interface PipelineEvent {
	projectId: string;
	record: PipelineRecord;
}

export interface InputDevice {
	name: string;
	channels: number;
	sampleRate: number;
	isDefault: boolean;
	isBluetooth: boolean;
	isVirtual: boolean;
}

export interface SourceSpec {
	device: string;
	channel: number | null;
	name: string;
	gainDb: number;
	muted: boolean;
}

/** 设备某个声道「听一下」的结果（channel_probe.rs） */
export interface ChannelProbe {
	index: number;
	peakDb: number;
	/** 整段数字静音：没东西接进来 */
	silent: boolean;
	/** 和前面某个声道一模一样（单声道模式） */
	sameAs: number | null;
}

export interface LevelEvent {
	levels: number[];
	rms: number[];
	clipped: boolean[];
	silentSeconds: number[];
	elapsed: number;
	paused: boolean;
	buffered: number;
	safe: number;
}

export interface RecordGainEvent {
	index: number;
	gainDb: number;
	message: string;
}

export interface RecordErrorEvent {
	device: string;
	message: string;
}

export interface RecoveryInfo {
	startedAt: string;
	duration: number;
	tracks: string[];
}

export interface SoundcheckReport {
	sourceName: string;
	duration: number;
	noiseFloorDb: number;
	speechRmsDb: number;
	peakDb: number;
	clipCount: number;
	verdict: "great" | "too_quiet" | "too_loud" | "noisy" | "no_signal";
	advice: string;
	appliedGainDb: number | null;
}

export interface TrackClapResult {
	trackId: string;
	name: string;
	offset: number;
	lag: number;
	confidence: number;
	applied: boolean;
}

export interface ClapAlignSummary {
	results: TrackClapResult[];
	alignedCount: number;
	referenceShifted: number;
}

export interface ClapAlignResponse {
	summary: ClapAlignSummary;
	view: ProjectView;
}

/** Where the follower thinks the reader is, as a UTF-16 offset into the script. */
export interface PrompterEvent {
	offset: number;
	heard: string;
	score: number;
	moved: boolean;
}

export interface PrompterStatus {
	ready: boolean;
	model: string;
	error: string | null;
}

export interface SoundboardPadInfo {
	id: string;
	/** 显示名：用户改过用用户的 */
	name: string;
	builtinName: string;
	/** 换成了自己的音频 */
	custom: boolean;
}

export interface PlaybackStatus {
	time: number;
	playing: boolean;
	duration: number;
	speed: number;
	levelL: number;
	levelR: number;
}

export interface ModelInfo {
	id: string;
	name: string;
	/** "whisper" 或 "qwen3" */
	engine: string;
	sizeMb: number;
	note: string;
	path: string | null;
	downloadable: boolean;
	/** 复用其他软件已下载的模型时，来自哪个软件 */
	source: string | null;
}

export interface FfmpegStatus {
	path: string | null;
	version: string | null;
	source: string | null;
	status: "ok" | "outdated" | "missing";
	hint: string | null;
	canInstall: boolean;
	managed: boolean;
}

export interface AppInfo {
	version: string;
	ffmpeg: string | null;
	ffmpegInfo?: FfmpegStatus;
	dataDir: string;
	projectsDir: string;
	osArch?: string;
}

export type VoiceTimbre = "natural" | "warm" | "clear";
/** 界面提供自然人声 / 强力去背景两档；natural 仅作旧工程反序列化兼容 */
export type DenoiseMode = "isolate" | "deep" | "natural";

export interface EnhanceOptions {
	denoise: boolean;
	denoiseMode?: DenoiseMode;
	strength: number;
	highpass: boolean;
	deess: boolean;
	compress: boolean;
	leveler: boolean;
	normalize: boolean;
	targetLufs: number;
	timbre: VoiceTimbre;
}

/** 一次美化的实测结果。数值全部来自测量 */
export interface EnhanceReport {
	/** "deepfilternet3" | "rnnoise" | "none"（底噪已达标，未降噪） */
	engine: string;
	floorBeforeDb: number | null;
	floorAfterDb: number | null;
	lufsOriginal: number | null;
	lufsEnhanced: number | null;
	/** 原声补多少分贝与成品同响度 */
	originalTrimDb: number;
	leveled: boolean;
	spreadBeforeDb: number | null;
	repaired: boolean;
	/** 这次实际使用的处方；与 Track.enhance 不同即待重算 */
	options: EnhanceOptions;
}

/** 试听模式：成片 / 同响度原声 / 被拿掉的声音。只影响播放，不影响导出 */
export type MonitorMode = "product" | "original" | "removed";

export interface ExportOptions {
	path: string;
	format: "mp3" | "m4a" | "wav" | "flac";
	normalize: boolean;
	targetLufs: number;
	stereo: boolean;
	bitrate: number;
	title: string;
	artist?: string;
	album?: string;
	comment?: string;
	coverPngBase64?: string | null;
}

export interface PublishBundleRequest {
	projectId: string;
	parentDir: string;
	audio: ExportOptions;
	includeAudio: boolean;
	includeCover: boolean;
	includeNotes: boolean;
	includeSrt: boolean;
	includeChapters: boolean;
	includeTranscript: boolean;
	notesText?: string | null;
}

export interface BuiltinMusicTrack {
	id: string;
	title: string;
	mood: "intro" | "bed" | "lofi" | "upbeat" | "outro" | string;
	moodLabel: string;
	description: string;
	file: string;
}

export const api = {
	appInfo: () => invoke<AppInfo>("app_info"),
	ffmpegStatus: () => invoke<FfmpegStatus>("ffmpeg_status"),
	installFfmpeg: () => invoke<string>("install_ffmpeg"),
	getSettings: () => invoke<Settings>("get_settings"),
	saveSettings: (settings: Settings) => invoke<Settings>("save_settings", { settings }),
	listProjects: () => invoke<ProjectSummary[]>("list_projects"),
	createProject: (name: string) => invoke<ProjectView>("create_project", { name }),
	openProject: (id: string) => invoke<ProjectView>("open_project", { id }),
	closeProject: (id: string) => invoke<void>("close_project", { id }),
	updateProject: (project: Project) => invoke<Timeline>("update_project", { project }),
	patchProject: (id: string, patch: ProjectPatch) => invoke<Timeline>("patch_project", { id, patch }),
	/** 移到「最近删除」，30 天内可恢复 */
	deleteProject: (id: string) => invoke<void>("delete_project", { id }),
	listTrash: () => invoke<TrashedProject[]>("list_trash"),
	restoreProject: (id: string) => invoke<void>("restore_project", { id }),
	purgeProject: (id: string) => invoke<void>("purge_project", { id }),
	emptyTrash: () => invoke<void>("empty_trash"),
	renameProject: (id: string, name: string) => invoke<void>("rename_project", { id, name }),
	projectDir: (id: string) => invoke<string>("project_dir", { id }),
	listShows: () => invoke<ShowLibrary>("list_shows"),
	saveShow: (show: Show) => invoke<Show>("save_show", { show }),
	createShow: (name: string) => invoke<Show>("create_show", { name }),
	renameShow: (id: string, name: string) => invoke<Show>("rename_show", { id, name }),
	duplicateShow: (id: string) => invoke<ShowLibrary>("duplicate_show", { id }),
	deleteShow: (id: string, trashEpisodes = false) => invoke<ShowLibrary>("delete_show", { id, trashEpisodes }),
	showDir: (id: string) => invoke<string>("show_dir", { id }),
	setCurrentShow: (id: string) => invoke<ShowLibrary>("set_current_show", { id }),
	moveProjectToShow: (projectId: string, showId: string) => invoke<void>("move_project_to_show", { projectId, showId }),
	assetPeaks: (projectId: string, asset: string) => invoke<ArrayBuffer>("asset_peaks", { projectId, asset }),
	voiceprint: (projectId: string) => invoke<VoiceprintFeatures | null>("voiceprint", { projectId }),
	importAudio: (request: {
		projectId: string;
		paths: string[];
		kind: TrackKind;
		trackId?: string | null;
		at?: number | null;
		splitChannels?: boolean;
	}) => invoke<string>("import_audio", { request }),
	listBuiltinMusic: () => invoke<BuiltinMusicTrack[]>("list_builtin_music"),
	builtinMusicAudio: (id: string) => invoke<ArrayBuffer>("builtin_music_audio", { id }),
	addBuiltinMusic: (request: {
		projectId: string;
		id: string;
		at?: number | null;
		role?: string | null;
		trackId?: string | null;
	}) => invoke<string>("add_builtin_music", request),
	/** 听设备 0.8 秒，报告每个声道有没有声音、是否与前面的声道相同 */
	probeInputChannels: (device: string) => invoke<ChannelProbe[]>("probe_input_channels", { device }),
	listInputDevices: () => invoke<InputDevice[]>("list_input_devices"),
	startRecording: (request: RecordRequest) => invoke<number>("start_recording", { request }),
	/** 和 AI 对谈：先连上豆包，再开录（参数同 startRecording），AI 先说开场白；停止仍用 stopRecording */
	startDialog: (record: RecordRequest, topic: string) =>
		invoke<number>("start_dialog", { request: { record, topic } }),
	/** 我说完了，让 AI 马上接话 */
	dialogCommit: () => invoke<void>("dialog_commit"),
	/** 试听音色：返回 data:audio/wav;base64,…（第一次生成，之后读缓存） */
	dialogPreview: (voice: string) => invoke<string>("dialog_preview", { voice }),
	alignByClap: (projectId: string) => invoke<ClapAlignResponse>("align_by_clap", { projectId }),
	setRecordSource: (index: number, muted: boolean, gainDb: number) =>
		invoke<void>("set_record_source", { index, muted, gainDb }),
	runSoundcheck: (projectId: string, sourceIndex: number, sourceName: string, seconds?: number) =>
		invoke<SoundcheckReport>("run_soundcheck", { projectId, sourceIndex, sourceName, seconds: seconds ?? null }),
	playSoundcheck: (projectId: string) => invoke<void>("play_soundcheck", { projectId }),
	pendingRecovery: (projectId: string) => invoke<RecoveryInfo | null>("pending_recovery", { projectId }),
	recoverRecording: (projectId: string, keep: boolean) =>
		invoke<ProjectView | null>("recover_recording", { projectId, keep }),
	startPrompter: (script: string, offset: number, source: number) =>
		invoke<string>("start_prompter", { script, offset, source }),
	updatePrompter: (update: { offset: number; script?: string; source?: number }) =>
		invoke<void>("update_prompter", {
			offset: update.offset,
			script: update.script ?? null,
			source: update.source ?? null,
		}),
	stopPrompter: () => invoke<void>("stop_prompter"),
	pauseRecording: (paused: boolean) => invoke<void>("pause_recording", { paused }),
	listSoundboardPads: () => invoke<SoundboardPadInfo[]>("list_soundboard_pads"),
	setSoundboardPad: (padId: string, sourcePath: string | null) =>
		invoke<boolean>("set_soundboard_pad", { padId, sourcePath }),
	setSoundboardName: (padId: string, name: string | null) => invoke<void>("set_soundboard_name", { padId, name }),
	previewSoundboard: (padId: string) => invoke<void>("preview_soundboard", { padId }),
	triggerSoundboard: (projectId: string, padId: string, elapsed?: number | null) =>
		invoke<number>("trigger_soundboard", { projectId, padId, elapsed: elapsed ?? null }),
	savePosterPng: (path: string, pngBase64: string) => invoke<string>("save_poster_png", { path, pngBase64 }),
	stopRecording: (discard = false) => invoke<ProjectView | null>("stop_recording", { discard }),
	play: (from?: number) => invoke<void>("play", { from: from ?? null }),
	pause: () => invoke<void>("pause_playback"),
	seek: (time: number) => invoke<void>("seek", { time }),
	setMonitor: (projectId: string, mode: MonitorMode) => invoke<void>("set_monitor", { projectId, mode }),
	setPlaybackSpeed: (speed: number) => invoke<number>("set_playback_speed", { speed }),
	prepareTrackSpeed: (projectId: string, trackId?: string | null) =>
		invoke<string>("prepare_track_speed", { projectId, trackId: trackId ?? null }),
	playbackStatus: () => invoke<PlaybackStatus>("playback_status"),
	cancelTask: (id: string) => invoke<void>("cancel_task", { id }),
	detectFillers: (projectId: string) => invoke<ProjectView>("detect_fillers", { projectId }),
	transcribe: (projectId: string, trackIds: string[], engine?: string) =>
		invoke<string>("transcribe", { projectId, trackIds, engine: engine ?? null }),
	aiReview: (projectId: string, trackIds: string[]) => invoke<string>("ai_review", { projectId, trackIds }),
	/** 录音室「AI 写」：kind 为 outline 写提纲（# 话题 + - 要点），否则写口播稿；返回 Markdown */
	aiCompose: (kind: "script" | "outline", instruction: string, current: string) =>
		invoke<string>("ai_compose", { kind, instruction, current }),
	aiShowNotes: (projectId: string, style?: ShowNotesStyle) =>
		invoke<string>("ai_show_notes", { projectId, style: style ?? null }),
	aiCoverCopy: (projectId: string) => invoke<string>("ai_cover_copy", { projectId }),
	enhanceTrack: (projectId: string, trackId: string, options: EnhanceOptions) =>
		invoke<string>("enhance_track", { projectId, trackId, options }),
	exportAudio: (projectId: string, options: ExportOptions) => invoke<string>("export_audio", { projectId, options }),
	exportPublishBundle: (request: PublishBundleRequest) => invoke<string>("export_publish_bundle", { request }),
	exportTranscript: (projectId: string, path: string, format: "srt" | "vtt" | "txt" | "md" | "chapters") =>
		invoke<string>("export_transcript", { projectId, path, format }),
	videoEnvelope: (projectId: string, startSec: number, endSec: number, fps: number) =>
		invoke<number[]>("video_envelope", { projectId, startSec, endSec, fps }),
	videoExportStatic: (request: {
		projectId: string;
		path: string;
		startSec: number;
		endSec: number;
		posterPngBase64: string;
		normalize: boolean;
		targetLufs: number;
		title?: string;
		artist?: string;
		album?: string;
	}) => invoke<string>("video_export_static", { request }),
	videoExportStart: (request: {
		projectId: string;
		path: string;
		width: number;
		height: number;
		fps: number;
		startSec: number;
		endSec: number;
		normalize: boolean;
		targetLufs: number;
		title?: string;
		artist?: string;
		album?: string;
	}) =>
		invoke<{ jobId: string; totalFrames: number; duration: number; envelope: number[]; encoder: string }>("video_export_start", { request }),
	videoExportPush: (jobId: string, rgba: Uint8Array) =>
		invoke<void>("video_export_push", rgba, { headers: { "x-job-id": jobId } }),
	videoExportFinish: (jobId: string) => invoke<string>("video_export_finish", { jobId }),
	videoExportCancel: (jobId: string) => invoke<void>("video_export_cancel", { jobId }),
	videoTurboStart: (request: {
		projectId: string;
		path: string;
		width: number;
		height: number;
		fps: number;
		startSec: number;
		endSec: number;
		normalize: boolean;
		targetLufs: number;
		mode: "turbo" | "quality";
		waveform: {
			x: number;
			centerY: number;
			width: number;
			maxBarHeight: number;
			barCount: number;
			accent: [number, number, number, number];
			muted: [number, number, number, number];
		} | null;
		progress: {
			x: number;
			y: number;
			width: number;
			accent: [number, number, number, number];
			track: [number, number, number, number];
			text: [number, number, number, number];
		} | null;
		title?: string;
		artist?: string;
		album?: string;
	}) => invoke<{ jobId: string; totalFrames: number; duration: number; envelope: number[] }>("video_turbo_start", { request }),
	videoTurboSetBase: (jobId: string, rgba: Uint8Array) =>
		invoke<void>("video_turbo_set_base", rgba, { headers: { "x-job-id": jobId } }),
	videoTurboAddSprite: (
		jobId: string,
		meta: { startFrame: number; endFrame: number; x: number; y: number; w: number; h: number },
		rgba: Uint8Array,
	) =>
		invoke<void>("video_turbo_add_sprite", rgba, {
			headers: {
				"x-job-id": jobId,
				"x-start-frame": String(meta.startFrame),
				"x-end-frame": String(meta.endFrame),
				"x-x": String(Math.round(meta.x)),
				"x-y": String(Math.round(meta.y)),
				"x-w": String(Math.round(meta.w)),
				"x-h": String(Math.round(meta.h)),
			},
		}),
	videoTurboRun: (jobId: string) => invoke<string>("video_turbo_run", { jobId }),
	videoTurboCancel: (jobId: string) => invoke<void>("video_turbo_cancel", { jobId }),
	listModels: () => invoke<ModelInfo[]>("list_models"),
	rescanModels: () => invoke<ModelInfo[]>("rescan_models"),
	downloadModel: (id: string) => invoke<string>("download_model", { id }),
	/* ---------- AI 服务（ai_commands） ---------- */
	aiCatalog: () => invoke<AiCatalog>("ai_catalog"),
	discoverModels: (kind: "llm" | "asr", id: string, baseUrl: string, key: string) =>
		invoke<DiscoveredModel[]>("discover_models", { kind, id, baseUrl, key }),
	/** 用已保存的配置测试；id 可以是服务商或 acp:{助手}:{模型} */
	testLlm: (id: string) => invoke<string>("test_llm", { id }),
	/** 发两秒测试音，返回一句结果（豆包会说明试通的是哪个资源） */
	testAsr: (id: string) => invoke<string>("test_asr", { id }),
	detectAgents: () => invoke<AgentConnection[]>("detect_agents"),
	/** 找得到、没断开过的助手静默连上，返回最新 Settings */
	autoConnectAgents: () => invoke<Settings>("auto_connect_agents"),
	connectAgent: (id: string) => invoke<Settings>("connect_agent", { id }),
	setAgentModel: (id: string, model: string) => invoke<Settings>("set_agent_model", { id, model }),
	prepareAgent: (id: string) => invoke<Settings>("prepare_agent", { id }),
	disconnectAgent: (id: string) => invoke<Settings>("disconnect_agent", { id }),
	pipelineStatus: (projectId: string) => invoke<PipelineRecord | null>("pipeline_status", { projectId }),
	pipelineStart: (projectId: string) => invoke<PipelineRecord>("pipeline_start", { projectId }),
	pipelineResume: (projectId: string) => invoke<PipelineRecord>("pipeline_resume", { projectId }),
	pipelineRerun: (projectId: string, step: PipelineStepId) => invoke<PipelineRecord>("pipeline_rerun", { projectId, step }),
	pipelineCancel: (projectId: string) => invoke<void>("pipeline_cancel", { projectId }),
	pipelineDecideLikely: (projectId: string, auto: boolean) => invoke<PipelineRecord>("pipeline_decide_likely", { projectId, auto }),
	/* ---------- 命令行工具（cli） ---------- */
	cliStatus: () => invoke<CliInstallInfo>("cli_status"),
	cliInstall: () => invoke<CliInstallInfo>("cli_install"),
	cliUninstall: () => invoke<CliInstallInfo>("cli_uninstall"),
};

export function errorText(error: unknown): string {
	if (typeof error === "string") return error;
	if (error instanceof Error) return error.message;
	return JSON.stringify(error);
}
