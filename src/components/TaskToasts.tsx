/**
 * [INPUT]: 依赖 lib/api 的 cancelTask；依赖 lib/stores 的 tasks；依赖 lib/notify 的 notices
 * [OUTPUT]: 导出 TaskToasts，右下角统一渲染后台任务进度与操作结果吐司
 * [POS]: 全局反馈层的唯一视图（DESIGN.md §3.4），由 App 挂载一次。正在跑的任务并成一张「正在处理」卡；完成即消失（结果由调用方一句话说明）；
 *        失败单独留着；普通消息只显示最新一条，错误全部保留。流水线（kind = pipeline）只在失败时出吐司，进度在标题栏
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect } from "react";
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

/** 正在跑的任务并成一张卡：一行一个任务（名字、说明、进度、取消） */
function ActivityCard({ running }: { running: TaskEvent[] }) {
	return (
		<div className="toast activity" role="status" aria-live="polite">
			<div className="toast-head">
				<strong>正在处理{running.length > 1 ? ` ${running.length} 项` : ""}</strong>
			</div>
			<ul className="activity-list">
				{running.map((task) => (
					<li key={task.id}>
						<div className="activity-line">
							<span className="activity-name">{KIND_LABEL[task.kind] ?? task.kind}</span>
							<span className="muted activity-msg">{task.message}</span>
							<span className="mono activity-pct">{Math.round(task.progress * 100)}%</span>
							<button type="button" className="link" onClick={() => void api.cancelTask(task.id)}>
								取消
							</button>
						</div>
						<div className="progress" aria-hidden>
							<div style={{ width: `${Math.max(2, task.progress * 100)}%` }} />
						</div>
					</li>
				))}
			</ul>
		</div>
	);
}

/** 失败的任务单独留着，直到关掉 */
function FailedToast({ task }: { task: TaskEvent }) {
	return (
		<div className="toast error" role="alert">
			<div className="toast-head">
				<strong>{KIND_LABEL[task.kind] ?? task.kind}没成功</strong>
			</div>
			{task.error && <div className="toast-message error-text">{task.error}</div>}
			<div className="toast-actions">
				<button type="button" className="link" onClick={() => dismissTask(task.id)}>
					关闭
				</button>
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
	const running = list.filter((task) => task.status === "running");
	const failed = list.filter((task) => task.status === "error");
	// 完成与取消的任务不留吐司：剪辑台会用一句话说明结果，避免一完成就弹两条
	useEffect(() => {
		for (const task of list) if (task.status === "done" || task.status === "cancelled") dismissTask(task.id);
	}, [list]);
	// 消息只显示最新一条（错误例外，全部保留到关掉或超时）
	const latest = messages.filter((notice) => notice.kind !== "error").slice(-1);
	const errors = messages.filter((notice) => notice.kind === "error");
	if (running.length === 0 && failed.length === 0 && latest.length === 0 && errors.length === 0) return null;
	return (
		<div className="toasts">
			{running.length > 0 && <ActivityCard running={running} />}
			{failed.map((task) => (
				<FailedToast key={task.id} task={task} />
			))}
			{[...errors, ...latest].map((notice) => (
				<NoticeToast key={notice.id} notice={notice} />
			))}
		</div>
	);
}
