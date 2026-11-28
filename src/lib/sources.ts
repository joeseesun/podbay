/**
 * [INPUT]: 依赖 lib/api 的 InputDevice、SourceSpec 类型
 * [OUTPUT]: 导出 channelLabel、addSourceTo、splitStereo、canSplit、MirrorWatch（两条音轨声音一样的检测）、
 *           autoSources / withNewDevices / liveChannels / monoDevices / isExternalMic（按「听一下」的结果配音轨）
 * [POS]: 录制台「音源」的纯函数。双发射器无线麦（大疆 DJI Mic、RODE Wireless 等）的接收器是一台双声道设备：
 *        立体声模式下发射器 1 进左声道、发射器 2 进右声道。一台设备两条音轨必须各取一个声道，
 *        「全部声道混合」+「通道 1」会让两条音轨都录到同一个人。系统报的声道数不可信（有的接收器报 4 个），
 *        所以自动配音轨前先经 probe_input_channels 听一下：静音的声道、和前面一模一样的声道都不单独成轨
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { ChannelProbe, InputDevice, SourceSpec } from "./api";

/** 双声道设备按无线麦的习惯称呼，多声道声卡按编号 */
export function channelLabel(device: InputDevice, channel: number): string {
	if (device.channels === 2) return channel === 0 ? "左声道 · 发射器 1" : "右声道 · 发射器 2";
	return `输入通道 ${channel + 1}`;
}

/** 一条音源占着一台多声道设备的「全部声道混合」，而这台设备没有别的音源：可以拆成左右两条 */
export function canSplit(sources: SourceSpec[], index: number, devices: InputDevice[]): boolean {
	const source = sources[index];
	const device = devices.find((item) => item.name === source?.device);
	return Boolean(source && device && device.channels >= 2 && source.channel === null && sources.filter((item) => item.device === source.device).length === 1);
}

/** 把一条「混合」音源拆成左右两条：原来那条取左声道，新加一条取右声道 */
export function splitStereo(sources: SourceSpec[], index: number, guestName = "嘉宾"): SourceSpec[] {
	const source = sources[index];
	const next = sources.map((item, at) => (at === index ? { ...item, channel: 0 } : item));
	next.splice(index + 1, 0, { device: source.device, channel: 1, name: guestName, gainDb: 0, muted: false });
	return next;
}

/** 「+ 添加音源」：优先把能拆的双声道设备拆开；否则找第一个还没用过的设备或声道 */
export function addSourceTo(sources: SourceSpec[], devices: InputDevice[]): SourceSpec[] {
	const splittable = sources.findIndex((_, index) => canSplit(sources, index, devices));
	if (splittable >= 0) return splitStereo(sources, splittable, sources.length === 1 ? "嘉宾" : `嘉宾 ${sources.length}`);
	const used = new Set(sources.map((source) => `${source.device}#${source.channel}`));
	for (const device of devices) {
		const options = device.channels > 1 ? [...Array(device.channels).keys()] : [null];
		for (const channel of options) {
			if (!used.has(`${device.name}#${channel}`) && !used.has(`${device.name}#null`)) {
				return [...sources, { device: device.name, channel, name: device.isVirtual ? "远程嘉宾" : `嘉宾 ${sources.length}`, gainDb: 0, muted: false }];
			}
		}
	}
	return [...sources, { device: devices[0]?.name ?? "", channel: null, name: `嘉宾 ${sources.length}`, gainDb: 0, muted: false }];
}

/* ============================== 两条音轨声音一样 ============================== */

const ACTIVE_DB = -45;
const SAME_DB = 1.5;
/** 连续这么多次电平几乎相同（约 3 秒）才报，偶尔重合不算 */
const STREAK = 30;

const toDb = (level: number) => 20 * Math.log10(Math.max(level, 1e-6));

/** 同一台设备上的两条音轨，有人说话时电平几乎一样 → 接收器多半在单声道模式，两条录的是同一份混音 */
export class MirrorWatch {
	private streaks = new Map<string, number>();

