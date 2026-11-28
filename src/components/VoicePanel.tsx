/**
 * [INPUT]: 依赖 react 的 useEffect、useState；依赖 lib/api 的 Project/Track/EnhanceOptions/EnhanceReport/MonitorMode 与 enhanceTrack；
 *          依赖 lib/monitor 的试听模式；依赖 lib/stores 的 runningTask、tasks；依赖 lib/timeline 的 isVoice；依赖 Icons；Take 提供每段录音的实测结果
 * [OUTPUT]: 导出 VoicePanel（声音面板：试听对比 + 每位说话人一张卡）
 * [POS]: 剪辑台右侧「声音」页的人声部分（VOICE.md §8.2–8.4 的 V0 形态），由 Panels.tsx 的 EnhancePanel 装配。
 *        卡片分两段：「已自动完成」列结论，「可以调整」只有降噪、音色、音量。在时间线选中人声轨时，对应卡片高亮并滚到眼前。
 *        一张卡 = 一行（一位说话人），聚合这一行用到的所有录音。处方存在 Track.enhance；
 *        处理过的行改了设置、或接着录了新的一段，自动按同一处方补处理，没有「重新应用」按钮。
 *        卡片里的每行结论都来自 EnhanceReport 的实测数值，不写测不到的东西
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect, useRef, useState } from "react";
import { api, type EnhanceOptions, type EnhanceReport, type MonitorMode, type Project, type Take, type Track, type VoiceTimbre } from "../lib/api";
import { monitor, setMonitorMode } from "../lib/monitor";
import { runningTask, tasks, useStore } from "../lib/stores";
import { isVoice } from "../lib/timeline";
import type { ProjectHandle } from "../lib/useProject";
import { IconChevronDown } from "./Icons";

/** 改完设置后等这么久再重算，拖滑块时不会连发任务 */
const RERUN_DELAY_MS = 900;

const MONITOR_OPTIONS: Array<{ id: MonitorMode; label: string; hint: string }> = [
	{ id: "product", label: "处理后", hint: "现在听到的就是导出的成片。" },
	{ id: "original", label: "原声", hint: "原始录音，已调到和处理后一样响，方便比较。" },
	{ id: "removed", label: "去掉的杂音", hint: "只播放被去掉的部分，应该只有杂音。听到人声，就把「降噪」往左拉。" },
];

const TIMBRES: Array<{ id: VoiceTimbre; label: string; hint: string }> = [
	{ id: "natural", label: "原味", hint: "不改音色" },
	{ id: "warm", label: "温暖", hint: "厚一点、闷声少一点" },
	{ id: "clear", label: "通透", hint: "咬字更靠前" },
];

/** 这一行用到的录音文件（去重，按出现顺序） */
function rowTakes(project: Project, track: Track): Take[] {
	const ids = [...new Set(track.voiceClips.map((clip) => clip.take))];
	return ids.map((id) => project.takes.find((take) => take.id === id)).filter((take): take is Take => Boolean(take));
}

const sameOptions = (a: EnhanceOptions, b: EnhanceOptions) => JSON.stringify(a) === JSON.stringify(b);
const db = (value: number) => `${Math.round(value)}`;

/** 实测结果 → 一行行人话。✓ 做了且有数值；· 判断后没必要做 */
function findings(report: EnhanceReport): Array<{ ok: boolean; text: string; value?: string }> {
	const rows: Array<{ ok: boolean; text: string; value?: string }> = [];
	const { floorBeforeDb: before, floorAfterDb: after } = report;
	if (report.engine === "none") {
		rows.push({ ok: false, text: "底噪本来就低，没有降噪", value: before != null ? `${db(before)} dB` : undefined });
	} else {
		rows.push({
			ok: true,
			text: report.engine === "rnnoise" ? "压低背景杂音（备用引擎）" : "压低背景杂音",
			value: before != null && after != null ? `${db(before)} → ${db(after)} dB` : undefined,
		});
	}
	const spread = report.spreadBeforeDb;
	if (report.leveled) {
		rows.push({ ok: true, text: "拉平忽大忽小的音量", value: spread != null ? `起伏 ${db(spread)} dB` : undefined });
	} else if (spread != null) {
		rows.push({ ok: false, text: "音量本来就稳，没有拉平", value: `起伏 ${db(spread)} dB` });
	}
	if (report.lufsEnhanced != null) {
		rows.push({
			ok: true,
			text: "对齐到播客标准响度",
			value: report.lufsOriginal != null ? `${db(report.lufsOriginal)} → ${db(report.lufsEnhanced)} LUFS` : undefined,
		});
	}
	return rows;
}

interface CardProps {
	project: Project;
	track: Track;
	commit: ProjectHandle["commit"];
	onError: (error: unknown) => void;
	focused?: boolean;
}

