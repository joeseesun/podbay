/**
 * [INPUT]: 依赖 lib/api、lib/useProject 与 Icons
 * [OUTPUT]: 导出 NotesPanel（多风格 Show Notes 生成、编辑与可点击时间戳预览）
 * [POS]: 发布台「Show Notes」项的工作区，由 Panels.tsx 转出
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { type ReactNode, useState } from "react";
import { api, type Project, type ShowNotesStyle } from "../lib/api";
import type { ProjectHandle } from "../lib/useProject";
import { IconCheck, IconCopy, IconSparkles } from "./Icons";

const NOTES_STYLES: Array<{ id: ShowNotesStyle; label: string }> = [
	{ id: "xiaoyuzhou", label: "小宇宙标准" },
	{ id: "deep", label: "深度访谈" },
	{ id: "social", label: "社媒宣发" },
	{ id: "brief", label: "极简大纲" },
];

function parseClockToSeconds(token: string): number {
	const parts = token.split(":").map(Number);
	if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
	if (parts.length === 2) return parts[0] * 60 + parts[1];
	return 0;
}

function renderWithTimestamps(text: string, onSeek: (seconds: number) => void): ReactNode[] {
	const regex = /(\[?\b(?:\d{1,2}:)?\d{1,2}:\d{2}\b\]?)/g;
	const parts = text.split(regex);
	return parts.map((part, index) => {
		const clean = part.replace(/^\[|\]$/g, "");
		if (/^(?:\d{1,2}:)?\d{1,2}:\d{2}$/.test(clean)) {
			return (
				<button
					key={`${index}-${clean}`}
					type="button"
					className="ts-link"
					onClick={() => onSeek(parseClockToSeconds(clean))}
					title={`跳转到 ${clean}`}
				>
					{clean}
				</button>
			);
		}
		return part;
	});
}

export function NotesPanel({
	project,
	commit,
	onSeek,
	onError,
	busy,
}: {
	project: Project;
	commit: ProjectHandle["commit"];
	onSeek: (output: number) => void;
	onError: (error: unknown) => void;
	busy: boolean;
}) {
	const [style, setStyle] = useState<ShowNotesStyle>("xiaoyuzhou");
	const [viewMode, setViewMode] = useState<"preview" | "edit">("preview");
	const [copied, setCopied] = useState(false);
	const transcribed = project.tracks.some((track) => track.words.length > 0);
	const content = project.showNotes ?? "";

	return (
		<div className="panel notes">
			<p className="muted small-text">基于剪辑后逐字稿与章节标记生成 Show Notes；预览模式下点击时间戳可直接跳转核对音频。</p>
			<div className="preset-row">
				{NOTES_STYLES.map((item) => (
					<button
						key={item.id}
						type="button"
						className={`chip ${style === item.id ? "active" : ""}`}
						onClick={() => setStyle(item.id)}
					>
						{item.label}
					</button>
				))}
			</div>
			<div className="row">
				<button
					type="button"
					className="primary grow icon-btn"
					disabled={busy || !transcribed}
					onClick={() => api.aiShowNotes(project.id, style).catch(onError)}
				>
					<IconSparkles size={13} />
					{busy ? "生成中…" : content ? "重新生成文案" : "生成节目文案"}
				</button>
				<button
					type="button"
					className="secondary icon-btn"
					disabled={!content}
					onClick={() => {
						void navigator.clipboard.writeText(content);
						setCopied(true);
						setTimeout(() => setCopied(false), 1500);
					}}
				>
					{copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
					{copied ? "已复制" : "复制"}
				</button>
			</div>
			<div className="row">
				<div className="segmented small">
					<button type="button" className={viewMode === "preview" ? "active" : ""} onClick={() => setViewMode("preview")}>
						时间戳预览
					</button>
					<button type="button" className={viewMode === "edit" ? "active" : ""} onClick={() => setViewMode("edit")}>
						Markdown 编辑
					</button>
				</div>
			</div>
			{viewMode === "preview" && content.trim() ? (
				<div className="notes-preview">
					{content.split("\n").map((line, index) => {
						const trimmed = line.trim();
						if (!trimmed) return <div key={index} style={{ height: 4 }} />;
						if (trimmed.startsWith("## ")) return <h2 key={index}>{trimmed.slice(3)}</h2>;
						if (trimmed.startsWith("### ")) return <h3 key={index}>{trimmed.slice(4)}</h3>;
						return <p key={index}>{renderWithTimestamps(trimmed, onSeek)}</p>;
					})}
				</div>
			) : (
				<textarea
					className="notes-text"
					value={content}
					placeholder={transcribed ? "点击上方按钮一键生成，或直接在这里撰写节目文案。" : "先转写人声，再生成 Show Notes。"}
					aria-label="节目文案"
					onChange={(event) => commit({ ...project, showNotes: event.target.value }, { coalesce: "notes" })}
				/>
			)}
		</div>
	);
}
