/**
 * [INPUT]: 无外部依赖，纯格式化、时段问候与音轨声学配色常量
 * [OUTPUT]: 导出 clock、formatEditableClock、parseEditableClock、duration、date、friendlyDate、isLateNight、studioGreeting、isCjk、db 及 VOICE_COLORS/MUSIC_COLOR
 * [POS]: 前端通用时间码、录制台深夜问候、声压分贝与克制型工作室音轨配色原语
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
export function clock(seconds: number, fraction = false): string {
	const value = Math.max(0, seconds);
	const hours = Math.floor(value / 3600);
	const minutes = Math.floor(value / 60) % 60;
	const secs = Math.floor(value) % 60;
	const pad = (n: number) => String(n).padStart(2, "0");
	const base = hours > 0 ? `${hours}:${pad(minutes)}:${pad(secs)}` : `${pad(minutes)}:${pad(secs)}`;
	if (!fraction) return base;
	return `${base}.${String(Math.floor((value % 1) * 10))}`;
}

export function formatEditableClock(sec: number): string {
	const safe = Math.max(0, Math.round(sec));
	return `${String(Math.floor(safe / 60)).padStart(2, "0")}:${String(safe % 60).padStart(2, "0")}`;
}

export function parseEditableClock(raw: string): number | null {
	const clean = raw.trim();
	if (!clean) return null;
	if (/^\d+(\.\d+)?$/.test(clean)) return Number(clean);
	const parts = clean.split(":").map((part) => Number(part.trim()));
	if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
	if (parts.length === 2) return parts[0] * 60 + parts[1];
	if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
	return null;
}

export function duration(seconds: number): string {
	if (seconds < 60) return `${seconds.toFixed(1)} 秒`;
	const minutes = Math.floor(seconds / 60);
	const secs = Math.round(seconds % 60);
	if (minutes < 60) return `${minutes} 分 ${secs} 秒`;
	return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

export function date(value: string): string {
	const parsed = new Date(value);
	if (Number.isNaN(parsed.getTime())) return value;
	return parsed.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

/** 节目库用的口语化时间：今天 14:02、昨天 23:52、11 月 20 日、2025 年 3 月 2 日 */
export function friendlyDate(value: string, now = new Date()): string {
	const parsed = new Date(value);
	if (Number.isNaN(parsed.getTime())) return value;
	const time = parsed.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
	const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
	const day = 86_400_000;
	if (parsed.getTime() >= startOfToday) return `今天 ${time}`;
	if (parsed.getTime() >= startOfToday - day) return `昨天 ${time}`;
	const md = `${parsed.getMonth() + 1} 月 ${parsed.getDate()} 日`;
	return parsed.getFullYear() === now.getFullYear() ? md : `${parsed.getFullYear()} 年 ${md}`;
}

/** 23 点至凌晨 5 点前为深夜录音时段 */
export function isLateNight(now = new Date()): boolean {
	const hour = now.getHours();
	return hour >= 23 || hour < 5;
}

/** 录制台问候语：23 点后切换为「夜深了，慢慢说」 */
export function studioGreeting(now = new Date()): string {
	return isLateNight(now) ? "夜深了，慢慢说" : "准备就绪，随时开讲";
}

export function isCjk(text: string): boolean {
	return /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/.test(text);
}

export function db(level: number): number {
	return level <= 1e-6 ? -120 : 20 * Math.log10(level);
}

/* Curated studio acoustic track palette — restrained, legible on both Carbon Dark and Warm Alabaster */
/** 人声轨配色。朱红只代表「正在录」，所以首轨从蓝色开始，偏红的色放到最后 */
export const VOICE_COLORS = ["#5b8fd9", "#3fa577", "#a77bd6", "#45a7b2", "#c9913a", "#d0705a"];
export const MUSIC_COLOR = "#c9953c";
