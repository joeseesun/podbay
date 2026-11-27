/**
 * [INPUT]: 依赖 lib/api（SoundcheckReport）、lib/format（db）与 Icons
 * [OUTPUT]: 导出 StudioMeter 广电级黄金区电平表与 SoundcheckCard 试音体检卡
 * [POS]: 录音室侧边栏的声压监测与录前音质自检组件
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect, useRef, useState } from "react";
import type { SoundcheckReport } from "../lib/api";
import { db } from "../lib/format";
import { IconCheck, IconPlay, IconWaveform } from "./Icons";

const MIN_DB = -54;

function dbToPct(value: number): number {
	return Math.max(0, Math.min(100, ((value - MIN_DB) / -MIN_DB) * 100));
}

interface MeterProps {
	level: number;
	clips: number;
	silentSeconds: number;
	recording: boolean;
	muted: boolean;
	onResetClips: () => void;
}

export function StudioMeter({ level, clips, silentSeconds, recording, muted, onResetClips }: MeterProps) {
	const value = db(level);
	const pct = dbToPct(value);
	const [holdPct, setHoldPct] = useState(0);
	const holdRef = useRef({ pct: 0, at: 0 });

	useEffect(() => {
		const now = performance.now();
		if (pct >= holdRef.current.pct || now - holdRef.current.at > 1400) {
			holdRef.current = { pct, at: now };
			setHoldPct(pct);
		}
	}, [pct]);

	const tone = value > -1.5 ? "clip" : value > -9 ? "hot" : "ok";
	const sweetStart = dbToPct(-18);
	const sweetWidth = dbToPct(-12) - sweetStart;
	const sweetCenter = sweetStart + sweetWidth / 2;
	const silentAlert = recording && !muted && silentSeconds >= 5;

	return (
		<div className="studio-meter-wrap">
			<div
				className="studio-meter"
				role="meter"
				aria-valuemin={MIN_DB}
				aria-valuemax={0}
				aria-valuenow={Math.round(value)}
				aria-label="输入电平"
			>
				<div className="meter-sweet" style={{ left: `${sweetStart}%`, width: `${sweetWidth}%` }} title="黄金电平区 -18 ~ -12 dB" />
				<div className={`meter-fill ${tone}`} style={{ width: `${pct}%` }} />
				{holdPct > 2 && <div className="meter-hold" style={{ left: `${holdPct}%` }} />}
				<span className="meter-label">{muted ? "已静音" : value <= MIN_DB ? "—" : `${Math.round(value)} dB`}</span>
			</div>
			<div className="meter-scale">
				<span style={{ left: `${dbToPct(-48)}%` }}>-48</span>
				<span style={{ left: `${dbToPct(-30)}%` }}>-30</span>
				<span className="sweet-label" style={{ left: `${sweetCenter}%` }}>黄金区</span>
				<span style={{ left: `${dbToPct(-6)}%` }}>-6</span>
				<span className="scale-end" style={{ left: "100%" }}>0</span>
			</div>
			{(clips > 0 || silentAlert) && (
				<div className="meter-alerts">
					{clips > 0 && (
						<button type="button" className="clip-badge" onClick={onResetClips} title="点击清零爆音计数">
							爆音 ×{clips}（点击归零）
						</button>
					)}
					{silentAlert && <span className="silent-badge">已连续 {Math.floor(silentSeconds)}s 无信号，请检查静音键</span>}
				</div>
			)}
		</div>
	);
}

interface SoundcheckProps {
	checking: boolean;
	playing: boolean;
	disabled: boolean;
	sources: string[];
	sourceIndex: number;
	report: SoundcheckReport | null;
	onSelectSource: (index: number) => void;
	onCheck: () => void;
	onPlay: () => void;
}

const VERDICT_LABEL: Record<SoundcheckReport["verdict"], { text: string; cls: string }> = {
	great: { text: "音质极佳", cls: "ok" },
	too_quiet: { text: "音量偏轻", cls: "warn" },
	too_loud: { text: "有爆音风险", cls: "err" },
	noisy: { text: "底噪偏高", cls: "warn" },
	no_signal: { text: "无声音输入", cls: "err" },
};

export function SoundcheckCard({
	checking,
	playing,
	disabled,
	sources,
	sourceIndex,
	report,
	onSelectSource,
	onCheck,
	onPlay,
}: SoundcheckProps) {
	const meta = report ? VERDICT_LABEL[report.verdict] : null;
	const flat = !report && sources.length <= 1;
	return (
		<div className={flat ? "soundcheck-flat" : "soundcheck-card"}>
			{sources.length > 1 && (
				<select
					aria-label="选择试音音轨"
					value={sourceIndex}
					disabled={checking}
					onChange={(event) => onSelectSource(Number(event.target.value))}
				>
					{sources.map((name, idx) => (
						<option key={`${idx}-${name}`} value={idx}>
							体检音轨：{name}
						</option>
					))}
				</select>
			)}
			<div className="row">
				<button type="button" className="secondary small icon-btn grow" disabled={disabled || checking} onClick={onCheck}>
					<IconWaveform size={13} />
					{checking ? "试音分析中（正常说话 4 秒）…" : "4 秒试音体检"}
				</button>
				{report && (
					<button type="button" className="secondary small icon-btn" disabled={playing || checking} onClick={onPlay}>
						<IconPlay size={12} />
						{playing ? "回放中…" : "听回放"}
					</button>
				)}
			</div>
			{report && meta && (
				<div className={`sc-report ${meta.cls}`}>
					<div className="row">
						<span className={`badge ${meta.cls === "ok" || report.appliedGainDb !== null ? "ok" : "warn"}`}>
							{(meta.cls === "ok" || report.appliedGainDb !== null) && <IconCheck size={10} />}
							{report.appliedGainDb !== null
								? `已自动设增益 ${report.appliedGainDb > 0 ? "+" : ""}${report.appliedGainDb} dB`
								: meta.text}
						</span>
						<span className="muted small-text mono">
							峰值 {report.peakDb.toFixed(1)} dB · 底噪 {report.noiseFloorDb.toFixed(0)} dB
						</span>
					</div>
					<p className="small-text">{report.advice}</p>
				</div>
			)}
		</div>
	);
}
