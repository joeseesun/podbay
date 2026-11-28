/**
 * [INPUT]: 依赖 lib/api 的 InputDevice 与 SourceSpec 类型
 * [OUTPUT]: 导出 rememberInputs、saveInput、savedInput、pickInput 与 PickedInput 类型
 * [POS]: 每位说话人用哪支麦的唯一记录处。按音轨名记（主持人、嘉宾……），跨节目沿用：
 *        录制台开录时每一路写回各自的名字；剪辑台补录前按行名取，录音按钮旁的菜单改了也写回这里。
 *        设备名只在这台电脑有意义，所以存本机 localStorage，不进节目文件。
 *        pickInput 是纯函数：记的设备拔了就退回主麦、再退回系统默认麦，并说出退回了，不悄悄换
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { InputDevice, SourceSpec } from "./api";

const INPUTS = "studio.inputs";
/** 旧版只记了一支主麦；读进来当主麦用 */
const LEGACY_MAIN = "studio.lastSource";
/** 主麦：没有按名字记过的行用它 */
const MAIN = "\u0000main";

type InputMap = Record<string, SourceSpec>;

function load(): InputMap {
	try {
		const map = JSON.parse(localStorage.getItem(INPUTS) ?? "{}") as InputMap;
		if (!map[MAIN]) {
			const legacy = localStorage.getItem(LEGACY_MAIN);
			if (legacy) map[MAIN] = JSON.parse(legacy) as SourceSpec;
		}
		return map;
	} catch {
		return {};
	}
}

function store(map: InputMap) {
	try {
		localStorage.setItem(INPUTS, JSON.stringify(map));
	} catch {
		// 存不下就算了：下次退回主麦或系统默认麦
	}
}

/** 录制台开录时调用：每一路按名字记下，第一路同时是主麦 */
export function rememberInputs(sources: SourceSpec[]) {
	if (sources.length === 0) return;
	const map = load();
	for (const source of sources) if (source.name.trim()) map[source.name.trim()] = { ...source, muted: false };
	map[MAIN] = { ...sources[0], muted: false };
	store(map);
}

/** 剪辑台菜单改了某一行的麦：只记这一行 */
export function saveInput(name: string, source: SourceSpec) {
	const map = load();
	map[name.trim() || MAIN] = { ...source, muted: false };
	store(map);
}

/** 这一行记过的麦；没记过给主麦；都没有给 null */
export function savedInput(name: string | null | undefined): SourceSpec | null {
	const map = load();
	return (name && map[name.trim()]) || map[MAIN] || null;
}

export interface PickedInput {
	source: SourceSpec;
	/** 记的设备这会儿不在，退回了别的麦：说给用户听 */
	missing: string | null;
}

/**
 * 按记录在当前设备里挑一支麦。声道和录音音量只在同一台设备上沿用；
 * 声道号超出设备声道数（换了接收器）就改回全部声道混合
 */
export function pickInput(devices: InputDevice[], saved: SourceSpec | null, name: string): PickedInput | null {
	const fallback = devices.find((item) => item.isDefault) ?? devices[0];
	const device = devices.find((item) => item.name === saved?.device) ?? fallback;
	if (!device) return null;
	const same = saved?.device === device.name;
	const channel = same && saved.channel !== null && saved.channel < device.channels ? saved.channel : null;
	return {
		source: { device: device.name, channel, name, gainDb: same ? saved.gainDb : 0, muted: false },
		missing: saved && !same ? saved.device : null,
	};
}
