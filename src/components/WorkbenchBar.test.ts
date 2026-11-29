import { describe, expect, it } from "vitest";
import { type BarFacts, deriveBar } from "./WorkbenchBar";

const noop = () => undefined;
const actions = {
	importVoice: noop,
	transcribe: noop,
	cancelTranscribe: noop,
	review: noop,
	publish: noop,
	exportAudio: noop,
	cancelPipeline: noop,
	retryPipeline: noop,
	resumePipeline: noop,
};
const base: BarFacts = {
	stage: "edit",
	recording: false,
	voiceTracks: 2,
	transcribed: false,
	transcribing: null,
	pending: 0,
	trimmed: 0,
	chars: 0,
	outputDuration: 60,
	onAudioItem: false,
	pipeline: null,
};
const step = { step: "transcribe" as const, label: "转写", index: 3, total: 5, message: "" };

describe("deriveBar", () => {
	it("剪辑台常态留白，不与右侧栏和空状态卡片重复放按钮", () => {
		expect(deriveBar({ ...base, voiceTracks: 0 }, actions)).toEqual({ status: "", primary: null });
		expect(deriveBar(base, actions)).toEqual({ status: "", primary: null });
		expect(deriveBar({ ...base, transcribed: true, pending: 27 }, actions)).toEqual({ status: "", primary: null });
		expect(deriveBar({ ...base, transcribed: true, trimmed: 192 }, actions)).toEqual({ status: "", primary: null });
	});
	it("转写与流水线进行中或停住时才显示状态与全局控制", () => {
		expect(deriveBar({ ...base, transcribing: 43 }, actions)).toMatchObject({ status: "转写 43%", primary: { label: "取消" } });
		expect(deriveBar({ ...base, pipeline: { ...step, state: "running", progress: 42 } }, actions)).toMatchObject({
			status: "流水线 3/5 · 转写 42%",
			primary: { label: "取消" },
		});
		expect(deriveBar({ ...base, pipeline: { ...step, state: "running", progress: null } }, actions).status).toBe("流水线 3/5 · 转写");
		expect(deriveBar({ ...base, pipeline: { ...step, state: "failed", progress: null, message: "转写失败：缺模型。到设置下载" } }, actions)).toMatchObject({
			status: "「转写」没跑通",
			detail: "转写失败：缺模型。到设置下载",
			primary: { label: "重试" },
		});
		expect(deriveBar({ ...base, pipeline: { ...step, state: "cancelled", progress: null } }, actions).primary?.label).toBe("继续");
		expect(deriveBar({ ...base, stage: "record", recording: true, pipeline: { ...step, state: "running", progress: 1 } }, actions).status).toBe("正在录音");
	});
	it("录制台未开录与发布台右侧均留白", () => {
		expect(deriveBar({ ...base, stage: "record", recording: false }, actions)).toEqual({ status: "", primary: null });
		expect(deriveBar({ ...base, stage: "record", recording: true }, actions)).toEqual({ status: "正在录音", primary: null });
		expect(deriveBar({ ...base, stage: "publish", onAudioItem: true }, actions)).toEqual({ status: "", primary: null });
		expect(deriveBar({ ...base, stage: "publish" }, actions)).toEqual({ status: "", primary: null });
	});
});
