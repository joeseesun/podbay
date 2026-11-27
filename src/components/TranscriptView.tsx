/**
 * [INPUT]: 依赖 lib/api、lib/format、lib/stores、lib/timeline 与 TimelineCanvas 音轨配色
 * [OUTPUT]: 导出 TranscriptView 组件、WordSelection 类型及 selectionKeys 工具函数
 * [POS]: 文本驱动剪辑核心视图，支持拖拽选词、隐藏已删字、搜索高亮、内联改字、章节标记与实时播放跟随
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Marker, Project, Timeline, Track } from "../lib/api";
import { clock, isCjk } from "../lib/format";
import { playback } from "../lib/stores";
import { type MergedWord, mergedWords, outputToSession, sessionToOutput } from "../lib/timeline";
import type { ProjectHandle } from "../lib/useProject";
import { IconBookmark } from "./Icons";
import { trackColor } from "./TimelineCanvas";

export interface WordSelection {
	anchor: number;
	focus: number;
}

interface Paragraph {
	track: number;
	from: number;
	to: number;
}

function paragraphs(project: Project, merged: MergedWord[]): Paragraph[] {
	const out: Paragraph[] = [];
	let current: Paragraph | null = null;
	let chars = 0;
	merged.forEach((word, index) => {
		const previous = merged[index - 1];
		const text = project.tracks[word.track].words[word.index].text;
		const previousText = previous ? project.tracks[previous.track].words[previous.index].text : "";
		const breaks =
			!current ||
			word.track !== current.track ||
			(previous && word.start - previous.end > 1.6) ||
			(chars > 160 && /[。！？.!?]$/.test(previousText));
		if (breaks) {
			if (current) out.push(current);
			current = { track: word.track, from: index, to: index + 1 };
			chars = 0;
		} else if (current) {
			current.to = index + 1;
		}
		chars += text.length;
	});
	if (current) out.push(current);
	return out;
}

interface ParagraphProps {
	paragraph: Paragraph;
	merged: MergedWord[];
	track: Track;
	color: string;
	start: number;
	selFrom: number;
	selTo: number;
	editing: number;
	hideDeleted: boolean;
	hitSet: Set<number> | null;
	activeHit: number;
	markers: Marker[];
	timeline: Timeline;
	onEdit: (index: number, text: string | null) => void;
	onSeekWord: (index: number) => void;
	onSeekTime: (output: number) => void;
}

const ParagraphView = memo(function ParagraphView({
	paragraph,
	merged,
	track,
	color,
	start,
	selFrom,
	selTo,
	editing,
	hideDeleted,
	hitSet,
	activeHit,
	markers,
	timeline,
	onEdit,
	onSeekWord,
	onSeekTime,
}: ParagraphProps) {
	const parts: React.ReactNode[] = [];
	let previous = "";
	let visibleWords = 0;
	for (let m = paragraph.from; m < paragraph.to; m++) {
		const word = track.words[merged[m].index];
		if (hideDeleted && word.deleted && m !== editing) continue;
		visibleWords++;
		const text = word.text;
		if (previous && !isCjk(previous.slice(-1)) && !isCjk(text.charAt(0)) && !/^[，。！？、,.!?;:]/.test(text)) {
			parts.push(" ");
		}
		previous = text;
		if (m === editing) {
			parts.push(
				<input
					key={m}
					className="word-edit"
					defaultValue={text}
					autoFocus
					size={Math.max(2, text.length + 1)}
					onKeyDown={(event) => {
						if (event.key === "Enter") onEdit(m, event.currentTarget.value);
						if (event.key === "Escape") onEdit(m, null);
						event.stopPropagation();
					}}
					onBlur={(event) => onEdit(m, event.currentTarget.value)}
				/>,
			);
			continue;
		}
		let className = "w";
		if (word.deleted) className += word.filler ? " del fill" : " del";
		else if (word.filler) className += " fill";
		if (hitSet?.has(m)) className += m === activeHit ? " hit-current" : " hit";
		if (m >= selFrom && m <= selTo) className += " sel";
		parts.push(
			<span key={m} data-m={m} className={className}>
				{text}
			</span>,
		);
	}
	if (visibleWords === 0 && markers.length === 0) return null;
	return (
		<div className="para">
			<div className="para-head-row">
				<button
					type="button"
					className="para-head"
					onClick={() => onSeekWord(paragraph.from)}
					title="从这段开始播放"
				>
					<span className="speaker-dot" style={{ background: color }} />
					<span className="speaker" style={{ color }}>
						{track.name}
					</span>
					<span className="muted mono">{clock(start)}</span>
				</button>
				{markers.map((marker) => (
					<button
						key={marker.id}
						type="button"
						className={`inline-marker ${marker.kind}`}
						onClick={() => onSeekTime(sessionToOutput(timeline, marker.time))}
						title={`跳转到标记：${marker.label}`}
					>
						<IconBookmark size={11} />
						{marker.label}
					</button>
				))}
			</div>
			<p className="para-text">{parts}</p>
		</div>
	);
});

interface Props {
	project: Project;
	timeline: Timeline;
	commit: ProjectHandle["commit"];
	onSeek: (output: number) => void;
	selection: WordSelection | null;
	setSelection: (selection: WordSelection | null) => void;
	follow: boolean;
	hideDeleted: boolean;
	fontFamily?: "sans" | "wenkai" | "serif";
	fontSize?: number;
	searchHits?: Set<number> | null;
	activeHit?: number;
	editTrigger?: number;
	empty: React.ReactNode;
}

export function selectionKeys(project: Project, selection: WordSelection): Array<[number, number]> {
	const merged = mergedWords(project);
	const from = Math.min(selection.anchor, selection.focus);
	const to = Math.max(selection.anchor, selection.focus);
	return merged.slice(from, to + 1).map((word) => [word.track, word.index]);
}

export function TranscriptView({
	project,
	timeline,
	commit,
	onSeek,
	selection,
	setSelection,
	follow,
	hideDeleted,
	fontFamily = "sans",
	fontSize = 16.5,
	searchHits = null,
	activeHit = -1,
	editTrigger = 0,
	empty,
}: Props) {
	const merged = useMemo(() => mergedWords(project), [project]);
	const groups = useMemo(() => paragraphs(project, merged), [project, merged]);
	const [editing, setEditing] = useState(-1);
	const container = useRef<HTMLDivElement>(null);
	const dragging = useRef(false);
	const downAt = useRef<{ index: number; shift: boolean } | null>(null);
	const latest = useRef({ merged, timeline, follow });
	latest.current = { merged, timeline, follow };

	// Trigger inline editing when parent presses 'C' on a selected word.
	useEffect(() => {
		if (editTrigger > 0 && selection) {
			setEditing(Math.min(selection.anchor, selection.focus));
		}
	}, [editTrigger]);

	// Always clear dragging even if mouse is released outside the transcript container.
	useEffect(() => {
		const stopDrag = () => {
			dragging.current = false;
			downAt.current = null;
		};
		window.addEventListener("mouseup", stopDrag);
		return () => window.removeEventListener("mouseup", stopDrag);
	}, []);

	// Scroll active search hit into view smoothly.
	useEffect(() => {
		if (activeHit < 0 || !container.current) return;
		const node = container.current.querySelector(`[data-m="${activeHit}"]`);
		node?.scrollIntoView({ block: "center", behavior: "smooth" });
	}, [activeHit]);

	useEffect(() => {
		let active: Element | null = null;
		let lastIndex = -2;
		const update = () => {
			const { merged, timeline, follow } = latest.current;
			const element = container.current;
			if (!element) return;
			const session = outputToSession(timeline, playback.get().time);
			let lo = 0;
			let hi = merged.length;
			while (lo < hi) {
				const mid = (lo + hi) >> 1;
				if (merged[mid].start <= session) lo = mid + 1;
				else hi = mid;
			}
			const index = lo - 1 >= 0 && merged[lo - 1].end + 0.25 >= session ? lo - 1 : -1;
			if (index === lastIndex && active?.isConnected) return;
			lastIndex = index;
			active?.classList.remove("now");
			active = index >= 0 ? element.querySelector(`[data-m="${index}"]`) : null;
			if (active) {
				active.classList.add("now");
				if (follow && playback.get().playing) {
					const box = active.getBoundingClientRect();
					const view = element.getBoundingClientRect();
					if (box.top < view.top + 40 || box.bottom > view.bottom - 40) {
						active.scrollIntoView({ block: "center", behavior: "smooth" });
					}
				}
			}
		};
		const stop = playback.subscribe(update);
		update();
		return stop;
	}, []);

	const markersByParagraph = useMemo(() => {
		const map = new Map<number, Marker[]>();
		const markers = project.markers ?? [];
		if (markers.length === 0 || groups.length === 0) return map;
		for (const marker of markers) {
			let best = 0;
			for (let i = 0; i < groups.length; i++) {
				const start = merged[groups[i].from].start;
				if (start <= marker.time + 0.5) best = i;
				else break;
			}
			const list = map.get(best) ?? [];
			list.push(marker);
			map.set(best, list);
		}
		return map;
	}, [groups, merged, project.markers]);

	const wordIndex = (target: EventTarget | null): number => {
		const element = (target as HTMLElement | null)?.closest?.("[data-m]");
		return element ? Number(element.getAttribute("data-m")) : -1;
	};

	const seekWord = (index: number) => {
		const word = merged[index];
		if (word) onSeek(sessionToOutput(timeline, word.start));
	};

	const edit = (index: number, text: string | null) => {
		setEditing(-1);
		const word = merged[index];
		if (!word || text === null) return;
		const value = text.trim();
		const track = project.tracks[word.track];
		if (!value || value === track.words[word.index].text) return;
		commit({
			...project,
			tracks: project.tracks.map((item, trackIndex) =>
				trackIndex === word.track
					? { ...item, words: item.words.map((w, i) => (i === word.index ? { ...w, text: value } : w)) }
					: item,
			),
		});
	};

	const handlers = useRef({ edit, seekWord });
	handlers.current = { edit, seekWord };
	const onEdit = useCallback((index: number, text: string | null) => handlers.current.edit(index, text), []);
	const onSeekWord = useCallback((index: number) => handlers.current.seekWord(index), []);

	if (merged.length === 0) return <div className="transcript empty-state">{empty}</div>;

	const selFrom = selection ? Math.min(selection.anchor, selection.focus) : -1;
	const selTo = selection ? Math.max(selection.anchor, selection.focus) : -2;

	return (
		<div
			className={`transcript${fontFamily === "wenkai" ? " font-wenkai" : fontFamily === "serif" ? " font-serif" : ""}`}
			style={{ ["--para-size" as string]: `${fontSize}px` }}
			ref={container}
			onMouseDown={(event) => {
				const index = wordIndex(event.target);
				if (index < 0 || event.button !== 0) return;
				event.preventDefault();
				dragging.current = true;
				downAt.current = { index, shift: event.shiftKey };
				if (event.shiftKey && selection) setSelection({ anchor: selection.anchor, focus: index });
				else setSelection({ anchor: index, focus: index });
			}}
			onMouseOver={(event) => {
				if (!dragging.current || !selection) return;
				const index = wordIndex(event.target);
				if (index >= 0 && index !== selection.focus) setSelection({ anchor: selection.anchor, focus: index });
			}}
			onMouseUp={(event) => {
				dragging.current = false;
				const index = wordIndex(event.target);
				const down = downAt.current;
				downAt.current = null;
				if (down && !down.shift && index === down.index) seekWord(index);
			}}
			onDoubleClick={(event) => {
				const index = wordIndex(event.target);
				if (index >= 0) setEditing(index);
			}}
		>
			{groups.map((paragraph, pIndex) => {
				const track = project.tracks[paragraph.track];
				const inside = selTo >= paragraph.from && selFrom < paragraph.to;
				return (
					<ParagraphView
						key={`${paragraph.track}-${merged[paragraph.from].index}`}
						paragraph={paragraph}
						merged={merged}
						track={track}
						color={trackColor(project, track)}
						start={sessionToOutput(timeline, merged[paragraph.from].start)}
						selFrom={inside ? selFrom : -1}
						selTo={inside ? selTo : -2}
						editing={editing >= paragraph.from && editing < paragraph.to ? editing : -1}
						hideDeleted={hideDeleted}
						hitSet={searchHits}
						activeHit={activeHit}
						markers={markersByParagraph.get(pIndex) ?? []}
						timeline={timeline}
						onEdit={onEdit}
						onSeekWord={onSeekWord}
						onSeekTime={onSeek}
					/>
				);
			})}
		</div>
	);
}
