/**
 * [INPUT]: 依赖 lib/sounds 的 padKey、useSoundPads；依赖 Icons
 * [OUTPUT]: 导出 SoundboardBar：录制台底部的「音效」条
 * [POS]: RecordStudio 底部的即时音效：10 格对应快捷键 1–9、0，录音时按下即播放并写入「音效」音乐轨，不录音时按下试听。
 *        换名字、换成自己的音频都在设置 › 音效，这里只负责触发，保持干净
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect, useState } from "react";
import { padKey, useSoundPads } from "../lib/sounds";
import { IconMusic, IconSettings } from "./Icons";

interface Props {
	open?: boolean;
	recording: boolean;
	cueCount: number;
	onTrigger: (padId: string, label: string) => void;
	/** 打开设置 › 音效 */
	onManage?: () => void;
}

export function SoundboardBar({ open: visible = true, recording, cueCount, onTrigger, onManage }: Props) {
	const [flashing, setFlashing] = useState<string | null>(null);
	const { pads } = useSoundPads();

	const fire = (id: string, label: string) => {
		setFlashing(id);
		onTrigger(id, label);
		setTimeout(() => setFlashing((cur) => (cur === id ? null : cur)), 320);
	};

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.metaKey || event.ctrlKey || event.altKey) return;
			const el = event.target as HTMLElement | null;
			if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) return;
			const index = pads.findIndex((_, i) => padKey(i) === event.key);
			if (index < 0) return;
			event.preventDefault();
			fire(pads[index].id, pads[index].name);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	});

	if (!visible) return null;

	return (
		<div className="soundboard-bar" role="toolbar" aria-label="音效">
			<span className="sb-title small-text">
				<IconMusic size={13} />
				音效
				{recording && cueCount > 0 && <span className="badge ok">已写入 {cueCount}</span>}
			</span>
			<div className="sb-pads">
				{pads.map((pad, index) => (
					<button
						key={pad.id}
						type="button"
						className={`sb-pad${flashing === pad.id ? " active" : ""}`}
						onClick={() => fire(pad.id, pad.name)}
						title={recording ? `按 ${padKey(index)} 播放「${pad.name}」并写进「音效」轨` : `按 ${padKey(index)} 试听「${pad.name}」`}
					>
						<kbd>{padKey(index)}</kbd>
						<span>{pad.name}</span>
						{pad.custom && <span className="sb-custom-dot" title="用的是你自己的音频" />}
					</button>
				))}
			</div>
			{onManage && !recording && (
				<button type="button" className="ghost small icon-btn sb-manage" onClick={onManage} title="改名字、换成自己的音频">
					<IconSettings size={13} /> 管理
				</button>
			)}
		</div>
	);
}
