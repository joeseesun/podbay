/**
 * [INPUT]: 依赖 @tauri-apps/api/event 的 listen；依赖 react；依赖 lib/api 的 DialogEvent 类型
 * [OUTPUT]: 导出 DIALOG_VOICES（精选音色）、voiceName、DialogLine、DialogFeed、useDialogFeed 与纯函数 applyDialogEvent
 * [POS]: 「和 AI 对谈」的前端读模型。音色表是豆包全双工可用音色里挑的 12 个（2026-11 用真 Key 逐个试通）；
 *        对谈动态由后端 dialog-event 推来，applyDialogEvent 把它折成「一行一句」的对话记录：
 *        同一人还没说完的那行就地更新，说完了再开新行。DialogStage 与录制台共用
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useState } from "react";
import type { DialogEvent } from "./api";

export const DIALOG_VOICES: Array<{ id: string; name: string; note: string }> = [
	{ id: "zh_female_vv_uranus_bigtts", name: "Vivi", note: "女声 · 自然亲切" },
	{ id: "zh_female_xiaohe_uranus_bigtts", name: "小何", note: "女声 · 温柔" },
	{ id: "zh_male_m191_uranus_bigtts", name: "云舟", note: "男声 · 沉稳" },
	{ id: "zh_male_taocheng_uranus_bigtts", name: "小天", note: "男声 · 年轻" },
	{ id: "zh_male_shenyeboke_uranus_bigtts", name: "深夜播客", note: "男声 · 低沉" },
	{ id: "zh_female_zhixingnv_uranus_bigtts", name: "知性女声", note: "女声 · 知性" },
	{ id: "zh_male_yuanboxiaoshu_uranus_bigtts", name: "渊博小叔", note: "男声 · 博学" },
	{ id: "zh_male_cixingjieshuonan_uranus_bigtts", name: "磁性解说", note: "男声 · 磁性" },
	{ id: "zh_female_kailangjiejie_uranus_bigtts", name: "开朗姐姐", note: "女声 · 爽朗" },
	{ id: "zh_male_youyoujunzi_uranus_bigtts", name: "悠悠君子", note: "男声 · 温润" },
	{ id: "zh_female_qinqienv_uranus_bigtts", name: "亲切女声", note: "女声 · 亲切" },
	{ id: "zh_male_ruyaqingnian_uranus_bigtts", name: "儒雅青年", note: "男声 · 儒雅" },
];

export function voiceName(id: string): string {
	return DIALOG_VOICES.find((voice) => voice.id === id)?.name ?? id;
}

export interface DialogLine {
	who: "ai" | "user";
	text: string;
	done: boolean;
}

export interface DialogFeed {
	state: "idle" | "preparing" | "listening" | "user" | "ai" | "reconnecting" | "ended";
	/** 最近一条提示（备课中、重连、出错） */
	message: string | null;
	lines: DialogLine[];
	outline: string | null;
	cue: string | null;
	tokens: number;
}

export const EMPTY_FEED: DialogFeed = { state: "idle", message: null, lines: [], outline: null, cue: null, tokens: 0 };

/** 一条动态折进对话记录。纯函数，便于单测 */
export function applyDialogEvent(feed: DialogFeed, event: DialogEvent): DialogFeed {
	switch (event.kind) {
		case "state":
			return { ...feed, state: event.state, message: event.message ?? (event.state === "listening" ? null : feed.message) };
		case "outline":
			return { ...feed, outline: event.text };
		case "cue":
			return { ...feed, cue: event.text };
		case "tokens":
			return { ...feed, tokens: event.total };
		case "user":
		case "ai": {
			const who = event.kind;
			const lines = [...feed.lines];
			let open = lines.length - 1;
			while (open >= 0 && !(lines[open].who === who && !lines[open].done)) open--;
			if (open >= 0) lines[open] = { who, text: event.text, done: event.done };
			else if (event.text.trim()) lines.push({ who, text: event.text, done: event.done });
			return { ...feed, lines };
		}
	}
}

/** 订阅 dialog-event（active 时）；reset 在开始新一场前清空记录。要在开录前就订阅，开场白的事件来得很快 */
export function useDialogFeed(active: boolean): [DialogFeed, () => void] {
	const [feed, setFeed] = useState<DialogFeed>(EMPTY_FEED);
	useEffect(() => {
		if (!active) return;
		const off = listen<DialogEvent>("dialog-event", (event) => setFeed((current) => applyDialogEvent(current, event.payload)));
		return () => {
			void off.then((unlisten) => unlisten());
		};
	}, [active]);
	return [feed, useCallback(() => setFeed(EMPTY_FEED), [])];
}
