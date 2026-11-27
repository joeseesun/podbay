/**
 * [INPUT]: 依赖 lib/api 的 cancelTask；依赖 lib/stores 的 tasks；依赖 lib/notify 的 notices
 * [OUTPUT]: 导出 TaskToasts，右下角统一渲染后台任务进度与操作结果吐司
 * [POS]: 全局反馈层的唯一视图（DESIGN.md §3.4），由 App 挂载一次。流水线步骤（kind = pipeline）只在失败时出吐司，进度在标题栏
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { api, type TaskEvent } from "../lib/api";
import { dismissNotice, type Notice, notices } from "../lib/notify";
import { dismissTask, tasks, useStore } from "../lib/stores";

const KIND_LABEL: Record<string, string> = {
	import: "导入音频",
	transcribe: "转写",
	review: "AI 精修",
	notes: "生成文案",
	enhance: "声音美化",
	export: "导出",
	model: "下载模型",
	pipeline: "一键整理",
};

function Toast({ task }: { task: TaskEvent }) {
	const label = KIND_LABEL[task.kind] ?? task.kind;
	return (
		<div className={`toast ${task.status}`} role="status">
			<div className="toast-head">
				<strong>{label}</strong>
				<span className="muted">
					{task.status === "running"
						? `${Math.round(task.progress * 100)}%`
						: task.status === "done"
							? "完成"
							: task.status === "cancelled"
								? "已取消"
								: "失败"}
				</span>
			</div>
			{task.status === "running" && (
				<div className="progress" aria-hidden>
					<div style={{ width: `${Math.max(2, task.progress * 100)}%` }} />
				</div>
			)}
			{task.message && task.status === "running" && <div className="toast-message">{task.message}</div>}
			{task.error && <div className="toast-message error-text">{task.error}</div>}
			<div className="toast-actions">
				{task.status === "running" ? (
					<button type="button" className="link" onClick={() => void api.cancelTask(task.id)}>
						取消
					</button>
				) : (
					<button type="button" className="link" onClick={() => dismissTask(task.id)}>
						关闭
					</button>
				)}
			</div>
		</div>
	);
}

function NoticeToast({ notice }: { notice: Notice }) {
	return (
		<div className={`toast notice ${notice.kind}`} role={notice.kind === "error" ? "alert" : "status"}>
			<span className="toast-text">{notice.text}</span>
			{notice.action && (
				<button
					type="button"
					className="link"
					onClick={() => {
						notice.action?.run();
						dismissNotice(notice.id);
					}}
				>
					{notice.action.label}
				</button>
			)}
			<button type="button" className="toast-close" aria-label="关闭" onClick={() => dismissNotice(notice.id)}>
				×
			</button>
		</div>
	);
}

export function TaskToasts() {
	// 流水线的进度在标题栏；这里只留它的失败
	const list = useStore(tasks).filter((task) => task.kind !== "pipeline" || task.status === "error");
	const messages = useStore(notices);
	if (list.length === 0 && messages.length === 0) return null;
	return (
		<div className="toasts">
			{list.map((task) => (
				<Toast key={task.id} task={task} />
			))}
			{messages.map((notice) => (
				<NoticeToast key={notice.id} notice={notice} />
			))}
		</div>
	);
}
