/**
 * [INPUT]: 依赖 react 的 ReactNode
 * [OUTPUT]: 导出 Markdown 组件与 inline 行内渲染函数
 * [POS]: 稿子、提纲、AI 生成结果共用的极简 Markdown 渲染：# 标题、- / 1. 列表、> 引用、空行分段、**粗体**、*斜体*、`代码`。
 *        直接产出 React 元素，不拼 HTML，大模型回复里的标签只会当文字显示。不引第三方库：播客稿只用到这些语法
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { ReactNode } from "react";

/* ============================== 行内：粗体、斜体、代码 ============================== */
const INLINE = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*)/g;

export function inline(text: string): ReactNode[] {
	return text.split(INLINE).map((part, index) => {
		if (part.startsWith("**") && part.endsWith("**") && part.length > 4) return <strong key={index}>{part.slice(2, -2)}</strong>;
		if (part.startsWith("`") && part.endsWith("`") && part.length > 2) return <code key={index}>{part.slice(1, -1)}</code>;
		if (part.startsWith("*") && part.endsWith("*") && part.length > 2) return <em key={index}>{part.slice(1, -1)}</em>;
		return part;
	});
}

/* ============================== 块级 ============================== */
type Block =
	| { kind: "heading"; level: number; text: string }
	| { kind: "list"; ordered: boolean; items: string[] }
	| { kind: "quote"; text: string }
	| { kind: "para"; text: string };

function blocks(source: string): Block[] {
	const out: Block[] = [];
	for (const raw of source.split("\n")) {
		const line = raw.trim();
		const last = out[out.length - 1];
		if (!line) {
			out.push({ kind: "para", text: "" });
			continue;
		}
		const heading = line.match(/^(#{1,4})\s+(.+)$/);
		const bullet = line.match(/^[-*+•]\s+(.+)$/);
		const numbered = line.match(/^\d+[.)、]\s*(.+)$/);
		if (heading) out.push({ kind: "heading", level: heading[1].length, text: heading[2] });
		else if (bullet || numbered) {
			const ordered = !bullet;
			const text = (bullet ?? numbered)?.[1] ?? "";
			if (last?.kind === "list" && last.ordered === ordered) last.items.push(text);
			else out.push({ kind: "list", ordered, items: [text] });
		} else if (line.startsWith(">")) out.push({ kind: "quote", text: line.replace(/^>\s?/, "") });
		else if (last?.kind === "para" && last.text) last.text += `\n${line}`;
		else out.push({ kind: "para", text: line });
	}
	return out.filter((block) => block.kind !== "para" || block.text);
}

export function Markdown({ text, className }: { text: string; className?: string }) {
	return (
		<div className={`md ${className ?? ""}`}>
			{blocks(text).map((block, index) => {
				if (block.kind === "heading") {
					const Tag = (["h2", "h3", "h4", "h5"] as const)[block.level - 1];
					return <Tag key={index}>{inline(block.text)}</Tag>;
				}
				if (block.kind === "list") {
					const Tag = block.ordered ? "ol" : "ul";
					return (
						<Tag key={index}>
							{block.items.map((item, at) => (
								<li key={at}>{inline(item)}</li>
							))}
						</Tag>
					);
				}
				if (block.kind === "quote") return <blockquote key={index}>{inline(block.text)}</blockquote>;
				return <p key={index}>{inline(block.text)}</p>;
			})}
		</div>
	);
}
