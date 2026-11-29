import { describe, expect, it } from "vitest";
import { applyDialogEvent, EMPTY_FEED } from "./dialog";

describe("applyDialogEvent", () => {
	it("同一人没说完就地更新，说完再开新行", () => {
		let feed = applyDialogEvent(EMPTY_FEED, { kind: "ai", text: "大家好", done: true });
		feed = applyDialogEvent(feed, { kind: "user", text: "我", done: false });
		feed = applyDialogEvent(feed, { kind: "user", text: "我最近", done: false });
		feed = applyDialogEvent(feed, { kind: "user", text: "我最近在做播客", done: true });
		feed = applyDialogEvent(feed, { kind: "ai", text: "可以", done: false });
		expect(feed.lines).toEqual([
			{ who: "ai", text: "大家好", done: true },
			{ who: "user", text: "我最近在做播客", done: true },
			{ who: "ai", text: "可以", done: false },
		]);
	});

	it("状态与用量", () => {
		let feed = applyDialogEvent(EMPTY_FEED, { kind: "state", state: "reconnecting", message: "连接断了" });
		expect(feed.message).toBe("连接断了");
		feed = applyDialogEvent(feed, { kind: "state", state: "listening", message: null });
		expect(feed.message).toBeNull();
		expect(applyDialogEvent(feed, { kind: "tokens", total: 308 }).tokens).toBe(308);
	});
});
