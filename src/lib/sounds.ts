/**
 * [INPUT]: 依赖 react 的 useCallback、useEffect、useState；依赖 lib/api 的 listSoundboardPads 与 SoundboardPadInfo
 * [OUTPUT]: 导出 padKey（第几格对应哪个数字键）与 useSoundPads（读 10 格音效，含用户改的名字与自定义音频标记）
 * [POS]: 录制台「音效」条与设置页「音效」共用的数据入口。10 格依次对应快捷键 1–9、0；格子与内置音由后端 sfx.rs 定义，名字与音频可在设置里换
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useCallback, useEffect, useState } from "react";
import { api, type SoundboardPadInfo } from "./api";

/** 第 index 格（从 0 起）的快捷键：1–9，第 10 格是 0 */
export function padKey(index: number): string {
	return index === 9 ? "0" : String(index + 1);
}

export function useSoundPads() {
	const [pads, setPads] = useState<SoundboardPadInfo[]>([]);
	const refresh = useCallback(() => {
		api.listSoundboardPads().then(setPads).catch(() => undefined);
	}, []);
	useEffect(refresh, [refresh]);
	return { pads, refresh };
}
