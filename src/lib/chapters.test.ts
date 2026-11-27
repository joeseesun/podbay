import { describe, expect, it } from "vitest";
import { extractChaptersFromNotes } from "./chapters";

describe("extractChaptersFromNotes", () => {
	it("extracts mm:ss and h:mm:ss chapters from Show Notes markdown", () => {
		const md = [
			"## 节目简介",
			"这是一期聊播客制作的对谈。",
			"## 时间轴",
			"00:00 开场与嘉宾介绍",
			"- [03:45] **为什么做一人公司**",
			"1. 1:02:10 — 听众问答与收尾",
		].join("\n");

		expect(extractChaptersFromNotes(md)).toEqual([
			{ time: 0, label: "开场与嘉宾介绍" },
			{ time: 225, label: "为什么做一人公司" },
			{ time: 3730, label: "听众问答与收尾" },
		]);
	});

	it("ignores non-chapter lines and deduplicates identical timestamps", () => {
		const md = [
			"05:10 第一条标题",
			"05:10 重复的时间戳会被跳过",
			"普通正文提到昨天下午两点多录制。",
		].join("\n");

		expect(extractChaptersFromNotes(md)).toEqual([{ time: 310, label: "第一条标题" }]);
	});
});
