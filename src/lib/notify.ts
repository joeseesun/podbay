/**
 * [INPUT]: 依赖 lib/stores 的 Store
 * [OUTPUT]: 导出 Notice 类型、notices 存储、notify 与 dismissNotice
 * [POS]: 全局唯一的轻量反馈通道（DESIGN.md §3.4）。操作结果与错误都走这里，由 TaskToasts 与后台任务一起渲染在右下角；不再有底部 banner
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { Store } from "./stores";

export interface Notice {
	id: number;
	text: string;
	kind: "info" | "error";
	/** 可撤销操作在吐司里给出一个动作按钮 */
	action?: { label: string; run: () => void };
}

export const notices = new Store<Notice[]>([]);

let seq = 0;

export function dismissNotice(id: number) {
	notices.set(notices.get().filter((item) => item.id !== id));
}

/** 普通结果 4 秒消失；错误停留 8 秒，便于阅读 */
export function notify(text: string, options: { kind?: Notice["kind"]; action?: Notice["action"] } = {}) {
	const notice: Notice = { id: ++seq, text, kind: options.kind ?? "info", action: options.action };
	// 同文案只保留最新一条，避免连点刷屏
	notices.set([...notices.get().filter((item) => item.text !== text), notice].slice(-4));
	window.setTimeout(() => dismissNotice(notice.id), notice.kind === "error" ? 8000 : 4000);
	return notice.id;
}
