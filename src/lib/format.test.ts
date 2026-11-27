import { describe, expect, it } from "vitest";
import { friendlyDate } from "./format";

describe("friendlyDate", () => {
	const now = new Date(2026, 10, 27, 15, 0);
	it("今天与昨天用相对说法，午夜是 00 点", () => {
		expect(friendlyDate(new Date(2026, 10, 27, 0, 5).toISOString(), now)).toBe("今天 00:05");
		expect(friendlyDate(new Date(2026, 10, 26, 23, 52).toISOString(), now)).toBe("昨天 23:52");
	});
	it("今年只写月日，往年带年份", () => {
		expect(friendlyDate(new Date(2026, 10, 20, 9, 0).toISOString(), now)).toBe("11 月 20 日");
		expect(friendlyDate(new Date(2025, 2, 2, 9, 0).toISOString(), now)).toBe("2025 年 3 月 2 日");
	});
});
