/**
 * [INPUT]: 依赖 react 的 useState；依赖 lib/api 的 Project/Track/EnhanceOptions/EnhanceReport/MonitorMode 与 enhanceTrack；
 *          依赖 lib/monitor 的试听模式；依赖 lib/stores 的 runningTask、tasks；依赖 lib/timeline 的 isVoice；依赖 lib/voiceRows 的行状态；依赖 Icons
 * [OUTPUT]: 导出 VoiceCard（一位说话人的声音处理）、VoiceCompare（试听对比）、VoiceRowsSummary（本期各说话人一行摘要）
 * [POS]: 检查器里声音相关的三块，由 Inspector.tsx 按选中内容装配（VOICE.md §8.2–8.4 的 V0 形态，DESIGN.md §4.6）。
 *        卡片分两段：「已自动完成」列实测结论，「可以调整」只有降噪、音色、音量。一张卡 = 一行（一位说话人），聚合它用到的所有录音；
 *        处方存在 Track.enhance。补处理由 lib/useAutoEnhance 在剪辑台层负责，这里只显示状态，没有「重新应用」按钮
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { api, type EnhanceOptions, type EnhanceReport, type MonitorMode, type Project, type Track, type VoiceTimbre } from "../lib/api";
import { monitor, setMonitorMode } from "../lib/monitor";
import { runningTask, tasks, useStore } from "../lib/stores";
import { isVoice } from "../lib/timeline";
import type { ProjectHandle } from "../lib/useProject";
import { rowState } from "../lib/voiceRows";
import { IconChevronDown } from "./Icons";
import { ChoiceField, Disclosure, Section, SliderField, ToggleField } from "./InspectorFields";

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
	/** 作为人声片段页下半部分时可折叠 */
	collapsible?: boolean;
}

/** 一位说话人的声音处理：一个分区，状态在标题右侧；降噪、音色、音量三个主控件，处理结果与更多选项折叠 */
export function VoiceCard({ project, track, commit, onError, collapsible = false }: CardProps) {
	useStore(tasks);
	const task = runningTask(project.id, "enhance", track.id);
	// 流水线「声音修复」也在处理：同样算忙
	const busy = Boolean(task || runningTask(project.id, "pipeline"));
	const { takes, report, processedCount, stale } = rowState(project, track);

	const patchTrack = (patch: Partial<Track>, coalesce?: string) =>
		commit(
			{ ...project, tracks: project.tracks.map((item) => (item.id === track.id ? { ...item, ...patch } : item)) },
			coalesce ? { coalesce } : undefined,
		);
	const setOptions = (patch: Partial<EnhanceOptions>, coalesce?: string) => patchTrack({ enhance: { ...track.enhance, ...patch } }, coalesce);
	const options = track.enhance;
	const process = () => void api.enhanceTrack(project.id, track.id, options).catch(onError);

	const status = task
		? `处理中 ${Math.round(task.progress * 100)}%`
		: stale
			? processedCount < takes.length
				? "新段待处理"
				: "按新设置重算中"
			: report
				? track.useEnhanced
					? "已处理"
					: "成片用原声"
				: "";

	return (
		<Section
			title={`说话人 · ${track.name}`}
			collapsible={collapsible}
			aside={
				takes.length > 0 && !report && !task ? (
					<button type="button" className="primary small" disabled={busy} onClick={process}>
						处理
					</button>
				) : (
					status && <span className={`ins-status ${task || stale ? "busy" : "done"}`}>{status}</span>
				)
			}
		>
			{takes.length === 0 ? (
				<p className="muted small-text">这一行还没有录音。点音轨头的 ● 从播放头录一段。</p>
			) : (
				!report &&
				!task && <p className="muted small-text">点「处理」会去杂音、拉平忽大忽小的音量、调到播客标准响度，原始录音不变。</p>
			)}
			<SliderField
				label="降噪"
				value={Math.round(options.strength * 100)}
				min={0}
				max={100}
				step={5}
				unit="%"
				digits={0}
				resetTo={50}
				title="往左保留一点环境感，往右把杂音压得更干净；改完自动重算"
				onChange={(value) => setOptions({ strength: value / 100 }, `strength-${track.id}`)}
			/>
			<ChoiceField label="音色" value={options.timbre} options={TIMBRES.map((item) => ({ id: item.id, label: item.label, title: item.hint }))} onChange={(timbre) => setOptions({ timbre })} />
			<SliderField
				label="音量"
				value={track.gainDb}
				min={-18}
				max={18}
				step={1}
				unit="dB"
				digits={0}
				resetTo={0}
				title="这位说话人整体大声或小声一点"
				onChange={(gainDb) => patchTrack({ gainDb }, `gain-${track.id}`)}
			/>
			{report && (
				<Disclosure title="处理结果">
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
				</Disclosure>
			)}
			<Disclosure title="更多选项">
				{processedCount > 0 && <ToggleField label="成片用原声" hint="不用处理结果" checked={!track.useEnhanced} onChange={(on) => patchTrack({ useEnhanced: !on })} />}
				<ToggleField label="降噪" hint="底噪很低时自动跳过" checked={options.denoise} onChange={(denoise) => setOptions({ denoise })} />
				<ToggleField label="拉平音量" hint="起伏超过 8 dB 才动手" checked={options.leveler} onChange={(leveler) => setOptions({ leveler })} />
				<ToggleField label="去低频嗡嗡声" hint="空调、喷麦" checked={options.highpass} onChange={(highpass) => setOptions({ highpass })} />
				<ToggleField label="柔化咝咝声" checked={options.deess} onChange={(deess) => setOptions({ deess })} />
				<ChoiceField
					label="响度"
					value={String(options.targetLufs) as "-16" | "-19" | "-14"}
					options={[
						{ id: "-16", label: "播客", title: "−16 LUFS，播客通用" },
						{ id: "-19", label: "轻柔", title: "−19 LUFS" },
						{ id: "-14", label: "视频", title: "−14 LUFS，视频更响" },
					]}
					onChange={(value) => setOptions({ normalize: true, targetLufs: Number(value) })}
				/>
			</Disclosure>
		</Section>
	);
}

