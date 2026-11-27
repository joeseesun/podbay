/**
 * [INPUT]: 依赖 @tauri-apps/plugin-dialog、lib/api（SoundboardPadInfo）与 Icons
 * [OUTPUT]: 导出 SoundboardBar 内置 6 键可自定义播客音效垫组件
 * [POS]: RecordStudio 底部的即时音效触发条，支持快捷键 1–6、自定义替换本地音频并写入独立音乐轨
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";
import { api, errorText } from "../lib/api";
import { IconMusic, IconUpload } from "./Icons";

export const SOUNDBOARD_PADS: Array<{ id: string; key: string; label: string }> = [
	{ id: "intro", key: "1", label: "开场和弦" },
	{ id: "transition", key: "2", label: "转场拨弦" },
	{ id: "chime", key: "3", label: "重点叮咚" },
	{ id: "applause", key: "4", label: "掌声鼓励" },
	{ id: "sting", key: "5", label: "轻快提示" },
	{ id: "woodblock", key: "6", label: "木鱼敲点" },
];

const SFX_EXTS = ["wav", "mp3", "m4a", "aac", "flac", "ogg", "aiff"];

interface Props {
	open?: boolean;
	recording: boolean;
	cueCount: number;
	onTrigger: (padId: string, label: string) => void;
	onNotice?: (message: string) => void;
}

export function SoundboardBar({ open: visible = true, recording, cueCount, onTrigger, onNotice }: Props) {
	const [flashing, setFlashing] = useState<string | null>(null);
	const [customMap, setCustomMap] = useState<Record<string, boolean>>({});

	const refreshPads = () => {
		api
			.listSoundboardPads()
			.then((list) => {
				const next: Record<string, boolean> = {};
				for (const item of list) next[item.id] = item.custom;
				setCustomMap(next);
			})
			.catch(() => undefined);
	};

	useEffect(refreshPads, []);

	const fire = (id: string, label: string) => {
		setFlashing(id);
		onTrigger(id, label);
		setTimeout(() => setFlashing((cur) => (cur === id ? null : cur)), 320);
	};

	const customizePad = async (padId: string, label: string, reset = false) => {
		try {
			if (reset) {
				await api.setSoundboardPad(padId, null);
				refreshPads();
				onNotice?.(`「${label}」已恢复内置音效。`);
				return;
			}
			const picked = await open({
				multiple: false,
				filters: [{ name: "音效音频", extensions: SFX_EXTS }],
			});
			if (typeof picked !== "string") return;
			await api.setSoundboardPad(padId, picked);
			refreshPads();
			onNotice?.(`已为「${label}」绑定自定义音频，所有节目通用。`);
		} catch (failure) {
			onNotice?.(errorText(failure));
		}
	};

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.metaKey || event.ctrlKey || event.altKey) return;
			const el = event.target as HTMLElement | null;
			if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) return;
			const pad = SOUNDBOARD_PADS.find((item) => item.key === event.key);
			if (!pad) return;
			event.preventDefault();
			fire(pad.id, pad.label);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	});

	if (!visible) return null;

	return (
		<div className="soundboard-bar" role="toolbar" aria-label="快捷音效垫">
			<span className="sb-title small-text">
				<IconMusic size={13} />
				音效垫
				{recording && cueCount > 0 && <span className="badge ok">已写入 {cueCount}</span>}
			</span>
			<div className="sb-pads">
				{SOUNDBOARD_PADS.map((pad) => {
					const isCustom = Boolean(customMap[pad.id]);
					return (
						<div key={pad.id} className="sb-pad-wrap">
							<button
								type="button"
								className={`sb-pad${flashing === pad.id ? " active" : ""}`}
								onClick={() => fire(pad.id, pad.label)}
								onContextMenu={(event) => {
									event.preventDefault();
									if (!recording) void customizePad(pad.id, pad.label, isCustom);
								}}
								title={
									recording
										? `按 ${pad.key} 播放「${pad.label}」并自动写入独立「音效垫」音乐轨`
										: `按 ${pad.key} 试听「${pad.label}」${isCustom ? "（已自定义，右键恢复默认）" : "（点右侧图标可替换自定义音频）"}`
								}
							>
								<kbd>{pad.key}</kbd>
								<span>{pad.label}</span>
								{isCustom && <span className="sb-custom-dot" title="已绑定自定义音频" />}
							</button>
							{!recording && (
								<button
									type="button"
									className="sb-edit-btn"
									onClick={() => void customizePad(pad.id, pad.label, false)}
									title={`为「${pad.label}」替换自定义片头/音效文件`}
									aria-label={`替换 ${pad.label} 音效`}
								>
									<IconUpload size={11} />
								</button>
							)}
						</div>
					);
				})}
			</div>
			<span className="muted small-text sb-hint">
				{recording ? "触发即写入「音效垫」轨" : "按 1–6 试听 · 支持替换自定义片头/音效"}
			</span>
		</div>
	);
}
