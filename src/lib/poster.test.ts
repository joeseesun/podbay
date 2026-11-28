/**
 * [INPUT]: 依赖 lib/poster 的 wrapCjkText、chooseTitleSize、isDarkColor、resolveTheme、THEMES、COVER_LAYOUTS
 * [OUTPUT]: 播客封面排版算法、9 套现代版式与自定义配色对比度单元测试
 * [POS]: 验证中文避头点折行、自适应字号、9 套精选版式注册及自定义背景色自动反色策略
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { describe, expect, it } from "vitest";
import { chooseTitleSize, COVER_LAYOUTS, deriveTexturePalette, isDarkColor, resolveTheme, THEMES, wrapCjkText } from "./poster";

describe("poster layout helpers", () => {
	it("avoids orphan punctuation at the start of wrapped CJK lines", () => {
		const measure = (text: string) => Array.from(text).length * 20;
		const lines = wrapCjkText(measure, "今天聊聊播客，怎么做得更像杂志。", 120);
		for (const line of lines) {
			expect(line.startsWith("，")).toBe(false);
			expect(line.startsWith("。")).toBe(false);
		}
		expect(lines.join("")).toBe("今天聊聊播客，怎么做得更像杂志。");
	});

	it("scales short titles larger than long titles for 55px thumbnail clarity", () => {
		const shortSize = chooseTitleSize("极简播客", 1600, "1:1", false);
		const longSize = chooseTitleSize("AI 时代个人创作者如何搭建可持续的内容与产品工作流", 1600, "1:1", false);
		const withSub = chooseTitleSize("极简播客", 1600, "1:1", true);
		expect(shortSize).toBeGreaterThan(longSize);
		expect(shortSize).toBeGreaterThan(withSub);
	});

	it("exposes all 8 palettes and 9 curated modern podcast cover layouts", () => {
		expect(Object.keys(THEMES)).toHaveLength(8);
		expect(COVER_LAYOUTS).toHaveLength(9);
		expect(COVER_LAYOUTS.map((l) => l.id)).toEqual([
			"editorial",
			"minimal",
			"signal",
			"swiss",
			"magazine",
			"split",
			"gallery",
			"aurora",
			"voiceprint",
		]);
		for (const id of ["paper", "slate", "obsidian", "celadon", "film", "vermilion", "cobalt", "forest"] as const) {
			expect(THEMES[id].label.length).toBeGreaterThan(0);
		}
	});

	it("adapts ink and accentInk automatically when custom dark/light colors are chosen", () => {
		expect(isDarkColor("#111111")).toBe(true);
		expect(isDarkColor("#F8F6F0")).toBe(false);

		const darkCustom = resolveTheme("paper", "#141824", "#F5D061", null);
		expect(darkCustom.dark).toBe(true);
		expect(isDarkColor(darkCustom.ink)).toBe(false);
		expect(isDarkColor(darkCustom.accentInk)).toBe(true);

		const lightCustom = resolveTheme("obsidian", "#F7F4EC", "#1D4ED8", null);
		expect(lightCustom.dark).toBe(false);
		expect(isDarkColor(lightCustom.ink)).toBe(true);
		expect(isDarkColor(lightCustom.accentInk)).toBe(false);

		const texPal = deriveTexturePalette(darkCustom);
		expect(texPal.dark).toBe(true);
		expect(texPal.bgTop).toBe("#141824");
		expect(texPal.accents).toHaveLength(4);
	});
});
