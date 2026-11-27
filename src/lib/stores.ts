/**
 * [INPUT]: 依赖 @tauri-apps/api/event 的 listen；依赖 react 的 useSyncExternalStore
 * [OUTPUT]: 导出 Store 类、useStore、playback、tasks 与 pipelines 存储、onTask、startEventBridges、dismissTask
 * [POS]: 前端唯一的轻量状态原语与后端事件桥。notify、theme、commands 都建立在 Store 之上
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { listen } from "@tauri-apps/api/event";
import { useSyncExternalStore } from "react";
import type { PipelineEvent, PipelineRecord, PlaybackStatus, TaskEvent } from "./api";

type Listener = () => void;

export class Store<T> {
	private listeners = new Set<Listener>();
	constructor(private value: T) {}
	get = () => this.value;
	set = (value: T) => {
		this.value = value;
		for (const listener of this.listeners) listener();
	};
	subscribe = (listener: Listener) => {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	};
}

export function useStore<T>(store: Store<T>): T {
	return useSyncExternalStore(store.subscribe, store.get, store.get);
}

export const playback = new Store<PlaybackStatus>({ time: 0, playing: false, duration: 0, speed: 1, levelL: 0, levelR: 0 });
export const tasks = new Store<TaskEvent[]>([]);
/** 节目 id → 一键成片流水线的最新记录（后端 "pipeline" 事件推送） */
export const pipelines = new Store<Record<string, PipelineRecord>>({});

export function setPipeline(projectId: string, record: PipelineRecord) {
	pipelines.set({ ...pipelines.get(), [projectId]: record });
}

type TaskHandler = (event: TaskEvent) => void;
const taskHandlers = new Set<TaskHandler>();

export function onTask(handler: TaskHandler): () => void {
	taskHandlers.add(handler);
	return () => {
		taskHandlers.delete(handler);
	};
}

let started = false;

export function startEventBridges() {
	if (started) return;
	started = true;
	void listen<PlaybackStatus>("playback", (event) => playback.set(event.payload));
	void listen<PipelineEvent>("pipeline", (event) => setPipeline(event.payload.projectId, event.payload.record));
	void listen<TaskEvent>("task", (event) => {
		const task = event.payload;
		const others = tasks.get().filter((item) => item.id !== task.id);
		tasks.set([...others, task]);
		for (const handler of taskHandlers) handler(task);
		if (task.status === "done" || task.status === "cancelled") {
			setTimeout(() => tasks.set(tasks.get().filter((item) => item.id !== task.id)), 4000);
		}
	});
}

export function dismissTask(id: string) {
	tasks.set(tasks.get().filter((item) => item.id !== id));
}

export function runningTask(projectId: string, kind: string, trackId?: string): TaskEvent | undefined {
	return tasks
		.get()
		.find(
			(task) =>
				task.status === "running" &&
				task.projectId === projectId &&
				task.kind === kind &&
				(trackId === undefined || task.trackId === trackId),
		);
}

/** Resolves with the task's result when the backend reports it finished. */
export function awaitTask(id: string): Promise<unknown> {
	return new Promise((resolve, reject) => {
		const existing = tasks.get().find((task) => task.id === id && task.status !== "running");
		const settle = (task: TaskEvent) => {
			if (task.status === "done") resolve(task.result);
			else if (task.status === "cancelled") reject(new Error("已取消"));
			else reject(new Error(task.error ?? "任务失败"));
		};
		if (existing) {
			settle(existing);
			return;
		}
		const stop = onTask((task) => {
			if (task.id !== id || task.status === "running") return;
			stop();
			settle(task);
		});
	});
}
