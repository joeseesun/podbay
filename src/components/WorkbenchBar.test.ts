import { describe, expect, it } from "vitest";
import { type BarFacts, deriveBar } from "./WorkbenchBar";

const noop = () => undefined;
const actions = { importVoice: noop, transcribe: noop, cancelTranscribe: noop, review: noop, publish: noop, exportAudio: noop };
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
};

describe("deriveBar", () => {
	it("剪辑台按阶段依次给出唯一主动作", () => {
		expect(deriveBar({ ...base, voiceTracks: 0 }, actions).primary?.label).toBe("导入音频");
		expect(deriveBar(base, actions).primary?.label).toBe("转写文稿");
		expect(deriveBar({ ...base, transcribing: 43 }, actions)).toMatchObject({ status: "转写 43%", primary: { label: "取消" } });
		expect(deriveBar({ ...base, transcribed: true, pending: 27 }, actions)).toMatchObject({ status: "27 条建议待审", primary: { label: "开始审阅" } });
		expect(deriveBar({ ...base, transcribed: true, trimmed: 192 }, actions)).toMatchObject({ status: "已精简 03:12", primary: { label: "去发布" } });
	});
	it("录制台不在标题栏放主动作；发布台在成片页时不重复导出按钮", () => {
		expect(deriveBar({ ...base, stage: "record", recording: true }, actions)).toEqual({ status: "正在录音", primary: null });
		expect(deriveBar({ ...base, stage: "publish", onAudioItem: true }, actions).primary).toBeNull();
		expect(deriveBar({ ...base, stage: "publish" }, actions).primary?.label).toBe("导出成片");
	});
});
