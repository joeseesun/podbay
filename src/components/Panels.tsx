/**
 * [INPUT]: 依赖 @tauri-apps/plugin-dialog、@tauri-apps/plugin-opener、lib/{api,format,stores,timeline} 与 Icons
 * [OUTPUT]: 导出 EnhancePanel、ExportPanel 与转出的 NotesPanel
 * [POS]: 面板集合。EnhancePanel 装在剪辑台检查器「声音」标签；NotesPanel、ExportPanel 装在发布台。审阅见 ReviewPanel，标记见 OutlinePane
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { save } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useState } from "react";
import { api, type EnhanceOptions, type ExportOptions, type Project, type Timeline } from "../lib/api";
import { clock } from "../lib/format";
import { runningTask, tasks, useStore } from "../lib/stores";
import { isVoice } from "../lib/timeline";
import type { ProjectHandle } from "../lib/useProject";
import { IconDownload, IconFolder } from "./Icons";

export { NotesPanel } from "./NotesPanel";

const ENHANCE_PRESETS: Array<{ id: string; label: string; options: EnhanceOptions }> = [
	{
		id: "standard",
		label: "播客标准",
		options: { denoise: true, strength: 0.85, highpass: true, deess: false, compress: true, normalize: true, targetLufs: -16 },
	},
	{
		id: "noisy",
		label: "嘈杂强降噪",
		options: { denoise: true, strength: 1.0, highpass: true, deess: true, compress: true, normalize: true, targetLufs: -16 },
	},
	{
		id: "natural",
		label: "专业麦轻润色",
		options: { denoise: false, strength: 0.5, highpass: true, deess: false, compress: true, normalize: true, targetLufs: -16 },
	},
];

export function EnhancePanel({
	project,
	commit,
	onError,
}: {
	project: Project;
	commit: ProjectHandle["commit"];
	onError: (error: unknown) => void;
}) {
	const [options, setOptions] = useState<EnhanceOptions>(ENHANCE_PRESETS[0].options);
	const [presetId, setPresetId] = useState("standard");
	useStore(tasks);
	const voices = project.tracks.filter(isVoice);
	const set = (patch: Partial<EnhanceOptions>) => {
		setPresetId("custom");
		setOptions({ ...options, ...patch });
	};
	const run = (trackId: string) => api.enhanceTrack(project.id, trackId, options).catch(onError);
	const setUse = (trackId: string, useEnhanced: boolean) =>
		commit({ ...project, tracks: project.tracks.map((track) => (track.id === trackId ? { ...track, useEnhanced } : track)) });
	const music = project.tracks.filter((track) => track.kind === "music");

	return (
		<div className="panel">
			<p className="muted small-text">
				Studio Sound：RNNoise 降噪、低切防喷、动态压缩与响度均衡。非破坏性处理，随时 A/B 切换原声对比。
			</p>
			<div className="preset-row">
				{ENHANCE_PRESETS.map((preset) => (
					<button
						key={preset.id}
						type="button"
						className={`chip ${presetId === preset.id ? "active" : ""}`}
						onClick={() => {
							setPresetId(preset.id);
							setOptions(preset.options);
						}}
					>
						{preset.label}
					</button>
				))}
			</div>
			<fieldset className="group">
				<legend>人声处理链</legend>
				<label className="inline">
					<input type="checkbox" checked={options.denoise} onChange={(event) => set({ denoise: event.target.checked })} />
					RNNoise 智能降噪
				</label>
				<label className="slider-row">
					<span>降噪强度</span>
					<input
						type="range"
						min={0.3}
						max={1}
						step={0.05}
						disabled={!options.denoise}
						value={options.strength}
						onChange={(event) => set({ strength: Number(event.target.value) })}
					/>
					<span className="value">{Math.round(options.strength * 100)}%</span>
				</label>
				<label className="inline">
					<input type="checkbox" checked={options.highpass} onChange={(event) => set({ highpass: event.target.checked })} />
					80 Hz 高通滤波（去空调/桌面低频）
				</label>
				<label className="inline">
					<input type="checkbox" checked={options.deess} onChange={(event) => set({ deess: event.target.checked })} />
					齿音柔化（De-esser）
				</label>
				<label className="inline">
					<input type="checkbox" checked={options.compress} onChange={(event) => set({ compress: event.target.checked })} />
					动态压缩（让多人音量平稳）
				</label>
				<label className="inline">
					<input type="checkbox" checked={options.normalize} onChange={(event) => set({ normalize: event.target.checked })} />
					目标响度
					<select
						value={options.targetLufs}
						disabled={!options.normalize}
						onChange={(event) => set({ targetLufs: Number(event.target.value) })}
					>
						<option value={-16}>−16 LUFS（播客立体声）</option>
						<option value={-19}>−19 LUFS（播客单声道）</option>
						<option value={-14}>−14 LUFS（视频/B站）</option>
					</select>
				</label>
			</fieldset>
			<button
				type="button"
				className="primary"
				onClick={() => voices.forEach((track) => void run(track.id))}
				disabled={voices.length === 0}
			>
				一键美化全部人声轨
			</button>
			<ul className="track-list">
				{voices.map((track) => {
					const task = runningTask(project.id, "enhance", track.id);
					return (
						<li key={track.id}>
							<div className="grow">
								<strong>{track.name}</strong>
								<div className="muted small-text">
									{task
										? `${task.message || "处理中"} ${Math.round(task.progress * 100)}%`
										: track.enhancedAsset
											? track.useEnhanced
												? "当前：美化声轨"
												: "当前：原始声轨"
											: "未处理"}
								</div>
							</div>
							{track.enhancedAsset && (
								<div className="segmented small">
									<button type="button" className={!track.useEnhanced ? "active" : ""} onClick={() => setUse(track.id, false)}>
										原声
									</button>
									<button type="button" className={track.useEnhanced ? "active" : ""} onClick={() => setUse(track.id, true)}>
										美化
									</button>
								</div>
							)}
							<button type="button" className="secondary small" disabled={Boolean(task)} onClick={() => void run(track.id)}>
								{track.enhancedAsset ? "重做" : "美化"}
							</button>
						</li>
					);
				})}
			</ul>
			{music.length > 0 && (
				<fieldset className="group">
					<legend>音乐自动闪避（Sidechain Ducking）</legend>
					{music.map((track) => (
						<div key={track.id} className="slider-row">
							<label className="inline">
								<input
									type="checkbox"
									checked={track.duck}
									onChange={(event) =>
										commit({
											...project,
											tracks: project.tracks.map((item) => (item.id === track.id ? { ...item, duck: event.target.checked } : item)),
										})
									}
								/>
								{track.name}
							</label>
							<input
								type="range"
								min={-30}
								max={-3}
								step={1}
								value={track.duckDb}
								disabled={!track.duck}
								aria-label={`${track.name} 闪避量`}
								onChange={(event) =>
									commit(
										{
											...project,
											tracks: project.tracks.map((item) =>
												item.id === track.id ? { ...item, duckDb: Number(event.target.value) } : item,
											),
										},
										{ coalesce: `duck-${track.id}` },
									)
								}
							/>
							<span className="value">{track.duckDb} dB</span>
						</div>
					))}
					<p className="muted small-text">有人说话时自动平滑压低背景音乐音量。</p>
				</fieldset>
			)}
		</div>
	);
}

const EXPORT_PRESETS: Array<{ id: string; label: string; patch: Partial<ExportOptions> }> = [
	{ id: "xiaoyuzhou", label: "小宇宙 / Apple", patch: { format: "mp3", bitrate: 192, stereo: true, normalize: true, targetLufs: -16 } },
	{ id: "mono", label: "单声道轻享", patch: { format: "mp3", bitrate: 96, stereo: false, normalize: true, targetLufs: -19 } },
	{ id: "video", label: "视频平台 -14", patch: { format: "m4a", bitrate: 256, stereo: true, normalize: true, targetLufs: -14 } },
	{ id: "master", label: "WAV 无损母带", patch: { format: "wav", stereo: true, normalize: true, targetLufs: -16 } },
];

export function ExportPanel({
	project,
	timeline,
	onError,
	onInfo,
}: {
	project: Project;
	timeline: Timeline;
	onError: (error: unknown) => void;
	onInfo: (text: string) => void;
}) {
	const [options, setOptions] = useState<ExportOptions>({
		path: "",
		format: "mp3",
		normalize: true,
		targetLufs: -16,
		stereo: true,
		bitrate: 192,
		title: "",
	});
	const [presetId, setPresetId] = useState("xiaoyuzhou");
	const [last, setLast] = useState<string | null>(null);
	useStore(tasks);
	const exporting = runningTask(project.id, "export");
	const set = (patch: Partial<ExportOptions>) => {
		setPresetId("custom");
		setOptions({ ...options, ...patch });
	};
	const safeName = project.name.replace(/[\\/:*?"<>|]/g, "_") || "podcast";

	const exportAudio = async () => {
		const path = await save({
			defaultPath: `${safeName}.${options.format}`,
			filters: [{ name: options.format.toUpperCase(), extensions: [options.format] }],
		});
		if (!path) return;
		setLast(path);
		api.exportAudio(project.id, { ...options, path, title: project.name }).catch(onError);
	};

	const exportText = async (format: "srt" | "vtt" | "txt" | "md" | "chapters") => {
		const ext = format === "chapters" ? "txt" : format;
		const suffix = format === "chapters" ? "-chapters" : "";
		const path = await save({
			defaultPath: `${safeName}${suffix}.${ext}`,
			filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
		});
		if (!path) return;
		try {
			await api.exportTranscript(project.id, path, format);
			setLast(path);
			onInfo(`已导出到 ${path}`);
		} catch (error) {
			onError(error);
		}
	};

	return (
		<div className="panel">
			<p className="muted small-text">
				导出剪辑后的完整混音母带，成品时长 <strong className="mono">{clock(timeline.outputDuration)}</strong>。
			</p>
			<div className="preset-row">
				{EXPORT_PRESETS.map((preset) => (
					<button
						key={preset.id}
						type="button"
						className={`chip ${presetId === preset.id ? "active" : ""}`}
						onClick={() => {
							setPresetId(preset.id);
							setOptions({ ...options, ...preset.patch });
						}}
					>
						{preset.label}
					</button>
				))}
			</div>
			<fieldset className="group">
				<legend>音频母带</legend>
				<label className="slider-row">
					<span>编码格式</span>
					<select value={options.format} onChange={(event) => set({ format: event.target.value as ExportOptions["format"] })}>
						<option value="mp3">MP3（播客平台通用）</option>
						<option value="m4a">M4A / AAC</option>
						<option value="wav">WAV 24-bit（无损）</option>
						<option value="flac">FLAC（无损压缩）</option>
					</select>
				</label>
				{(options.format === "mp3" || options.format === "m4a") && (
					<label className="slider-row">
						<span>比特率</span>
						<select value={options.bitrate} onChange={(event) => set({ bitrate: Number(event.target.value) })}>
							<option value={96}>96 kbps（单声道推荐）</option>
							<option value={128}>128 kbps</option>
							<option value={192}>192 kbps（立体声推荐）</option>
							<option value={256}>256 kbps</option>
							<option value={320}>320 kbps</option>
						</select>
					</label>
				)}
				<label className="inline">
					<input type="checkbox" checked={options.stereo} onChange={(event) => set({ stereo: event.target.checked })} />
					立体声输出（关闭则导出单声道）
				</label>
				<label className="inline">
					<input type="checkbox" checked={options.normalize} onChange={(event) => set({ normalize: event.target.checked })} />
					两遍 EBU R128 响度标准化
					<select
						value={options.targetLufs}
						disabled={!options.normalize}
						onChange={(event) => set({ targetLufs: Number(event.target.value) })}
					>
						<option value={-16}>−16 LUFS</option>
						<option value={-19}>−19 LUFS</option>
						<option value={-14}>−14 LUFS</option>
					</select>
				</label>
				<button type="button" className="primary icon-btn" disabled={Boolean(exporting)} onClick={() => void exportAudio()}>
					<IconDownload size={14} />
					{exporting ? `导出中 ${Math.round(exporting.progress * 100)}%` : "导出播客音频"}
				</button>
			</fieldset>
			<fieldset className="group">
				<legend>字幕、逐字稿与时间轴</legend>
				<div className="row">
					<button type="button" className="secondary small grow" onClick={() => void exportText("srt")}>
						SRT 字幕
					</button>
					<button type="button" className="secondary small grow" onClick={() => void exportText("vtt")}>
						VTT 字幕
					</button>
					<button type="button" className="secondary small grow" onClick={() => void exportText("txt")}>
						逐字稿 TXT
					</button>
				</div>
				<div className="row">
					<button type="button" className="secondary small grow" onClick={() => void exportText("md")}>
						文案 + 逐字稿 MD
					</button>
					<button
						type="button"
						className="secondary small grow"
						disabled={(project.markers ?? []).length === 0}
						onClick={() => void exportText("chapters")}
					>
						章节时间轴 TXT
					</button>
				</div>
				<p className="muted small-text">所有时间码均已同步到剪辑后的成品时间线，已删字词不会输出。</p>
			</fieldset>
			{last && (
				<button type="button" className="link icon-btn" onClick={() => void revealItemInDir(last)}>
					<IconFolder size={13} /> 在访达中显示最近导出文件
				</button>
			)}
		</div>
	);
}
