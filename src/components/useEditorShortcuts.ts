/**
 * [INPUT]: 依赖 react 的 useEffect、useRef；依赖 lib/stores 的 playback
 * [OUTPUT]: 导出 useEditorShortcuts 钩子与 EditorShortcuts 上下文类型
 * [POS]: 工作台的全局键盘快捷键（播放、剪切、标记、倍速、面板开合、切台、按住 A 临时听原声、S 拆分选中的音乐或人声片段、Q / W 把选中片段裁到播放头（去掉前面 / 后面）、⌫ 删除选中的人声片段）。从 Editor 抽出；
 *        监听只绑定一次，通过 ref 读取最新上下文。审阅面板在捕获阶段先接管 J/K/Enter/X/Space/O
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { type Dispatch, type SetStateAction, useEffect, useRef } from "react";
import type { MarkerKind, Span } from "../lib/api";
import type { ClipRef, TrimSide } from "../lib/voiceClips";
import { playback } from "../lib/stores";
import type { TranscriptSearch } from "./TranscriptSearch";
import type { WordSelection } from "./TranscriptView";
import type { Stage } from "./WorkbenchBar";

type Toggle = Dispatch<SetStateAction<boolean>>;
type Counter = Dispatch<SetStateAction<number>>;

export interface EditorShortcuts {
	recLocked: boolean;
	recording: boolean;
	setStage: (stage: Stage) => void;
	search: TranscriptSearch;
	setSideOpen: Toggle;
	setOutlineOpen: Toggle;
	setTimelineOpen: Toggle;
	setShortcutsOpen: Toggle;
	setFitSignal: Counter;
	setEditTrigger: Counter;
	setPps: Counter;
	handle: { undo: () => void; redo: () => void };
	togglePlay: () => void;
	seek: (output: number) => void;
	setSpeed: (speed: number) => void;
	wordSel: WordSelection | null;
	setWordSel: (selection: WordSelection | null) => void;
	toggleWords: () => void;
	selection: Span | null;
	setSelection: (span: Span | null) => void;
	cutSelection: () => void;
	selectedClip: string | null;
	setSelectedClip: (id: string | null) => void;
	deleteClip: () => void;
	splitSelectedClip: () => void;
	trimSelectedClip: (side: TrimSide) => void;
	selectedVoiceClip: ClipRef | null;
	setSelectedVoiceClip: (clip: ClipRef | null) => void;
	splitSelectedVoiceClip: () => void;
	trimSelectedVoiceClip: (side: TrimSide) => void;
	deleteSelectedVoiceClip: () => void;
	addMarker: (kind?: MarkerKind) => void;
	/** Esc：检查器退一层（审阅 → 片段 → 行） */
	back: () => void;
	/** 按住 A 临时听原声，松开回到原来的试听模式 */
	holdOriginal: (held: boolean) => void;
}

function isTyping(target: EventTarget | null): boolean {
	const element = target as HTMLElement | null;
	if (!element) return false;
	return element.tagName === "INPUT" || element.tagName === "TEXTAREA" || element.tagName === "SELECT" || element.isContentEditable;
}

