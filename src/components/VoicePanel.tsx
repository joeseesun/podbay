/**
 * [INPUT]: 依赖 react、ui/Switch、lib/api 的 Project/Track/EnhanceOptions/EnhanceReport/MonitorMode 与 enhanceTrack；
 *          依赖 lib/monitor 的试听模式；依赖 lib/stores 的 runningTask、tasks；依赖 lib/timeline 的 isVoice；依赖 lib/voiceRows 的行状态；依赖 Icons
 * [OUTPUT]: 导出 VoiceCard（一位说话人的降噪与美化控制，含顶部直开关、模式白话说明、进度条与收进高级设置的试听对比）、VoiceCompare（试听对比）、VoiceRowsSummary（本期各说话人一行摘要）
 * [POS]: 检查器里声音相关的三块，由 Inspector / TrackInspector 按选中内容装配：开关与模式即切即用并自动开启成片效果，试听对比退居「高级设置」，当前误停留在原声试听时弹出显著提示条
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { api, type DenoiseMode, type EnhanceOptions, type EnhanceReport, type MonitorMode, type Project, type Track, type VoiceTimbre } from "../lib/api";
import { monitor, setMonitorMode } from "../lib/monitor";
import { runningTask, tasks, useStore } from "../lib/stores";
import { isVoice } from "../lib/timeline";
import type { ProjectHandle } from "../lib/useProject";
import { rowState } from "../lib/voiceRows";
import { Switch } from "../ui/Switch";
import { IconChevronDown } from "./Icons";
import { ChoiceField, Disclosure, Section, SliderField, ToggleField } from "./InspectorFields";

const MONITOR_OPTIONS: Array<{ id: MonitorMode; label: string; hint: string }> = [
	{ id: "product", label: "处理后", hint: "现在听到的就是导出的成片。" },
	{ id: "original", label: "原声", hint: "原始录音，已调到和处理后一样响，方便比较。" },
	{ id: "removed", label: "去掉的杂音", hint: "只播放被去掉的部分，应该只有杂音。听到人声，就把「降噪」往左拉。" },
];

const DENOISE_MODES: Array<{ id: DenoiseMode; label: string; hint: string; summary: string }> = [
	{
		id: "isolate",
		label: "自然人声",
		hint: "保留原声饱满音色与自然尾音，智能过滤背景音、键盘与切菜声（推荐）",
		summary: "当前：自然人声 · 保留原声质感与自然尾音，智能过滤环境背景音",
	},
	{
		id: "deep",
		label: "强力去背景",
		hint: "双重 AI 净化＋瞬态敲击拦截，专治重度环境声、大声音乐与嘈杂现场",
		summary: "当前：强力去背景 · 深度剥离重度环境声与敲击瞬态，适合极嘈杂环境",
	},
];

const TIMBRES: Array<{ id: VoiceTimbre; label: string; hint: string; summary: string }> = [
	{ id: "natural", label: "原味", hint: "不做额外 EQ 染色", summary: "音色：原味 · 保留麦克风原本声音质感" },
	{ id: "warm", label: "温暖", hint: "厚一点、闷声少一点", summary: "音色：温暖 · 适度厚润中低频，消减房间闷感" },
	{ id: "clear", label: "通透", hint: "咬字更靠前", summary: "音色：通透 · 提升咬字清晰度与亮度" },
];

const db = (value: number) => `${Math.round(value)}`;

function engineLabel(engine: string): string {
	switch (engine) {
		case "apple_voice_isolation":
			return "自然人声隔离（系统神经引擎）";
		case "apple_voice_isolation+dfn3":
			return "强力去背景（系统隔离 + DFN3）";
		case "apple_voice_isolation+rnnoise":
			return "强力去背景（系统隔离 + 备用）";
		case "deepfilternet3":
			return "深度频谱降噪（DeepFilterNet3）";
		case "rnnoise":
			return "压低背景杂音（备用引擎）";
		default:
			return "压低背景杂音";
	}
}

/** 实测结果 → 一行行人话。✓ 做了且有数值；· 判断后没必要做 */
function findings(report: EnhanceReport): Array<{ ok: boolean; text: string; value?: string }> {
	const rows: Array<{ ok: boolean; text: string; value?: string }> = [];
	const { floorBeforeDb: before, floorAfterDb: after } = report;
	if (report.engine === "none") {
		rows.push({ ok: false, text: "未开启降噪或强度为 0", value: before != null ? `${db(before)} dB` : undefined });
	} else {
		rows.push({
			ok: true,
			text: engineLabel(report.engine),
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
	/** 整轨检查器已有独立音量滑块时隐藏此处音量控件 */
	hideVolume?: boolean;
}

/** 一位说话人的声音处理：开关直接决定听感与波形是否启用降噪，模式/音色附带白话解释，「试听对比」折叠进高级设置 */
export function VoiceCard({ project, track, commit, onError, collapsible = false, hideVolume = false }: CardProps) {
	useStore(tasks);
	const mon = useStore(monitor);
	const task = runningTask(project.id, "enhance", track.id);
	// 流水线「声音修复」也在处理：同样算忙
	const busy = Boolean(task || runningTask(project.id, "pipeline"));
	const { takes, report, processedCount, stale } = rowState(project, track);

	const patchTrack = (patch: Partial<Track>, coalesce?: string) =>
		commit(
			{ ...project, tracks: project.tracks.map((item) => (item.id === track.id ? { ...item, ...patch } : item)) },
			coalesce ? { coalesce } : undefined,
		);
	const setOptions = (patch: Partial<EnhanceOptions>, coalesce?: string) => {
		setMonitorMode(project.id, "product");
		patchTrack({ useEnhanced: true, enhance: { ...track.enhance, ...patch } }, coalesce);
	};
	const options = track.enhance;
	// 旧工程里的 "natural" 档已收敛到默认的「自然人声」显示
	const denoiseMode: DenoiseMode = options.denoiseMode === "deep" ? "deep" : "isolate";
	const modeMeta = DENOISE_MODES.find((item) => item.id === denoiseMode) ?? DENOISE_MODES[0];
	const timbreMeta = TIMBRES.find((item) => item.id === options.timbre) ?? TIMBRES[0];

	const runEnhance = () => {
		setMonitorMode(project.id, "product");
		if (!track.useEnhanced) patchTrack({ useEnhanced: true });
		void api.enhanceTrack(project.id, track.id, options).catch(onError);
	};

	const toggleEnabled = (enabled: boolean) => {
		if (!enabled) {
			patchTrack({ useEnhanced: false });
			return;
		}
		setMonitorMode(project.id, "product");
		patchTrack({ useEnhanced: true });
		if (takes.length > 0 && processedCount === 0 && !busy) {
			void api.enhanceTrack(project.id, track.id, options).catch(onError);
		}
	};

	const noiseDrop =
		report && report.engine !== "none" && report.floorBeforeDb != null && report.floorAfterDb != null
			? `背景音 ${db(report.floorBeforeDb)} → ${db(report.floorAfterDb)} dB`
			: null;

	return (
		<Section
			title={hideVolume ? "降噪与人声美化" : `说话人 · ${track.name}`}
			collapsible={collapsible}
			aside={
				<Switch
					size="compact"
					checked={track.useEnhanced}
					disabled={takes.length === 0}
					onChange={toggleEnabled}
					label={track.useEnhanced ? "已开启" : "未开启"}
				/>
			}
		>
			{takes.length === 0 ? (
				<p className="muted small-text">这一行还没有录音。点音轨头的 ● 从播放头录一段。</p>
			) : null}

			{mon.mode !== "product" && (
				<div className="voice-monitor-banner">
					<span>正在试听：{mon.mode === "original" ? "未降噪原声" : "被过滤掉的杂音"}</span>
					<button type="button" className="ghost small" onClick={() => setMonitorMode(project.id, "product")}>
						切回处理后
					</button>
				</div>
			)}

			{task && (
				<div className="voice-progress">
					<div className="voice-progress-track">
						<div className="voice-progress-fill" style={{ width: `${Math.round(task.progress * 100)}%` }} />
					</div>
					<span className="mono muted small-text">{task.message || "降噪计算中"} {Math.round(task.progress * 100)}%</span>
				</div>
			)}

			{!task && report && (
				<div className="voice-summary-bar">
					<span className={track.useEnhanced ? "ok" : "muted"}>
						{!track.useEnhanced
							? "降噪效果已暂关（波形与试听均为原声）"
							: stale
								? processedCount < takes.length
									? "新录音待补充降噪…"
									: "参数已改，正在自动重算…"
								: noiseDrop
									? `✓ 已生效 · ${noiseDrop}`
									: "✓ 降噪美化已生效"}
					</span>
				</div>
			)}

			<ChoiceField
				label="模式"
				value={denoiseMode}
				options={DENOISE_MODES.map((item) => ({ id: item.id, label: item.label, title: item.hint }))}
				onChange={(mode) => setOptions({ denoise: true, denoiseMode: mode })}
			/>
			<p className="voice-mode-desc">{modeMeta.summary}</p>

			<SliderField
				label="强度"
				value={Math.round(options.strength * 100)}
				min={0}
				max={100}
				step={5}
				unit="%"
				digits={0}
				resetTo={75}
				title="往左保留一点环境感，往右把人声之外的背景音压得更干净；改完自动重算"
				onChange={(value) => setOptions({ denoise: value > 0, strength: value / 100 }, `strength-${track.id}`)}
			/>

			<ChoiceField label="音色" value={options.timbre} options={TIMBRES.map((item) => ({ id: item.id, label: item.label, title: item.hint }))} onChange={(timbre) => setOptions({ timbre })} />
			<p className="voice-mode-desc">{timbreMeta.summary}</p>

			{!hideVolume && (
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
			)}

			{takes.length > 0 && (
				<div className="voice-action-row">
					<button
						type="button"
						className={report && !stale && track.useEnhanced ? "secondary small" : "primary small"}
						disabled={busy}
						onClick={runEnhance}
					>
						{task ? `计算中 ${Math.round(task.progress * 100)}%` : report ? "重新降噪计算" : "立即降噪美化"}
					</button>
				</div>
			)}
			<p className="voice-mode-desc">始终基于原始录音无损重算，调参不会反复损伤原声</p>

			{report && (
				<Disclosure title="处理实测结论">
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
			<Disclosure title="高级设置（试听对比与精细滤波）">
				<VoiceCompare project={project} />
				<ToggleField label="自动降噪" hint="总开关；关掉后仅保留音色和响度对齐" checked={options.denoise} onChange={(denoise) => setOptions({ denoise })} />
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

/** 试听对比：处理后 / 原声 / 去掉的杂音（收在「高级设置」内），带一句随选择变化的说明。没有处理结果时不显示 */
export function VoiceCompare({ project }: { project: Project }) {
	const { mode, held } = useStore(monitor);
	const processed = project.takes.some((take) => Boolean(take.enhancedAsset));
	if (!processed) return null;
	const unrepaired = project.takes.some((take) => take.enhancedAsset && !take.repairedAsset);
	const shown: MonitorMode = held ? "original" : mode;
	const hint = MONITOR_OPTIONS.find((item) => item.id === shown)?.hint;
	return (
		<div className="voice-compare">
			<div className="ins-section-head">
				<h3>试听对比</h3>
				<span className="muted small-text">按住 <kbd>A</kbd> 临时听原声</span>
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
		</div>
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
