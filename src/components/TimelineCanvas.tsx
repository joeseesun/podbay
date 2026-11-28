/**
 * [INPUT]: 依赖 lib/api、lib/format、lib/peaks、lib/stores、lib/timeline、lib/voiceClips；依赖 lib/theme 的 cssVar 与外观订阅（明暗或强调色变化即重绘）
 * [OUTPUT]: 导出 TimelineCanvas 组件、ViewMode 类型及轨道高度/配色工具函数
 * [POS]: 多轨波形画布，支持原始录音/加工后双视图（默认原始录音）、缩放/适合窗口、标记旗帜、点击恢复剪辑点与音乐片段拖拽裁剪（两种视图都能点选、拖动音乐片段，单击片段即把播放头放到点的位置；音乐片段两端各自换到视图轴，原始录音视图里跨过剪切区也首尾相接）；
 *        人声行按 VoiceClip 一块块画：底色、窗口内波形、分界、选中描边、淡入淡出斜线；点人声波形选中所在片段（同时照常定位播放头）
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { Clip, MarkerKind, Project, Span, Timeline, Track, VoiceClip } from "../lib/api";
import { clock, MUSIC_COLOR, VOICE_COLORS } from "../lib/format";
import { onPeaks, PEAKS_PER_SECOND, peaksFor } from "../lib/peaks";
import { playback } from "../lib/stores";
import { cssVar, useAppearance, useTheme } from "../lib/theme";
import { contentEnd, outputToSession, sessionToOutput } from "../lib/timeline";
import type { QuickRecording } from "../lib/useQuickRecord";
import { type ClipRef, clipAt, moveClip, patchClip, snapStart } from "../lib/voiceClips";
import type { ProjectHandle } from "../lib/useProject";

export const RULER = 28;
export const VOICE_HEIGHT = 84;
export const MUSIC_HEIGHT = 60;

export type ViewMode = "edited" | "original";

export function laneHeight(track: Track): number {
	// 只放音乐的行矮一些；放了录音或新建的行用人声高度
	return track.voiceClips.length === 0 && track.kind === "music" ? MUSIC_HEIGHT : VOICE_HEIGHT;
}

export function trackColor(project: Project, track: Track): string {
	if (track.color) return track.color;
	if (track.kind === "music") return MUSIC_COLOR;
	const index = project.tracks.filter((item) => item.kind === "voice").indexOf(track);
	return VOICE_COLORS[Math.max(0, index) % VOICE_COLORS.length];
}

const MARKER_COLOR: Record<MarkerKind, string> = {
	chapter: "#a78bfa",
	highlight: "#fbbf24",
	todo: "#f87171",
};

interface Props {
	project: Project;
	timeline: Timeline;
	mode: ViewMode;
	pps: number;
	setPps: (pps: number) => void;
	fitSignal?: number;
	selection: Span | null;
	setSelection: (span: Span | null) => void;
	selectedClip: string | null;
	setSelectedClip: (id: string | null) => void;
	/** 选中的人声片段；点人声波形即选中所在那一段 */
	selectedVoiceClip: ClipRef | null;
	setSelectedVoiceClip: (clip: ClipRef | null) => void;
	/** 剪辑台里正在录的一段：在对应行画红色增长块与实时波形 */
	liveRecording?: QuickRecording | null;
	/** 选中的音轨：整行铺底色 */
	selectedTrackId?: string | null;
	/** 点了某一行（空白处或片段）：选中这条音轨 */
	onSelectTrack?: (trackId: string) => void;
	onSeek: (output: number) => void;
	commit: ProjectHandle["commit"];
	follow: boolean;
	onRestoreCut: (span: Span) => void;
}

interface Drag {
	kind: "seek" | "select" | "move" | "left" | "right" | "trimLeft" | "trimRight" | "vmove";
	startX: number;
	anchor: number;
	moved: boolean;
	trackIndex?: number;
	clip?: Clip;
	/** 裁剪或拖动人声片段：所在行、片段与录音长度；拖动时记下按下处的录音时间 */
	voice?: { trackId: string; clip: VoiceClip; takeDuration: number; anchorSession?: number };
}

/** 人声片段两端多宽算「抓到裁剪手柄」 */
const TRIM_GRIP = 6;
/** 片段圆角 */
const CLIP_RADIUS = 4;

/** 圆角矩形路径（Safari 15 没有 CanvasRenderingContext2D.roundRect） */
function roundRectPath(context: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
	const radius = Math.max(0, Math.min(r, w / 2, h / 2));
	context.beginPath();
	context.moveTo(x + radius, y);
	context.lineTo(x + w - radius, y);
	context.quadraticCurveTo(x + w, y, x + w, y + radius);
	context.lineTo(x + w, y + h - radius);
	context.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
	context.lineTo(x + radius, y + h);
	context.quadraticCurveTo(x, y + h, x, y + h - radius);
	context.lineTo(x, y + radius);
	context.quadraticCurveTo(x, y, x + radius, y);
	context.closePath();
}

const STEPS = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200];

function hexAlpha(hex: string, alpha: number): string {
	const value = Number.parseInt(hex.slice(1), 16);
	return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
}

