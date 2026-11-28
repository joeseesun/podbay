/**
 * [INPUT]: 依赖 lib/peaks 的峰值缓存；依赖 lib/stores 的 playback；依赖 lib/timeline 的 placements、clipShift、sessionToOutput、outputToSession；依赖 lib/theme 的 cssVar 与外观订阅
 * [OUTPUT]: 导出 OverviewStrip 全片概览条
 * [POS]: 播控条上方 28px 的整期缩略（DESIGN.md §3.2），剪辑台与发布台常驻。横轴是录音原始时间：已剪区段压暗，章节画刻度，
 *        单击跳转、按住拖动连续定位。时间线收起时，它是唯一的空间定位手段
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { Project, Timeline } from "../lib/api";
import { onPeaks, PEAKS_PER_SECOND, peaksFor } from "../lib/peaks";
import { playback } from "../lib/stores";
import { cssVar, useAppearance, useTheme } from "../lib/theme";
import { clipShift, outputToSession, placements, sessionToOutput } from "../lib/timeline";

const HEIGHT = 28;

interface Props {
	project: Project;
	timeline: Timeline;
	onSeek: (output: number) => void;
}

/** 每像素一列：所有人声轨在该时间段内的最大振幅（0–1） */
function columns(project: Project, total: number, width: number): Float32Array {
	const out = new Float32Array(width);
	for (const { track, clip, take } of placements(project)) {
		const asset = track.useEnhanced && take.enhancedAsset ? take.enhancedAsset : take.asset;
		const peaks = peaksFor(project.id, asset);
		if (!peaks || peaks.length === 0) continue;
		const buckets = peaks.length / 2;
		const shift = clipShift(clip);
		const fromBucket = Math.floor(clip.sourceIn * PEAKS_PER_SECOND);
		const toBucket = Math.min(buckets, Math.ceil(clip.sourceOut * PEAKS_PER_SECOND));
		for (let x = 0; x < width; x++) {
			const from = Math.floor(((x / width) * total - shift) * PEAKS_PER_SECOND);
			const to = Math.floor((((x + 1) / width) * total - shift) * PEAKS_PER_SECOND);
			let max = 0;
			for (let b = Math.max(fromBucket, from); b < Math.min(toBucket, Math.max(from + 1, to)); b++) {
				max = Math.max(max, Math.abs(peaks[b * 2]), Math.abs(peaks[b * 2 + 1]));
			}
			out[x] = Math.max(out[x], max / 127);
		}
	}
	return out;
}

export function OverviewStrip({ project, timeline, onSeek }: Props) {
	useTheme();
	useAppearance();
	const canvas = useRef<HTMLCanvasElement>(null);
	const [width, setWidth] = useState(0);
	const [peaksVersion, setPeaksVersion] = useState(0);
	const total = Math.max(timeline.sessionDuration, 0.001);

	useEffect(() => onPeaks(() => setPeaksVersion((n) => n + 1)), []);
	useEffect(() => {
		const node = canvas.current;
		if (!node) return;
		const observer = new ResizeObserver(() => setWidth(Math.floor(node.getBoundingClientRect().width)));
		observer.observe(node);
		return () => observer.disconnect();
	}, []);

	// peaksVersion 只用来在峰值异步到达后触发重算
	const amps = useMemo(() => columns(project, total, Math.max(1, width)), [project, total, width, peaksVersion]);

	/* ---------- 绘制：静态层随数据变，播放头随 playback 变 ---------- */
	useEffect(() => {
		const node = canvas.current;
		if (!node || width === 0) return;
		const ctx = node.getContext("2d");
		if (!ctx) return;
		const dpr = window.devicePixelRatio || 1;
		node.width = width * dpr;
		node.height = HEIGHT * dpr;
		const ink = cssVar("--text-strong", node);
		const shade = cssVar("--canvas-bg", node);
		const accent = cssVar("--accent", node);
		const xOf = (session: number) => (session / total) * width;

		const draw = () => {
			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			ctx.clearRect(0, 0, width, HEIGHT);
			ctx.fillStyle = ink;
			ctx.globalAlpha = 0.28;
			const mid = HEIGHT / 2;
			for (let x = 0; x < width; x++) {
				const h = Math.max(1, amps[x] * (HEIGHT - 8));
				ctx.fillRect(x, mid - h / 2, 1, h);
			}
			ctx.globalAlpha = 0.72;
			ctx.fillStyle = shade;
			for (const span of timeline.removed) ctx.fillRect(xOf(span.start), 0, Math.max(1, xOf(span.end) - xOf(span.start)), HEIGHT);
			ctx.globalAlpha = 0.7;
			ctx.fillStyle = ink;
			for (const marker of project.markers ?? []) {
				if (marker.kind === "chapter") ctx.fillRect(Math.round(xOf(marker.time)), 2, 1.5, HEIGHT - 4);
			}
			ctx.globalAlpha = 1;
			ctx.fillStyle = accent;
			ctx.fillRect(Math.round(xOf(outputToSession(timeline, playback.get().time))) - 0.5, 0, 2, HEIGHT);
		};
		draw();
		let frame = 0;
		const off = playback.subscribe(() => {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(draw);
		});
		return () => {
			off();
			cancelAnimationFrame(frame);
		};
	}, [amps, project.markers, timeline, total, width]);

	/* ---------- 单击跳转，按住拖动连续定位 ---------- */
	const seekAt = (clientX: number) => {
		const rect = canvas.current?.getBoundingClientRect();
		if (!rect) return;
		const session = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) * total;
		onSeek(sessionToOutput(timeline, session));
	};
	const onMouseDown = (event: React.MouseEvent) => {
		seekAt(event.clientX);
		const move = (e: MouseEvent) => seekAt(e.clientX);
		const up = () => {
			window.removeEventListener("mousemove", move);
			window.removeEventListener("mouseup", up);
		};
		window.addEventListener("mousemove", move);
		window.addEventListener("mouseup", up);
	};

	return (
		<div className="overview" title="整期概览：单击跳转，按住拖动定位">
			<canvas ref={canvas} className="overview-canvas" style={{ height: HEIGHT }} onMouseDown={onMouseDown} />
		</div>
	);
}
