/**
 * [INPUT]: 依赖 lib/{api,format,timeline,useProject} 与 Icons
 * [OUTPUT]: 导出 MarkersPanel（章节/高光/待修打点）与 NotesPanel（多风格 Show Notes 与可点击时间戳预览）
 * [POS]: 右侧检查器的内容结构化与文案创作子模块，由 Panels.tsx 统一导出
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { type ReactNode, useMemo, useState } from "react";
import { api, type MarkerKind, type Project, type ShowNotesStyle, type Timeline } from "../lib/api";
import { clock } from "../lib/format";
import { sessionToOutput } from "../lib/timeline";
import type { ProjectHandle } from "../lib/useProject";
import { IconBookmark, IconCheck, IconCopy, IconSparkles, IconTrash } from "./Icons";

const MARKER_LABELS: Record<MarkerKind, string> = {
	chapter: "章节",
	highlight: "金句",
	todo: "待修",
};

export function MarkersPanel({
	project,
	timeline,
	commit,
	onSeek,
	onAdd,
	onInfo,
}: {
	project: Project;
	timeline: Timeline;
	commit: ProjectHandle["commit"];
	onSeek: (output: number) => void;
	onAdd: (kind: MarkerKind) => void;
	onInfo: (text: string) => void;
}) {
	const [copied, setCopied] = useState(false);
	const markers = useMemo(() => [...(project.markers ?? [])].sort((a, b) => a.time - b.time), [project.markers]);

	const updateMarker = (id: string, patch: { label?: string; kind?: MarkerKind }) => {
		commit(
			{ ...project, markers: (project.markers ?? []).map((m) => (m.id === id ? { ...m, ...patch } : m)) },
			{ coalesce: `marker-${id}` },
		);
	};

	const removeMarker = (id: string) => {
		commit({ ...project, markers: (project.markers ?? []).filter((m) => m.id !== id) });
	};

	const copyTimeline = () => {
		const text = markers
			.filter((m) => m.label.trim().length > 0)
			.map((m) => `${clock(sessionToOutput(timeline, m.time))} ${m.label.trim()}`)
			.join("\n");
		if (!text) return;
		void navigator.clipboard.writeText(text);
		setCopied(true);
		onInfo("已复制小宇宙/Apple Podcasts 章节时间轴到剪贴板。");
		setTimeout(() => setCopied(false), 1600);
	};

	return (
		<div className="panel">
			<p className="muted small-text">
				按 <kbd>M</kbd> 随时在当前播放头打点。章节标记会同步显示在时间线、逐字稿与 AI Show Notes 中。
			</p>
			<div className="row">
				<button type="button" className="primary small icon-btn grow" onClick={() => onAdd("chapter")}>
					<IconBookmark size={12} /> + 章节
				</button>
				<button type="button" className="secondary small grow" onClick={() => onAdd("highlight")}>
					+ 金句
				</button>
				<button type="button" className="secondary small grow" onClick={() => onAdd("todo")}>
					+ 待修
				</button>
			</div>
			{markers.length > 0 && (
				<button type="button" className="secondary small icon-btn" onClick={copyTimeline}>
					{copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
					{copied ? "已复制时间轴" : "一键复制小宇宙时间轴"}
				</button>
			)}
			{markers.length === 0 ? (
				<div className="empty-box muted small-text">还没有标记。播放或录音时按 M 即可快速打点。</div>
			) : (
				<ul className="marker-list">
					{markers.map((marker) => {
						const out = sessionToOutput(timeline, marker.time);
						return (
							<li key={marker.id} className="marker-item">
								<button type="button" className="marker-time" onClick={() => onSeek(out)} title="跳转到此处播放">
									{clock(out)}
								</button>
								<button
									type="button"
									className={`inline-marker ${marker.kind}`}
									title="点击切换标记类型"
									onClick={() => {
										const order: MarkerKind[] = ["chapter", "highlight", "todo"];
										const next = order[(order.indexOf(marker.kind) + 1) % order.length];
										updateMarker(marker.id, { kind: next });
									}}
								>
									{MARKER_LABELS[marker.kind]}
								</button>
								<input
									className="marker-label-input"
									value={marker.label}
									aria-label="标记名称"
									onChange={(event) => updateMarker(marker.id, { label: event.target.value })}
								/>
								<button
									type="button"
									className="ghost icon danger"
									onClick={() => removeMarker(marker.id)}
									aria-label="删除标记"
								>
									<IconTrash size={13} />
								</button>
							</li>
						);
					})}
				</ul>
			)}
		</div>
	);
}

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
