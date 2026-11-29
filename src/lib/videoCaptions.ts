/**
 * [INPUT]: 依赖 lib/api 的 Project、Timeline；依赖 lib/timeline 的 isRemoved、mergedWords、sessionToOutput、wordOf
 * [OUTPUT]: 导出 OutputWord、CaptionPage、extractOutputWords、buildCaptionPages 与 findActiveCaption
 * [POS]: 分享视频的逐字字幕纯函数层：把录音时间轴文字精准映射到剪辑后输出视频时间轴，完成中英文混排断句、防孤立行平衡与逐字高亮定位
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { Project, Timeline } from "./api";
import { isRemoved, mergedWords, sessionToOutput, wordOf } from "./timeline";

export interface OutputWord {
	text: string;
	start: number;
	end: number;
	speaker: string;
	speakerIndex: number;
}

export interface CaptionPage {
	start: number;
	end: number;
	speaker: string;
	speakerIndex: number;
	words: OutputWord[];
	lines: OutputWord[][];
}

const HARD_BREAK_PUNCT = /[。！？.!?]$/;
const SOFT_BREAK_PUNCT = /[，、；：,;:]$/;
const SPACE_NEEDED = /^[A-Za-z0-9]/;

export function wordWeight(text: string): number {
	let w = 0;
	for (const ch of text) {
		w += ch.charCodeAt(0) < 128 ? 0.56 : 1;
	}
	return w;
}

export function needsSpaceBefore(prev: OutputWord | undefined, next: OutputWord): boolean {
	if (!prev) return false;
	const a = prev.text.trim();
	const b = next.text.trim();
	if (!a || !b) return false;
	return /[A-Za-z0-9]$/.test(a) && SPACE_NEEDED.test(b);
}

/** 把剪辑后的保留字词映射到成片时间轴，并裁剪到导出区间 [rangeStart, rangeEnd] */
export function extractOutputWords(
	project: Project,
	timeline: Timeline,
	rangeStart = 0,
	rangeEnd = Number.POSITIVE_INFINITY,
): OutputWord[] {
	const words = mergedWords(project);
	const out: OutputWord[] = [];
	for (const mw of words) {
		const raw = wordOf(project, mw);
		if (!raw || raw.deleted) continue;
		const clean = raw.text.trim();
		if (!clean) continue;
		if (isRemoved(timeline, mw.start)) continue;
		const start = sessionToOutput(timeline, mw.start);
		const end = Math.max(start + 0.04, sessionToOutput(timeline, mw.end));
		if (end <= rangeStart || start >= rangeEnd) continue;
		const speaker = project.tracks[mw.track]?.name?.trim() || `说话人 ${mw.track + 1}`;
		out.push({
			text: clean,
			start: Math.max(rangeStart, start),
			end: Math.min(rangeEnd, end),
			speaker,
			speakerIndex: mw.track,
		});
	}
	out.sort((a, b) => a.start - b.start || a.speakerIndex - b.speakerIndex);
	return out;
}

function wrapIntoLines(words: OutputWord[], maxCharsPerLine: number): OutputWord[][] {
	const lines: OutputWord[][] = [];
	let cur: OutputWord[] = [];
	let curWeight = 0;
	for (const word of words) {
		const extraSpace = needsSpaceBefore(cur[cur.length - 1], word) ? 0.35 : 0;
		const w = wordWeight(word.text) + extraSpace;
		const isPunctOnly = /^[，。！？、；：,.!?;:」”]+$/.test(word.text);
		if (cur.length > 0 && curWeight + w > maxCharsPerLine && !isPunctOnly) {
			lines.push(cur);
			cur = [word];
			curWeight = wordWeight(word.text);
		} else {
			cur.push(word);
			curWeight += w;
		}
	}
	if (cur.length > 0) lines.push(cur);

	// 仅两行且尾行过短时，从第一行匀出尾字平衡观感（避开标点孤立）
	if (lines.length === 2) {
		const [first, second] = lines;
		const secondWeight = second.reduce((sum, item) => sum + wordWeight(item.text), 0);
		if (secondWeight < 2.2 && first.length >= 4) {
			const tail = first[first.length - 1];
			if (tail && !SOFT_BREAK_PUNCT.test(tail.text) && !HARD_BREAK_PUNCT.test(tail.text)) {
				first.pop();
				second.unshift(tail);
			}
		}
	}
	return lines;
}

/** 按句读、说话人切换与行宽把字词编排为 1–2 行一页的字幕页 */
export function buildCaptionPages(words: OutputWord[], maxCharsPerLine = 16, maxLines = 2): CaptionPage[] {
	const pages: CaptionPage[] = [];
	let buf: OutputWord[] = [];

	const flush = () => {
		if (buf.length === 0) return;
		const lines = wrapIntoLines(buf, maxCharsPerLine);
		const first = buf[0];
		const last = buf[buf.length - 1];
		pages.push({
			start: first.start,
			end: Math.max(first.start + 0.08, last.end),
			speaker: first.speaker,
			speakerIndex: first.speakerIndex,
			words: buf,
			lines,
		});
		buf = [];
	};

	for (const word of words) {
		const prev = buf[buf.length - 1];
		if (prev) {
			const gap = word.start - prev.end;
			const speakerChanged = word.speakerIndex !== prev.speakerIndex;
			const bufWeight = buf.reduce((sum, item) => sum + wordWeight(item.text), 0);
			const endOfSentence = HARD_BREAK_PUNCT.test(prev.text) && bufWeight >= Math.max(7, maxCharsPerLine * 0.55);
			const endOfClauseLong = SOFT_BREAK_PUNCT.test(prev.text) && bufWeight >= maxCharsPerLine * 1.15;
			if (speakerChanged || (gap > 0.72 && bufWeight >= 4) || endOfSentence || endOfClauseLong) {
				flush();
			} else {
				const candidate = [...buf, word];
				if (wrapIntoLines(candidate, maxCharsPerLine).length > maxLines) {
					flush();
				}
			}
		}
		buf.push(word);
	}
	flush();
	return pages;
}

/** 根据当前视频绝对时间定位所在字幕页与逐字高亮索引 */
export function findActiveCaption(pages: CaptionPage[], timeSec: number): { page: CaptionPage; activeWordIndex: number } | null {
	if (pages.length === 0) return null;
	let lo = 0;
	let hi = pages.length - 1;
	let hit: CaptionPage | null = null;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		const page = pages[mid];
		if (timeSec >= page.start - 0.04 && timeSec <= page.end + 0.28) {
			hit = page;
			// 若与下一页轻微重叠，优先取最晚开始的一页
			lo = mid + 1;
		} else if (timeSec < page.start) {
			hi = mid - 1;
		} else {
			lo = mid + 1;
		}
	}
	if (!hit) return null;
	let activeWordIndex = 0;
	for (let i = 0; i < hit.words.length; i++) {
		if (hit.words[i].start <= timeSec + 0.03) activeWordIndex = i;
		else break;
	}
	return { page: hit, activeWordIndex };
}