export function useEditorShortcuts(context: EditorShortcuts) {
	const latest = useRef(context);
	latest.current = context;
	useEffect(() => {
		const keydown = (event: KeyboardEvent) => {
			const k = latest.current;
			const meta = event.metaKey || event.ctrlKey;
			const key = event.key.toLowerCase();
			// ⌘1/2/3 切台；Tauri 里原生菜单先接住，这里只服务浏览器开发环境
			if (meta && ["1", "2", "3"].includes(key)) {
				event.preventDefault();
				if (!k.recLocked) k.setStage(key === "1" ? "record" : key === "2" ? "edit" : "publish");
				return;
			}
			if (k.recording) return;
			if (meta && key === "f") {
				event.preventDefault();
				k.search.show();
				return;
			}
			if (meta && event.shiftKey && event.code === "Backslash") {
				event.preventDefault();
				k.setOutlineOpen((v) => !v);
				return;
			}
			if (meta && key === "\\") {
				event.preventDefault();
				k.setSideOpen((v) => !v);
				return;
			}
			if (meta && key === "j") {
				event.preventDefault();
				k.setTimelineOpen((v) => !v);
				return;
			}
			if (meta && key === "0") {
				event.preventDefault();
				k.setFitSignal((n) => n + 1);
				return;
			}
			if (isTyping(event.target)) {
				if (event.key === "Escape" && k.search.open) k.search.hide();
				return;
			}
			if (meta && key === "z") {
				event.preventDefault();
				if (event.shiftKey) k.handle.redo();
				else k.handle.undo();
			} else if (meta && key === "y") {
				event.preventDefault();
				k.handle.redo();
			} else if (event.key === " ") {
				event.preventDefault();
				k.togglePlay();
			} else if (event.key === "Backspace" || event.key === "Delete") {
				event.preventDefault();
				if (k.wordSel) k.toggleWords();
				else if (k.selection) k.cutSelection();
				else if (k.selectedClip) k.deleteClip();
				else if (k.selectedVoiceClip) k.deleteSelectedVoiceClip();
			} else if (key === "c" && k.wordSel) {
				event.preventDefault();
				k.setEditTrigger((n) => n + 1);
			} else if (key === "m") {
				event.preventDefault();
				k.addMarker("chapter");
			} else if (key === "s" && !meta && k.selectedClip) {
				event.preventDefault();
				k.splitSelectedClip();
			} else if (key === "s" && !meta && k.selectedVoiceClip) {
				event.preventDefault();
				k.splitSelectedVoiceClip();
			} else if ((key === "q" || key === "w") && !meta && !event.shiftKey && (k.selectedClip || k.selectedVoiceClip)) {
				// 剪映、Premiere 的习惯：Q 去掉播放头之前，W 去掉之后
				event.preventDefault();
				const side: TrimSide = key === "q" ? "left" : "right";
				if (k.selectedClip) k.trimSelectedClip(side);
				else k.trimSelectedVoiceClip(side);
			} else if (event.shiftKey && key === "j") {
				event.preventDefault();
				k.setSpeed(Math.max(0.75, (playback.get().speed || 1) - 0.25));
			} else if (event.shiftKey && key === "k") {
				event.preventDefault();
				k.setSpeed(1);
			} else if (event.shiftKey && key === "l") {
				event.preventDefault();
				k.setSpeed(Math.min(2, (playback.get().speed || 1) + 0.25));
			} else if (key === "a" && !meta && !event.shiftKey && !event.altKey) {
				event.preventDefault();
				if (!event.repeat) k.holdOriginal(true);
			} else if (event.key === "?") {
				event.preventDefault();
				k.setShortcutsOpen((v) => !v);
			} else if (event.key === "Escape") {
				// 先收起临时的东西（选字、选区、搜索），都没有时检查器退一层
				if (k.wordSel || k.selection || k.search.open) {
					k.setWordSel(null);
					k.setSelection(null);
					k.search.hide();
				} else {
					k.back();
				}
				k.setShortcutsOpen(false);
			} else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
				event.preventDefault();
				const step = event.shiftKey ? 1 : 5;
				k.seek(playback.get().time + (event.key === "ArrowLeft" ? -step : step));
			} else if (event.key === "=" || event.key === "+") {
				k.setPps((value) => Math.min(400, value * 1.5));
			} else if (event.key === "-") {
				k.setPps((value) => Math.max(2, value / 1.5));
			}
		};
		const keyup = (event: KeyboardEvent) => {
			if (event.key.toLowerCase() === "a") latest.current.holdOriginal(false);
		};
		// 窗口失焦时 keyup 收不到，按住状态一并释放
		const blur = () => latest.current.holdOriginal(false);
		window.addEventListener("keydown", keydown);
		window.addEventListener("keyup", keyup);
		window.addEventListener("blur", blur);
		return () => {
			window.removeEventListener("keydown", keydown);
			window.removeEventListener("keyup", keyup);
			window.removeEventListener("blur", blur);
		};
	}, []);
}
