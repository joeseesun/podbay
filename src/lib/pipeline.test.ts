import { describe, expect, it } from "vitest";
import type { PipelineRecord, PipelineStep, PipelineStepId, PipelineStepStatus } from "./api";
import { pipelineFacts } from "./pipeline";

const IDS: PipelineStepId[] = ["align", "repair", "transcribe", "trim", "package"];

function record(statuses: PipelineStepStatus[], active: boolean): PipelineRecord {
	const steps: PipelineStep[] = IDS.map((id, index) => ({
		id,
		status: statuses[index] ?? "pending",
		startedAt: null,
		finishedAt: null,
		message: statuses[index] === "failed" ? "转写失败：缺少模型" : "",
		summary: null,
		rerun: false,
	}));
	return { version: 1, active, steps, edits: [], askLikely: false, updatedAt: "" };
}

describe("pipelineFacts", () => {
	it("没有记录或已跑完时不占标题栏", () => {
		expect(pipelineFacts(null, null)).toBeNull();
		expect(pipelineFacts(record(["done", "skipped", "done", "done", "skipped"], false), null)).toBeNull();
	});
	it("正在跑的步骤带序号与进度", () => {
		expect(pipelineFacts(record(["done", "skipped", "running"], true), 0.426)).toMatchObject({
			state: "running",
			label: "转写",
			index: 3,
			total: 5,
			progress: 43,
		});
	});
	it("两步之间显示下一步，不显示进度", () => {
		expect(pipelineFacts(record(["done", "skipped"], true), null)).toMatchObject({ step: "transcribe", progress: null });
	});
	it("失败与取消停在那一步并带原因", () => {
		expect(pipelineFacts(record(["done", "skipped", "failed"], false), null)).toMatchObject({
			state: "failed",
			step: "transcribe",
			message: "转写失败：缺少模型",
		});
		expect(pipelineFacts(record(["done", "cancelled"], false), null)).toMatchObject({ state: "cancelled", step: "repair" });
	});
});
