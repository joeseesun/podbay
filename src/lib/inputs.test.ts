import { beforeEach, describe, expect, it } from "vitest";
import type { InputDevice, SourceSpec } from "./api";
import { pickInput, rememberInputs, saveInput, savedInput } from "./inputs";

const dev = (name: string, channels = 1, isDefault = false): InputDevice => ({
	name,
	channels,
	sampleRate: 48000,
	isDefault,
	isBluetooth: false,
	isVirtual: false,
});
const src = (device: string, name: string, channel: number | null = null, gainDb = 0): SourceSpec => ({
	device,
	channel,
	name,
	gainDb,
	muted: false,
});

const memory = new Map<string, string>();
beforeEach(() => {
	memory.clear();
	globalThis.localStorage = {
		getItem: (key: string) => memory.get(key) ?? null,
		setItem: (key: string, value: string) => void memory.set(key, value),
		removeItem: (key: string) => void memory.delete(key),
		clear: () => memory.clear(),
		key: () => null,
		length: 0,
	} as Storage;
});

describe("记住每位说话人的麦", () => {
	it("录制台每一路按名字记，第一路是主麦", () => {
		rememberInputs([src("DJI Mic", "主持人", 0, 3), src("DJI Mic", "嘉宾", 1, -2)]);
		expect(savedInput("嘉宾")).toMatchObject({ channel: 1, gainDb: -2 });
		expect(savedInput("主持人")).toMatchObject({ channel: 0, gainDb: 3 });
		expect(savedInput("没记过的人")).toMatchObject({ name: "主持人" });
	});

	it("剪辑台改一行只改这一行", () => {
		rememberInputs([src("A", "主持人"), src("B", "嘉宾")]);
		saveInput("嘉宾", src("C", "嘉宾", null, 5));
		expect(savedInput("嘉宾")?.device).toBe("C");
		expect(savedInput("主持人")?.device).toBe("A");
	});

	it("旧版只记的主麦照样读得到", () => {
		memory.set("studio.lastSource", JSON.stringify(src("Old", "主持人")));
		expect(savedInput("嘉宾")?.device).toBe("Old");
	});
});

describe("pickInput", () => {
	const devices = [dev("MacBook 麦克风", 1, true), dev("DJI Mic", 2)];

	it("同一台设备沿用声道和音量，名字用这一行的", () => {
		expect(pickInput(devices, src("DJI Mic", "主持人", 1, 4), "嘉宾")).toEqual({
			source: src("DJI Mic", "嘉宾", 1, 4),
			missing: null,
		});
	});

	it("记的设备拔了：退回默认麦，声道音量清零，并说出来", () => {
		expect(pickInput(devices, src("RODE", "主持人", 1, 6), "主持人")).toEqual({
			source: src("MacBook 麦克风", "主持人"),
			missing: "RODE",
		});
	});

	it("声道号超出设备声道数就改回全部混合", () => {
		expect(pickInput([dev("X", 2)], src("X", "a", 3), "a")?.source.channel).toBeNull();
	});

	it("没有记录用默认麦，没有设备给 null", () => {
		expect(pickInput(devices, null, "主持人")).toEqual({ source: src("MacBook 麦克风", "主持人"), missing: null });
		expect(pickInput([], null, "主持人")).toBeNull();
	});
});
