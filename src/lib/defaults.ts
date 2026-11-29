/**
 * [INPUT]: 依赖 lib/api 的 api、EnhanceOptions、ProcessingDefaults、Settings（不依赖 tracks.ts，避免循环引用）
 * [OUTPUT]: 导出 DEFAULT_ENHANCE（tracks.ts 转出）、FALLBACK_DEFAULTS、processingDefaults、rememberDefaults、updateDefaults
 * [POS]: 「默认处理」在前端的唯一读取点。Settings 载入或保存时 rememberDefaults 记一份，
 *        新建音轨（blankTrack）、录制台的自动整理开关、剪辑台的快速录音与自动降噪都从这里读，不各自存 localStorage
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { api, type EnhanceOptions, type ProcessingDefaults, type Settings } from "./api";

/** 与后端 EnhanceOptions::default 一致 */
export const DEFAULT_ENHANCE: EnhanceOptions = {
	denoise: true,
	denoiseMode: "isolate",
	strength: 0.75,
	highpass: true,
	deess: false,
	compress: true,
	leveler: true,
	normalize: true,
	targetLufs: -16,
	timbre: "natural",
};

/** 与后端 ProcessingDefaults::default 一致 */
export const FALLBACK_DEFAULTS: ProcessingDefaults = {
	autoTranscribe: true,
	// 默认保留原声，与后端 ProcessingDefaults::default 一致
	autoEnhance: false,
	useEnhanced: false,
	enhance: { ...DEFAULT_ENHANCE },
	duck: true,
	duckDb: -14,
	autoAiReview: false,
};

let current: ProcessingDefaults = FALLBACK_DEFAULTS;

export function processingDefaults(): ProcessingDefaults {
	return current;
}

export function rememberDefaults(settings: Settings | null | undefined) {
	if (settings?.defaults) current = { ...FALLBACK_DEFAULTS, ...settings.defaults };
}

/** 改一项默认处理并落盘（录制台的快捷开关用；设置页走自己的 save） */
export async function updateDefaults(patch: Partial<ProcessingDefaults>): Promise<void> {
	current = { ...current, ...patch };
	const settings = await api.getSettings();
	const saved = await api.saveSettings({ ...settings, defaults: { ...FALLBACK_DEFAULTS, ...settings.defaults, ...patch } });
	rememberDefaults(saved);
}
