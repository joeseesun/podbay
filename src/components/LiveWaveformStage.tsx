/**
 * [INPUT]: 依赖 lib/api（MarkerKind, SourceSpec）、lib/format（clock, VOICE_COLORS）、lib/theme（cssVar，按画布所在的局部主题取色）与 Icons
 * [OUTPUT]: 导出 LiveWaveformStage 实时多轨滚动波形舞台及 LiveSample/LiveMarker 类型
 * [POS]: 录制台主舞台的「波形」视图，为无稿自由对谈与访谈提供高帧率波形安全感与实时标记旗帜
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { type MutableRefObject, useEffect, useRef } from "react";
import type { MarkerKind, SourceSpec } from "../lib/api";
import { clock, VOICE_COLORS } from "../lib/format";
import { cssVar } from "../lib/theme";
import { IconBookmark, IconWaveform } from "./Icons";

export interface LiveSample {
	time: number;
	levels: number[];
	clipped: boolean[];
}

export interface LiveMarker {
	id: string;
	time: number;
	label: string;
	kind: MarkerKind;
}

interface Props {
	sources: SourceSpec[];
	historyRef: MutableRefObject<LiveSample[]>;
	markers: LiveMarker[];
	phase: "setup" | "recording" | "stopping";
	elapsed: number;
	paused: boolean;
	onDropMarker: (kind: MarkerKind) => void;
	onRetake: () => void;
}

const MARKER_COLOR: Record<MarkerKind, string> = {
	chapter: "#a78bfa",
	highlight: "#fbbf24",
	todo: "#f87171",
};

export function LiveWaveformStage({
	sources,
	historyRef,
	markers,
	phase,
	elapsed,
	paused,
	onDropMarker,
	onRetake,
}: Props) {
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const latestRef = useRef({ sources, markers, phase, elapsed, paused });
	latestRef.current = { sources, markers, phase, elapsed, paused };

	useEffect(() => {
		let frame = 0;
		const draw = () => {
			const canvas = canvasRef.current;
			if (canvas) {
				const ctx = canvas.getContext("2d");
				if (ctx) {
					const rect = canvas.getBoundingClientRect();
					const width = Math.max(200, Math.floor(rect.width));
					const height = Math.max(180, Math.floor(rect.height));
					const dpr = window.devicePixelRatio || 1;
					if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
						canvas.width = Math.round(width * dpr);
						canvas.height = Math.round(height * dpr);
					}
					ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
					ctx.clearRect(0, 0, width, height);

					const { sources, markers, phase, elapsed } = latestRef.current;
					const lanes = Math.max(1, sources.length);
					const topPad = 32;
					const laneH = (height - topPad) / lanes;
					const history = historyRef.current;
					const stepPx = 3; // 3px per 50ms => 60px/s
					const maxCols = Math.ceil((width - 28) / stepPx);
					const sliceStart = Math.max(0, history.length - maxCols);
					const visible = history.slice(sliceStart);
					const headX = width - 24;

					// 录音态的容器会局部强制深色，所以按画布自身所处的主题取色
					const light = (canvas.closest("[data-theme]") as HTMLElement | null)?.dataset.theme === "light";

					// Ruler strip
					ctx.fillStyle = cssVar("--canvas-bg", canvas);
					ctx.fillRect(0, 0, width, topPad);
					ctx.fillStyle = light ? "rgba(24, 24, 27, 0.09)" : "rgba(255, 255, 255, 0.08)";
					ctx.fillRect(0, topPad - 1, width, 1);

					// Time grid every 5s
					ctx.font = "10.5px 'JetBrains Mono', 'SF Mono', monospace";
					ctx.textBaseline = "middle";
					const latestTime = visible.length > 0 ? visible[visible.length - 1].time : elapsed;
					const visibleSeconds = (width - 28) / (stepPx * 20);
					const firstTick = Math.max(0, Math.floor((latestTime - visibleSeconds) / 5) * 5);
					for (let t = firstTick; t <= latestTime + 0.1; t += 5) {
						const x = headX - (latestTime - t) * stepPx * 20;
						if (x < 0 || x > headX) continue;
						ctx.fillStyle = light ? "rgba(24, 24, 27, 0.06)" : "rgba(255, 255, 255, 0.05)";
						ctx.fillRect(x, topPad, 1, height - topPad);
						ctx.fillStyle = light ? "#6c6c75" : "#787884";
						ctx.fillText(clock(t), x + 4, topPad / 2);
					}

					// Lanes
					for (let s = 0; s < lanes; s++) {
						const y0 = topPad + s * laneH;
						const mid = y0 + laneH / 2;
						const amp = Math.max(18, laneH / 2 - 22);
						const color = VOICE_COLORS[s % VOICE_COLORS.length];
						const source = sources[s];

						ctx.fillStyle = light
							? s % 2 === 0
								? "#f7f6f3"
								: "#f1f0ec"
							: s % 2 === 0
								? "#0c0c0e"
								: "#101013";
						ctx.fillRect(0, y0, width, laneH);
						ctx.fillStyle = light ? "rgba(24, 24, 27, 0.08)" : "rgba(255, 255, 255, 0.07)";
						ctx.fillRect(0, y0 + laneH - 1, width, 1);
						ctx.fillStyle = light ? "rgba(24, 24, 27, 0.05)" : "rgba(255, 255, 255, 0.05)";
						ctx.fillRect(0, mid, width, 1);

						// Waveform bars scrolling right-to-left
						for (let i = 0; i < visible.length; i++) {
							const col = visible[i];
							const x = headX - (visible.length - 1 - i) * stepPx;
							if (x < 0) continue;
							const level = Math.min(1, col.levels[s] ?? 0);
							// Slight perceptual lift so normal speech (-18dB) looks clear and alive
							const shaped = Math.pow(level, 0.65);
							const h = Math.max(2, shaped * amp * 2);
							const clipped = col.clipped[s] ?? false;
							ctx.fillStyle = clipped
								? "#ef4444"
								: source?.muted
									? light
										? "rgba(24,24,27,0.16)"
										: "rgba(255,255,255,0.16)"
									: color;
							ctx.fillRect(x, mid - h / 2, stepPx - 1, h);
							if (clipped) {
								ctx.fillStyle = "#ef4444";
								ctx.fillRect(x, y0 + 2, stepPx, 3);
							}
						}

						// Minimalist hardware track label pill on top-left
						const label = source ? `${source.name}${source.muted ? "（已静音）" : ""}` : "麦克风";
						const pillW = Math.min(190, label.length * 11 + 30);
						ctx.fillStyle = light ? "rgba(255, 255, 255, 0.9)" : "rgba(18, 18, 21, 0.88)";
						ctx.fillRect(12, y0 + 10, pillW, 22);
						// 音轨色用小圆点表达，不用竖条
						ctx.fillStyle = color;
						ctx.beginPath();
						ctx.arc(24, y0 + 21, 3.5, 0, Math.PI * 2);
						ctx.fill();
						ctx.fillStyle = light ? "#161618" : "#f4f4f6";
						ctx.font = "600 11.5px -apple-system, 'PingFang SC', sans-serif";
						ctx.fillText(label, 33, y0 + 21);
					}

					// Live markers scrolling on the waveform
					if (phase === "recording") {
						for (const marker of markers) {
							const x = headX - (latestTime - marker.time) * stepPx * 20;
							if (x < 0 || x > headX) continue;
							const color = MARKER_COLOR[marker.kind] ?? "#a78bfa";
							ctx.fillStyle = color;
							ctx.fillRect(x, topPad, 1.5, height - topPad);
							ctx.font = "11px 'Noto Sans SC', sans-serif";
							ctx.fillText(marker.label, x + 4, topPad + 12);
						}
					}

					// Playhead / live record cursor
					ctx.fillStyle = cssVar(phase === "recording" ? "--rec" : "--text-strong", canvas);
					ctx.fillRect(headX, 0, 1.5, height);
				}
			}
			frame = requestAnimationFrame(draw);
		};
		frame = requestAnimationFrame(draw);
		return () => cancelAnimationFrame(frame);
	}, [historyRef]);

	return (
		<div className="live-wave-stage">
			<div className="live-wave-banner">
				<span className="badge ok">
					<IconWaveform size={11} />
					{phase === "recording" ? (paused ? "已暂停 · 本地已实时落盘" : "实时落盘防丢档 · 防系统休眠已开启") : "试音监听中（不占磁盘空间）"}
				</span>
				<span className="muted small-text mono">48 kHz · 32-bit 浮点多轨无损</span>
				<div className="spacer" />
				{phase === "recording" && (
					<div className="row-nowrap">
						<button type="button" className="secondary small icon-btn" onClick={() => onDropMarker("chapter")}>
							<IconBookmark size={12} /> 章节 (M)
						</button>
						<button type="button" className="secondary small" onClick={() => onDropMarker("highlight")}>
							金句 (H)
						</button>
						<button type="button" className="secondary small danger" onClick={onRetake}>
							口误重录 (R)
						</button>
					</div>
				)}
			</div>
			<canvas ref={canvasRef} className="live-wave-canvas" />
			{markers.length > 0 && (
				<div className="live-markers-bar">
					<span className="muted small-text">本次打点：</span>
					{markers.slice(-6).map((m) => (
						<span key={m.id} className={`inline-marker ${m.kind}`}>
							<span className="mono">{clock(m.time)}</span> {m.label}
						</span>
					))}
				</div>
			)}
		</div>
	);
}
