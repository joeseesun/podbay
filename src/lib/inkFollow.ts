/**
 * [INPUT]: 无运行时依赖；只消费调用方给出的逐字时间、删除标记与段落区间
 * [OUTPUT]: 导出 InkWord、InkIndex、InkMode、InkState、InkSurface、buildInkIndex、locateWord、inkState、crossedCut、extrapolate、InkFollower
 * [POS]: 墨迹跟随高亮（PRODUCT.md §8.1）的状态机。剪辑台 TranscriptView 用它驱动 DOM；与 DOM 解耦，可在 Node 里压测
 *        性能契约：每帧二分查找 O(log n)；只在「当前字」「当前段」「进度百分比」「呼吸态」变化时调用表面，平时一帧至多一次写入
 *        已读/未读按区间表达：段落级前沿 + 当前段内的当前字，从不逐字刷新；已剪字由 prevLive 跳过并在越过时触发跃迁
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */

/* ============================== 数据 ============================== */

export interface InkWord {
	start: number;
	end: number;
	deleted: boolean;
}

/** 预先打平成定型数组的检索表。文稿变化时重建一次，播放时只读 */
export interface InkIndex {
	count: number;
	starts: Float64Array;
	ends: Float64Array;
	/** cutsBefore[i]：下标 i 之前被剪掉的字数，O(1) 判断两字之间有没有剪口 */
	cutsBefore: Int32Array;
	/** prevLive[i]：不晚于 i 的最后一个未剪字下标；全删时为 -1 */
	prevLive: Int32Array;
	/** paragraphOf[i]：第 i 个字所在段落序号 */
	paragraphOf: Int32Array;
}

/** play 渐进填充；breathe 字间停顿，底色块轻呼吸；still 暂停，一切静止 */
export type InkMode = "play" | "breathe" | "still";

export interface InkState {
	word: number;
	paragraph: number;
	/** 当前字的染色进度 0..100（整数，避免无意义的样式写入） */
	progress: number;
	mode: InkMode;
}

/** 超过字尾这么久仍无下一个字，算停顿 */
const BREATH_GAP = 0.15;
/** 两次后端播放事件之间，最多向前外推这么久，防止卡顿时跑过头 */
const MAX_EXTRAPOLATE = 0.25;

/* ============================== 检索 ============================== */

export function buildInkIndex(words: InkWord[], paragraphs: Array<{ from: number; to: number }>): InkIndex {
	const count = words.length;
	const starts = new Float64Array(count);
	const ends = new Float64Array(count);
	const cutsBefore = new Int32Array(count + 1);
	const prevLive = new Int32Array(count);
	const paragraphOf = new Int32Array(count).fill(-1);
	let live = -1;
	for (let i = 0; i < count; i++) {
		starts[i] = words[i].start;
		ends[i] = Math.max(words[i].start, words[i].end);
		cutsBefore[i + 1] = cutsBefore[i] + (words[i].deleted ? 1 : 0);
		if (!words[i].deleted) live = i;
		prevLive[i] = live;
	}
	paragraphs.forEach((paragraph, p) => {
		for (let i = paragraph.from; i < paragraph.to && i < count; i++) paragraphOf[i] = p;
	});
	return { count, starts, ends, cutsBefore, prevLive, paragraphOf };
}

/** 最后一个开始时间不晚于 session 的字；在第一个字之前返回 -1 */
export function locateWord(index: InkIndex, session: number): number {
	let lo = 0;
	let hi = index.count;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (index.starts[mid] <= session) lo = mid + 1;
		else hi = mid;
	}
	return lo - 1;
}

export function inkState(index: InkIndex, session: number, playing: boolean): InkState {
	const raw = locateWord(index, session);
	const word = raw >= 0 ? index.prevLive[raw] : -1;
	if (word < 0) return { word: -1, paragraph: -1, progress: 0, mode: "still" };
	const start = index.starts[word];
	const end = index.ends[word];
	const gap = session > end + BREATH_GAP;
	const ratio = end > start ? (session - start) / (end - start) : 1;
	return {
		word,
		paragraph: index.paragraphOf[word],
		progress: Math.round(Math.min(1, Math.max(0, ratio)) * 100),
		mode: !playing ? "still" : gap ? "breathe" : "play",
	};
}

/** 从 from 跳到 to 时是否越过了被剪掉的字（底色块要做一次小跃迁） */
export function crossedCut(index: InkIndex, from: number, to: number): boolean {
	if (from < 0 || to <= from + 1) return false;
	return index.cutsBefore[to] - index.cutsBefore[from + 1] > 0;
}

/** 后端约 30 次/秒推送播放位置；两次推送之间按倍速外推，让染色在 60/120 Hz 下连续 */
export function extrapolate(time: number, speed: number, playing: boolean, receivedAt: number, now: number): number {
	if (!playing) return time;
	return time + Math.min(MAX_EXTRAPOLATE, Math.max(0, (now - receivedAt) / 1000)) * speed;
}

/* ============================== 状态机 ============================== */

/** 渲染层实现的写入面。每个方法只在对应状态变化时被调用 */
export interface InkSurface {
	/** 底色块移到第 word 个字；leap 表示刚越过剪口。实现方应先读位置再写样式 */
	block(word: number, leap: boolean): void;
	/** 当前字从 previous 换到 next（-1 表示无） */
	word(next: number, previous: number): void;
	/** 已读前沿从段落 previous 移到 next：二者之间的段落翻转已读状态 */
	frontier(next: number, previous: number): void;
	/** 当前字的染色进度 0..100 */
	progress(value: number): void;
	mode(mode: InkMode): void;
}

export class InkFollower {
	private last: InkState = { word: -2, paragraph: -2, progress: -1, mode: "still" };
	private fresh = true;

	constructor(
		private index: InkIndex,
		private surface: InkSurface,
	) {}

	/** 文稿重排或重新渲染后调用：下一帧全部重新下发 */
	reset(index: InkIndex) {
		this.index = index;
		this.last = { word: -2, paragraph: -2, progress: -1, mode: "still" };
		this.fresh = true;
	}

	update(session: number, playing: boolean) {
		const next = inkState(this.index, session, playing);
		const last = this.last;
		const fresh = this.fresh;
		this.fresh = false;
		const wordChanged = next.word !== last.word;
		if (wordChanged) {
			this.surface.block(next.word, !fresh && playing && crossedCut(this.index, last.word, next.word));
			this.surface.word(next.word, fresh ? -1 : last.word);
		}
		if (next.paragraph !== last.paragraph) this.surface.frontier(next.paragraph, fresh ? -1 : last.paragraph);
		if (wordChanged || next.progress !== last.progress) this.surface.progress(next.progress);
		if (fresh || next.mode !== last.mode) this.surface.mode(next.mode);
		this.last = next;
	}
}
