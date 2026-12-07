/**
 * [INPUT]: 依赖 react 状态原语与 lib/api 的 updateProject / patchProject / Project / ProjectPatch / ProjectView / Timeline
 * [OUTPUT]: 导出 ProjectHandle、computeProjectPatch 与 useProject（带结构共享的轻量撤销栈 + 增量 Patch IPC + 120ms 连续拖动防抖合并）
 * [POS]: 剪辑台项目状态唯一承载层。字词删改与音轨调参自动降级为百字节级 patch_project 增量 IPC，仅复杂变更回退全量 update_project
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { api, errorText, type Project, type ProjectPatch, type ProjectView, type Take, type Timeline } from "./api";

const HISTORY_LIMIT = 120;
const COALESCE_MS = 1200;
const SAVE_DEBOUNCE_MS = 120;

export interface ProjectHandle {
	project: Project;
	timeline: Timeline;
	commit: (next: Project, options?: { coalesce?: string; record?: boolean }) => void;
	undo: () => void;
	redo: () => void;
	canUndo: boolean;
	canRedo: boolean;
	replace: (view: ProjectView) => void;
	error: string | null;
}

/** 未修改的 Take 复用旧对象引用，让 120 步撤销历史共享沉重的 words 数组而非重复占用 JS 堆 */
function shareUnchangedTakes(prev: Project, next: Project): Project {
	if (prev.takes === next.takes || prev.takes.length !== next.takes.length) return next;
	let reused = false;
	const takes: Take[] = next.takes.map((take, idx) => {
		const old = prev.takes[idx];
		if (
			old &&
			old !== take &&
			old.id === take.id &&
			old.words === take.words &&
			old.asset === take.asset &&
			old.enhancedAsset === take.enhancedAsset &&
			old.repairedAsset === take.repairedAsset &&
			old.duration === take.duration &&
			old.name === take.name &&
			old.language === take.language &&
			old.enhanceReport === take.enhanceReport
		) {
			reused = true;
			return old;
		}
		return take;
	});
	return reused ? { ...next, takes } : next;
}

/** 若仅有字词删除态变化或仅音轨列表变化，生成轻量增量 Patch 避免全量序列化逐字稿；否则返回 null 回退全量发送 */
export function computeProjectPatch(prev: Project, next: Project): ProjectPatch | null {
	if (prev.id !== next.id) return null;
	if (
		prev.name !== next.name ||
		prev.showId !== next.showId ||
		prev.script !== next.script ||
		prev.showNotes !== next.showNotes ||
		prev.coverCopy !== next.coverCopy ||
		prev.manualCuts !== next.manualCuts ||
		prev.masterGainDb !== next.masterGainDb ||
		prev.pauseRule !== next.pauseRule ||
		prev.markers !== next.markers
	) {
		return null;
	}

	// 1. 仅 tracks 变化、takes 完全未动（音轨音量/静音/倍速/片段移动裁剪）
	if (prev.takes === next.takes && prev.tracks !== next.tracks) {
		return { kind: "tracks", tracks: next.tracks };
	}

	// 2. 仅 takes[t].words[i].deleted 变化（文稿删字/恢复，播客剪辑最高频操作）
	if (prev.tracks === next.tracks && prev.takes.length === next.takes.length) {
		const changes: Array<[number, number, boolean]> = [];
		for (let t = 0; t < prev.takes.length; t++) {
			const a = prev.takes[t];
			const b = next.takes[t];
			if (a === b) continue;
			if (
				a.id !== b.id ||
				a.name !== b.name ||
				a.asset !== b.asset ||
				a.enhancedAsset !== b.enhancedAsset ||
				a.repairedAsset !== b.repairedAsset ||
				a.enhanceReport !== b.enhanceReport ||
				a.duration !== b.duration ||
				a.language !== b.language ||
				a.words.length !== b.words.length
			) {
				return null;
			}
			for (let i = 0; i < a.words.length; i++) {
				const wa = a.words[i];
				const wb = b.words[i];
				if (wa === wb) continue;
				if (wa.text !== wb.text || wa.start !== wb.start || wa.end !== wb.end || wa.filler !== wb.filler) {
					return null;
				}
				if (wa.deleted !== wb.deleted) {
					changes.push([t, i, wb.deleted]);
				}
			}
		}
		if (changes.length > 0 && changes.length <= 2000) {
			return { kind: "wordsDeleted", changes };
		}
	}

	return null;
}

