/**
 * [INPUT]: 依赖 vitest 与 lib/inkFollow
 * [OUTPUT]: 墨迹跟随高亮的状态机单测与 1 小时文稿（18,000 词）60fps 播放性能证明
 * [POS]: 验证 PRODUCT.md §8.1 与 §11 的性能及交互契约（跃迁、呼吸、静止、区间刷新与 O(log n) 零掉帧）
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { describe, expect, it } from "vitest";
import {
	buildInkIndex,
	crossedCut,
	extrapolate,
	InkFollower,
	type InkMode,
	type InkSurface,
	type InkWord,
	inkState,
	locateWord,
} from "./inkFollow";

function makeHourlyTranscript(wordCount = 18_000, wordsPerPara = 40) {
	const words: InkWord[] = new Array(wordCount);
	for (let i = 0; i < wordCount; i++) {
		const start = i * 0.2;
		words[i] = {
			start,
			end: start + 0.16,
			deleted: i % 11 === 5,
		};
	}
	const paragraphs: Array<{ from: number; to: number }> = [];
	for (let from = 0; from < wordCount; from += wordsPerPara) {
		paragraphs.push({ from, to: Math.min(wordCount, from + wordsPerPara) });
	}
	return { words, paragraphs };
}

describe("墨迹跟随高亮状态机", () => {
	it("覆盖未开始、渐进填充、停顿呼吸与暂停静止四种状态", () => {
		const index = buildInkIndex(
			[
				{ start: 1.0, end: 1.5, deleted: false },
				{ start: 2.0, end: 2.4, deleted: false },
			],
			[{ from: 0, to: 2 }],
		);
		expect(inkState(index, 0.5, true)).toEqual({ word: -1, paragraph: -1, progress: 0, mode: "still" });
		expect(inkState(index, 1.25, true)).toEqual({ word: 0, paragraph: 0, progress: 50, mode: "play" });
		expect(inkState(index, 1.7, true)).toEqual({ word: 0, paragraph: 0, progress: 100, mode: "breathe" });
		expect(inkState(index, 1.7, false)).toEqual({ word: 0, paragraph: 0, progress: 100, mode: "still" });
	});

	it("跳过已剪字并在越过剪口时触发底色块小跃迁", () => {
		const index = buildInkIndex(
			[
				{ start: 0.0, end: 0.4, deleted: false },
				{ start: 0.45, end: 0.9, deleted: true },
				{ start: 0.95, end: 1.4, deleted: false },
			],
			[{ from: 0, to: 3 }],
		);
		const blocks: Array<{ word: number; leap: boolean }> = [];
		const words: Array<[number, number]> = [];
		const surface: InkSurface = {
			block: (word, leap) => blocks.push({ word, leap }),
			word: (next, previous) => words.push([next, previous]),
			frontier: () => undefined,
			progress: () => undefined,
			mode: () => undefined,
		};
		const follower = new InkFollower(index, surface);

		follower.update(0.2, true);
		// 落在被剪字的保护窗口内时，不应当高亮已删字
		expect(locateWord(index, 0.5)).toBe(1);
		expect(inkState(index, 0.5, true).word).toBe(0);
		follower.update(0.5, true);
		// 越过剪口到达第 2 个字时触发 leap=true
		follower.update(1.0, true);

		expect(blocks).toEqual([
			{ word: 0, leap: false },
			{ word: 2, leap: true },
		]);
		expect(words).toEqual([
			[0, -1],
			[2, 0],
		]);
		expect(crossedCut(index, 0, 2)).toBe(true);
		expect(crossedCut(index, 0, 1)).toBe(false);
	});

	it("倍速外推在暂停时静止且向前上限为 0.25s", () => {
		expect(extrapolate(10, 1.5, false, 1000, 1100)).toBe(10);
		expect(extrapolate(10, 1.5, true, 1000, 1100)).toBeCloseTo(10.15, 6);
		expect(extrapolate(10, 2.0, true, 1000, 2000)).toBeCloseTo(10.5, 6);
	});

	it("1 小时规模文稿（18,000 词 / 216,000 帧）不掉帧且不逐帧刷新全词", () => {
		const { words, paragraphs } = makeHourlyTranscript(18_000, 40);
		const buildStart = performance.now();
		const index = buildInkIndex(words, paragraphs);
		const buildMs = performance.now() - buildStart;

		let blockCalls = 0;
		let wordCalls = 0;
		let frontierCalls = 0;
		let progressCalls = 0;
		let modeCalls = 0;
		let lastMode: InkMode = "still";

		const follower = new InkFollower(index, {
			block: () => {
				blockCalls++;
			},
			word: () => {
				wordCalls++;
			},
			frontier: () => {
				frontierCalls++;
			},
			progress: () => {
				progressCalls++;
			},
			mode: (m) => {
				modeCalls++;
				lastMode = m;
			},
		});

		const totalFrames = 216_000; // 3600s * 60fps
		const step = 1 / 60;
		const simStart = performance.now();
		for (let f = 0; f < totalFrames; f++) {
			follower.update(f * step, true);
		}
		const simMs = performance.now() - simStart;
		const avgFrameMs = simMs / totalFrames;

		expect(buildMs).toBeLessThan(100);
		// 216,000 帧总耗时远低于单帧预算，单帧均值远低于 16.67ms
		expect(simMs).toBeLessThan(1000);
		expect(avgFrameMs).toBeLessThan(0.1);
		// 只在跨字/跨段时更新表面，不逐字全量重排
		const liveCount = words.filter((w) => !w.deleted).length;
		expect(wordCalls).toBe(liveCount);
		expect(blockCalls).toBe(liveCount);
		expect(frontierCalls).toBe(paragraphs.length);
		expect(progressCalls).toBeLessThan(totalFrames);
		expect(modeCalls).toBeGreaterThan(0);
		expect(lastMode).toBe("play");
	});
});
