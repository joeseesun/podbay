/**
 * [INPUT]: 依赖 lib/api 的 Project、Span 类型；依赖 lib/timeline 的 setWordsDeleted、takeShift；依赖 lib/retakes 的识别与剪切
 * [OUTPUT]: 导出 SuggestionKind、Suggestion、SUGGESTION_KINDS，以及 buildQueue、acceptSuggestion、rejectSuggestion、acceptKind 纯函数
 * [POS]: 审阅队列的数据层（DESIGN.md §4.3）。把口水词标注与口误重录统一成按时间排序的「待审建议」；
 *        接受 = 剪掉，拒绝 = 去掉标注（或删掉重录标记），两者都改 Project，因此天然进入撤销历史。ReviewPanel 只负责呈现与键盘
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { Project, Span } from "./api";
import { applyRetakeCut, detectRetakes, type RetakeCandidate } from "./retakes";
import { setWordsDeleted, takeShift } from "./timeline";

export type SuggestionKind = "hesitation" | "repetition" | "falseStart" | "discourse" | "ai" | "retake";

/** 展示顺序即分类行顺序；auto 表示「一键接受全部」默认包含 */
export const SUGGESTION_KINDS: Array<{ id: SuggestionKind; label: string; hint: string }> = [
	{ id: "hesitation", label: "语气词", hint: "呃、嗯、额、啊" },
	{ id: "repetition", label: "重复", hint: "我我、整个整个" },
	{ id: "falseStart", label: "说一半重说", hint: "放弃的半句" },
	{ id: "retake", label: "口误重录", hint: "录音时按 R 标记前的一遍" },
	{ id: "ai", label: "AI 标记", hint: "AI 精修判断可剪" },
	{ id: "discourse", label: "口头禅", hint: "然后、就是、那个" },
];

export interface Suggestion {
	id: string;
	kind: SuggestionKind;
	/** 会话时间轴上的待剪区间 */
	span: Span;
	/** 前文、待剪、后文 */
	context: [string, string, string];
	/** 被这条建议覆盖的字词 [录音序号, 字序号] */
	keys: Array<[number, number]>;
	retake?: RetakeCandidate;
}

const CONTEXT = 8;

/** 只列出未处理的建议：标注了口水词且未删除的字，以及尚未剪掉的口误重录 */
export function buildQueue(project: Project): Suggestion[] {
	const out: Suggestion[] = [];
	project.takes.forEach((take, takeIndex) => {
		const shift = takeShift(project, take.id);
		if (shift === null) return;
		const words = take.words;
		let index = 0;
		while (index < words.length) {
			const kind = words[index].filler;
			if (!kind || words[index].deleted) {
				index++;
				continue;
			}
			const start = index;
			while (index < words.length && words[index].filler === kind && !words[index].deleted && index - start < 6) index++;
			const visible = (from: number, to: number) =>
				words
					.slice(Math.max(0, from), Math.max(0, to))
					.filter((word) => !word.deleted)
					.map((word) => word.text)
					.join("");
			out.push({
				id: `${take.id}:${start}`,
				kind: (SUGGESTION_KINDS.some((item) => item.id === kind) ? kind : "hesitation") as SuggestionKind,
				span: { start: shift + words[start].start, end: shift + words[index - 1].end },
				context: [visible(start - CONTEXT, start), visible(start, index), visible(index, index + CONTEXT)],
				keys: Array.from({ length: index - start }, (_, offset) => [takeIndex, start + offset] as [number, number]),
			});
		}
	});
	for (const retake of detectRetakes(project)) {
		if (retake.alreadyCut) continue;
		out.push({
			id: `retake:${retake.marker.id}`,
			kind: "retake",
			span: retake.span,
			context: ["", retake.snippet, ""],
			keys: retake.wordKeys,
			retake,
		});
	}
	return out.sort((a, b) => a.span.start - b.span.start);
}

export function acceptSuggestion(project: Project, suggestion: Suggestion): Project {
	if (suggestion.retake) return applyRetakeCut(project, suggestion.retake, true);
	return setWordsDeleted(project, suggestion.keys, true);
}

/** 拒绝即「这里不该剪」：去掉字词上的标注；重录建议则删掉触发它的标记 */
export function rejectSuggestion(project: Project, suggestion: Suggestion): Project {
	if (suggestion.retake) {
		const id = suggestion.retake.marker.id;
		return { ...project, markers: (project.markers ?? []).filter((marker) => marker.id !== id) };
	}
	const byTake = new Map<number, Set<number>>();
	for (const [take, index] of suggestion.keys) {
		if (!byTake.has(take)) byTake.set(take, new Set());
		byTake.get(take)?.add(index);
	}
	return {
		...project,
		takes: project.takes.map((take, takeIndex) => {
			const hit = byTake.get(takeIndex);
			if (!hit) return take;
			return { ...take, words: take.words.map((word, index) => (hit.has(index) ? { ...word, filler: null } : word)) };
		}),
	};
}

export function acceptKind(project: Project, queue: Suggestion[], kind: SuggestionKind): Project {
	return queue.filter((item) => item.kind === kind).reduce((next, item) => acceptSuggestion(next, item), project);
}
