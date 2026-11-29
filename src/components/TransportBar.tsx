/**
 * [INPUT]: 依赖 react 与 lib/{api,format,stores} 与 Icons；依赖 ui/ 的 Slider
 * [OUTPUT]: 导出 TransportBar 底部三段居中式精密播控与立体声电平表组件
 * [POS]: Editor 底部播控条，集中管理时间线抽屉开关（showTimelineToggle 可隐藏，Show Notes 核对时间戳时复用）、居中播控仪表簇、WSOLA 倍速直选菜单、立体声主电平与总音量
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect, useRef, useState } from "react";
import type { PlaybackStatus, Timeline } from "../lib/api";
import { clock, db, duration } from "../lib/format";
import { playback } from "../lib/stores";
import { IconCheck, IconPause, IconPlay, IconSkipBack, IconSkipForward, IconVolume, IconWaveform } from "./Icons";
import { Slider } from "../ui/Slider";

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 1.75, 2];

interface Props {
	status: PlaybackStatus;
	timeline: Timeline;
	masterGainDb: number;
	timelineOpen: boolean;
	showTimelineToggle?: boolean;
	onTogglePlay: () => void;
	onSeek: (time: number) => void;
	onSetSpeed: (speed: number) => void;
	onToggleTimeline: () => void;
	onMasterGain: (gainDb: number) => void;
}

function StereoVu({ levelL, levelR }: { levelL: number; levelR: number }) {
	const bar = (level: number) => {
		const val = db(level);
		const pct = Math.max(0, Math.min(100, ((val + 54) / 54) * 100));
		const tone = val > -1.5 ? "clip" : val > -10 ? "hot" : "ok";
		return (
			<div className="vu-track">
				<div className={`vu-bar ${tone}`} style={{ width: `${pct}%` }} />
			</div>
		);
	};
	return (
		<div className="vu-meter" title="立体声主输出电平 (L / R)">
			{bar(levelL)}
			{bar(levelR)}
		</div>
	);
}

export function TransportBar({
	status,
	timeline,
	masterGainDb,
	timelineOpen,
	showTimelineToggle = true,
	onTogglePlay,
	onSeek,
	onSetSpeed,
	onToggleTimeline,
	onMasterGain,
}: Props) {
	const [speedOpen, setSpeedOpen] = useState(false);
	const speedRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!speedOpen) return;
		const onDown = (event: MouseEvent) => {
			if (speedRef.current && !speedRef.current.contains(event.target as Node)) setSpeedOpen(false);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") setSpeedOpen(false);
		};
		window.addEventListener("mousedown", onDown);
		window.addEventListener("keydown", onKey);
		return () => {
			window.removeEventListener("mousedown", onDown);
			window.removeEventListener("keydown", onKey);
		};
	}, [speedOpen]);

	const original = timeline.sessionDuration;
	const edited = timeline.outputDuration;
	const speed = status.speed || 1;
	const speedLabel = `${speed.toFixed(speed % 1 === 0 ? 0 : 2).replace(/0$/, "")}x`;
	const saved = original - timeline.voiceDuration;

	return (
		<footer className="transport">
			<div className="transport-left">
				{showTimelineToggle && (
					<button
						type="button"
						className={`ghost small icon-btn ${timelineOpen ? "active" : ""}`}
						onClick={onToggleTimeline}
						title="展开/收起波形时间线 (⌘J)"
					>
						<IconWaveform size={13} />
						时间线
					</button>
				)}
				{original > 0 && (
					<span className="muted small-text mono transport-delta">
						{clock(timeline.voiceDuration)}
						{saved > 0.5 ? ` · 省 ${duration(saved)}` : ""}
					</span>
				)}
			</div>

			<div className="transport-center">
				<div className="transport-controls">
					<button
						type="button"
						className="ghost icon"
						onClick={() => onSeek(playback.get().time - 5)}
						title="后退 5 秒 (←)"
					>
						<IconSkipBack size={15} />
					</button>
					<button
						type="button"
						className="play"
						onClick={onTogglePlay}
						aria-label={status.playing ? "暂停" : "播放"}
						title="播放 / 暂停 (Space)"
					>
						{status.playing ? <IconPause size={14} /> : <IconPlay size={14} />}
					</button>
					<button
						type="button"
						className="ghost icon"
						onClick={() => onSeek(playback.get().time + 5)}
						title="前进 5 秒 (→)"
					>
						<IconSkipForward size={15} />
					</button>
				</div>

				<span className="time">
					{clock(status.time, true)} <span className="muted">/ {clock(Math.max(edited, status.duration))}</span>
				</span>

				<div ref={speedRef} className="menu-anchor">
					<button
						type="button"
						className={`speed-btn ${speed !== 1 ? "fast" : ""} ${speedOpen ? "active" : ""}`}
						aria-expanded={speedOpen}
						aria-haspopup="menu"
						onClick={() => setSpeedOpen((v) => !v)}
						title="选择播放倍速（快捷键 ⇧J / ⇧K / ⇧L）"
					>
						{speedLabel}
					</button>
					{speedOpen && (
						<div className="menu up speed-pop" role="menu" aria-label="播放倍速">
							{SPEED_OPTIONS.map((item) => {
								const active = Math.abs(item - speed) < 0.02;
								return (
									<button
										key={item}
										type="button"
										role="menuitemradio"
										aria-checked={active}
										className={active ? "active" : undefined}
										onClick={() => {
											onSetSpeed(item);
											setSpeedOpen(false);
										}}
									>
										<span className="mono">{item}x</span>
										{active && <IconCheck size={12} />}
									</button>
								);
							})}
						</div>
					)}
				</div>
			</div>

			<div className="transport-right">
				<StereoVu levelL={status.levelL ?? 0} levelR={status.levelR ?? 0} />
				<label className="inline small-text">
					<IconVolume size={14} className="muted" />
					<Slider className="transport-gain" min={-20} max={10} step={0.5} value={masterGainDb} aria-label="成片音量" onChange={onMasterGain} onReset={() => onMasterGain(0)} />
					<span className="value">{masterGainDb.toFixed(1)} dB</span>
				</label>
			</div>
		</footer>
	);
}