function VoiceCard({ project, track, commit, onError, focused = false }: CardProps) {
	const [detail, setDetail] = useState(false);
	const cardRef = useRef<HTMLLIElement>(null);
	useEffect(() => {
		if (focused) cardRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
	}, [focused]);
	// 同一份处方只自动重算一次：失败后不反复重试，等用户再改
	const attempted = useRef<string | null>(null);
	const task = runningTask(project.id, "enhance", track.id);
	// 流水线「声音修复」也在处理这条轨：同样算忙，避免并发重算
	const busy = Boolean(task || runningTask(project.id, "pipeline"));
	const takes = rowTakes(project, track);
	const reports = takes.map((take) => take.enhanceReport).filter((item): item is EnhanceReport => Boolean(item));
	// 卡片上的结论取这一行最近一段录音的实测结果
	const report = reports[reports.length - 1] ?? null;
	const processedCount = takes.filter((take) => take.enhancedAsset).length;
	// 待重算：处理过之后改了设置，或者又接着录了新的一段（新段自动按同一处方处理）
	const dirty =
		processedCount > 0 &&
		(processedCount < takes.length || reports.some((item) => !sameOptions(item.options, track.enhance)));
	const signature = `${JSON.stringify(track.enhance)}|${takes.map((take) => take.id).join(",")}`;

	// 处方变了且没有任务在跑：稍等片刻自动重算
	useEffect(() => {
		if (!dirty || busy || attempted.current === signature) return;
		const timer = window.setTimeout(() => {
			attempted.current = signature;
			void api.enhanceTrack(project.id, track.id, track.enhance).catch(onError);
		}, RERUN_DELAY_MS);
		return () => window.clearTimeout(timer);
		// signature 代表 track.enhance 的内容
	}, [dirty, busy, signature, project.id, track.id]); // eslint-disable-line react-hooks/exhaustive-deps

	const patchTrack = (patch: Partial<Track>, coalesce?: string) =>
		commit(
			{ ...project, tracks: project.tracks.map((item) => (item.id === track.id ? { ...item, ...patch } : item)) },
			coalesce ? { coalesce } : undefined,
		);
	const setOptions = (patch: Partial<EnhanceOptions>, coalesce?: string) =>
		patchTrack({ enhance: { ...track.enhance, ...patch } }, coalesce);
	const options = track.enhance;

	const status = task
		? `${task.message || "处理中"} ${Math.round(task.progress * 100)}%`
		: dirty
			? attempted.current === signature
				? "上次重算没成功，再改一下设置会重试"
				: processedCount < takes.length
					? "有新录的段落，马上处理"
					: "设置已改，马上按新设置重算"
			: takes.length === 0
				? "这一行还没有录音"
				: report
					? `${takes.length > 1 ? `${takes.length} 段录音都已处理，` : "已处理，"}${track.useEnhanced ? "成片用处理后的声音" : "成片用原声"}`
					: "还没处理";

	return (
		<li ref={cardRef} className={`voice-track-card ${focused ? "focused" : ""}`}>
			<div className="voice-track-top">
				<div className="grow">
					<strong>{track.name}</strong>
					<div className="muted small-text">{status}</div>
				</div>
				{!report && (
					<button
						type="button"
						className="primary small"
						disabled={busy || takes.length === 0}
						onClick={() => void api.enhanceTrack(project.id, track.id, options).catch(onError)}
					>
						处理
					</button>
				)}
			</div>

			{!report && !task && takes.length > 0 && (
				<p className="muted small-text voice-intro">点「处理」会自动去杂音、拉平忽大忽小的音量、调到播客标准响度。原始录音不会被改动。</p>
			)}

			{report && (
				<section className="voice-block">
					<div className="voice-block-title">已自动完成</div>
					<ul className="voice-findings">
						{findings(report).map((row) => (
							<li key={row.text} className={row.ok ? "done" : "skip"}>
								<span className="voice-finding-mark" aria-hidden="true">
									{row.ok ? "✓" : "·"}
								</span>
								<span className="grow">{row.text}</span>
								{row.value && <span className="mono muted">{row.value}</span>}
							</li>
						))}
					</ul>
				</section>
			)}

			<section className="voice-block">
				<div className="voice-block-title">
					可以调整<span className="muted">改完自动重算</span>
				</div>
				<label className="slider-row voice-amount" title="往左保留一点环境感，往右把杂音压得更干净">
					<span>降噪</span>
					<span className="voice-amount-end muted small-text">轻</span>
					<input
						type="range"
						min={0}
						max={1}
						step={0.05}
						value={options.strength}
						aria-label={`${track.name} 降噪强度`}
						onChange={(event) => setOptions({ strength: Number(event.target.value) }, `strength-${track.id}`)}
					/>
					<span className="voice-amount-end muted small-text">重</span>
				</label>

				<div className="voice-timbre">
					<span className="voice-timbre-label">音色</span>
					<div className="preset-row">
						{TIMBRES.map((item) => (
							<button
								key={item.id}
								type="button"
								title={item.hint}
								className={`chip ${options.timbre === item.id ? "active" : ""}`}
								onClick={() => setOptions({ timbre: item.id })}
							>
								{item.label}
							</button>
						))}
					</div>
				</div>

				<label className="slider-row voice-track-gain" title="这位说话人整体大声或小声一点，双击归零">
					<span>音量</span>
					<input
						type="range"
						min={-18}
						max={18}
						step={1}
						value={track.gainDb}
						aria-label={`${track.name} 音量`}
						onChange={(event) => patchTrack({ gainDb: Number(event.target.value) }, `gain-${track.id}`)}
						onDoubleClick={() => patchTrack({ gainDb: 0 })}
					/>
					<span className="value">
						{track.gainDb > 0 ? "+" : ""}
						{track.gainDb} dB
					</span>
				</label>
			</section>

			<button type="button" className="ghost small icon-btn enhance-adv-toggle" aria-expanded={detail} onClick={() => setDetail((v) => !v)}>
				<span>更多选项</span>
				<IconChevronDown size={13} className={detail ? "flip-up" : ""} />
			</button>
			{detail && (
				<fieldset className="group">
					{processedCount > 0 && (
						<label className="inline">
							<input type="checkbox" checked={!track.useEnhanced} onChange={(event) => patchTrack({ useEnhanced: !event.target.checked })} />
							这位说话人在成片里用原声（不用处理结果）
						</label>
					)}
					<label className="inline">
						<input type="checkbox" checked={options.denoise} onChange={(event) => setOptions({ denoise: event.target.checked })} />
						降噪（底噪已经很低时自动跳过）
					</label>
					<label className="inline">
						<input type="checkbox" checked={options.leveler} onChange={(event) => setOptions({ leveler: event.target.checked })} />
						拉平音量（起伏超过 8 dB 才动手）
					</label>
					<label className="inline">
						<input type="checkbox" checked={options.highpass} onChange={(event) => setOptions({ highpass: event.target.checked })} />
						去掉低频嗡嗡声（空调 / 喷麦）
					</label>
					<label className="inline">
						<input type="checkbox" checked={options.deess} onChange={(event) => setOptions({ deess: event.target.checked })} />
						柔化刺耳的咝咝声
					</label>
					<label className="slider-row">
						<span>响度标准</span>
						<select value={options.targetLufs} onChange={(event) => setOptions({ normalize: true, targetLufs: Number(event.target.value) })}>
							<option value={-16}>播客通用</option>
							<option value={-19}>播客轻柔</option>
							<option value={-14}>视频更响</option>
						</select>
					</label>
					<label className="inline">
						<input type="checkbox" checked={track.muted} onChange={(event) => patchTrack({ muted: event.target.checked })} />
						静音这条轨
					</label>
				</fieldset>
			)}
		</li>
	);
}

