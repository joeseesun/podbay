/**
 * [INPUT]: 依赖 lib/api 的 InputDevice、SourceSpec 类型
 * [OUTPUT]: 导出 channelLabel、addSourceTo、splitStereo、canSplit、MirrorWatch（两条音轨声音一样的检测）
 * [POS]: 录制台「音源」的纯函数。双发射器无线麦（大疆 DJI Mic、RODE Wireless 等）的接收器是一台双声道设备：
 *        立体声模式下发射器 1 进左声道、发射器 2 进右声道。一台设备两条音轨必须各取一个声道，
 *        「全部声道混合」+「通道 1」会让两条音轨都录到同一个人
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { InputDevice, SourceSpec } from "./api";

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

/**
 * 有几支麦就配几条音轨：
 * - 外接麦优先，电脑自带麦只在没有别的麦时用；虚拟声卡（会议内录）与蓝牙耳机不自动加
 * - 双声道设备（无线麦接收器）拆成左右两条，各录一个发射器；更多声道的声卡按声道各一条，最多 4 条
 * - 上次用过的组合在设备都还在时原样恢复
 */
export function autoSources(devices: InputDevice[], remembered: SourceSpec[] | null): SourceSpec[] {
	const names = new Set(devices.map((device) => device.name));
	if (remembered?.length && remembered.every((source) => names.has(source.device))) return remembered;
	const real = devices.filter((device) => !device.isVirtual && !device.isBluetooth);
	const external = real.filter((device) => !BUILTIN.test(device.name));
	const picked = external.length > 0 ? external : real.length > 0 ? real.slice(0, 1) : devices.slice(0, 1);
	// 默认设备排在最前，主持人用它
	picked.sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
	const out: SourceSpec[] = [];
	for (const device of picked) {
		const channels = device.channels >= 2 && !BUILTIN.test(device.name) ? [...Array(Math.min(device.channels, 4)).keys()] : [null];
		for (const channel of channels) {
			if (out.length >= 4) break;
			out.push({ device: device.name, channel, name: speaker(out.length), gainDb: 0, muted: false });
		}
	}
	return out;
}

/** 准备录音时新插上的麦：按 autoSources 的规则给它配音轨，接在已有音源后面；电脑自带麦、虚拟声卡、蓝牙不自动加 */
export function withNewDevices(sources: SourceSpec[], appeared: InputDevice[]): SourceSpec[] {
	const fresh = appeared.filter((device) => !device.isVirtual && !device.isBluetooth && !BUILTIN.test(device.name) && !sources.some((s) => s.device === device.name));
	if (fresh.length === 0) return sources;
	const out = [...sources];
	for (const device of fresh) {
		const channels = device.channels >= 2 ? [...Array(Math.min(device.channels, 4)).keys()] : [null];
		for (const channel of channels) {
			if (out.length >= 6) break;
			out.push({ device: device.name, channel, name: speaker(out.length), gainDb: 0, muted: false });
		}
	}
	return out;
}
