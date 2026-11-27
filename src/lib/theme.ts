/**
 * [INPUT]: 依赖 lib/stores 的 Store / useStore；依赖 @tauri-apps/api/window 同步原生标题栏明暗
 * [OUTPUT]: 导出 Appearance / ThemeMode / Accent / Theme 类型，ACCENTS 色板，initTheme、setAppearance、toggleTheme、useAppearance、useTheme 与 cssVar
 * [POS]: 全局外观状态的唯一来源。模式（浅色/深色/跟随系统）与强调色互相独立；DOM 上 data-theme 永远是解析后的明暗，data-accent 是强调色
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Store, useStore } from "./stores";

/* ============================== 类型与色板 ============================== */

export type ThemeMode = "light" | "dark" | "system";
export type Theme = "light" | "dark";
export type Accent = "ink" | "indigo" | "jade" | "violet";

export interface Appearance {
	mode: ThemeMode;
	accent: Accent;
}

/**
 * 色板顺序即设置页展示顺序；swatch 仅用于色块预览，真实取值在 tokens.css。
 * 朱红只属于「正在录」，琥珀只属于建议与警告，两者都不进色板（DESIGN.md §8）
 */
export const ACCENTS: Array<{ id: Accent; name: string; swatch: string }> = [
	{ id: "ink", name: "墨色", swatch: "#1b1a18" },
	{ id: "indigo", name: "黛蓝", swatch: "#3b5bdb" },
	{ id: "jade", name: "松石", swatch: "#0e8c78" },
	{ id: "violet", name: "紫藤", swatch: "#7a4bd0" },
];

const DEFAULT: Appearance = { mode: "light", accent: "ink" };
const KEY = "studio.appearance";
const LEGACY_KEY = "studio.theme";

/* ============================== 持久化 ============================== */

function load(): Appearance {
	try {
		const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Appearance> | null;
		if (saved) {
			return {
				mode: saved.mode === "dark" || saved.mode === "system" ? saved.mode : "light",
				accent: ACCENTS.some((item) => item.id === saved.accent) ? (saved.accent as Accent) : DEFAULT.accent,
			};
		}
		// 旧版只存明暗字符串：沿用用户的显式选择
		const legacy = localStorage.getItem(LEGACY_KEY);
		if (legacy === "dark" || legacy === "light") return { ...DEFAULT, mode: legacy };
	} catch {
		// 存储不可用时使用默认外观
	}
	return DEFAULT;
}

function persist(appearance: Appearance) {
	try {
		localStorage.setItem(KEY, JSON.stringify(appearance));
	} catch {
		// 存储不可用时只在本次会话生效
	}
}

/* ============================== 解析与应用 ============================== */

const systemDark = typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)") : null;

function resolve(mode: ThemeMode): Theme {
	if (mode === "system") return systemDark?.matches ? "dark" : "light";
	return mode;
}

export const appearanceStore = new Store<Appearance>(load());
const themeStore = new Store<Theme>(resolve(appearanceStore.get().mode));

function apply(appearance: Appearance) {
	const theme = resolve(appearance.mode);
	const root = document.documentElement;
	root.dataset.theme = theme;
	root.dataset.accent = appearance.accent;
	themeStore.set(theme);
	// 原生标题栏与红绿灯跟随外观；跟随系统时交还给 macOS
	void getCurrentWindow()
		.setTheme(appearance.mode === "system" ? null : theme)
		.catch(() => undefined);
}

export function initTheme() {
	apply(appearanceStore.get());
	systemDark?.addEventListener("change", () => {
		if (appearanceStore.get().mode === "system") apply(appearanceStore.get());
	});
}

export function setAppearance(patch: Partial<Appearance>) {
	const next = { ...appearanceStore.get(), ...patch };
	appearanceStore.set(next);
	persist(next);
	apply(next);
}

/** 顶栏快捷切换：在当前解析结果的反面落成显式模式 */
export function toggleTheme() {
	setAppearance({ mode: themeStore.get() === "dark" ? "light" : "dark" });
}

export function useAppearance(): Appearance {
	return useStore(appearanceStore);
}

/** 当前解析后的明暗，供图标切换与 Canvas 重绘订阅 */
export function useTheme(): Theme {
	return useStore(themeStore);
}

/** Canvas 无法使用 CSS 变量，绘制前用它读取令牌值；传入元素时按它所在的局部主题取值 */
export function cssVar(name: string, element: Element = document.documentElement): string {
	return getComputedStyle(element).getPropertyValue(name).trim();
}
