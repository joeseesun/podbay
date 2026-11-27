/**
 * [INPUT]: 依赖 react；依赖 lib/api 的 Project、Timeline 类型；依赖 lib/timeline 的 sessionToOutput 与 mergedWords 结果；依赖 Icons
 * [OUTPUT]: 导出 useTranscriptSearch 钩子、TranscriptSearch 类型与 TranscriptSearchBar 组件
 * [POS]: 剪辑台文稿的查找与替换。从 Editor 抽出：钩子持有查询、命中与光标，组件只负责搜索条外观
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useCallback, useMemo, useRef, useState } from "react";
import type { Project, Timeline } from "../lib/api";
import { type mergedWords, sessionToOutput } from "../lib/timeline";
import { IconSearch, IconX } from "./Icons";

interface Options {
	project: Project;
	timeline: Timeline;
	merged: ReturnType<typeof mergedWords>;
	seek: (output: number) => void;
	commit: (project: Project) => void;
	say: (text: string) => void;
}

export function useTranscriptSearch({ project, timeline, merged, seek, commit, say }: Options) {
	const [open, setOpen] = useState(false);
	const [query, setQueryRaw] = useState("");
	const [replaceText, setReplaceText] = useState("");
	const [hitCursor, setHitCursor] = useState(0);
	const inputRef = useRef<HTMLInputElement>(null);

	const setQuery = useCallback((value: string) => {
		setQueryRaw(value);
		setHitCursor(0);
	}, []);

	const searchMatches = useMemo(() => {
		const q = query.trim().toLowerCase();
		if (!q || merged.length === 0) return { spans: [] as Array<[number, number]>, set: null as Set<number> | null };
		const spans: Array<[number, number]> = [];
		const set = new Set<number>();
		for (let i = 0; i < merged.length; i++) {
			let joined = "";
			for (let j = i; j < merged.length && joined.length < q.length + 12; j++) {
				joined += project.tracks[merged[j].track].words[merged[j].index].text.toLowerCase();
				if (joined.includes(q)) {
					spans.push([i, j]);
					for (let k = i; k <= j; k++) set.add(k);
					i = j;
					break;
				}
				if (joined.length >= q.length && !q.startsWith(joined[0])) break;
			}
		}
		return { spans, set };
	}, [merged, project.tracks, query]);

	const safeHitCursor = searchMatches.spans.length > 0 ? hitCursor % searchMatches.spans.length : -1;
	const activeHitWord = safeHitCursor >= 0 ? searchMatches.spans[safeHitCursor][0] : -1;

	const jumpHit = useCallback(
		(delta: number) => {
			const count = searchMatches.spans.length;
			if (count === 0) return;
			const next = (safeHitCursor + delta + count) % count;
			setHitCursor(next);
			const word = merged[searchMatches.spans[next][0]];
			if (word) seek(sessionToOutput(timeline, word.start));
		},
		[merged, safeHitCursor, searchMatches.spans, seek, timeline],
	);

	const replaceMatches = useCallback(
		(all: boolean) => {
			const q = query.trim();
			if (!q || searchMatches.spans.length === 0) return;
			const targets = all ? searchMatches.spans : [searchMatches.spans[Math.max(0, safeHitCursor)]];
			const nextTracks = project.tracks.map((track) => ({ ...track, words: [...track.words] }));
			let replaced = 0;
			for (const [from, to] of targets) {
				const first = merged[from];
				const fullText = merged
					.slice(from, to + 1)
					.map((m) => nextTracks[m.track].words[m.index].text)
					.join("");
				const idx = fullText.toLowerCase().indexOf(q.toLowerCase());
				if (idx < 0) continue;
				nextTracks[first.track].words[first.index] = {
					...nextTracks[first.track].words[first.index],
					text: fullText.slice(0, idx) + replaceText + fullText.slice(idx + q.length),
				};
				for (let k = from + 1; k <= to; k++) {
					const item = merged[k];
					nextTracks[item.track].words[item.index] = { ...nextTracks[item.track].words[item.index], text: "" };
				}
				replaced++;
			}
			if (replaced > 0) {
				commit({ ...project, tracks: nextTracks });
				say(`已替换 ${replaced} 处「${q}」→「${replaceText}」。`);
			}
		},
		[commit, merged, project, replaceText, safeHitCursor, say, searchMatches.spans, query],
	);

	const show = useCallback(() => {
		setOpen(true);
		requestAnimationFrame(() => inputRef.current?.focus());
	}, []);
	const hide = useCallback(() => setOpen(false), []);
	const toggle = useCallback(() => {
		setOpen((value) => !value);
		requestAnimationFrame(() => inputRef.current?.focus());
	}, []);

	return {
		open,
		show,
		hide,
		toggle,
		query,
		setQuery,
		replaceText,
		setReplaceText,
		inputRef,
		hits: searchMatches.set,
		activeHit: activeHitWord,
		count: searchMatches.spans.length,
		cursor: safeHitCursor,
		jump: jumpHit,
		replace: replaceMatches,
	};
}

export type TranscriptSearch = ReturnType<typeof useTranscriptSearch>;

export function TranscriptSearchBar({ search }: { search: TranscriptSearch }) {
	return (
		<div className="search-bar">
			<IconSearch size={14} className="muted" />
			<input
				ref={search.inputRef}
				value={search.query}
				onChange={(event) => {
					search.setQuery(event.target.value);
				}}
				onKeyDown={(event) => {
					if (event.key === "Enter") {
						event.preventDefault();
						search.jump(event.shiftKey ? -1 : 1);
					} else if (event.key === "Escape") {
						search.hide();
					}
				}}
				placeholder="搜索逐字稿关键词…"
			/>
			<span className="muted small-text mono">
				{search.count > 0 ? `${search.cursor + 1}/${search.count}` : "0"}
			</span>
			<button type="button" className="ghost small" disabled={search.count === 0} onClick={() => search.jump(-1)}>
				上一个
			</button>
			<button type="button" className="ghost small" disabled={search.count === 0} onClick={() => search.jump(1)}>
				下一个
			</button>
			<input value={search.replaceText} onChange={(event) => search.setReplaceText(event.target.value)} placeholder="替换为…" />
			<button type="button" className="secondary small" disabled={search.count === 0} onClick={() => search.replace(false)}>
				替换
			</button>
			<button type="button" className="secondary small" disabled={search.count === 0} onClick={() => search.replace(true)}>
				全部替换
			</button>
			<button type="button" className="ghost icon" onClick={() => search.hide()} aria-label="关闭搜索">
				<IconX size={14} />
			</button>
		</div>
	);
}
