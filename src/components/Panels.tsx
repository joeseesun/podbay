/**
 * [INPUT]: 依赖 @tauri-apps/plugin-dialog、@tauri-apps/plugin-opener、lib/{api,format,stores,timeline} 与 Icons
 * [OUTPUT]: 导出 CleanPanel、EnhancePanel 与转出的 MarkersPanel、NotesPanel，以及 ExportPanel
 * [POS]: 面板集合。CleanPanel/EnhancePanel/MarkersPanel 装在剪辑台检查器（审阅/声音/标记）；NotesPanel、ExportPanel 装在发布台
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { save } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useMemo, useState } from "react";
import { api, type EnhanceOptions, type ExportOptions, type Project, type Timeline } from "../lib/api";
import { clock, duration } from "../lib/format";
import { applyAllRetakeCuts, applyRetakeCut, detectRetakes } from "../lib/retakes";
import { runningTask, tasks, useStore } from "../lib/stores";
import { isVoice, sessionToOutput, setWordsDeleted } from "../lib/timeline";
import type { ProjectHandle } from "../lib/useProject";
import { IconDownload, IconFolder, IconPlay, IconRefresh, IconScissors, IconSparkles } from "./Icons";

export { MarkersPanel, NotesPanel } from "./MarkersNotesPanels";

const KINDS: Array<{ id: string; label: string; hint: string; auto: boolean }> = [
	{ id: "hesitation", label: "语气词", hint: "呃、嗯、额、啊等停顿填充", auto: true },
	{ id: "repetition", label: "重复", hint: "我我、整个整个，剪掉前一遍", auto: true },
	{ id: "falseStart", label: "说一半重说", hint: "放弃的半句", auto: true },
	{ id: "discourse", label: "口头禅", hint: "然后、就是、那个，需要确认", auto: false },
	{ id: "ai", label: "AI 标记", hint: "AI 精修判断为可剪的词", auto: true },
];

interface Occurrence {
	track: number;
	start: number;
	end: number;
	kind: string;
	deleted: boolean;
	session: number;
	context: [string, string, string];
}

function occurrences(project: Project): Occurrence[] {
	const out: Occurrence[] = [];
	project.tracks.forEach((track, trackIndex) => {
		if (!isVoice(track)) return;
		const words = track.words;
		let index = 0;
		while (index < words.length) {
			const kind = words[index].filler;
			if (!kind) {
				index++;
				continue;
			}
			const start = index;
			while (index < words.length && words[index].filler === kind && index - start < 6) index++;
			const join = (from: number, to: number) =>
				words
					.slice(Math.max(0, from), Math.max(0, to))
					.filter((word) => !word.deleted || word.filler)
					.map((word) => word.text)
					.join("");
			out.push({
				track: trackIndex,
				start,
				end: index,
				kind,
				deleted: words.slice(start, index).every((word) => word.deleted),
				session: track.offset + words[start].start,
				context: [join(start - 6, start), join(start, index), join(index, index + 6)],
			});
		}
	});
	return out.sort((a, b) => a.session - b.session);
}

interface CleanProps {
	project: Project;
	timeline: Timeline;
	commit: ProjectHandle["commit"];
	onSeek: (output: number) => void;
	onAiReview: () => void;
	reviewing: boolean;
	onRedetect: () => void;
}

export function CleanPanel({ project, timeline, commit, onSeek, onAiReview, reviewing, onRedetect }: CleanProps) {
	const list = useMemo(() => occurrences(project), [project]);
	const retakes = useMemo(() => detectRetakes(project), [project]);
	const pendingRetakes = retakes.filter((item) => !item.alreadyCut).length;
	const [filter, setFilter] = useState<string | null>(null);
	const transcribed = project.tracks.some((track) => track.words.length > 0);
	const setKind = (kinds: string[], deleted: boolean) => {
		const keys: Array<[number, number]> = [];
		project.tracks.forEach((track, trackIndex) => {
			track.words.forEach((word, index) => {
				if (word.filler && kinds.includes(word.filler)) keys.push([trackIndex, index]);
			});
		});
		commit(setWordsDeleted(project, keys, deleted));
	};
	const toggle = (item: Occurrence) => {
		const keys: Array<[number, number]> = [];
		for (let index = item.start; index < item.end; index++) keys.push([item.track, index]);
		commit(setWordsDeleted(project, keys, !item.deleted));
	};
	const rule = project.pauseRule;
	const setRule = (patch: Partial<typeof rule>) =>
		commit({ ...project, pauseRule: { ...rule, ...patch } }, { coalesce: "pause" });
	const shown = list.filter((item) => !filter || item.kind === filter).slice(0, 400);
	const saved = timeline.sessionDuration - timeline.voiceDuration;

	return (
		<div className="panel">
			<div className="stat-row">
				<div>
					<div className="stat">{clock(timeline.voiceDuration)}</div>
					<div className="muted small-text">剪后时长</div>
				</div>
				<div>
					<div className="stat">{saved > 0.05 ? duration(saved) : "—"}</div>
					<div className="muted small-text">已精简</div>
				</div>
				<div>
					<div className="stat">
						{list.filter((item) => item.deleted).length}/{list.length}
					</div>
					<div className="muted small-text">口水词已剪</div>
				</div>
			</div>
			{retakes.length > 0 && (
				<fieldset className="group retake-group">
					<legend>口误重录自动清理（{retakes.length} 处）</legend>
					<p className="muted small-text">
						自动识别录音时按 <kbd>R</kbd> 标记前的口误重录段，可先试听确认再一键剪掉。
					</p>
					{pendingRetakes > 0 && (
						<button
							type="button"
							className="primary small icon-btn"
							onClick={() => commit(applyAllRetakeCuts(project, retakes))}
						>
							<IconScissors size={12} /> 一键剪掉全部 {pendingRetakes} 处重录前一遍
						</button>
					)}
					<ul className="occurrences">
						{retakes.map((item) => {
							const outStart = sessionToOutput(timeline, item.span.start);
							return (
								<li key={item.marker.id} className={item.alreadyCut ? "cut" : ""}>
									<button
										type="button"
										className="occ-text"
										onClick={() => onSeek(Math.max(0, outStart - 1.0))}
										title={`从 ${clock(outStart)} 前 1 秒处试听`}
									>
										<span className="muted mono small-text">{clock(outStart)}</span>{" "}
										<span className="badge warn">{duration(item.span.end - item.span.start)}</span>{" "}
										<span>{item.snippet}</span>
									</button>
									<button
										type="button"
										className="ghost icon"
										onClick={() => onSeek(Math.max(0, outStart - 0.8))}
										title="试听此处"
									>
										<IconPlay size={11} />
									</button>
									<button
										type="button"
										className="ghost small"
										onClick={() => commit(applyRetakeCut(project, item, !item.alreadyCut))}
									>
										{item.alreadyCut ? "恢复" : "剪掉"}
									</button>
								</li>
							);
						})}
					</ul>
				</fieldset>
			)}
			{!transcribed ? (
				<p className="muted small-text">转写后，这里会自动统计并列出所有口水词、口吃重复和长停顿。</p>
			) : (
				<>
					<div className="row">
						<button
							type="button"
							className="primary grow"
							onClick={() => setKind(KINDS.filter((kind) => kind.auto).map((kind) => kind.id), true)}
						>
							一键剪掉口水词
						</button>
						<button type="button" className="secondary" onClick={() => setKind(KINDS.map((kind) => kind.id), false)}>
							全部恢复
						</button>
					</div>
					<div className="row">
						<button type="button" className="secondary grow icon-btn" disabled={reviewing} onClick={onAiReview}>
							<IconSparkles size={13} />
							{reviewing ? "AI 精修中…" : "AI 精修（语义判断 + 纠错）"}
						</button>
						<button type="button" className="ghost icon" onClick={onRedetect} title="按设置里的口水词表重新检测">
							<IconRefresh size={14} />
						</button>
					</div>
					<ul className="kind-list">
						{KINDS.map((kind) => {
							const items = list.filter((item) => item.kind === kind.id);
							if (items.length === 0) return null;
							const cut = items.filter((item) => item.deleted).length;
							return (
								<li key={kind.id} className={filter === kind.id ? "active" : ""}>
									<button type="button" className="kind-main" onClick={() => setFilter(filter === kind.id ? null : kind.id)}>
										<strong>{kind.label}</strong>
										<span className="muted small-text">{kind.hint}</span>
									</button>
									<span className="count">
										{cut}/{items.length}
									</span>
									<button type="button" className="ghost small" onClick={() => setKind([kind.id], cut < items.length)}>
										{cut < items.length ? "剪掉" : "恢复"}
									</button>
								</li>
							);
						})}
					</ul>
				</>
			)}
			<fieldset className="group">
				<legend>智能长停顿压缩</legend>
				<label className="inline">
					<input type="checkbox" checked={rule.enabled} onChange={(event) => setRule({ enabled: event.target.checked })} />
					自动缩短长于 {rule.longerThan.toFixed(1)} 秒的静音停顿
				</label>
				<label className="slider-row">
					<span>触发阈值</span>
					<input
						type="range"
						min={0.4}
						max={4}
						step={0.1}
						value={rule.longerThan}
						onChange={(event) => setRule({ longerThan: Number(event.target.value) })}
					/>
					<span className="value">{rule.longerThan.toFixed(1)} s</span>
				</label>
				<label className="slider-row">
					<span>保留气口</span>
					<input
						type="range"
						min={0.1}
						max={1.5}
						step={0.05}
						value={rule.keep}
						onChange={(event) => setRule({ keep: Math.min(Number(event.target.value), rule.longerThan) })}
					/>
					<span className="value">{rule.keep.toFixed(2)} s</span>
				</label>
				<p className="muted small-text">仅裁剪能量包络判定的真正静音；笑声与自然呼吸会被智能保留。</p>
			</fieldset>
			{shown.length > 0 && (
				<ul className="occurrences">
					{shown.map((item) => (
						<li key={`${item.track}-${item.start}`} className={item.deleted ? "cut" : ""}>
							<button
								type="button"
								className="occ-text"
								onClick={() => onSeek(Math.max(0, sessionToOutput(timeline, item.session) - 1.5))}
							>
								<span className="muted mono small-text">{clock(sessionToOutput(timeline, item.session))}</span>{" "}
								<span className="ctx">{item.context[0]}</span>
								<mark>{item.context[1]}</mark>
								<span className="ctx">{item.context[2]}</span>
							</button>
							<button type="button" className="ghost small" onClick={() => toggle(item)}>
								{item.deleted ? "恢复" : "剪掉"}
							</button>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}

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
