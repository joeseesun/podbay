/**
 * [INPUT]: 依赖 lib/api 的 InputDevice、SourceSpec；依赖 lib/format 的 VOICE_COLORS；依赖 lib/sources 的 channelLabel；
 *          依赖 LiveWaveformStage（lanes 形态）与 RULER_H
 * [OUTPUT]: 导出 RecordTracks 录制台底部音轨区
 * [POS]: 录制台像剪辑台一样看得到音轨在走：左边音轨头（色点、名字、哪支麦哪个声道、电平），右边每条音轨各自滚动的波形、
 *        时间刻度与录音头。准备时也在走（试麦：每支麦有没有进声一眼可见），录音时与时间对齐。音轨数 = 音源数
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { MutableRefObject } from "react";
import type { InputDevice, SourceSpec } from "../lib/api";
import { VOICE_COLORS } from "../lib/format";
import { channelLabel } from "../lib/sources";
import { type LiveMarker, type LiveSample, LiveWaveformStage, RULER_H } from "./LiveWaveformStage";

const LANE_H = 44;

interface Props {
	sources: SourceSpec[];
	devices: InputDevice[];
	levels: number[];
	historyRef: MutableRefObject<LiveSample[]>;
	markers: LiveMarker[];
	phase: "setup" | "recording" | "stopping";
	elapsed: number;
	paused: boolean;
}

function where(source: SourceSpec, devices: InputDevice[]): string {
	const device = devices.find((item) => item.name === source.device);
	if (!device) return source.device;
	return source.channel === null ? device.name : `${device.name} · ${channelLabel(device, source.channel)}`;
}

export function RecordTracks({ sources, devices, levels, historyRef, markers, phase, elapsed, paused }: Props) {
	const height = RULER_H + Math.max(1, sources.length) * LANE_H;
	return (
		<section className={`record-tracks ${phase === "recording" ? "rolling" : ""}`} style={{ height: Math.min(height, RULER_H + 4 * LANE_H) }} aria-label="音轨">
			<div className="record-track-heads" style={{ paddingTop: RULER_H }}>
				{sources.map((source, index) => {
					const level = Math.min(1, Math.pow(levels[index] ?? 0, 0.65));
					return (
						<div key={`${index}-${source.device}-${source.channel}`} className={`record-track-head ${source.muted ? "muted" : ""}`} style={{ height: LANE_H }}>
							<span className="dot" style={{ background: VOICE_COLORS[index % VOICE_COLORS.length] }} />
							<span className="names">
								<strong>{source.name}</strong>
								<span className="muted small-text">{source.muted ? "已静音" : where(source, devices)}</span>
							</span>
							<span className="record-track-meter" aria-hidden>
								<span style={{ width: `${level * 100}%` }} />
							</span>
						</div>
					);
				})}
			</div>
			<div className="record-track-lanes" style={{ height }}>
				<LiveWaveformStage lanes sources={sources} historyRef={historyRef} markers={markers} phase={phase} elapsed={elapsed} paused={paused} />
			</div>
		</section>
	);
}
