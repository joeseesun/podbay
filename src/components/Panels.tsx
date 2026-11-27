/**
 * [INPUT]: 依赖 @tauri-apps/plugin-dialog、@tauri-apps/plugin-opener、lib/{api,format,stores,timeline}、MusicLibrary 与 Icons
 * [OUTPUT]: 导出 EnhancePanel、ExportPanel 与转出的 NotesPanel
 * [POS]: 面板集合。EnhancePanel 为剪辑台右侧「声音工作室」（人声质感×环境二维调节、参数改动提醒、全局原声/美化对比、单轨音量与内置 20 首曲库配乐）；NotesPanel、ExportPanel 装在发布台
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { save } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useState } from "react";
import { api, type EnhanceOptions, type ExportOptions, type Project, type Timeline, type VoiceTimbre } from "../lib/api";
import { clock } from "../lib/format";
import { runningTask, tasks, useStore } from "../lib/stores";
import { isVoice } from "../lib/timeline";
import type { ProjectHandle } from "../lib/useProject";
import { IconChevronDown, IconDownload, IconFolder } from "./Icons";
import { MusicLibrary } from "./MusicLibrary";

export { NotesPanel } from "./NotesPanel";

const DEFAULT_ENHANCE: EnhanceOptions = {
	denoise: true,
	strength: 0.85,
	highpass: true,
	deess: false,
	compress: true,
	leveler: true,
	normalize: true,
	targetLufs: -16,
	timbre: "warm",
};

const ENHANCE_ENVS: Array<{
	id: "light" | "podcast" | "noisy";
	label: string;
	hint: string;
	patch: Partial<EnhanceOptions>;
}> = [
	{
		id: "light",
		label: "轻度润色",
		hint: "安静房间或好麦",
		patch: { denoise: false, strength: 0.4, highpass: true, deess: false, compress: true, leveler: true },
	},
	{
		id: "podcast",
		label: "清晰播客",
		hint: "日常推荐",
		patch: { denoise: true, strength: 0.85, highpass: true, deess: false, compress: true, leveler: true },
	},
	{
		id: "noisy",
		label: "嘈杂环境",
		hint: "空调 / 户外杂音",
		patch: { denoise: true, strength: 1.0, highpass: true, deess: true, compress: true, leveler: true },
	},
];

const TIMBRE_OPTIONS: Array<{ id: VoiceTimbre; label: string; hint: string }> = [
	{ id: "warm", label: "温暖磁性", hint: "电台饱满感" },
	{ id: "clear", label: "清澈通透", hint: "口播清晰靠前" },
	{ id: "natural", label: "原汁原味", hint: "不改音色" },
];

export function EnhancePanel({
	project,
	commit,
	onImportMusic,
	onInfo,
	onError,
}: {
	project: Project;
	commit: ProjectHandle["commit"];
	onImportMusic: () => void;
	onInfo: (text: string) => void;
	onError: (error: unknown) => void;
}) {
	const [options, setOptions] = useState<EnhanceOptions>(DEFAULT_ENHANCE);
	const [envId, setEnvId] = useState<"light" | "podcast" | "noisy" | "custom">("podcast");
	const [appliedSig, setAppliedSig] = useState<string | null>(null);
	const [advOpen, setAdvOpen] = useState(false);
	useStore(tasks);
	const voices = project.tracks.filter(isVoice);
	const optionSig = JSON.stringify(options);
	const hasEnhanced = voices.some((track) => Boolean(track.enhancedAsset));
	const allUsingEnhanced = hasEnhanced && voices.filter((t) => t.enhancedAsset).every((t) => t.useEnhanced);
	const dirtyAfterApply = hasEnhanced && appliedSig !== null && appliedSig !== optionSig;

	const set = (patch: Partial<EnhanceOptions>) => {
		setEnvId("custom");
		setOptions((prev) => ({ ...prev, ...patch }));
	};
	const run = (trackId: string) => {
		setAppliedSig(optionSig);
		return api.enhanceTrack(project.id, trackId, options).catch(onError);
	};
	const runAll = () => {
		setAppliedSig(optionSig);
		for (const track of voices) void api.enhanceTrack(project.id, track.id, options).catch(onError);
	};
	const setUse = (trackId: string, useEnhanced: boolean) =>
		commit({ ...project, tracks: project.tracks.map((track) => (track.id === trackId ? { ...track, useEnhanced } : track)) });
	const setAllUse = (useEnhanced: boolean) =>
		commit({
			...project,
			tracks: project.tracks.map((track) =>
				track.kind === "voice" && track.enhancedAsset ? { ...track, useEnhanced } : track,
			),
		});
	const setGain = (trackId: string, gainDb: number) =>
		commit(
			{ ...project, tracks: project.tracks.map((track) => (track.id === trackId ? { ...track, gainDb } : track)) },
			{ coalesce: `gain-${trackId}` },
		);
	const toggleMute = (trackId: string) =>
		commit({
			...project,
			tracks: project.tracks.map((track) => (track.id === trackId ? { ...track, muted: !track.muted } : track)),
		});
	const music = project.tracks.filter((track) => track.kind === "music");
	const autoLevel = options.leveler || options.compress;

	return (
		<div className="panel sound-studio">
			<p className="muted small-text">去杂音、稳音量、润人声，同时给节目配好背景音乐。保留原声底片，随时对比。</p>

			<div className="enhance-section">
				<div className="enhance-label">录音环境</div>
				<div className="preset-row">
					{ENHANCE_ENVS.map((env) => (
						<button
							key={env.id}
							type="button"
							title={env.hint}
							className={`chip ${envId === env.id ? "active" : ""}`}
							onClick={() => {
								setEnvId(env.id);
								setOptions((prev) => ({ ...prev, ...env.patch }));
							}}
						>
							{env.label}
						</button>
					))}
				</div>
			</div>

			<div className="enhance-section">
				<div className="enhance-label">
					声音质感
					<span className="muted small-text">{TIMBRE_OPTIONS.find((t) => t.id === options.timbre)?.hint}</span>
				</div>
				<div className="preset-row">
					{TIMBRE_OPTIONS.map((item) => (
						<button
							key={item.id}
							type="button"
							title={item.hint}
							className={`chip ${options.timbre === item.id ? "active" : ""}`}
							onClick={() => setOptions((prev) => ({ ...prev, timbre: item.id }))}
						>
							{item.label}
						</button>
					))}
				</div>
			</div>

			<label className="inline enhance-level-toggle">
				<input
					type="checkbox"
					checked={autoLevel}
					onChange={(event) => {
						const on = event.target.checked;
						setOptions((prev) => ({ ...prev, leveler: on, compress: on }));
					}}
				/>
				自动拉平忽大忽小的说话声
			</label>

			<button type="button" className="primary" onClick={runAll} disabled={voices.length === 0}>
				{dirtyAfterApply
					? "重新应用美化（参数已更改）"
					: voices.length <= 1
						? "一键美化人声"
						: "一键美化全部人声"}
			</button>

			{hasEnhanced && (
				<div className="voice-ab-bar">
					<span className="muted small-text">全局试听对比</span>
					<div className="segmented small">
						<button type="button" className={!allUsingEnhanced ? "active" : ""} onClick={() => setAllUse(false)}>
							听原声
						</button>
						<button type="button" className={allUsingEnhanced ? "active" : ""} onClick={() => setAllUse(true)}>
							听美化
						</button>
					</div>
				</div>
			)}

			<ul className="track-list">
				{voices.map((track) => {
					const task = runningTask(project.id, "enhance", track.id);
					return (
						<li key={track.id} className="voice-track-card">
							<div className="voice-track-top">
								<button
									type="button"
									className={`toggle ${track.muted ? "on mute" : ""}`}
									onClick={() => toggleMute(track.id)}
									title={track.muted ? "取消静音" : "临时静音"}
								>
									M
								</button>
								<div className="grow">
									<strong>{track.name}</strong>
									<div className="muted small-text">
										{task
											? `${task.message || "处理中"} ${Math.round(task.progress * 100)}%`
											: track.enhancedAsset
												? track.useEnhanced
													? "已开启美化"
													: "当前听原声"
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
							</div>
							<label className="slider-row voice-track-gain" title="直接调整这条人声轨的音量，双击滑块归零">
								<span>音量</span>
								<input
									type="range"
									min={-18}
									max={18}
									step={1}
									value={track.gainDb}
									aria-label={`${track.name} 音量`}
									onChange={(event) => setGain(track.id, Number(event.target.value))}
									onDoubleClick={() => setGain(track.id, 0)}
								/>
								<span className="value">
									{track.gainDb > 0 ? "+" : ""}
									{track.gainDb} dB
								</span>
							</label>
						</li>
					);
				})}
			</ul>

			<div className="enhance-adv">
				<button type="button" className="ghost small icon-btn enhance-adv-toggle" aria-expanded={advOpen} onClick={() => setAdvOpen((v) => !v)}>
					<span>高级微调</span>
					<IconChevronDown size={13} className={advOpen ? "flip-up" : ""} />
				</button>
				{advOpen && (
					<fieldset className="group">
						<label className="inline">
							<input type="checkbox" checked={options.denoise} onChange={(event) => set({ denoise: event.target.checked })} />
							消除背景杂音
						</label>
						<label className="slider-row">
							<span>降噪力度</span>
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
							去掉低频嗡嗡声（空调 / 喷麦）
						</label>
						<label className="inline">
							<input type="checkbox" checked={options.deess} onChange={(event) => set({ deess: event.target.checked })} />
							柔化刺耳嘶嘶声（齿音偏重时开启）
						</label>
						<label className="inline">
							<input type="checkbox" checked={options.leveler} onChange={(event) => set({ leveler: event.target.checked })} />
							平滑拉平音量差
						</label>
						<label className="slider-row">
							<span>音量标准</span>
							<select value={options.targetLufs} onChange={(event) => set({ normalize: true, targetLufs: Number(event.target.value) })}>
								<option value={-16}>播客通用</option>
								<option value={-19}>播客轻柔</option>
								<option value={-14}>视频更响</option>
							</select>
						</label>
					</fieldset>
				)}
			</div>

			<section className="music-studio-section" aria-label="背景配乐">
				{music.length > 0 && (
					<fieldset className="group">
						<legend>当前节目音乐</legend>
						{music.map((track) => (
							<div key={track.id} className="music-track-controls">
								<label className="slider-row" title="调整背景音乐整体音量，双击归零">
									<span>{track.name}</span>
									<input
										type="range"
										min={-24}
										max={6}
										step={1}
										value={track.gainDb}
										aria-label={`${track.name} 音量`}
										onChange={(event) => setGain(track.id, Number(event.target.value))}
										onDoubleClick={() => setGain(track.id, -6)}
									/>
									<span className="value">
										{track.gainDb > 0 ? "+" : ""}
										{track.gainDb} dB
									</span>
								</label>
								<div className="slider-row">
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
										说话时自动压低
									</label>
									<input
										type="range"
										min={-30}
										max={-3}
										step={1}
										value={track.duckDb}
										disabled={!track.duck}
										aria-label={`${track.name} 压低幅度`}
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
							</div>
						))}
					</fieldset>
				)}
				<MusicLibrary
					projectId={project.id}
					onImportLocal={onImportMusic}
					onAdded={(item) => onInfo(`已加入「${item.title}」，并开启说话时自动压低背景音乐`)}
					onError={onError}
				/>
			</section>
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
