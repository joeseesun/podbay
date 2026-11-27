/**
 * [INPUT]: 无外部依赖；仅解析标准时间码（mm:ss / h:mm:ss）与 Markdown 行文本
 * [OUTPUT]: 导出 ExtractedChapter 类型与 extractChaptersFromNotes 纯函数
 * [POS]: 连接发布台 AI 生成 Show Notes 与节目结构化章节（project.markers）的桥梁，让 AI 输出的大纲直接用于章节导航与平台导出
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
export interface ExtractedChapter {
	time: number;
	label: string;
}

function parseTimestamp(token: string): number | null {
	const parts = token.split(":").map((part) => Number(part));
	if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
	if (parts.length === 2) {
		const [m, s] = parts;
		if (s >= 60) return null;
		return m * 60 + s;
	}
	if (parts.length === 3) {
		const [h, m, s] = parts;
		if (m >= 60 || s >= 60) return null;
		return h * 3600 + m * 60 + s;
	}
	return null;
}

/** 从 AI 生成的 Show Notes Markdown 文本中提取按时间升序排列、去重的结构化章节列表。 */
export function extractChaptersFromNotes(notes: string): ExtractedChapter[] {
	if (!notes.trim()) return [];
	const results: ExtractedChapter[] = [];
	const seenTimes = new Set<number>();

	for (const rawLine of notes.split("\n")) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;

		// 去掉常见 Markdown 列表前缀（- / * / 1. ）
		const stripped = line.replace(/^(?:[-*+]|\d+[.)、])\s*/, "").trim();
		const match = stripped.match(/^\[?((?:\d{1,2}:)?\d{1,2}:\d{2})\]?[\s—–\-·]+(.+)$/);
		if (!match) continue;

		const seconds = parseTimestamp(match[1]);
		if (seconds === null) continue;

		const label = match[2]
			.replace(/^[*—–\-\s]+|[*—–\-\s]+$/g, "")
			.trim();
		if (!label) continue;

		if (seenTimes.has(seconds)) continue;
		seenTimes.add(seconds);
		results.push({ time: seconds, label });
	}

	return results.sort((a, b) => a.time - b.time);
}
