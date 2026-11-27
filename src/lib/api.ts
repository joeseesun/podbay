/**
 * [INPUT]: 依赖 @tauri-apps/api/core 的 invoke
 * [OUTPUT]: 导出前端与 Rust IPC 共享的领域模型类型、事件载荷及 api 异步调用封装
 * [POS]: 前后端边界契约层，与 src-tauri/{commands,record_commands,recorder,soundcheck,clap_align}.rs 保持字段同构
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
}

export interface Track {
	id: string;
	name: string;
	kind: TrackKind;
	color: string | null;
	gainDb: number;
	pan: number;
	muted: boolean;
	solo: boolean;
	asset: string | null;
	enhancedAsset: string | null;
	useEnhanced: boolean;
	offset: number;
	duration: number;
	words: Word[];
	language: string | null;
	clips: Clip[];
	duck: boolean;
	duckDb: number;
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

export interface Project {
	version: number;
	id: string;
	name: string;
	createdAt: string;
	updatedAt: string;
	tracks: Track[];
	manualCuts: Span[];
	pauseRule: PauseRule;
	masterGainDb: number;
	showNotes: string | null;
	script: string;
	markers: Marker[];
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

export interface ProjectView {
	project: Project;
	timeline: Timeline;
}

export interface ProjectSummary {
	id: string;
	name: string;
	createdAt: string;
	updatedAt: string;
	duration: number;
	tracks: number;
	transcribed: boolean;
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
	asrEngine: string;
	whisperModel: string | null;
	language: string;
	verbatim: boolean;
	hints: string[];
	fillers: string[];
	doubao: { apiKey: string; appId: string; accessToken: string; resourceId: string };
	llm: { baseUrl: string; apiKey: string; model: string };
	hfMirror: boolean;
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
	name: string;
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

export interface AppInfo {
	version: string;
	ffmpeg: string | null;
	dataDir: string;
	projectsDir: string;
}

export interface EnhanceOptions {
	denoise: boolean;
	strength: number;
	highpass: boolean;
	deess: boolean;
	compress: boolean;
	normalize: boolean;
	targetLufs: number;
}

export interface ExportOptions {
	path: string;
	format: "mp3" | "m4a" | "wav" | "flac";
	normalize: boolean;
	targetLufs: number;
	stereo: boolean;
	bitrate: number;
	title: string;
}

export const api = {
	appInfo: () => invoke<AppInfo>("app_info"),
	getSettings: () => invoke<Settings>("get_settings"),
	saveSettings: (settings: Settings) => invoke<Settings>("save_settings", { settings }),
	listProjects: () => invoke<ProjectSummary[]>("list_projects"),
	createProject: (name: string) => invoke<ProjectView>("create_project", { name }),
	openProject: (id: string) => invoke<ProjectView>("open_project", { id }),
	closeProject: (id: string) => invoke<void>("close_project", { id }),
	updateProject: (project: Project) => invoke<Timeline>("update_project", { project }),
	deleteProject: (id: string) => invoke<void>("delete_project", { id }),
	projectDir: (id: string) => invoke<string>("project_dir", { id }),
	assetPeaks: (projectId: string, asset: string) => invoke<ArrayBuffer>("asset_peaks", { projectId, asset }),
	importAudio: (request: {
		projectId: string;
		paths: string[];
		kind: TrackKind;
		trackId?: string | null;
		at?: number | null;
		splitChannels?: boolean;
	}) => invoke<string>("import_audio", { request }),
	listInputDevices: () => invoke<InputDevice[]>("list_input_devices"),
	startRecording: (request: {
		projectId: string;
		sources: SourceSpec[];
		at: number;
		playAlong: boolean;
		monitor: boolean;
		promptSource: number;
		includeRetro?: boolean;
	}) => invoke<number>("start_recording", { request }),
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
	triggerSoundboard: (projectId: string, padId: string, elapsed?: number | null) =>
		invoke<number>("trigger_soundboard", { projectId, padId, elapsed: elapsed ?? null }),
	savePosterPng: (path: string, pngBase64: string) => invoke<string>("save_poster_png", { path, pngBase64 }),
	stopRecording: (discard = false) => invoke<ProjectView | null>("stop_recording", { discard }),
	play: (from?: number) => invoke<void>("play", { from: from ?? null }),
	pause: () => invoke<void>("pause_playback"),
	seek: (time: number) => invoke<void>("seek", { time }),
	setPlaybackSpeed: (speed: number) => invoke<number>("set_playback_speed", { speed }),
	playbackStatus: () => invoke<PlaybackStatus>("playback_status"),
	cancelTask: (id: string) => invoke<void>("cancel_task", { id }),
	detectFillers: (projectId: string) => invoke<ProjectView>("detect_fillers", { projectId }),
	transcribe: (projectId: string, trackIds: string[], engine?: string) =>
		invoke<string>("transcribe", { projectId, trackIds, engine: engine ?? null }),
	aiReview: (projectId: string, trackIds: string[]) => invoke<string>("ai_review", { projectId, trackIds }),
	aiShowNotes: (projectId: string, style?: ShowNotesStyle) =>
		invoke<string>("ai_show_notes", { projectId, style: style ?? null }),
	enhanceTrack: (projectId: string, trackId: string, options: EnhanceOptions) =>
		invoke<string>("enhance_track", { projectId, trackId, options }),
	exportAudio: (projectId: string, options: ExportOptions) => invoke<string>("export_audio", { projectId, options }),
	exportTranscript: (projectId: string, path: string, format: "srt" | "vtt" | "txt" | "md" | "chapters") =>
		invoke<string>("export_transcript", { projectId, path, format }),
	listModels: () => invoke<ModelInfo[]>("list_models"),
	rescanModels: () => invoke<ModelInfo[]>("rescan_models"),
	downloadModel: (id: string) => invoke<string>("download_model", { id }),
	testLlm: (settings: Settings["llm"]) => invoke<string>("test_llm", { settings }),
};

export function errorText(error: unknown): string {
	if (typeof error === "string") return error;
	if (error instanceof Error) return error.message;
	return JSON.stringify(error);
}
