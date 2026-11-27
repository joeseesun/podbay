import { describe, expect, it } from "vitest";
import { parseTopics } from "./OutlineStage";

describe("parseTopics", () => {
	it("parses markdown headings and bullet points into topic cards", () => {
		const md = `# 开场\n- 自我介绍\n- 本期背景\n\n## 核心话题\n- 第一点\n- 第二点`;
		const topics = parseTopics(md);
		expect(topics).toHaveLength(2);
		expect(topics[0]).toEqual({ title: "开场", points: ["自我介绍", "本期背景"] });
		expect(topics[1]).toEqual({ title: "核心话题", points: ["第一点", "第二点"] });
	});

	it("returns empty list for blank text", () => {
		expect(parseTopics("   \n\n ")).toEqual([]);
	});
});
