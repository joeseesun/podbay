/**
 * [INPUT]: 依赖 lib/api、lib/format、lib/inkFollow、lib/stores、lib/timeline 与 TimelineCanvas 音轨配色
 * [OUTPUT]: 导出 TranscriptView 组件、WordSelection 类型及 selectionKeys 工具函数
 * [POS]: 文本驱动剪辑核心视图（字从 Take 取，按时间线上片段的顺序排；选中键为 [录音序号, 字序号]），支持拖拽选词、隐藏已删字、搜索高亮、内联修改（选几个字改几个字，选得长用多行框）、章节标记与墨迹跟随高亮
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Marker, Project, Take, Timeline, Track } from "../lib/api";
import { clock, isCjk } from "../lib/format";
import { buildInkIndex, extrapolate, InkFollower, type InkMode, type InkSurface } from "../lib/inkFollow";
import { playback } from "../lib/stores";
import { type MergedWord, mergedWords, outputToSession, sessionToOutput, wordOf } from "../lib/timeline";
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

/** 插话：对方短短一两句（≤ 3 个字词、≤ 1.5 秒），前后都紧挨着当前说话人。不另起一段，内联显示 */
const ASIDE_WORDS = 3;
const ASIDE_SECONDS = 1.5;
const ASIDE_GAP = 1.2;

/** 按说话人分段。先切成「同一说话人连续的字」，再把夹在同一人话中间的短插话并进去，避免一字一段 */
export function paragraphs(project: Project, merged: MergedWord[]): Paragraph[] {
	// 删掉的字不决定分段：归到它前面最近一个保留字的说话人（开头的归到后面第一个）。
	// 否则外放录进的 AI 声音被串音剔除删掉后，夹在用户的字之间，会把用户的话切成一字一段
	const kept = merged.map((word) => !wordOf(project, word).deleted);
	const owner = merged.map((word) => word.track);
	let last: number | null = null;
	merged.forEach((_, index) => {
		if (kept[index]) last = owner[index];
		else if (last !== null) owner[index] = last;
	});
	let next: number | null = null;
	for (let index = merged.length - 1; index >= 0; index--) {
		if (kept[index]) next = owner[index];
		else if (next !== null && !kept.slice(0, index).some(Boolean)) owner[index] = next;
	}
	const runs: Paragraph[] = [];
	merged.forEach((_, index) => {
		const last = runs[runs.length - 1];
		if (last && last.track === owner[index]) last.to = index + 1;
		else runs.push({ track: owner[index], from: index, to: index + 1 });
	});
	const aside = (at: number, speaker: number) => {
		const run = runs[at];
		const before = runs[at - 1];
		const after = runs[at + 1];
		return (
			run.track !== speaker &&
			run.to - run.from <= ASIDE_WORDS &&
			merged[run.to - 1].end - merged[run.from].start <= ASIDE_SECONDS &&
			before?.track === speaker &&
			after?.track === speaker &&
			merged[run.from].start - merged[before.to - 1].end <= ASIDE_GAP &&
			merged[after.from].start - merged[run.to - 1].end <= ASIDE_GAP
		);
	};
	const out: Paragraph[] = [];
	let current: Paragraph | null = null;
	let chars = 0;
	/** 上一个保留字：停顿只量保留字之间 */
	let previousKept: MergedWord | null = null;
	runs.forEach((run, at) => {
		if (current && aside(at, current.track)) {
			current.to = run.to;
			return;
		}
		for (let index = run.from; index < run.to; index++) {
			const previous = previousKept;
			const previousText = previous ? wordOf(project, previous).text : "";
			const breaks =
				!current ||
				run.track !== current.track ||
				(kept[index] && previous !== null && merged[index].start - previous.end > 1.6) ||
				(kept[index] && chars > 160 && /[。！？.!?]$/.test(previousText));
			if (kept[index]) previousKept = merged[index];
			if (breaks) {
				if (current) out.push(current);
				current = { track: run.track, from: index, to: index + 1 };
				chars = 0;
			} else if (current) {
				current.to = index + 1;
			}
			chars += wordOf(project, merged[index]).text.length;
		}
	});
	if (current) out.push(current);
	return out;
}

