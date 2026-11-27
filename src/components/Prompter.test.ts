import { describe, expect, it } from "vitest";
import { sentenceStarts } from "./Prompter";

describe("sentenceStarts", () => {
	it("splits Chinese and English sentences and skips closing quotes", () => {
		const text = "大家好。今天聊“AI”！Next topic. Done\n新段落";
		const starts = sentenceStarts(text);
		expect(starts.map((start) => text.slice(start, start + 2))).toEqual(["大家", "今天", "Ne", "Do", "新段"]);
	});

	it("does not split decimals", () => {
		expect(sentenceStarts("增长了 3.5 倍。然后")).toEqual([0, 10]);
	});
});
