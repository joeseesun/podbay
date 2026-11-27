import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { api, errorText, type Project, type ProjectView, type Timeline } from "./api";

const HISTORY_LIMIT = 200;
const COALESCE_MS = 1200;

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

/** The open project with undo history. Every change is sent to the backend;
 * while a save is in flight only the newest pending state is sent next. */
export function useProject(initial: ProjectView): ProjectHandle {
	const [project, setProject] = useState(initial.project);
	const [timeline, setTimeline] = useState(initial.timeline);
	const [error, setError] = useState<string | null>(null);
	const [, rerender] = useReducer((value: number) => value + 1, 0);
	const current = useRef(initial.project);
	const past = useRef<Project[]>([]);
	const future = useRef<Project[]>([]);
	const lastKey = useRef<{ key: string; at: number } | null>(null);
	const sending = useRef(false);
	const queued = useRef<Project | null>(null);

	useEffect(() => {
		current.current = initial.project;
		past.current = [];
		future.current = [];
		setProject(initial.project);
		setTimeline(initial.timeline);
	}, [initial]);

	const send = useCallback(async (next: Project) => {
		queued.current = next;
		if (sending.current) return;
		sending.current = true;
		while (queued.current) {
			const payload = queued.current;
			queued.current = null;
			try {
				const result = await api.updateProject(payload);
				if (!queued.current) setTimeline(result);
				setError(null);
			} catch (failure) {
				setError(errorText(failure));
			}
		}
		sending.current = false;
	}, []);

	const commit = useCallback(
		(next: Project, options?: { coalesce?: string; record?: boolean }) => {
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
			void send(next);
			rerender();
		},
		[send],
	);

	const undo = useCallback(() => {
		const previous = past.current.pop();
		if (!previous) return;
		future.current.push(current.current);
		current.current = previous;
		lastKey.current = null;
		setProject(previous);
		void send(previous);
		rerender();
	}, [send]);

	const redo = useCallback(() => {
		const next = future.current.pop();
		if (!next) return;
		past.current.push(current.current);
		current.current = next;
		lastKey.current = null;
		setProject(next);
		void send(next);
		rerender();
	}, [send]);

	const replace = useCallback((view: ProjectView) => {
		if (view.project.id !== current.current.id) return;
		queued.current = null;
		past.current.push(current.current);
		if (past.current.length > HISTORY_LIMIT) past.current.shift();
		future.current = [];
		current.current = view.project;
		lastKey.current = null;
		setProject(view.project);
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
