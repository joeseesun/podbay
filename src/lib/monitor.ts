/**
 * [INPUT]: 依赖 lib/api 的 setMonitor 与 MonitorMode；依赖 lib/stores 的 Store
 * [OUTPUT]: 导出 monitor 存储、setMonitorMode（选定试听模式）与 holdOriginal（按住 A 临时听原声）
 * [POS]: 前端试听模式的唯一来源。声音面板的三段开关与编辑台的 A 键都经这里调后端 set_monitor。
 *        实际生效的模式 = 按住 A 时为原声，否则为选定模式。换节目时 resetMonitor 让前后端一起回到成片
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { api, type MonitorMode } from "./api";
import { Store } from "./stores";

interface MonitorState {
	projectId: string | null;
	mode: MonitorMode;
	held: boolean;
}

export const monitor = new Store<MonitorState>({ projectId: null, mode: "product", held: false });

let sent: string | null = null;

function apply(next: MonitorState) {
	monitor.set(next);
	if (!next.projectId) return;
	const effective: MonitorMode = next.held ? "original" : next.mode;
	const key = `${next.projectId}:${effective}`;
	if (key === sent) return;
	sent = key;
	void api.setMonitor(next.projectId, effective).catch(() => {
		sent = null;
	});
}

/** 换节目时调用：前后端一起回到成片 */
export function resetMonitor(projectId: string) {
	sent = null;
	apply({ projectId, mode: "product", held: false });
}

export function setMonitorMode(projectId: string, mode: MonitorMode) {
	apply({ ...monitor.get(), projectId, mode });
}

export function holdOriginal(projectId: string, held: boolean) {
	const current = monitor.get();
	if (current.held === held && current.projectId === projectId) return;
	apply({ ...current, projectId, held });
}