export function VoicePanel({ project, commit, onError, focusTrackId = null }: Omit<CardProps, "track" | "focused"> & { focusTrackId?: string | null }) {
	useStore(tasks);
	const { mode, held } = useStore(monitor);
	const voices = project.tracks.filter(isVoice);
	const processed = project.takes.some((take) => Boolean(take.enhancedAsset));
	const pipelineBusy = Boolean(runningTask(project.id, "pipeline"));
	// 一段都没处理过的行（处理过的行有新段时由卡片自己补处理）
	const pending = pipelineBusy
		? []
		: voices.filter((track) => {
				const takes = rowTakes(project, track);
				return takes.length > 0 && takes.every((take) => !take.enhancedAsset) && !runningTask(project.id, "enhance", track.id);
			});
	const unrepaired = project.takes.some((take) => take.enhancedAsset && !take.repairedAsset);
	const shown: MonitorMode = held ? "original" : mode;
	const hint = MONITOR_OPTIONS.find((item) => item.id === shown)?.hint;

	return (
		<>
			{processed && (
				<section className="voice-compare" aria-label="试听对比">
					<div className="voice-block-title">
						试听对比<span className="muted">播放时切换，或按住 <kbd>A</kbd> 临时听原声</span>
					</div>
					<div className="segmented small voice-compare-switch" role="radiogroup" aria-label="试听">
						{MONITOR_OPTIONS.map((item) => (
							<button
								key={item.id}
								type="button"
								role="radio"
								aria-checked={shown === item.id}
								className={shown === item.id ? "active" : ""}
								onClick={() => setMonitorMode(project.id, item.id)}
							>
								{item.label}
							</button>
						))}
					</div>
					<p className={`muted small-text voice-compare-hint ${shown === "removed" ? "warn" : ""}`}>
						{hint}
						{shown === "removed" && unrepaired && " 没有降噪的说话人在这一档是静音。"}
					</p>
				</section>
			)}

			{pending.length > 1 && (
				<button
					type="button"
					className="primary"
					onClick={() => {
						for (const track of pending) void api.enhanceTrack(project.id, track.id, track.enhance).catch(onError);
					}}
				>
					一次处理 {pending.length} 位说话人
				</button>
			)}

			<ul className="track-list">
				{voices.map((track) => (
					<VoiceCard
						key={track.id}
						project={project}
						track={track}
						commit={commit}
						onError={onError}
						focused={track.id === focusTrackId}
					/>
				))}
			</ul>
		</>
	);
}
