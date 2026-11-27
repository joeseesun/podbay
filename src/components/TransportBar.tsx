/**
 * [INPUT]: 依赖 lib/{api,format,stores} 与 Icons
 * [OUTPUT]: 导出 TransportBar 底部三段居中式精密播控与立体声电平表组件
 * [POS]: Editor 底部播控条，集中管理时间线抽屉开关、居中播控仪表簇、WSOLA 变速不变调、立体声主电平与总音量
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { PlaybackStatus, Timeline } from "../lib/api";
import { clock, db, duration } from "../lib/format";
import { playback } from "../lib/stores";
import { IconPause, IconPlay, IconSkipBack, IconSkipForward, IconVolume, IconWaveform } from "./Icons";

interface Props {
	status: PlaybackStatus;
	timeline: Timeline;
	masterGainDb: number;
	timelineOpen: boolean;
	onTogglePlay: () => void;
	onSeek: (time: number) => void;
	onCycleSpeed: () => void;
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
	onTogglePlay,
	onSeek,
	onCycleSpeed,
	onToggleTimeline,
	onMasterGain,
}: Props) {
	const original = timeline.sessionDuration;
	const edited = timeline.outputDuration;
	const speed = status.speed || 1;
	const speedLabel = `${speed.toFixed(speed % 1 === 0 ? 0 : 2).replace(/0$/, "")}x`;
	const saved = original - timeline.voiceDuration;

	return (
		<footer className="transport">
			<div className="transport-left">
				<button
					type="button"
					className={`ghost small icon-btn ${timelineOpen ? "active" : ""}`}
					onClick={onToggleTimeline}
					title="展开/收起波形时间线 (⌘J)"
				>
					<IconWaveform size={13} />
					时间线
				</button>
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

				<button
					type="button"
					className={`speed-btn ${speed !== 1 ? "fast" : ""}`}
					onClick={onCycleSpeed}
					title="变速不变调播放倍速（点击切换，或按 ⇧J / ⇧K / ⇧L）"
				>
					{speedLabel}
				</button>
			</div>

			<div className="transport-right">
				<StereoVu levelL={status.levelL ?? 0} levelR={status.levelR ?? 0} />
				<label className="inline small-text">
					<IconVolume size={14} className="muted" />
					<input
						type="range"
						style={{ width: 84 }}
						min={-20}
						max={10}
						step={0.5}
						value={masterGainDb}
						onChange={(event) => onMasterGain(Number(event.target.value))}
						onDoubleClick={() => onMasterGain(0)}
					/>
					<span className="value">{masterGainDb.toFixed(1)} dB</span>
				</label>
			</div>
		</footer>
	);
}