interface ParagraphProps {
	pIndex: number;
	paragraph: Paragraph;
	merged: MergedWord[];
	/** 字从录音里取：merged[m] 的 [take, index] */
	takes: Take[];
	track: Track;
	color: string;
	/** 每条音轨的颜色：段里的插话用对方的颜色 */
	colors: string[];
	start: number;
	selFrom: number;
	selTo: number;
	/** 正在修改的范围 [editing, editTo]（合并字序号）；不在这一段时为 -1 */
	editing: number;
	editTo: number;
	/** 范围内的原文，拼成一段给编辑框 */
	editText: string;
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
	pIndex,
	paragraph,
	merged,
	takes,
	track,
	color,
	colors,
	start,
	selFrom,
	selTo,
	editing,
	editTo,
	editText,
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
		const word = takes[merged[m].take].words[merged[m].index];
		if (hideDeleted && word.deleted && m !== editing) continue;
		// 范围内后面的字并进编辑框，不单独显示
		if (editing >= 0 && m > editing && m <= editTo) continue;
		visibleWords++;
		const text = word.text;
		if (previous && !isCjk(previous.slice(-1)) && !isCjk(text.charAt(0)) && !/^[，。！？、,.!?;:]/.test(text)) {
			parts.push(" ");
		}
		previous = text;
		if (m === editing) {
			// 选几个字改几个字；选得长（一句以上）用多行框。回车保存，Esc 放弃
			const long = editText.length > 16;
			const keys = (event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
				if (event.key === "Enter" && !event.shiftKey) {
					event.preventDefault();
					onEdit(m, event.currentTarget.value);
				}
				if (event.key === "Escape") onEdit(m, null);
				event.stopPropagation();
			};
			parts.push(
				long ? (
					<textarea
						key={m}
						className="word-edit multi"
						defaultValue={editText}
						autoFocus
						rows={Math.min(8, Math.ceil(editText.length / 28) + 1)}
						onKeyDown={keys}
						onBlur={(event) => onEdit(m, event.currentTarget.value)}
					/>
				) : (
					<input
						key={m}
						className="word-edit"
						defaultValue={editText}
						autoFocus
						size={Math.max(2, editText.length + 1)}
						onKeyDown={keys}
						onBlur={(event) => onEdit(m, event.currentTarget.value)}
					/>
				),
			);
			continue;
		}
		let className = "w";
		if (word.deleted) className += word.filler ? " del fill" : " del";
		else if (word.filler) className += " fill";
		if (hitSet?.has(m)) className += m === activeHit ? " hit-current" : " hit";
		if (m >= selFrom && m <= selTo) className += " sel";
		const other = merged[m].track !== paragraph.track;
		if (other) {
			className += " aside";
			if (merged[m - 1]?.track !== merged[m].track) className += " aside-start";
			if (merged[m + 1]?.track !== merged[m].track) className += " aside-end";
		}
		parts.push(
			<span key={m} data-m={m} className={className} style={other ? ({ "--aside": colors[merged[m].track] } as React.CSSProperties) : undefined}>
				{text}
			</span>,
		);
	}
	if (visibleWords === 0 && markers.length === 0) return null;
	return (
		<div className="para" data-p={pIndex}>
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
	return merged.slice(from, to + 1).map((word) => [word.take, word.index]);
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
	const trackColors = useMemo(() => project.tracks.map((track) => trackColor(project, track)), [project]);
	const inkIndex = useMemo(
		() =>
			buildInkIndex(
				merged.map((m) => ({
					start: m.start,
					end: m.end,
					deleted: wordOf(project, m).deleted,
				})),
				groups,
			),
		[groups, merged, project],
	);
	/** 正在修改的合并字范围；from 为 -1 表示没在改 */
	const [editRange, setEditRange] = useState({ from: -1, to: -1 });
	const editing = editRange.from;
	const setEditing = (index: number) => setEditRange({ from: index, to: index });
	const container = useRef<HTMLDivElement>(null);
	const pillRef = useRef<HTMLDivElement>(null);
	const pillBodyRef = useRef<HTMLDivElement>(null);
	const wordNodesRef = useRef<Array<HTMLElement | null>>([]);
	const paraNodesRef = useRef<Array<HTMLElement | null>>([]);
	const activeWordElRef = useRef<HTMLElement | null>(null);
	const activeWordIdxRef = useRef(-1);
	const curParaRef = useRef(-1);
	const readCountRef = useRef(0);
	const leapFlipRef = useRef(false);
	const sampleRef = useRef({ time: 0, speed: 1, playing: false, receivedAt: 0 });
	const followerRef = useRef<InkFollower | null>(null);
	const dragging = useRef(false);
	const downAt = useRef<{ index: number; shift: boolean } | null>(null);
	const latest = useRef({ merged, timeline, follow });
	latest.current = { merged, timeline, follow };

	// Trigger inline editing when parent presses 'C' on a selected word.
	useEffect(() => {
		if (editTrigger > 0 && selection) {
			setEditRange({ from: Math.min(selection.anchor, selection.focus), to: Math.max(selection.anchor, selection.focus) });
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

	const placeBlock = useCallback((word: number, leap: boolean) => {
		const el = container.current;
		const pill = pillRef.current;
		const body = pillBodyRef.current;
		if (!el || !pill) return;
		const span = word >= 0 ? wordNodesRef.current[word] : null;
		if (!span) {
			pill.style.opacity = "0";
			return;
		}
		// 先读几何坐标再写样式，避免同帧强制重排
		const sr = span.getBoundingClientRect();
		const cr = el.getBoundingClientRect();
		const sl = el.scrollLeft;
		const st = el.scrollTop;
		if (latest.current.follow && playback.get().playing) {
			if (sr.top < cr.top + 40 || sr.bottom > cr.bottom - 40) {
				const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
				span.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
			}
		}
		const x = sr.left - cr.left + sl - 3;
		const y = sr.top - cr.top + st - 1;
		const w = Math.max(8, sr.width + 6);
		const h = Math.max(12, sr.height + 2);
		pill.style.opacity = "1";
		pill.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
		pill.style.width = `${w.toFixed(1)}px`;
		pill.style.height = `${h.toFixed(1)}px`;
		if (leap && body) {
			leapFlipRef.current = !leapFlipRef.current;
			body.classList.remove("leap-a", "leap-b");
			body.classList.add(leapFlipRef.current ? "leap-a" : "leap-b");
		}
	}, []);

	if (!followerRef.current) {
		const surface: InkSurface = {
			block(word, leap) {
				placeBlock(word, leap);
			},
			word(next) {
				if (activeWordElRef.current) {
					activeWordElRef.current.classList.remove("ink-now");
					activeWordElRef.current.style.removeProperty("--ink-fill");
				}
				activeWordIdxRef.current = next;
				const nextEl = next >= 0 ? (wordNodesRef.current[next] ?? null) : null;
				if (nextEl) nextEl.classList.add("ink-now");
				activeWordElRef.current = nextEl;
			},
			frontier(next) {
				const paras = paraNodesRef.current;
				if (curParaRef.current >= 0 && curParaRef.current !== next) {
					paras[curParaRef.current]?.classList.remove("ink-cur");
				}
				const targetRead = next < 0 ? 0 : Math.min(next, paras.length);
				if (targetRead > readCountRef.current) {
					for (let p = readCountRef.current; p < targetRead; p++) paras[p]?.classList.add("ink-read");
				} else if (targetRead < readCountRef.current) {
					for (let p = targetRead; p < readCountRef.current; p++) paras[p]?.classList.remove("ink-read");
				}
				readCountRef.current = targetRead;
				if (next >= 0 && next < paras.length) {
					const el = paras[next];
					if (el) {
						el.classList.remove("ink-read");
						el.classList.add("ink-cur");
					}
					curParaRef.current = next;
				} else {
					curParaRef.current = -1;
				}
			},
			progress(value) {
				activeWordElRef.current?.style.setProperty("--ink-fill", `${value}%`);
			},
			mode(mode: InkMode) {
				if (pillRef.current) pillRef.current.dataset.mode = mode;
			},
		};
		followerRef.current = new InkFollower(inkIndex, surface);
	}

	// 文稿/视图/字体变化后一次扫描建立 O(1) DOM 索引并对齐高亮
	useLayoutEffect(() => {
		const el = container.current;
		const words = new Array<HTMLElement | null>(inkIndex.count).fill(null);
		const paras = new Array<HTMLElement | null>(groups.length).fill(null);
		if (el) {
			for (const node of el.querySelectorAll<HTMLElement>("[data-m]")) {
				const idx = Number(node.dataset.m);
				if (idx >= 0 && idx < words.length) words[idx] = node;
			}
			for (const node of el.querySelectorAll<HTMLElement>("[data-p]")) {
				node.classList.remove("ink-read", "ink-cur");
				const idx = Number(node.dataset.p);
				if (idx >= 0 && idx < paras.length) paras[idx] = node;
			}
		}
		if (activeWordElRef.current) {
			activeWordElRef.current.classList.remove("ink-now");
			activeWordElRef.current.style.removeProperty("--ink-fill");
		}
		wordNodesRef.current = words;
		paraNodesRef.current = paras;
		activeWordElRef.current = null;
		activeWordIdxRef.current = -1;
		curParaRef.current = -1;
		readCountRef.current = 0;
		const status = playback.get();
		sampleRef.current = { time: status.time, speed: status.speed || 1, playing: status.playing, receivedAt: performance.now() };
		followerRef.current?.reset(inkIndex);
		followerRef.current?.update(outputToSession(latest.current.timeline, status.time), status.playing);
	}, [inkIndex, groups.length, hideDeleted, editing, fontFamily, fontSize]);

	// 时间轴剪辑范围变化时同步一次位置
	useEffect(() => {
		const status = playback.get();
		if (!status.playing) {
			followerRef.current?.update(outputToSession(timeline, status.time), false);
		}
	}, [timeline]);

	// 播放中走 rAF + 倍速外推；暂停时停掉循环，零空转
	useEffect(() => {
		let frame = 0;
		const tick = (now: number) => {
			const sample = sampleRef.current;
			if (!sample.playing) {
				frame = 0;
				return;
			}
			const out = extrapolate(sample.time, sample.speed, true, sample.receivedAt, now);
			followerRef.current?.update(outputToSession(latest.current.timeline, out), true);
			frame = requestAnimationFrame(tick);
		};
		const sync = () => {
			const s = playback.get();
			sampleRef.current = { time: s.time, speed: s.speed || 1, playing: s.playing, receivedAt: performance.now() };
			if (s.playing) {
				if (!frame) frame = requestAnimationFrame(tick);
			} else {
				if (frame) {
					cancelAnimationFrame(frame);
					frame = 0;
				}
				followerRef.current?.update(outputToSession(latest.current.timeline, s.time), false);
			}
		};
		const stop = playback.subscribe(sync);
		sync();
		return () => {
			stop();
			if (frame) cancelAnimationFrame(frame);
		};
	}, []);

	// 窗口或侧栏宽度变化导致换行时，重算底色块位置
	useEffect(() => {
		const el = container.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(() => {
			if (activeWordIdxRef.current >= 0) placeBlock(activeWordIdxRef.current, false);
		});
		observer.observe(el);
		return () => observer.disconnect();
	}, [placeBlock]);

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

	/** 保存修改：新文字放进范围内第一个字，其余字清空（时间位置不变，剪辑不受影响） */
	const edit = (_index: number, text: string | null) => {
		const range = editRange;
		setEditing(-1);
		if (text === null || range.from < 0) return;
		const words = merged.slice(range.from, range.to + 1);
		if (words.length === 0) return;
		const value = text.replace(/\s*\n\s*/g, "").trim();
		const original = words.map((word) => wordOf(project, word).text).join("");
		if (!value || value === original) return;
		const patch = new Map(words.map((word, position) => [`${word.take}:${word.index}`, position === 0 ? value : ""]));
		commit({
			...project,
			takes: project.takes.map((item, takeIndex) => ({
				...item,
				words: item.words.map((w, i) => {
					const next = patch.get(`${takeIndex}:${i}`);
					return next === undefined ? w : { ...w, text: next };
				}),
			})),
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
			<div className="ink-pill" ref={pillRef} data-mode="still" aria-hidden="true">
				<div
					className="ink-pill-body"
					ref={pillBodyRef}
					onAnimationEnd={() => pillBodyRef.current?.classList.remove("leap-a", "leap-b")}
				/>
			</div>
			{groups.map((paragraph, pIndex) => {
				const track = project.tracks[paragraph.track];
				const inside = selTo >= paragraph.from && selFrom < paragraph.to;
				return (
					<ParagraphView
						key={`${paragraph.track}-${merged[paragraph.from].take}-${merged[paragraph.from].index}`}
						pIndex={pIndex}
						paragraph={paragraph}
						merged={merged}
						takes={project.takes}
						track={track}
						color={trackColor(project, track)}
						colors={trackColors}
						start={sessionToOutput(timeline, merged[paragraph.from].start)}
						selFrom={inside ? selFrom : -1}
						selTo={inside ? selTo : -2}
						editing={editing >= paragraph.from && editing < paragraph.to ? editing : -1}
						editTo={editRange.to}
						editText={editing >= paragraph.from && editing < paragraph.to ? merged.slice(editRange.from, editRange.to + 1).map((word) => wordOf(project, word).text).join("") : ""}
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
