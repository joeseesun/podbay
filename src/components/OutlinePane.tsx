/**
 * [INPUT]: 依赖 lib/api 的 Marker 类型；依赖 lib/stores 的 playback；依赖 lib/timeline 的 sessionToOutput；依赖 lib/format 与 Icons
 * [OUTPUT]: 导出 OutlinePane 目录组件
 * [POS]: 剪辑台左侧 220px 目录（DESIGN.md §4.2）。章节构成整期大纲，金句与待修折叠在下方；播放时用底色标出当前章节。
 *        取代原检查器里的「标记」标签：改名、换类型、删除、复制章节时间轴都在这里
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useMemo, useState } from "react";
import type { Marker, MarkerKind, Project, Timeline } from "../lib/api";
import { clock } from "../lib/format";
import { playback, useStore } from "../lib/stores";
import { sessionToOutput } from "../lib/timeline";
import type { ProjectHandle } from "../lib/useProject";
import { IconChevronDown, IconCopy, IconPlus, IconX } from "./Icons";

interface Props {
	project: Project;
	timeline: Timeline;
	commit: ProjectHandle["commit"];
	onSeek: (output: number) => void;
	onAdd: (kind: MarkerKind) => void;
	onInfo: (text: string) => void;
}

const GROUPS: Array<{ kind: MarkerKind; label: string }> = [
	{ kind: "highlight", label: "金句" },
	{ kind: "todo", label: "待修" },
];

export function OutlinePane({ project, timeline, commit, onSeek, onAdd, onInfo }: Props) {
	const now = useStore(playback).time;
	const [open, setOpen] = useState<Record<string, boolean>>({ highlight: true, todo: true });
	const markers = useMemo(() => [...(project.markers ?? [])].sort((a, b) => a.time - b.time), [project.markers]);
	const out = (marker: Marker) => sessionToOutput(timeline, marker.time);
	const chapters = markers.filter((marker) => marker.kind === "chapter");
	const currentId = [...chapters].reverse().find((marker) => out(marker) <= now + 0.05)?.id;

	const update = (id: string, patch: Partial<Marker>) =>
		commit({ ...project, markers: (project.markers ?? []).map((m) => (m.id === id ? { ...m, ...patch } : m)) }, { coalesce: `marker-${id}` });
	const remove = (id: string) => commit({ ...project, markers: (project.markers ?? []).filter((m) => m.id !== id) });

	const copyChapters = () => {
		const text = chapters.map((m) => `${clock(out(m))} ${m.label.trim()}`).join("\n");
		if (!text) return;
		void navigator.clipboard.writeText(text);
		onInfo("已复制章节时间轴，可直接贴到小宇宙或 Apple Podcasts。");
	};

	const row = (marker: Marker, current = false) => (
		<li key={marker.id} className={`outline-row ${current ? "current" : ""}`}>
			<button type="button" className="outline-time" onClick={() => onSeek(out(marker))} title="跳到这里">
				{clock(out(marker))}
			</button>
			<input className="outline-label" value={marker.label} aria-label="标记名称" onChange={(event) => update(marker.id, { label: event.target.value })} />
			<button type="button" className="outline-remove" onClick={() => remove(marker.id)} aria-label={`删除「${marker.label}」`}>
				<IconX size={12} />
			</button>
		</li>
	);

	return (
		<aside className="outline" aria-label="目录">
			<header className="outline-head">
				<span>章节</span>
				{chapters.length > 0 && (
					<button type="button" className="ghost icon" onClick={copyChapters} title="复制章节时间轴" aria-label="复制章节时间轴">
						<IconCopy size={13} />
					</button>
				)}
				<button type="button" className="ghost icon" onClick={() => onAdd("chapter")} title="在播放头加章节 (M)" aria-label="加章节">
					<IconPlus size={14} />
				</button>
			</header>
			{chapters.length === 0 ? (
				<p className="outline-empty">
					播放时按 <kbd>M</kbd> 打章节，或在「发布 → Show Notes」用 AI 生成时间轴后一键同步到这里。
				</p>
			) : (
				<ul className="outline-list">{chapters.map((marker) => row(marker, marker.id === currentId))}</ul>
			)}
			{GROUPS.map(({ kind, label }) => {
				const items = markers.filter((marker) => marker.kind === kind);
				if (items.length === 0) return null;
				return (
					<section key={kind} className={`outline-group ${open[kind] ? "open" : ""}`}>
						<button type="button" className="outline-group-head" aria-expanded={open[kind]} onClick={() => setOpen({ ...open, [kind]: !open[kind] })}>
							<IconChevronDown size={12} />
							<span>{label}</span>
							<span className="outline-count">{items.length}</span>
						</button>
						{open[kind] && <ul className="outline-list">{items.map((marker) => row(marker))}</ul>}
					</section>
				);
			})}
		</aside>
	);
}
