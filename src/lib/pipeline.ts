/**
 * [INPUT]: 依赖 lib/api 的 PipelineRecord、PipelineStepId 类型
 * [OUTPUT]: 导出 STEP_LABEL、PipelineFacts 与 pipelineFacts 纯函数
 * [POS]: 一键成片流水线在前端的读模型。把后端 PipelineRecord 折成标题栏要的一行事实：
 *        正在跑哪一步（第几步 / 共几步 / 进度），或停在哪一步（失败 / 取消）。deriveBar 只读这里的结果
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { PipelineRecord, PipelineStepId } from "./api";

export const STEP_LABEL: Record<PipelineStepId, string> = {
	align: "对齐多轨",
	repair: "声音修复",
	transcribe: "转写",
	trim: "精简",
	package: "包装",
};

export interface PipelineFacts {
	state: "running" | "failed" | "cancelled";
	step: PipelineStepId;
	label: string;
	/** 第几步，从 1 起 */
	index: number;
	total: number;
	/** 当前步骤进度百分比；步骤之间或未知时为 null */
	progress: number | null;
	/** 失败原因与修复方法 */
	message: string;
}

/** progress 是当前步骤后台任务的进度（0–1），没有任务时传 null */
export function pipelineFacts(record: PipelineRecord | null | undefined, progress: number | null): PipelineFacts | null {
	if (!record) return null;
	const steps = record.steps;
	const facts = (at: number, state: PipelineFacts["state"], percent: number | null): PipelineFacts => ({
		state,
		step: steps[at].id,
		label: STEP_LABEL[steps[at].id] ?? steps[at].id,
		index: at + 1,
		total: steps.length,
		progress: percent,
		message: steps[at].message,
	});
	const running = steps.findIndex((step) => step.status === "running");
	if (running >= 0) return facts(running, "running", progress === null ? null : Math.round(progress * 100));
	if (record.active) {
		// 两步之间：下一步还没起任务
		const next = steps.findIndex((step) => step.status !== "done" && step.status !== "skipped");
		return next >= 0 ? facts(next, "running", null) : null;
	}
	const halted = steps.findIndex((step) => step.status === "failed" || step.status === "cancelled");
	if (halted >= 0) return facts(halted, steps[halted].status === "failed" ? "failed" : "cancelled", null);
	return null;
}