/** 试听对比：处理后 / 原声 / 去掉的杂音，带一句随选择变化的说明。没有处理结果时不显示 */
export function VoiceCompare({ project }: { project: Project }) {
	const { mode, held } = useStore(monitor);
	const processed = project.takes.some((take) => Boolean(take.enhancedAsset));
	if (!processed) return null;
	const unrepaired = project.takes.some((take) => take.enhancedAsset && !take.repairedAsset);
	const shown: MonitorMode = held ? "original" : mode;
	const hint = MONITOR_OPTIONS.find((item) => item.id === shown)?.hint;
	return (
		<Section title="试听对比" aside={<span className="muted small-text">按住 <kbd>A</kbd> 临时听原声</span>}>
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
		</Section>
	);
}

/** 本期各说话人一行：名字、状态、「设置」进入这位说话人。一段都没处理过的行可一次处理 */
export function VoiceRowsSummary({ project, onError, onSelectRow }: { project: Project; onError: (error: unknown) => void; onSelectRow: (trackId: string) => void }) {
	useStore(tasks);
	const voices = project.tracks.filter(isVoice).filter((track) => track.voiceClips.length > 0);
	if (voices.length === 0) return null;
	const pipelineBusy = Boolean(runningTask(project.id, "pipeline"));
	const untouched = pipelineBusy ? [] : voices.filter((track) => rowState(project, track).untouched && !runningTask(project.id, "enhance", track.id));
	return (
		<Section title="说话人" aside={<span className="muted small-text">点进去调降噪与音色</span>}>
			<ul className="voice-rows">
				{voices.map((track) => {
					const task = runningTask(project.id, "enhance", track.id);
					const { takes, report, stale } = rowState(project, track);
					const status = task
						? `处理中 ${Math.round(task.progress * 100)}%`
						: stale
							? "待补处理"
							: report
								? report.floorBeforeDb != null && report.floorAfterDb != null && report.engine !== "none"
									? `底噪 ${Math.round(report.floorBeforeDb)} → ${Math.round(report.floorAfterDb)} dB`
									: "已处理"
								: `${takes.length} 段 · 未处理`;
					return (
						<li key={track.id}>
							<button type="button" className="voice-row" onClick={() => onSelectRow(track.id)}>
								<strong>{track.name}</strong>
								<span className="muted small-text grow">{status}</span>
								<IconChevronDown size={13} className="voice-row-go" />
							</button>
						</li>
					);
				})}
			</ul>
			{untouched.length > 0 && (
				<button
					type="button"
					className="primary"
					onClick={() => {
						for (const track of untouched) void api.enhanceTrack(project.id, track.id, track.enhance).catch(onError);
					}}
				>
					{untouched.length > 1 ? `一次处理 ${untouched.length} 位说话人` : `处理「${untouched[0].name}」的声音`}
				</button>
			)}
		</Section>
	);
}
