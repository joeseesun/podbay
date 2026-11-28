/**
 * [INPUT]: 依赖 lib/api（MarkerKind, SourceSpec）、lib/format（clock, VOICE_COLORS）、lib/theme（cssVar，按画布所在的局部主题取色）
 * [OUTPUT]: 导出 LiveWaveformStage 实时多轨滚动波形舞台、RULER_H 及 LiveSample/LiveMarker 类型
 * [POS]: 录制台主舞台的「波形」视图，去掉顶部技术参数冗余条，为无稿自由对谈提供纯净波形与实时标记旗帜。
 *        lanes 形态给录制台底部的音轨区（RecordTracks）：细刻度尺 + 每条音轨一道，名牌交给 DOM 音轨头；
 *        compact 形态是只画波形与录音头的细条
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { type MutableRefObject, useEffect, useRef } from "react";
import type { MarkerKind, SourceSpec } from "../lib/api";
import { clock, VOICE_COLORS } from "../lib/format";
import { cssVar } from "../lib/theme";

/** 音轨形态顶部刻度尺的高度，音轨头要按它对齐 */
export const RULER_H = 18;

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
	/** 细条形态：只画波形与录音头 */
	compact?: boolean;
	/** 音轨形态：顶部细刻度尺，每条音轨一道，名牌由外面的音轨头（DOM）画 */
	lanes?: boolean;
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
	compact = false,
	lanes: laneMode = false,
}: Props) {
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const latestRef = useRef({ sources, markers, phase, elapsed, paused, compact, laneMode });
	latestRef.current = { sources, markers, phase, elapsed, paused, compact, laneMode };

	useEffect(() => {
		let frame = 0;
		const draw = () => {
			const canvas = canvasRef.current;
			if (canvas) {
				const ctx = canvas.getContext("2d");
				if (ctx) {
					const rect = canvas.getBoundingClientRect();
					const width = Math.max(200, Math.floor(rect.width));
					const height = Math.max(latestRef.current.compact ? 32 : latestRef.current.laneMode ? 40 : 180, Math.floor(rect.height));
					const dpr = window.devicePixelRatio || 1;
					if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
						canvas.width = Math.round(width * dpr);
						canvas.height = Math.round(height * dpr);
					}
					ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
					ctx.clearRect(0, 0, width, height);

					const { sources, markers, phase, elapsed } = latestRef.current;
					const lanes = Math.max(1, sources.length);
					const compact = latestRef.current.compact;
					const laneMode = latestRef.current.laneMode;
					const topPad = compact ? 0 : laneMode ? RULER_H : 32;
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
					for (let t = firstTick; !compact && t <= latestTime + 0.1; t += 5) {
						const x = headX - (latestTime - t) * stepPx * 20;
						if (x < 0 || x > headX) continue;
						ctx.fillStyle = light ? "rgba(24, 24, 27, 0.06)" : "rgba(255, 255, 255, 0.05)";
						ctx.fillRect(x, topPad, 1, height - topPad);
						ctx.fillStyle = light ? "#6c6c75" : "#787884";
						const label = clock(t);
						// 靠近录音头的刻度把字写在左边，免得被裁掉
						const textX = x + 4 + ctx.measureText(label).width > width ? x - 4 - ctx.measureText(label).width : x + 4;
						ctx.fillText(label, textX, topPad / 2 + (laneMode ? 1 : 0));
					}

					// Lanes
					for (let s = 0; s < lanes; s++) {
						const y0 = topPad + s * laneH;
						const mid = y0 + laneH / 2;
						const amp = compact || laneMode ? Math.max(6, laneH / 2 - 4) : Math.max(18, laneH / 2 - 22);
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

						if (compact || laneMode) continue;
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
					if (phase === "recording" && !compact) {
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
		<div className={compact ? "live-wave-strip" : laneMode ? "live-wave-lanes" : "live-wave-stage"}>
			<canvas ref={canvasRef} className="live-wave-canvas" />
			{!compact && !laneMode && markers.length > 0 && (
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
