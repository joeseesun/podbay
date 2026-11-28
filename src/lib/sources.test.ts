import { describe, expect, it } from "vitest";
import type { InputDevice, SourceSpec } from "./api";
import { addSourceTo, autoSources, canSplit, channelLabel, MirrorWatch, monoDevices, withNewDevices } from "./sources";

const dji: InputDevice = { name: "DJI MIC 3", channels: 2, sampleRate: 48000, isDefault: true, isBluetooth: false, isVirtual: false };
const mac: InputDevice = { name: "MacBook", channels: 1, sampleRate: 48000, isDefault: false, isBluetooth: false, isVirtual: false };
const host: SourceSpec = { device: "DJI MIC 3", channel: null, name: "主持人", gainDb: 0, muted: false };

describe("音源", () => {
	it("adding a second source on a stereo receiver splits left and right", () => {
		const next = addSourceTo([host], [dji, mac]);
		expect(next.map((s) => [s.name, s.device, s.channel])).toEqual([
			["主持人", "DJI MIC 3", 0],
			["嘉宾", "DJI MIC 3", 1],
		]);
		expect(canSplit(next, 0, [dji])).toBe(false);
	});

	it("mono devices just add the next unused device", () => {
		const next = addSourceTo([{ ...host, device: "MacBook" }], [mac, dji]);
		expect(next[1]).toMatchObject({ device: "DJI MIC 3", channel: 0 });
	});

	it("labels receiver channels by transmitter", () => {
		expect(channelLabel(dji, 1)).toBe("右声道 · 发射器 2");
	});

	it("flags two sources whose levels stay identical", () => {
		const watch = new MirrorWatch();
		const pair: SourceSpec[] = [{ ...host, channel: 0 }, { ...host, channel: 1 }];
		let hit = null;
		for (let i = 0; i < 40; i++) hit = watch.push(pair, [0.2, 0.21]) ?? hit;
		expect(hit).toEqual([0, 1]);
		const other = new MirrorWatch();
		let miss = null;
		for (let i = 0; i < 40; i++) miss = other.push(pair, [0.2, i % 2 ? 0.02 : 0.2]) ?? miss;
		expect(miss).toBeNull();
	});
});

describe("autoSources", () => {
	const virt: InputDevice = { name: "BlackHole", channels: 2, sampleRate: 48000, isDefault: false, isBluetooth: false, isVirtual: true };
	it("one track per transmitter on a stereo receiver, built-in mic left out", () => {
		const out = autoSources([{ ...mac, name: "MacBook Pro 麦克风", isDefault: true }, { ...dji, isDefault: false }, virt], null);
		expect(out.map((s) => [s.name, s.device, s.channel])).toEqual([
			["主持人", "DJI MIC 3", 0],
			["嘉宾", "DJI MIC 3", 1],
		]);
	});

	it("falls back to the built-in mic as one track", () => {
		expect(autoSources([{ ...mac, name: "MacBook Pro 麦克风", channels: 3 }], null)).toEqual([
			{ device: "MacBook Pro 麦克风", channel: null, name: "主持人", gainDb: 0, muted: false },
		]);
	});

	it("restores the remembered layout while its devices are connected", () => {
		const remembered: SourceSpec[] = [{ ...host, channel: 1, name: "我" }];
		expect(autoSources([dji], remembered)).toBe(remembered);
		expect(autoSources([mac], remembered)[0].device).toBe("MacBook");
	});
});

describe("withNewDevices", () => {
	it("plugging in a receiver adds one track per transmitter", () => {
		const start: SourceSpec[] = [{ device: "MacBook", channel: null, name: "主持人", gainDb: 0, muted: false }];
		expect(withNewDevices(start, [dji]).map((s) => [s.name, s.channel])).toEqual([
			["主持人", null],
			["嘉宾", 0],
			["嘉宾 2", 1],
		]);
		expect(withNewDevices(start, [{ ...mac, name: "MacBook Pro 麦克风" }])).toBe(start);
	});
});

describe("listening before adding tracks", () => {
	const probe = (silent: boolean[], same: Array<number | null> = []) => silent.map((s, index) => ({ index, peakDb: s ? -120 : -40, silent: s, sameAs: same[index] ?? null }));
	const remote: InputDevice = { name: "MiRemoteV 2ch", channels: 2, sampleRate: 48000, isDefault: false, isBluetooth: false, isVirtual: false };
	const rx: InputDevice = { ...dji, name: "Wireless Mic Rx", channels: 4 };

	it("a silent virtual card gets no tracks; a 4-channel receiver keeps only its live channels", () => {
		const out = autoSources([rx, mac, remote], null, { "Wireless Mic Rx": probe([false, false, true, true]), "MiRemoteV 2ch": probe([true, true]) });
		expect(out.map((s) => [s.name, s.device, s.channel])).toEqual([
			["主持人", "Wireless Mic Rx", 0],
			["嘉宾", "Wireless Mic Rx", 1],
		]);
	});

	it("identical left and right (mono mode) become one track", () => {
		const probes = { "DJI MIC 3": probe([false, false], [null, 0]) };
		expect(autoSources([dji], null, probes).map((s) => s.channel)).toEqual([0]);
		expect(monoDevices(probes)).toEqual(["DJI MIC 3"]);
	});

	it("a remembered layout on a now-silent device is not restored", () => {
		const remembered: SourceSpec[] = [{ ...host, device: "MiRemoteV 2ch" }];
		expect(autoSources([remote, dji], remembered, { "MiRemoteV 2ch": probe([true, true]) })[0].device).toBe("DJI MIC 3");
	});
});