	/** 喂一帧电平（0–1 线性），返回电平一直一样的那一对音源下标 */
	push(sources: SourceSpec[], levels: number[]): [number, number] | null {
		let found: [number, number] | null = null;
		for (let a = 0; a < sources.length; a++) {
			for (let b = a + 1; b < sources.length; b++) {
				if (sources[a].device !== sources[b].device) continue;
				const key = `${a}-${b}`;
				const [da, db] = [toDb(levels[a] ?? 0), toDb(levels[b] ?? 0)];
				const active = da > ACTIVE_DB && db > ACTIVE_DB;
				if (!active) continue;
				const streak = Math.abs(da - db) < SAME_DB ? (this.streaks.get(key) ?? 0) + 1 : 0;
				this.streaks.set(key, streak);
				if (streak >= STREAK) found = [a, b];
			}
		}
		return found;
	}

	reset() {
		this.streaks.clear();
	}
}

/* ============================== 进录制台时自动配音源 ============================== */

const BUILTIN = /macbook|built-?in|内建|内置|imac|studio display/i;

function speaker(index: number): string {
	return index === 0 ? "主持人" : index === 1 ? "嘉宾" : `嘉宾 ${index}`;
}

/** 值得自动加音轨的设备：外接、不是虚拟声卡、不是蓝牙耳机 */
export function isExternalMic(device: InputDevice): boolean {
	return !device.isVirtual && !device.isBluetooth && !BUILTIN.test(device.name);
}

/** 设备听过之后要录哪些声道：null 表示整台设备一条（单声道设备）；空数组表示整台都没声音，不加音轨 */
export function liveChannels(device: InputDevice, probe: ChannelProbe[] | undefined): Array<number | null> {
	if (device.channels < 2) return [null];
	// 没听成就按系统声道数，最多两条（多数无线麦接收器就是左右两路）
	if (!probe || probe.length === 0) return [...Array(Math.min(device.channels, 2)).keys()];
	if (probe.every((channel) => channel.silent)) return [];
	return probe.filter((channel) => !channel.silent && channel.sameAs === null).map((channel) => channel.index).slice(0, 4);
}

/** 听出来左右完全一样的设备：无线麦接收器多半在单声道模式 */
export function monoDevices(probes: Record<string, ChannelProbe[]>): string[] {
	return Object.entries(probes)
		.filter(([, probe]) => probe.some((channel) => channel.sameAs !== null))
		.map(([name]) => name);
}

function tracksFor(devices: InputDevice[], probes: Record<string, ChannelProbe[]>, start: number, limit: number): SourceSpec[] {
	const out: SourceSpec[] = [];
	for (const device of devices) {
		for (const channel of liveChannels(device, probes[device.name])) {
			if (start + out.length >= limit) return out;
			out.push({ device: device.name, channel, name: speaker(start + out.length), gainDb: 0, muted: false });
		}
	}
	return out;
}

/**
 * 有几支麦就配几条音轨：
 * - 外接麦优先，电脑自带麦只在没有别的麦时用；虚拟声卡与蓝牙耳机不自动加
 * - 多声道设备先「听一下」（probes）：整台静音的跳过，完全一样的声道合成一条，有声音的声道各一条
 * - 上次用过的组合在设备都还在、也都有声音时原样恢复
 */
export function autoSources(devices: InputDevice[], remembered: SourceSpec[] | null, probes: Record<string, ChannelProbe[]> = {}): SourceSpec[] {
	const names = new Set(devices.map((device) => device.name));
	const audible = (name: string) => !(probes[name]?.length && probes[name].every((channel) => channel.silent));
	if (remembered?.length && remembered.every((source) => names.has(source.device) && audible(source.device))) return remembered;
	const external = devices.filter(isExternalMic).sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
	const fromExternal = tracksFor(external, probes, 0, 4);
	if (fromExternal.length > 0) return fromExternal;
	const fallback = devices.find((device) => !device.isVirtual && !device.isBluetooth) ?? devices[0];
	return fallback ? [{ device: fallback.name, channel: null, name: speaker(0), gainDb: 0, muted: false }] : [];
}

/** 准备录音时新插上的麦：听过之后按同样规则配音轨，接在已有音源后面 */
export function withNewDevices(sources: SourceSpec[], appeared: InputDevice[], probes: Record<string, ChannelProbe[]> = {}): SourceSpec[] {
	const fresh = appeared.filter((device) => isExternalMic(device) && !sources.some((s) => s.device === device.name));
	if (fresh.length === 0) return sources;
	const added = tracksFor(fresh, probes, sources.length, 6);
	return added.length > 0 ? [...sources, ...added] : sources;
}