/** The open project with structural-sharing undo history and fine-grained Patch IPC. */
export function useProject(initial: ProjectView): ProjectHandle {
	const [project, setProject] = useState(initial.project);
	const [timeline, setTimeline] = useState(initial.timeline);
	const [error, setError] = useState<string | null>(null);
	const [, rerender] = useReducer((value: number) => value + 1, 0);
	const current = useRef(initial.project);
	const synced = useRef(initial.project);
	const past = useRef<Project[]>([]);
	const future = useRef<Project[]>([]);
	const lastKey = useRef<{ key: string; at: number } | null>(null);
	const sending = useRef(false);
	const queued = useRef<Project | null>(null);
	const flushTimer = useRef<number | null>(null);

	const flush = useCallback(async (next: Project) => {
		if (flushTimer.current !== null) {
			window.clearTimeout(flushTimer.current);
			flushTimer.current = null;
		}
		queued.current = next;
		if (sending.current) return;
		sending.current = true;
		while (queued.current) {
			const payload = queued.current;
			queued.current = null;
			try {
				const delta = computeProjectPatch(synced.current, payload);
				const result = delta
					? await api.patchProject(payload.id, delta)
					: await api.updateProject(payload);
				synced.current = payload;
				if (!queued.current) setTimeline(result);
				setError(null);
			} catch (failure) {
				setError(errorText(failure));
			}
		}
		sending.current = false;
	}, []);

	const scheduleSend = useCallback(
		(next: Project, defer: boolean) => {
			if (!defer) {
				void flush(next);
				return;
			}
			if (flushTimer.current !== null) window.clearTimeout(flushTimer.current);
			flushTimer.current = window.setTimeout(() => {
				flushTimer.current = null;
				void flush(current.current);
			}, SAVE_DEBOUNCE_MS);
		},
		[flush],
	);

	useEffect(() => {
		current.current = initial.project;
		synced.current = initial.project;
		past.current = [];
		future.current = [];
		setProject(initial.project);
		setTimeline(initial.timeline);
		return () => {
			if (flushTimer.current !== null) {
				window.clearTimeout(flushTimer.current);
				flushTimer.current = null;
				const latest = current.current;
				const delta = computeProjectPatch(synced.current, latest);
				const req = delta ? api.patchProject(latest.id, delta) : api.updateProject(latest);
				void req.catch(() => undefined);
			}
		};
	}, [initial]);

	const commit = useCallback(
		(rawNext: Project, options?: { coalesce?: string; record?: boolean }) => {
			const next = shareUnchangedTakes(current.current, rawNext);
			const now = Date.now();
			const key = options?.coalesce;
			const merge = key !== undefined && lastKey.current?.key === key && now - lastKey.current.at < COALESCE_MS;
			if (options?.record !== false && !merge) {
				past.current.push(current.current);
				if (past.current.length > HISTORY_LIMIT) past.current.shift();
				future.current = [];
			}
			lastKey.current = key ? { key, at: now } : null;
			current.current = next;
			setProject(next);
			scheduleSend(next, Boolean(key));
			rerender();
		},
		[scheduleSend],
	);

	const undo = useCallback(() => {
		const previous = past.current.pop();
		if (!previous) return;
		future.current.push(current.current);
		current.current = previous;
		lastKey.current = null;
		setProject(previous);
		void flush(previous);
		rerender();
	}, [flush]);

	const redo = useCallback(() => {
		const next = future.current.pop();
		if (!next) return;
		past.current.push(current.current);
		current.current = next;
		lastKey.current = null;
		setProject(next);
		void flush(next);
		rerender();
	}, [flush]);

	const replace = useCallback((view: ProjectView) => {
		if (view.project.id !== current.current.id) return;
		if (flushTimer.current !== null) {
			window.clearTimeout(flushTimer.current);
			flushTimer.current = null;
		}
		queued.current = null;
		past.current.push(current.current);
		if (past.current.length > HISTORY_LIMIT) past.current.shift();
		future.current = [];
		const shared = shareUnchangedTakes(current.current, view.project);
		current.current = shared;
		synced.current = shared;
		lastKey.current = null;
		setProject(shared);
		setTimeline(view.timeline);
		rerender();
	}, []);

	return {
		project,
		timeline,
		commit,
		undo,
		redo,
		canUndo: past.current.length > 0,
		canRedo: future.current.length > 0,
		replace,
		error,
	};
}
