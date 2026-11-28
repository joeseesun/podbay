/**
 * [INPUT]: 依赖 @tauri-apps/plugin-dialog 的 open；依赖 lib/api 的音效命令与 errorText；依赖 lib/sounds 的 padKey、useSoundPads；依赖 SettingsControls 的 Block；依赖 Icons
 * [OUTPUT]: 导出 SettingsSounds 分区组件
 * [POS]: 设置页「音效」分区：管理录制台 10 格音效（快捷键 1–9、0）。每格可改名、试听、换成自己的音频（任意常见格式，转成 wav 存到本机）、恢复内置。
 *        所有节目通用；不进后端 Settings，名字与音频由 record_commands 存在数据目录的 soundboard/ 下
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { open } from "@tauri-apps/plugin-dialog";
import { useState } from "react";
import { api, errorText } from "../lib/api";
import { padKey, useSoundPads } from "../lib/sounds";
import { IconPlay, IconRefresh, IconUpload } from "./Icons";
import { Block } from "./SettingsControls";

const AUDIO_EXTS = ["wav", "mp3", "m4a", "aac", "flac", "ogg", "aiff"];

export function SettingsSounds() {
	const { pads, refresh } = useSoundPads();
	const [error, setError] = useState<string | null>(null);
	const run = async (work: () => Promise<unknown>) => {
		setError(null);
		try {
			await work();
			refresh();
		} catch (failure) {
			setError(errorText(failure));
		}
	};
	const upload = (padId: string) =>
		run(async () => {
			const picked = await open({ multiple: false, filters: [{ name: "音频", extensions: AUDIO_EXTS }] });
			if (typeof picked === "string") await api.setSoundboardPad(padId, picked);
		});

	return (
		<Block title="音效" desc="录音时按数字键 1–9、0 播放，并自动写进「音效」音轨。每一格都能改名字，或换成你自己的片头、笑声、口头禅。">
			{error && <p className="s-callout error">{error}</p>}
			<ul className="sound-list">
				{pads.map((pad, index) => (
					<li key={pad.id} className="sound-row">
						<kbd>{padKey(index)}</kbd>
						<input
							className="sound-name"
							defaultValue={pad.name}
							aria-label={`第 ${padKey(index)} 格的名字`}
							placeholder={pad.builtinName}
							onBlur={(event) => {
								const name = event.currentTarget.value.trim();
								if (name !== pad.name) void run(() => api.setSoundboardName(pad.id, name || null));
							}}
							onKeyDown={(event) => {
								if (event.key === "Enter") event.currentTarget.blur();
							}}
						/>
						<span className="muted small-text sound-source">{pad.custom ? "你的音频" : "内置"}</span>
						<button type="button" className="ghost icon" title="试听" aria-label={`试听${pad.name}`} onClick={() => void api.previewSoundboard(pad.id)}>
							<IconPlay size={13} />
						</button>
						<button type="button" className="ghost small icon-btn" title="换成自己的音频文件" onClick={() => void upload(pad.id)}>
							<IconUpload size={13} /> 换音频
						</button>
						<button
							type="button"
							className="ghost icon"
							title="恢复内置的声音与名字"
							aria-label={`恢复${pad.name}`}
							disabled={!pad.custom && pad.name === pad.builtinName}
							onClick={() =>
								void run(async () => {
									await api.setSoundboardPad(pad.id, null);
									await api.setSoundboardName(pad.id, null);
								})
							}
						>
							<IconRefresh size={13} />
						</button>
					</li>
				))}
			</ul>
		</Block>
	);
}