export function TimelineCanvas(props: Props) {
	// 明暗与强调色变化都要触发重绘
	useTheme();
	useAppearance();
	const scroller = useRef<HTMLDivElement>(null);
	const base = useRef<HTMLCanvasElement>(null);
	const overlay = useRef<HTMLCanvasElement>(null);
	const latest = useRef(props);
	latest.current = props;
	const drag = useRef<Drag | null>(null);
	/** 正在拖动或裁剪的音乐片段：fromIndex 原行，trackIndex 目标行 */
	const preview = useRef<{ fromIndex: number; trackIndex: number; clip: Clip } | null>(null);
	/** 正在裁剪的人声片段（松手前只画预览） */
	/** 正在裁剪或拖动的人声片段（松手前只画预览）：从哪一行来、落到哪一行、吸附线位置 */
	const voicePreview = useRef<{ fromTrackId: string; trackId: string; clip: VoiceClip; snapAt: number | null } | null>(null);
	/** 鼠标悬停的人声片段 id：描边加深 */
	const hoverClip = useRef<string | null>(null);
	const size = useRef({ width: 800, scroll: 0 });
	const dirty = useRef({ base: true, overlay: true });
	const lastTime = useRef(-1);
	const [viewWidth, setViewWidth] = useState(800);

	const toView = useCallback((output: number) => {
		const { mode, timeline } = latest.current;
		return mode === "edited" ? output : outputToSession(timeline, output);
	}, []);
	const fromView = useCallback((view: number) => {
		const { mode, timeline } = latest.current;
		return mode === "edited" ? view : sessionToOutput(timeline, view);
	}, []);
	const viewToSession = useCallback((view: number) => {
		const { mode, timeline } = latest.current;
		return mode === "edited" ? outputToSession(timeline, view) : view;
	}, []);
	const sessionToView = useCallback((session: number) => {
		const { mode, timeline } = latest.current;
		return mode === "edited" ? sessionToOutput(timeline, session) : session;
	}, []);

	/** 鼠标 x 是否落在某个人声片段的两端手柄上 */
	const voiceEdge = (track: Track, x: number): { clip: VoiceClip; side: "left" | "right" } | null => {
		const { pps } = latest.current;
		const scroll = size.current.scroll;
		// 两段首尾相接时两个手柄重叠：优先鼠标所在那一段的手柄
		let fallback: { clip: VoiceClip; side: "left" | "right" } | null = null;
		for (const clip of track.voiceClips) {
			const x0 = sessionToView(clip.start) * pps - scroll;
			const x1 = sessionToView(clip.start + clip.sourceOut - clip.sourceIn) * pps - scroll;
			if (x1 - x0 < TRIM_GRIP * 3) continue;
			const inside = x >= x0 && x < x1;
			const side = Math.abs(x - x0) <= TRIM_GRIP ? "left" : Math.abs(x - x1) <= TRIM_GRIP ? "right" : null;
			if (!side) continue;
			if (inside) return { clip, side };
			fallback ??= { clip, side };
		}
		return fallback;
	};

	const totalHeight = RULER + props.project.tracks.reduce((sum, track) => sum + laneHeight(track), 0);
	const end =
		props.mode === "edited"
			? contentEnd(props.project, props.timeline)
			: Math.max(props.timeline.sessionDuration, outputToSession(props.timeline, contentEnd(props.project, props.timeline)));
	const totalWidth = Math.max((end + 60) * props.pps, 400);

	// Fit entire timeline into visible viewport when parent increments fitSignal.
	useEffect(() => {
		if (!props.fitSignal) return;
		const element = scroller.current;
		const dur = Math.max(5, end);
		const w = Math.max(200, (element?.clientWidth ?? 800) - 32);
		const next = Math.min(400, Math.max(2, w / dur));
		props.setPps(next);
		if (element) element.scrollLeft = 0;
	}, [props.fitSignal]);

	const drawBase = useCallback(() => {
		const canvas = base.current;
		if (!canvas) return;
		const context = canvas.getContext("2d");
		if (!context) return;
		const { project, timeline, mode, pps, selectedClip, selectedVoiceClip } = latest.current;
		const { width, scroll } = size.current;
		const height = RULER + project.tracks.reduce((sum, track) => sum + laneHeight(track), 0);
		const ratio = window.devicePixelRatio || 1;
		if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
			canvas.width = Math.round(width * ratio);
			canvas.height = Math.round(height * ratio);
			canvas.style.width = `${width}px`;
			canvas.style.height = `${height}px`;
		}
		context.setTransform(ratio, 0, 0, ratio, 0, 0);
		context.clearRect(0, 0, width, height);
		const startView = scroll / pps;
		const endView = (scroll + width) / pps;

		const light = document.documentElement.dataset.theme === "light";
		context.fillStyle = cssVar("--canvas-bg");
		context.fillRect(0, 0, width, RULER);
		const step = STEPS.find((candidate) => candidate * pps >= 80) ?? 3600;
		context.font = "10.5px 'JetBrains Mono', 'SF Mono', monospace";
		context.textBaseline = "top";
		for (let t = Math.floor(startView / step) * step; t <= endView; t += step) {
			const x = Math.round(t * pps - scroll) + 0.5;
			context.fillStyle = light ? "rgba(24,24,27,0.22)" : "rgba(255,255,255,0.2)";
			context.fillRect(x, RULER - 9, 1, 9);
			context.fillStyle = light ? "#6c6c75" : "#787884";
			context.fillText(clock(t), x + 4, 6);
			for (let minor = 1; minor < 5; minor++) {
				const mx = Math.round((t + (step * minor) / 5) * pps - scroll) + 0.5;
				context.fillStyle = light ? "rgba(24,24,27,0.1)" : "rgba(255,255,255,0.08)";
				context.fillRect(mx, RULER - 4, 1, 4);
			}
		}
		context.fillStyle = light ? "rgba(24,24,27,0.09)" : "rgba(255,255,255,0.075)";
		context.fillRect(0, RULER - 1, width, 1);

		let top = RULER;
		const voiceTop = RULER;
		let voiceBottom = RULER;
		project.tracks.forEach((track, trackIndex) => {
			const lane = laneHeight(track);
			context.fillStyle = light
				? trackIndex % 2 === 0
					? "#f6f5f1"
					: "#f0efe9"
				: trackIndex % 2 === 0
					? "#111114"
					: "#0e0e11";
			context.fillRect(0, top, width, lane);
			// 选中的音轨整行铺一层底色：录音、插入都落在这一行
			if (latest.current.selectedTrackId === track.id) {
				context.fillStyle = hexAlpha(trackColor(project, track), light ? 0.09 : 0.14);
				context.fillRect(0, top, width, lane);
			}
			context.fillStyle = light ? "rgba(24,24,27,0.08)" : "rgba(255,255,255,0.07)";
			context.fillRect(0, top + lane - 1, width, 1);
			// Subtle center reference axis
			context.fillStyle = light ? "rgba(24,24,27,0.05)" : "rgba(255,255,255,0.045)";
			context.fillRect(0, Math.round(top + lane / 2), width, 1);
			const color = trackColor(project, track);
			const audible = !track.muted;
			const alpha = audible ? 0.92 : 0.28;
			// 每一行都可以同时放录音片段与音乐片段：先画录音，再画音乐
			{
				voiceBottom = top + lane;
				const middle = top + lane / 2;
				const amplitude = lane / 2 - 8;
				const span = 1 / pps;
				const moving = voicePreview.current;
				const voiceClips = [
					...track.voiceClips
						.filter((item) => !(moving && moving.clip.id === item.id && moving.trackId !== track.id))
						.map((item) => (moving && moving.clip.id === item.id ? moving.clip : item)),
					...(moving && moving.trackId === track.id && moving.fromTrackId !== track.id ? [moving.clip] : []),
				];
				if (voiceClips.length === 0 && track.clips.length === 0) {
					context.fillStyle = light ? "#8b8a85" : "#6b6b76";
					context.fillText("空行：点左边 ● 从播放头录音，或右键插入音频、音乐", 10, middle - 6);
				}
				// 每个片段一块：底色、窗口内波形、口水词高亮、分界、选中描边、淡入淡出斜线、字
				for (const clip of voiceClips) {
					const take = project.takes.find((item) => item.id === clip.take);
					const shift = clip.start - clip.sourceIn;
					const end = clip.start + (clip.sourceOut - clip.sourceIn);
					const x0 = sessionToView(clip.start) * pps - scroll;
					const x1 = sessionToView(end) * pps - scroll;
					if (x1 < 0 || x0 > width || !take) continue;
					const chosen = selectedVoiceClip?.trackId === track.id && selectedVoiceClip.clipId === clip.id;
					const hovered = hoverClip.current === clip.id;
					context.fillStyle = hexAlpha(color, chosen ? 0.2 : hovered ? 0.11 : audible ? 0.07 : 0.03);
					roundRectPath(context, x0 + 0.5, top + 2.5, Math.max(2, x1 - x0 - 1), lane - 5, CLIP_RADIUS);
					context.fill();
					for (const word of take.words) {
						if (!word.filler || (word.deleted && mode === "edited")) continue;
						if (word.start < clip.sourceIn || word.start >= clip.sourceOut) continue;
						const w0 = sessionToView(shift + word.start) * pps - scroll;
						const w1 = sessionToView(shift + word.end) * pps - scroll;
						context.fillStyle = word.deleted ? "rgba(248,113,113,0.2)" : "rgba(251,191,36,0.18)";
						context.fillRect(w0, top + 2, Math.max(2, w1 - w0), lane - 4);
					}
					const asset = track.useEnhanced && take.enhancedAsset ? take.enhancedAsset : take.asset;
					const peaks = peaksFor(project.id, asset);
					if (peaks && peaks.length > 0) {
						const buckets = peaks.length / 2;
						const grad = context.createLinearGradient(0, top + 6, 0, top + lane - 6);
						grad.addColorStop(0, hexAlpha(color, alpha * 0.72));
						grad.addColorStop(0.5, hexAlpha(color, alpha));
						grad.addColorStop(1, hexAlpha(color, alpha * 0.72));
						context.fillStyle = grad;
						for (let x = Math.max(0, Math.floor(x0)); x < Math.min(width, Math.ceil(x1)); x++) {
							const view = (scroll + x) / pps;
							if (mode === "edited" && view >= timeline.voiceDuration) break;
							const local = viewToSession(view) - shift;
							if (local < clip.sourceIn || local >= clip.sourceOut) continue;
							const first = Math.floor(local * PEAKS_PER_SECOND);
							const last = Math.min(buckets, Math.max(first + 1, Math.floor((local + span) * PEAKS_PER_SECOND)));
							let low = 0;
							let high = 0;
							for (let index = first; index < last; index++) {
								const a = peaks[index * 2];
								const b = peaks[index * 2 + 1];
								if (a < low) low = a;
								if (b > high) high = b;
							}
							const y0 = middle - (high / 127) * amplitude;
							const y1 = middle - (low / 127) * amplitude;
							context.fillRect(x, y0, 1, Math.max(1, y1 - y0));
						}
					} else {
						context.fillStyle = "#5b6b84";
						context.fillText("加载波形…", Math.max(4, x0 + 6), middle - 6);
					}
					// 边框：未选中细描边，悬停加深；选中 2px 强调色描边 + 两端裁剪手柄
					const boxW = Math.max(2, x1 - x0 - 1);
					if (chosen) {
						const accent = cssVar("--accent");
						context.strokeStyle = accent;
						context.lineWidth = 2;
						roundRectPath(context, x0 + 1, top + 3, Math.max(2, x1 - x0 - 2), lane - 6, CLIP_RADIUS);
						context.stroke();
						context.fillStyle = accent;
						for (const hx of [x0 + 1, x1 - 1 - TRIM_GRIP]) {
							roundRectPath(context, hx, top + 3, TRIM_GRIP, lane - 6, 2);
							context.fill();
						}
						context.fillStyle = cssVar("--accent-ink");
						for (const hx of [x0 + 1 + TRIM_GRIP / 2, x1 - 1 - TRIM_GRIP / 2]) {
							context.fillRect(Math.round(hx) - 0.5, middle - 7, 1, 14);
						}
					} else {
						context.strokeStyle = hexAlpha(color, hovered ? 0.6 : 0.28);
						context.lineWidth = 1;
						roundRectPath(context, x0 + 0.5, top + 2.5, boxW, lane - 5, CLIP_RADIUS);
						context.stroke();
					}
					context.strokeStyle = light ? "rgba(24,24,27,0.5)" : "rgba(255,255,255,0.55)";
					context.lineWidth = 1;
					if (clip.fadeIn > 0) {
						const fx = sessionToView(clip.start + clip.fadeIn) * pps - scroll;
						context.beginPath();
						context.moveTo(x0, top + lane - 3);
						context.lineTo(fx, top + 3);
						context.stroke();
					}
					if (clip.fadeOut > 0) {
						const fx = sessionToView(end - clip.fadeOut) * pps - scroll;
						context.beginPath();
						context.moveTo(fx, top + 3);
						context.lineTo(x1, top + lane - 3);
						context.stroke();
					}
					if (pps >= 60) {
						context.font = "12px 'Noto Sans SC', -apple-system, sans-serif";
						context.textBaseline = "bottom";
						let lastRight = -1;
						for (const word of take.words) {
							if (word.deleted && mode === "edited") continue;
							if (word.start < clip.sourceIn || word.start >= clip.sourceOut) continue;
							const wx = sessionToView(shift + word.start) * pps - scroll;
							if (wx > width) break;
							if (wx < -40 || wx < lastRight) continue;
							context.fillStyle = word.deleted ? "#f87171" : word.filler ? (light ? "#b45309" : "#fbbf24") : light ? "#334155" : "#cbd5e1";
							context.fillText(word.text, wx, top + lane - 3);
							lastRight = wx + context.measureText(word.text).width + 2;
						}
						context.font = "11px 'JetBrains Mono', monospace";
						context.textBaseline = "top";
					}
				}
				// 正在录进这一行：从起点画红色增长块
				const live = latest.current.liveRecording;
				const liveRow = live && (live.trackId ?? (project.tracks.find((item) => item.voiceClips.length > 0) ?? project.tracks[0])?.id) === track.id;
				if (live && liveRow) {
					const rx = sessionToView(live.start) * pps - scroll;
					const rw = Math.max(2, live.elapsed * pps);
					context.fillStyle = "rgba(217,67,43,0.16)";
					roundRectPath(context, rx, top + 2.5, rw, lane - 5, CLIP_RADIUS);
					context.fill();
					context.strokeStyle = cssVar("--rec");
					context.lineWidth = 1.5;
					context.stroke();
					// 实时波形：每个电平 50 毫秒，从起点往右长
					context.fillStyle = hexAlpha("#d9432b", 0.75);
					const step = 0.05 * pps;
					live.levels.forEach((level, index) => {
						const bx = rx + index * step;
						if (bx < -2 || bx > width) return;
						const h = Math.max(2, Math.pow(Math.min(1, level), 0.65) * amplitude * 2);
						context.fillRect(bx, middle - h / 2, Math.max(1, step - 0.5), h);
					});
					context.fillStyle = cssVar("--rec");
					context.fillText(`● 录音中 ${clock(live.elapsed)}`, rx + 6, top + 8);
				}
				// 拖动吸附线
				if (moving?.snapAt != null && moving.trackId === track.id) {
					const sx = Math.round(sessionToView(moving.snapAt) * pps - scroll) + 0.5;
					context.fillStyle = cssVar("--accent");
					context.fillRect(sx, RULER, 1, height - RULER);
				}
			}
			{
				const shifting = preview.current;
				const musicClips = [
					...track.clips
						.filter((item) => !(shifting && shifting.clip.id === item.id && shifting.trackIndex !== trackIndex))
						.map((item) => (shifting && shifting.clip.id === item.id ? shifting.clip : item)),
					...(shifting && shifting.trackIndex === trackIndex && shifting.fromIndex !== trackIndex ? [shifting.clip] : []),
				];
				musicClips.forEach((clip) => {
					// 音乐按成片时间存：两端各自换到视图轴，原始录音视图里中间夹着的剪切区也算进宽度，拆开的两段才首尾相接
					const end = clip.start + (clip.sourceOut - clip.sourceIn);
					const x = toView(clip.start) * pps - scroll;
					const w = (toView(end) - toView(clip.start)) * pps;
					if (x > width || x + w < 0) return;
					const musicColor = MUSIC_COLOR;
					context.fillStyle = hexAlpha(musicColor, clip.id === selectedClip ? 0.26 : audible ? 0.16 : 0.06);
					roundRectPath(context, x + 0.5, top + 2.5, Math.max(2, w - 1), lane - 5, CLIP_RADIUS);
					context.fill();
					const peaks = peaksFor(project.id, clip.asset);
					if (peaks && peaks.length > 0) {
						const buckets = peaks.length / 2;
						const middle = top + lane / 2;
						const amplitude = lane / 2 - 10;
						context.fillStyle = hexAlpha(musicColor, alpha * 0.8);
						const from = Math.max(0, Math.floor(x));
						const to = Math.min(width, Math.ceil(x + w));
						for (let px = from; px < to; px++) {
							// 像素 → 视图时间 → 成片时间 → 素材时间；落在剪切区里的像素对应同一个成片点，画平
							const source = clip.sourceIn + (fromView((px + scroll) / pps) - clip.start);
							const first = Math.floor(source * PEAKS_PER_SECOND);
							const last = Math.min(buckets, Math.max(first + 1, Math.floor((source + 1 / pps) * PEAKS_PER_SECOND)));
							let low = 0;
							let high = 0;
							for (let index = first; index < last; index++) {
								if (peaks[index * 2] < low) low = peaks[index * 2];
								if (peaks[index * 2 + 1] > high) high = peaks[index * 2 + 1];
							}
							const y0 = middle - (high / 127) * amplitude;
							context.fillRect(px, y0, 1, Math.max(1, ((high - low) / 127) * amplitude));
						}
					}
					context.strokeStyle = hexAlpha(musicColor, 0.9);
					context.lineWidth = 1;
					context.beginPath();
					context.moveTo(x, top + lane - 4);
					context.lineTo(Math.min(x + w, toView(clip.start + clip.fadeIn) * pps - scroll), top + 6);
					context.lineTo(Math.max(x, toView(end - clip.fadeOut) * pps - scroll), top + 6);
					context.lineTo(x + w, top + lane - 4);
					context.stroke();
					// 与人声片段同一套选中样式：强调色描边 + 两端手柄
					if (clip.id === selectedClip) {
						const accent = cssVar("--accent");
						context.strokeStyle = accent;
						context.lineWidth = 2;
						roundRectPath(context, x + 1, top + 3, Math.max(2, w - 2), lane - 6, CLIP_RADIUS);
						context.stroke();
						context.fillStyle = accent;
						for (const hx of [x + 1, x + w - 1 - TRIM_GRIP]) {
							roundRectPath(context, hx, top + 3, TRIM_GRIP, lane - 6, 2);
							context.fill();
						}
					} else {
						context.strokeStyle = hexAlpha(musicColor, 0.5);
						context.lineWidth = 1;
						roundRectPath(context, x + 0.5, top + 2.5, Math.max(2, w - 1), lane - 5, CLIP_RADIUS);
						context.stroke();
					}
					context.fillStyle = light ? "#5c4413" : "#f8fafc";
					context.fillText(clip.name, Math.max(x + 8, 4), top + 8);
				});
			}
			top += lane;
		});

		if (mode === "edited") {
			timeline.segments.forEach((segment, index) => {
				if (index === 0 && segment.sessionStart < 0.01) return;
				const x = Math.round(segment.outputStart * pps - scroll) + 0.5;
				if (x < -6 || x > width + 6) return;
				context.fillStyle = "rgba(248,113,113,0.52)";
				context.fillRect(x, voiceTop, 1, voiceBottom - voiceTop);
				context.fillStyle = "#f87171";
				context.beginPath();
				context.moveTo(x - 4, RULER - 8);
				context.lineTo(x + 4, RULER - 8);
				context.lineTo(x, RULER - 1);
				context.fill();
			});
		} else {
			for (const span of timeline.removed) {
				const x0 = span.start * pps - scroll;
				const x1 = span.end * pps - scroll;
				if (x1 < 0 || x0 > width) continue;
				context.fillStyle = "rgba(248,113,113,0.22)";
				context.fillRect(x0, voiceTop, Math.max(2, x1 - x0), voiceBottom - voiceTop);
				context.fillStyle = "#f87171";
				context.fillRect(x0, RULER - 5, Math.max(2, x1 - x0), 4);
			}
		}

		// Render chapter/highlight/todo markers across ruler & lanes.
		for (const marker of project.markers ?? []) {
			const x = Math.round(sessionToView(marker.time) * pps - scroll) + 0.5;
			if (x < -8 || x > width + 8) continue;
			const color = MARKER_COLOR[marker.kind] ?? "#a78bfa";
			context.fillStyle = hexAlpha(color, 0.35);
			context.fillRect(x, RULER, 1, height - RULER);
			context.fillStyle = color;
			context.beginPath();
			context.moveTo(x, RULER - 13);
			context.lineTo(x + 5, RULER - 8);
			context.lineTo(x, RULER - 3);
			context.lineTo(x - 5, RULER - 8);
			context.closePath();
			context.fill();
		}

		dirty.current.base = false;
	}, [sessionToView, toView, viewToSession]);

	const drawOverlay = useCallback(() => {
		const canvas = overlay.current;
		if (!canvas) return;
		const context = canvas.getContext("2d");
		if (!context) return;
		const { project, pps, selection } = latest.current;
		const { width, scroll } = size.current;
		const height = RULER + project.tracks.reduce((sum, track) => sum + laneHeight(track), 0);
		const ratio = window.devicePixelRatio || 1;
		if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
			canvas.width = Math.round(width * ratio);
			canvas.height = Math.round(height * ratio);
			canvas.style.width = `${width}px`;
			canvas.style.height = `${height}px`;
		}
		context.setTransform(ratio, 0, 0, ratio, 0, 0);
		context.clearRect(0, 0, width, height);
		if (selection) {
			const x0 = selection.start * pps - scroll;
			const x1 = selection.end * pps - scroll;
			const lightSel = document.documentElement.dataset.theme === "light";
			context.fillStyle = lightSel ? "rgba(24,24,27,0.1)" : "rgba(255,255,255,0.1)";
			context.fillRect(x0, RULER, x1 - x0, height - RULER);
			context.fillStyle = lightSel ? "rgba(24,24,27,0.45)" : "rgba(255,255,255,0.45)";
			context.fillRect(x0, RULER, 1, height - RULER);
			context.fillRect(x1, RULER, 1, height - RULER);
		}
		const x = Math.round(toView(playback.get().time) * pps - scroll) + 0.5;
		context.fillStyle = cssVar("--accent");
		context.fillRect(x - 0.5, 0, 1.5, height);
		context.beginPath();
		context.moveTo(x - 5, 0);
		context.lineTo(x + 6, 0);
		context.lineTo(x + 0.5, 8);
		context.fill();
		dirty.current.overlay = false;
	}, [toView]);

	useEffect(() => {
		dirty.current.base = true;
		dirty.current.overlay = true;
	});

	useEffect(() => onPeaks(() => (dirty.current.base = true)), []);

	useEffect(() => {
		let frame = 0;
		const loop = () => {
			const status = playback.get();
			if (status.time !== lastTime.current) {
				const moved = Math.abs(status.time - lastTime.current) > 0.0001;
				lastTime.current = status.time;
				dirty.current.overlay = true;
				const element = scroller.current;
				if (moved && element && latest.current.follow && !drag.current) {
					const x = toView(status.time) * latest.current.pps;
					const { width, scroll } = size.current;
					if (x < scroll || x > scroll + width * 0.92) {
						element.scrollLeft = Math.max(0, x - width * (status.playing ? 0.1 : 0.4));
					}
				}
			}
			if (dirty.current.base) drawBase();
			if (dirty.current.overlay) drawOverlay();
			frame = requestAnimationFrame(loop);
		};
		frame = requestAnimationFrame(loop);
		return () => cancelAnimationFrame(frame);
	}, [drawBase, drawOverlay, toView]);

	useEffect(() => {
		const element = scroller.current;
		if (!element) return;
		const observer = new ResizeObserver(() => {
			size.current.width = element.clientWidth;
			setViewWidth(element.clientWidth);
			dirty.current.base = true;
			dirty.current.overlay = true;
		});
		observer.observe(element);
		size.current.width = element.clientWidth;
		const wheel = (event: WheelEvent) => {
			if (event.ctrlKey || event.metaKey) {
				event.preventDefault();
				const { pps, setPps } = latest.current;
				const rect = element.getBoundingClientRect();
				const x = event.clientX - rect.left;
				const at = (element.scrollLeft + x) / pps;
				const next = Math.min(400, Math.max(2, pps * Math.exp(-event.deltaY * 0.01)));
				setPps(next);
				requestAnimationFrame(() => {
					element.scrollLeft = Math.max(0, at * next - x);
				});
			} else if (event.shiftKey && Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
				event.preventDefault();
				element.scrollLeft += event.deltaY;
			}
		};
		element.addEventListener("wheel", wheel, { passive: false });
		return () => {
			observer.disconnect();
			element.removeEventListener("wheel", wheel);
		};
	}, []);

	const locate = (event: React.PointerEvent) => {
		const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
		const x = event.clientX - rect.left;
		const y = event.clientY - rect.top;
		const { pps } = latest.current;
		const view = Math.max(0, (size.current.scroll + x) / pps);
		let top = RULER;
		let trackIndex = -1;
		latest.current.project.tracks.forEach((track, index) => {
			const lane = laneHeight(track);
			if (y >= top && y < top + lane) trackIndex = index;
			top += lane;
		});
		return { x, y, view, trackIndex };
	};

	const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
		if (event.button !== 0) return;
		event.currentTarget.setPointerCapture(event.pointerId);
		const { x, y, view, trackIndex } = locate(event);
		const { project, timeline, mode, pps } = latest.current;
		if (y < RULER) {
			// Check marker pin hit first.
			for (const marker of project.markers ?? []) {
				const mx = sessionToView(marker.time) * pps - size.current.scroll;
				if (Math.abs(mx - x) < 7) {
					latest.current.onSeek(sessionToOutput(timeline, marker.time));
					return;
				}
			}
			if (mode === "edited") {
				const hit = timeline.segments.findIndex(
					(segment, index) => index > 0 && Math.abs(segment.outputStart * pps - size.current.scroll - x) < 6,
				);
				if (hit > 0) {
					latest.current.onRestoreCut({
						start: timeline.segments[hit - 1].sessionEnd,
						end: timeline.segments[hit].sessionStart,
					});
					return;
				}
			} else {
				const removedHit = timeline.removed.find((span) => view >= span.start && view <= span.end);
				if (removedHit) {
					latest.current.onRestoreCut(removedHit);
					return;
				}
			}
			drag.current = { kind: "seek", startX: x, anchor: view, moved: false };
			latest.current.onSeek(fromView(view));
			return;
		}
		const track = project.tracks[trackIndex];
		// 音乐片段按成片时间存，画在 toView(clip.start)；两种视图都按画的位置命中
		if (track) {
			for (const clip of track.clips) {
				const x0 = toView(clip.start) * pps - size.current.scroll;
				const x1 = toView(clip.start + clip.sourceOut - clip.sourceIn) * pps - size.current.scroll;
				if (x >= x0 - 2 && x <= x1 + 2) {
					const kind = x - x0 < 8 ? "left" : x1 - x < 8 ? "right" : "move";
					drag.current = { kind, startX: x, anchor: view, moved: false, trackIndex, clip };
					event.currentTarget.style.cursor = kind === "move" ? "grabbing" : "ew-resize";
					latest.current.setSelectedClip(clip.id);
					latest.current.setSelectedVoiceClip(null);
					dirty.current.base = true;
					return;
				}
			}
		}
		latest.current.setSelectedClip(null);
		const edge = track ? voiceEdge(track, x) : null;
		if (track && edge) {
			// 抓到片段两端：裁剪
			const take = project.takes.find((item) => item.id === edge.clip.take);
			latest.current.setSelectedVoiceClip({ trackId: track.id, clipId: edge.clip.id });
			drag.current = {
				kind: edge.side === "left" ? "trimLeft" : "trimRight",
				startX: x,
				anchor: view,
				moved: false,
				voice: { trackId: track.id, clip: edge.clip, takeDuration: take?.duration ?? edge.clip.sourceOut },
			};
			return;
		}
		const hit = track ? clipAt(track, viewToSession(view)) : undefined;
		latest.current.setSelectedVoiceClip(track && hit ? { trackId: track.id, clipId: hit.id } : null);
		if (track && hit) {
			// 按住片段拖：挪位置，可拖到别的行；不动就是单击（选中 + 定位播放头）
			const take = project.takes.find((item) => item.id === hit.take);
			drag.current = {
				kind: "vmove",
				startX: x,
				anchor: view,
				moved: false,
				voice: { trackId: track.id, clip: hit, takeDuration: take?.duration ?? hit.sourceOut, anchorSession: viewToSession(view) },
			};
			return;
		}
		// 点空白处：选中这条音轨，同时可拖出选区
		if (track) latest.current.onSelectTrack?.(track.id);
		drag.current = { kind: "select", startX: x, anchor: view, moved: false };
	};

	const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
		const current = drag.current;
		const { x, y, view, trackIndex } = locate(event);
		if (!current) {
			const { project, pps } = latest.current;
			let cursor = y < RULER ? "pointer" : "text";
			const track = project.tracks[trackIndex];
			let hover: string | null = null;
			if (y >= RULER && track) {
				const edge = voiceEdge(track, x);
				const body = edge ? null : clipAt(track, viewToSession(view));
				if (edge) cursor = "ew-resize";
				else if (body) cursor = "grab";
				hover = edge?.clip.id ?? body?.id ?? null;
			}
			if (hover !== hoverClip.current) {
				hoverClip.current = hover;
				dirty.current.base = true;
			}
			if (y >= RULER && track) {
				for (const clip of track.clips) {
					const x0 = toView(clip.start) * pps - size.current.scroll;
					const x1 = toView(clip.start + clip.sourceOut - clip.sourceIn) * pps - size.current.scroll;
					if (x >= x0 - 2 && x <= x1 + 2) cursor = x - x0 < 8 || x1 - x < 8 ? "ew-resize" : "grab";
				}
			}
			event.currentTarget.style.cursor = cursor;
			return;
		}
		if (Math.abs(x - current.startX) > 3) current.moved = true;
		if (!current.moved) return;
		if (current.kind === "seek") {
			latest.current.onSeek(fromView(view));
		} else if (current.kind === "select") {
			latest.current.setSelection({ start: Math.min(current.anchor, view), end: Math.max(current.anchor, view) });
		} else if (current.kind === "vmove" && current.voice) {
			// 拖动：落到鼠标所在的行；起点或终点靠近别的片段两端、播放头或 0 时吸附
			event.currentTarget.style.cursor = "grabbing";
			const { clip, trackId, anchorSession = clip.start } = current.voice;
			const { project, timeline, pps } = latest.current;
			const target = project.tracks[trackIndex] ?? project.tracks.find((item) => item.id === trackId);
			const length = clip.sourceOut - clip.sourceIn;
			const points = [0, outputToSession(timeline, playback.get().time)];
			for (const row of project.tracks) {
				for (const other of row.voiceClips) {
					if (other.id === clip.id) continue;
					points.push(other.start, other.start + other.sourceOut - other.sourceIn);
				}
			}
			const snapped = snapStart(clip.start + viewToSession(view) - anchorSession, length, points, 8 / pps);
			voicePreview.current = { fromTrackId: trackId, trackId: target?.id ?? trackId, clip: { ...clip, start: snapped.start }, snapAt: snapped.at };
			dirty.current.base = true;
		} else if (current.voice) {
			// 裁剪：左端同时改起点与入点，右端改出点；最短 0.1 秒，不超出录音本身
			const { clip, takeDuration, trackId } = current.voice;
			const session = viewToSession(view);
			const end = clip.start + (clip.sourceOut - clip.sourceIn);
			const next = { ...clip };
			if (current.kind === "trimLeft") {
				const start = Math.min(end - 0.1, Math.max(clip.start - clip.sourceIn, session));
				next.sourceIn = clip.sourceIn + (start - clip.start);
				next.start = start;
			} else {
				const stop = Math.max(clip.start + 0.1, Math.min(clip.start + (takeDuration - clip.sourceIn), session));
				next.sourceOut = clip.sourceIn + (stop - clip.start);
			}
			voicePreview.current = { fromTrackId: trackId, trackId, clip: next, snapAt: null };
			dirty.current.base = true;
		} else if (current.clip && current.trackIndex !== undefined) {
			const delta = view - current.anchor;
			const clip = { ...current.clip };
			if (current.kind === "move") {
				// 在视图轴上挪，再换回成片时间：原始录音视图里中间夹着剪掉的段也不跑偏
				clip.start = Math.max(0, fromView(toView(clip.start) + delta));
			} else if (current.kind === "left") {
				// 两端也在视图轴上拖：手柄跟着鼠标走，换回成片时间再改素材入点
				const shift = fromView(toView(clip.start) + delta) - clip.start;
				const sourceIn = Math.min(clip.sourceOut - 0.2, Math.max(0, clip.sourceIn + shift));
				clip.start = Math.max(0, clip.start + (sourceIn - clip.sourceIn));
				clip.sourceIn = sourceIn;
			} else {
				const end = clip.start + (clip.sourceOut - clip.sourceIn);
				const shift = fromView(toView(end) + delta) - end;
				clip.sourceOut = Math.max(clip.sourceIn + 0.2, Math.min(clip.assetDuration, clip.sourceOut + shift));
			}
			// 整段拖动时可以换到鼠标所在的行
			const target = current.kind === "move" && latest.current.project.tracks[trackIndex] ? trackIndex : current.trackIndex;
			preview.current = { fromIndex: current.trackIndex, trackIndex: target, clip };
			dirty.current.base = true;
		}
	};

	const onPointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
		const current = drag.current;
		drag.current = null;
		if (!current) return;
		// 单击（没拖动）选区空白、人声片段或音乐片段：都把播放头放到点的位置，拆分、Q/W 才有落点
		const clicked = current.kind === "select" || current.kind === "vmove" || (current.kind === "move" && current.clip);
		if (clicked && !current.moved) {
			latest.current.setSelection(null);
			latest.current.onSeek(fromView(locate(event).view));
		}
		const changed = voicePreview.current;
		voicePreview.current = null;
		if (changed && current.moved) {
			const { project, commit } = latest.current;
			if (current.kind === "vmove") {
				commit(moveClip(project, changed.fromTrackId, changed.trackId, changed.clip.id, changed.clip.start));
				latest.current.setSelectedVoiceClip({ trackId: changed.trackId, clipId: changed.clip.id });
			} else {
				commit({ ...project, tracks: project.tracks.map((track) => (track.id === changed.trackId ? patchClip(track, changed.clip.id, changed.clip) : track)) });
			}
		}
		const moved = preview.current;
		preview.current = null;
		if (moved && current.moved) {
			const { project, commit } = latest.current;
			commit({
				...project,
				tracks: project.tracks.map((track, index) => {
					const others = track.clips.filter((clip) => clip.id !== moved.clip.id);
					if (index === moved.trackIndex) return { ...track, clips: [...others, moved.clip].sort((a, b) => a.start - b.start) };
					if (index === moved.fromIndex) return { ...track, clips: others };
					return track;
				}),
			});
		}
		event.currentTarget.style.cursor = "";
		dirty.current.base = true;
	};

	return (
		<div
			className="tl-scroll"
			ref={scroller}
			onScroll={(event) => {
				size.current.scroll = event.currentTarget.scrollLeft;
				dirty.current.base = true;
				dirty.current.overlay = true;
			}}
		>
			<div style={{ width: totalWidth, height: totalHeight, position: "relative" }}>
				<div className="tl-sticky" style={{ height: totalHeight, width: viewWidth }}>
					<canvas ref={base} className="tl-canvas" />
					<canvas
						ref={overlay}
						className="tl-canvas tl-overlay"
						onPointerDown={onPointerDown}
						onPointerMove={onPointerMove}
						onPointerUp={onPointerUp}
						onPointerCancel={() => {
							drag.current = null;
							preview.current = null;
							voicePreview.current = null;
						}}
					/>
				</div>
			</div>
		</div>
	);
}
