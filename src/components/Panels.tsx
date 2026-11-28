/**
 * [INPUT]: 依赖 @tauri-apps/plugin-dialog、@tauri-apps/plugin-opener、lib/{api,format,stores,timeline}、MusicLibrary 与 Icons
 * [OUTPUT]: 导出 MusicSection、ExportPanel 与转出的 NotesPanel
 * [POS]: 面板集合。MusicSection 是检查器「本期」页的背景配乐（音乐轨音量与闪避、内置 20 首曲库）；NotesPanel、ExportPanel 装在发布台
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { save } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useState } from "react";
import { api, type ExportOptions, type Project, type Timeline } from "../lib/api";
import { clock } from "../lib/format";
import { runningTask, tasks, useStore } from "../lib/stores";
import type { ProjectHandle } from "../lib/useProject";
import { IconDownload, IconFolder } from "./Icons";
import { Section } from "./InspectorFields";
import { MusicLibrary } from "./MusicLibrary";

export { NotesPanel } from "./NotesPanel";

/** 背景配乐：当前音乐轨的音量与闪避、内置曲库。检查器「本期」页的最后一块 */
export function MusicSection({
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
	const setGain = (trackId: string, gainDb: number) =>
		commit(
			{ ...project, tracks: project.tracks.map((track) => (track.id === trackId ? { ...track, gainDb } : track)) },
			{ coalesce: `gain-${trackId}` },
		);
	const music = project.tracks.filter((track) => track.clips.length > 0);

	return (
		<Section title="背景配乐">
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
		</Section>
	);
}

const EXPORT_PRESETS: Array<{ id: string; label: string; spec: string; patch: Partial<ExportOptions> }> = [
	{ id: "xiaoyuzhou", label: "小宇宙 / Apple", spec: "MP3 · 192k · −16 LUFS", patch: { format: "mp3", bitrate: 192, stereo: true, normalize: true, targetLufs: -16 } },
	{ id: "mono", label: "单声道轻享", spec: "MP3 · 96k · −19 LUFS", patch: { format: "mp3", bitrate: 96, stereo: false, normalize: true, targetLufs: -19 } },
	{ id: "video", label: "视频平台", spec: "M4A · 256k · −14 LUFS", patch: { format: "m4a", bitrate: 256, stereo: true, normalize: true, targetLufs: -14 } },
	{ id: "master", label: "无损母带", spec: "WAV 24-bit · −16 LUFS", patch: { format: "wav", stereo: true, normalize: true, targetLufs: -16 } },
];

const TEXT_EXPORTS: Array<{ format: "srt" | "vtt" | "txt" | "md" | "chapters"; badge: string; title: string; desc: string }> = [
	{ format: "srt", badge: "SRT", title: "SRT 字幕", desc: "剪映 / Premiere / B站通用" },
	{ format: "vtt", badge: "VTT", title: "WebVTT 字幕", desc: "网页播放器与 YouTube" },
	{ format: "txt", badge: "TXT", title: "纯文本逐字稿", desc: "已移除被剪字词的干净文稿" },
	{ format: "md", badge: "MD", title: "文案 + 逐字稿", desc: "Markdown 归档与公众号排版" },
	{ format: "chapters", badge: "CH", title: "章节时间轴", desc: "小宇宙 / Apple 章节空降格式" },
];

function estimateSizeMb(seconds: number, options: ExportOptions): string {
	if (seconds <= 0) return "—";
	let bytesPerSec = (options.bitrate * 1000) / 8;
	if (options.format === "wav") bytesPerSec = 48000 * 3 * (options.stereo ? 2 : 1);
	else if (options.format === "flac") bytesPerSec = 48000 * 1.6 * (options.stereo ? 2 : 1);
	const mb = (seconds * bytesPerSec) / (1024 * 1024);
	return mb < 1 ? `${Math.max(0.1, mb).toFixed(1)} MB` : `${mb.toFixed(1)} MB`;
}

export function ExportPanel({
	project,
	timeline,
	show,
	options,
	onOptionsChange,
	embedCover,
	onEmbedCoverChange,
	coverMeta,
	renderCover,
	onError,
	onInfo,
}: {
	project: Project;
	timeline: Timeline;
	show?: import("../lib/api").Show | null;
	options: ExportOptions;
	onOptionsChange: (next: ExportOptions) => void;
	embedCover: boolean;
	onEmbedCoverChange: (next: boolean) => void;
	coverMeta?: { title: string; album: string; artist: string };
	renderCover?: () => Promise<string>;
	onError: (error: unknown) => void;
	onInfo: (text: string) => void;
}) {
	const [presetId, setPresetId] = useState("xiaoyuzhou");
	const [preparingCover, setPreparingCover] = useState(false);
	const [last, setLast] = useState<string | null>(null);
	useStore(tasks);
	const exporting = runningTask(project.id, "export");
	const set = (patch: Partial<ExportOptions>) => {
		setPresetId("custom");
		onOptionsChange({ ...options, ...patch });
	};
	const safeName = project.name.replace(/[\\/:*?"<>|]/g, "_") || "podcast";
	const chaptersCount = (project.markers ?? []).filter((m) => m.kind === "chapter").length;
	const supportsCover = options.format !== "wav";

	const exportAudio = async () => {
		const path = await save({
			defaultPath: `${safeName}.${options.format}`,
			filters: [{ name: options.format.toUpperCase(), extensions: [options.format] }],
		});
		if (!path) return;
		setLast(path);
		let coverPngBase64: string | null = null;
		if (embedCover && supportsCover && renderCover) {
			setPreparingCover(true);
			try {
				coverPngBase64 = await renderCover();
			} finally {
				setPreparingCover(false);
			}
		}
		api
			.exportAudio(project.id, {
				...options,
				path,
				title: coverMeta?.title || project.name,
				album: coverMeta?.album || show?.name || "",
				artist: coverMeta?.artist || show?.hosts.join("、") || "",
				comment: show?.description ?? "",
				coverPngBase64,
			})
			.catch(onError);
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
		<div className="export-workspace">
			{/* 顶部母带规格概览 */}
			<dl className="export-summary">
				<div>
					<dt>成品时长</dt>
					<dd className="mono">{clock(timeline.outputDuration)}</dd>
				</div>
				<div>
					<dt>响度标准</dt>
					<dd className="mono">{options.normalize ? `${options.targetLufs} LUFS` : "不标准化"}</dd>
				</div>
				<div>
					<dt>输出规格</dt>
					<dd className="mono">
						{options.format.toUpperCase()} · {options.stereo ? "立体声" : "单声道"}
					</dd>
				</div>
				<div>
					<dt>预估体积</dt>
					<dd className="mono">{estimateSizeMb(timeline.outputDuration, options)}</dd>
				</div>
			</dl>

			{/* 平台推荐预设 */}
			<div className="export-block">
				<h3 className="export-block-title">平台预设</h3>
				<div className="export-preset-grid">
					{EXPORT_PRESETS.map((preset) => (
						<button
							key={preset.id}
							type="button"
							className={`export-preset-card ${presetId === preset.id ? "active" : ""}`}
							onClick={() => {
								setPresetId(preset.id);
								onOptionsChange({ ...options, ...preset.patch });
							}}
						>
							<strong>{preset.label}</strong>
							<span className="mono">{preset.spec}</span>
						</button>
					))}
				</div>
			</div>

			{/* 音频母带参数卡 */}
			<div className="export-block">
				<h3 className="export-block-title">音频母带</h3>
				<div className="pub-card">
					<div className="pub-row">
						<div className="pub-row-copy">
							<strong>编码格式</strong>
							<span>主流播客平台优先 MP3，归档留存选 WAV</span>
						</div>
						<select value={options.format} onChange={(event) => set({ format: event.target.value as ExportOptions["format"] })}>
							<option value="mp3">MP3（播客通用）</option>
							<option value="m4a">M4A / AAC</option>
							<option value="wav">WAV 24-bit（无损）</option>
							<option value="flac">FLAC（无损压缩）</option>
						</select>
					</div>

					{(options.format === "mp3" || options.format === "m4a") && (
						<div className="pub-row">
							<div className="pub-row-copy">
								<strong>比特率</strong>
								<span>立体声推荐 192 kbps，单声道 96 kbps 足够清晰</span>
							</div>
							<select value={options.bitrate} onChange={(event) => set({ bitrate: Number(event.target.value) })}>
								<option value={96}>96 kbps</option>
								<option value={128}>128 kbps</option>
								<option value={192}>192 kbps（推荐）</option>
								<option value={256}>256 kbps</option>
								<option value={320}>320 kbps</option>
							</select>
						</div>
					)}

					<div className="pub-row">
						<div className="pub-row-copy">
							<strong>声道模式</strong>
							<span>带片头配乐选立体声，纯单人口播可选单声道减半体积</span>
						</div>
						<div className="segmented small">
							<button type="button" className={options.stereo ? "active" : ""} onClick={() => set({ stereo: true })}>
								立体声
							</button>
							<button type="button" className={!options.stereo ? "active" : ""} onClick={() => set({ stereo: false })}>
								单声道
							</button>
						</div>
					</div>

					<div className="pub-row">
						<div className="pub-row-copy">
							<strong>EBU R128 响度标准化</strong>
							<span>两遍精确测量并限制真峰值 −1.0 dBTP，避免平台二次压限</span>
						</div>
						<div className="row-nowrap">
							<label className="pub-check">
								<input type="checkbox" checked={options.normalize} onChange={(event) => set({ normalize: event.target.checked })} />
								<span>启用</span>
							</label>
							<select
								value={options.targetLufs}
								disabled={!options.normalize}
								aria-label="目标响度"
								onChange={(event) => set({ targetLufs: Number(event.target.value) })}
							>
								<option value={-16}>−16 LUFS</option>
								<option value={-19}>−19 LUFS</option>
								<option value={-14}>−14 LUFS</option>
							</select>
						</div>
					</div>
					<div className="pub-row">
						<div className="pub-row-copy">
							<strong>嵌入封面与播客元数据</strong>
							<span>
								{supportsCover
									? `自动写入 ID3 专辑「${coverMeta?.album || show?.name || "播客"}」${coverMeta?.artist ? `· 主播「${coverMeta.artist}」` : ""}与当前 1:1 封面`
									: "WAV 格式仅写入文本标签，不支持内嵌封面图"}
							</span>
						</div>
						<label className="pub-check">
							<input
								type="checkbox"
								checked={embedCover && supportsCover}
								disabled={!supportsCover}
								onChange={(event) => onEmbedCoverChange(event.target.checked)}
							/>
							<span>嵌入封面</span>
						</label>
					</div>
				</div>

				<div className="export-primary-row">
					<button
						type="button"
						className="primary big icon-btn"
						disabled={Boolean(exporting) || preparingCover || timeline.outputDuration <= 0}
						onClick={() => void exportAudio()}
					>
						<IconDownload size={15} />
						{exporting
							? `导出中 ${Math.round(exporting.progress * 100)}%`
							: preparingCover
								? "生成封面…"
								: `导出成片音频（${options.format.toUpperCase()}）`}
					</button>
					{last && (
						<button type="button" className="secondary icon-btn" onClick={() => void revealItemInDir(last)}>
							<IconFolder size={13} /> 在访达中显示
						</button>
					)}
				</div>
			</div>

			{/* 字幕与文稿导出 */}
			<div className="export-block">
				<h3 className="export-block-title">字幕、逐字稿与章节</h3>
				<div className="pub-card">
					{TEXT_EXPORTS.map((item) => {
						const disabled = item.format === "chapters" && chaptersCount === 0;
						return (
							<div key={item.format} className="pub-row">
								<div className="pub-row-copy">
									<span className="pub-row-title">
										<span className="export-fmt-badge mono">{item.badge}</span>
										<strong>{item.title}</strong>
									</span>
									<span>{disabled ? "当前还没有章节标记，可在剪辑台按 M 或从 Show Notes 同步" : item.desc}</span>
								</div>
								<button type="button" className="secondary small icon-btn" disabled={disabled} onClick={() => void exportText(item.format)}>
									<IconDownload size={12} /> 导出
								</button>
							</div>
						);
					})}
				</div>
			</div>
		</div>
	);
}
