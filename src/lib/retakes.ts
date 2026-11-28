/**
 * [INPUT]: 依赖 lib/api（Marker, Project, Span）与 lib/timeline（cutRanges, mergedWords, restoreRange, setWordsDeleted）；字身份为 [录音序号, 字序号]
 * [OUTPUT]: 导出 RetakeCandidate 类型、detectRetakes 识别算法及单条/批量清理纯函数
 * [POS]: 剪辑台「精简」面板的口误重录自动识别核心，通过前缀复述匹配或句末停顿界定重录前一遍区间（跳过口头指令已删词）
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { Marker, Project, Span } from "./api";
import { cutRanges, mergedWords, restoreRange, setWordsDeleted } from "./timeline";

export interface RetakeCandidate {
	marker: Marker;
	span: Span;
	wordKeys: Array<[number, number]>;
	snippet: string;
	matchedByPrefix: boolean;
	alreadyCut: boolean;
}

const RETAKE_LABEL = /重录|口误|retake/i;
const SENTENCE_END = /[。！？.!?]$/;

function normalizeToken(text: string): string {
	return text.replace(/[\s，。！？、,.!?;:：；“”"'（）()]/g, "").toLowerCase();
}

export function isRetakeMarker(marker: Marker): boolean {
	return marker.kind === "todo" || RETAKE_LABEL.test(marker.label);
}

/**
 * Finds the flubbed stretch immediately preceding each retake marker.
 * Uses prefix matching against the clean retake after the marker when
 * available, falling back to sentence punctuation or silence boundaries.
 */
export function detectRetakes(project: Project): RetakeCandidate[] {
	const retakeMarkers = (project.markers ?? [])
		.filter(isRetakeMarker)
		.sort((a, b) => a.time - b.time);
	if (retakeMarkers.length === 0) return [];

	const merged = mergedWords(project);
	const out: RetakeCandidate[] = [];

	for (const marker of retakeMarkers) {
		const mTime = marker.time;
		if (merged.length === 0) {
			const start = Math.max(0, mTime - 4.5);
			const end = Math.max(start + 0.2, mTime);
			const alreadyCut = project.manualCuts.some((c) => c.start <= start + 0.1 && c.end >= end - 0.1);
			out.push({
				marker,
				span: { start, end },
				wordKeys: [],
				snippet: "（未转写：默认选区为标记前 4.5 秒）",
				matchedByPrefix: false,
				alreadyCut,
			});
			continue;
		}

		// Last word ending at or just around marker.time (skip spoken-command words already deleted at marker)
		let beforeEnd = -1;
		for (let i = 0; i < merged.length; i++) {
			if (merged[i].start > mTime + 0.15) break;
			const w = project.takes[merged[i].take].words[merged[i].index];
			if (w.deleted && merged[i].start >= mTime - 0.05) continue;
			beforeEnd = i;
		}
		if (beforeEnd < 0) continue;

		// Build normalized string of the clean retake immediately after the marker
		const afterStart = beforeEnd + 1;
		let afterNorm = "";
		for (let i = afterStart; i < Math.min(merged.length, afterStart + 14); i++) {
			const w = project.takes[merged[i].take].words[merged[i].index];
			if (w.deleted) continue;
			afterNorm += normalizeToken(w.text);
			if (afterNorm.length >= 6) break;
		}

		// Search window: up to 22 seconds before marker.time
		let windowStart = beforeEnd;
		while (windowStart > 0 && mTime - merged[windowStart - 1].start <= 22.0) {
			windowStart--;
		}

		let startIdx = -1;
		let matchedByPrefix = false;

		// Strategy 1: match clean retake's 2–4 char prefix inside the preceding window (nearest to marker wins)
		const prefixLen = afterNorm.length >= 3 ? 3 : afterNorm.length >= 2 ? 2 : 0;
		if (prefixLen >= 2) {
			const prefix = afterNorm.slice(0, prefixLen);
			for (let i = beforeEnd; i >= windowStart; i--) {
				let chunk = "";
				for (let j = i; j <= beforeEnd && chunk.length < prefixLen + 2; j++) {
					chunk += normalizeToken(project.takes[merged[j].take].words[merged[j].index].text);
					if (chunk.startsWith(prefix)) {
						startIdx = i;
						matchedByPrefix = true;
						break;
					}
				}
				if (matchedByPrefix) break;
			}
		}

		// Strategy 2: walk back to nearest sentence boundary or pause >= 0.7s (max 15s)
		if (startIdx < 0) {
			startIdx = beforeEnd;
			for (let i = beforeEnd; i > windowStart; i--) {
				const prev = merged[i - 1];
				const curr = merged[i];
				if (mTime - prev.start > 15.0) break;
				const prevText = project.takes[prev.take].words[prev.index].text;
				const gap = curr.start - prev.end;
				if (SENTENCE_END.test(prevText) || gap >= 0.7) {
					startIdx = i;
					break;
				}
				startIdx = i - 1;
			}
		}

		const slice = merged.slice(startIdx, beforeEnd + 1);
		if (slice.length === 0) continue;
		const wordKeys: Array<[number, number]> = slice.map((w) => [w.take, w.index]);
		const snippet = slice
			.map((w) => project.takes[w.take].words[w.index].text)
			.join("")
			.trim();
		const alreadyCut = slice.every((w) => project.takes[w.take].words[w.index].deleted);
		out.push({
			marker,
			span: { start: slice[0].start, end: Math.max(slice[slice.length - 1].end, mTime) },
			wordKeys,
			snippet: snippet || "（静音/语气片段）",
			matchedByPrefix,
			alreadyCut,
		});
	}

	return out;
}

export function applyRetakeCut(project: Project, candidate: RetakeCandidate, cut: boolean): Project {
	if (candidate.wordKeys.length > 0) {
		return setWordsDeleted(project, candidate.wordKeys, cut);
	}
	return cut ? cutRanges(project, [candidate.span]) : restoreRange(project, candidate.span);
}

export function applyAllRetakeCuts(project: Project, candidates: RetakeCandidate[]): Project {
	let next = project;
	for (const candidate of candidates) {
		if (!candidate.alreadyCut) {
			next = applyRetakeCut(next, candidate, true);
		}
	}
	return next;
}
