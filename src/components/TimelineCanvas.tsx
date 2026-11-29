/**
 * [INPUT]: 依赖 lib/{api,format,peaks,stores,theme,timeline,timelineClips,useProject,voiceClips}
 * [OUTPUT]: 导出 TimelineCanvas 组件、ViewMode 类型及轨道高度/配色工具函数
 * [POS]: 多轨波形画布：波形随片段与音轨增益实时缩放（静音压平）、跨轨多选（⌘/⇧ 点选 + 空白矩形框选）、点两段之间空白高亮空档供一键合拢、
 *        标尺或按住 ⌥ 拖动时间范围选区、单/多片段同步拖动与吸附、两端裁剪吸附、播放头锚定缩放、锁轨保护、点击片段不乱移播放头（双击定位）
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { Clip, MarkerKind, Project, Span, Timeline, Track, VoiceClip } from "../lib/api";
import { clock, MUSIC_COLOR, VOICE_COLORS } from "../lib/format";
import { monitor } from "../lib/monitor";
import { onPeaks, PEAKS_PER_SECOND, peaksFor } from "../lib/peaks";
import { playback, useStore } from "../lib/stores";
import { cssVar, useAppearance, useTheme } from "../lib/theme";
import { clipEnd, contentEnd, musicClipEnd, outputToSession, sessionToOutput, trackSpeed } from "../lib/timeline";
import { clipVisualGain, findGapAt, hasSelected, isClipMuted, moveClips, type SelectedClip, type TimelineGap, toggleSelected } from "../lib/timelineClips";
import type { ProjectHandle } from "../lib/useProject";
import type { QuickRecording } from "../lib/useQuickRecord";
import { clipAt, patchClip, snapStart } from "../lib/voiceClips";

export const RULER = 28;
export const VOICE_HEIGHT = 84;
export const MUSIC_HEIGHT = 60;

export type ViewMode = "edited" | "original";

export function laneHeight(track: Track): number {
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
	snap: boolean;
	selection: Span | null;
	setSelection: (span: Span | null) => void;
	selectedClips: SelectedClip[];
	onSelectClips: (clips: SelectedClip[]) => void;
	selectedGap?: TimelineGap | null;
	onSelectGap?: (gap: TimelineGap | null) => void;
	liveRecording?: QuickRecording | null;
	selectedTrackId?: string | null;
	onSelectTrack?: (trackId: string) => void;
	onSeek: (output: number) => void;
	commit: ProjectHandle["commit"];
	follow: boolean;
	onRestoreCut: (span: Span) => void;
}

type Drag =
	| { kind: "seek" | "select"; startX: number; anchor: number; moved: boolean }
	| { kind: "marquee"; startX: number; startY: number; x: number; y: number; moved: boolean; additive: boolean; initial: SelectedClip[]; trackId?: string }
	| {
			kind: "move";
			startX: number;
			anchorView: number;
			moved: boolean;
			primary: SelectedClip;
			primaryStartView: number;
			primaryEndView: number;
			deltaView: number;
			targetTrackId: string;
			snapView: number | null;
	  }
	| {
			kind: "trimVoice";
			side: "left" | "right";
			startX: number;
			moved: boolean;
			trackId: string;
			clip: VoiceClip;
			takeDuration: number;
			snapView: number | null;
	  }
	| {
			kind: "trimMusic";
			side: "left" | "right";
			startX: number;
			anchorView: number;
			moved: boolean;
			trackId: string;
			clip: Clip;
			snapView: number | null;
	  };

const TRIM_GRIP = 6;
const CLIP_RADIUS = 4;
const STEPS = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200];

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

function hexAlpha(hex: string, alpha: number): string {
	const value = Number.parseInt(hex.slice(1), 16);
	return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
}

export function TimelineCanvas(props: Props) {
	useTheme();
	useAppearance();
	const mon = useStore(monitor);
	const showOriginalRef = useRef(false);
	showOriginalRef.current = mon.held || mon.mode === "original";
	const scroller = useRef<HTMLDivElement>(null);
	const base = useRef<HTMLCanvasElement>(null);
	const overlay = useRef<HTMLCanvasElement>(null);
	const latest = useRef(props);
	latest.current = props;
	const drag = useRef<Drag | null>(null);
	const trimVoicePreview = useRef<{ trackId: string; clip: VoiceClip } | null>(null);
	const trimMusicPreview = useRef<{ trackId: string; clip: Clip } | null>(null);
	const movePreview = useRef<{ clips: SelectedClip[]; deltaSession: number; deltaOutput: number; targetTrackId: string } | null>(null);
	const hoverClip = useRef<string | null>(null);
	const size = useRef({ width: 800, scroll: 0 });
	const dirty = useRef({ base: true, overlay: true });
	const lastTime = useRef(-1);
	const prevPps = useRef(props.pps);
	const selfZoom = useRef(false);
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

	/** 收集视图轴上的吸附候选点（排除当前拖动中选中的片段，避免自己吸自己） */
	const snapPointsOnView = useCallback(
		(exclude: SelectedClip[]) => {
			const { project } = latest.current;
			const excludeSet = new Set(exclude.map((item) => `${item.kind}:${item.trackId}:${item.clipId}`));
			const points = [0, toView(playback.get().time)];
			for (const track of project.tracks) {
				const speed = trackSpeed(track);
				for (const clip of track.voiceClips) {
					if (excludeSet.has(`voice:${track.id}:${clip.id}`)) continue;
					points.push(sessionToView(clip.start), sessionToView(clipEnd(clip, speed)));
				}
				for (const clip of track.clips) {
					if (excludeSet.has(`music:${track.id}:${clip.id}`)) continue;
					points.push(toView(clip.start), toView(musicClipEnd(clip, speed)));
				}
			}
			for (const marker of project.markers ?? []) {
				points.push(sessionToView(marker.time));
			}
			return points;
		},
		[sessionToView, toView],
	);

	const voiceEdge = (track: Track, x: number): { clip: VoiceClip; side: "left" | "right" } | null => {
		if (track.locked) return null;
		const { pps } = latest.current;
		const scroll = size.current.scroll;
		const speed = trackSpeed(track);
		let fallback: { clip: VoiceClip; side: "left" | "right" } | null = null;
		for (const clip of track.voiceClips) {
			const x0 = sessionToView(clip.start) * pps - scroll;
			const x1 = sessionToView(clipEnd(clip, speed)) * pps - scroll;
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

	// 适合窗口（⌘0）
	useEffect(() => {
		if (!props.fitSignal) return;
		const element = scroller.current;
		const dur = Math.max(5, end);
		const w = Math.max(200, (element?.clientWidth ?? 800) - 32);
		const next = Math.min(400, Math.max(2, w / dur));
		selfZoom.current = true;
		props.setPps(next);
		if (element) element.scrollLeft = 0;
	}, [props.fitSignal]);

	// 键盘 = / - 或缩放滑块变更 pps 时，锚定播放头（不在视口内则锚定视口中心）
	useEffect(() => {
		const oldPps = prevPps.current;
		prevPps.current = props.pps;
		if (Math.abs(oldPps - props.pps) < 1e-6) return;
		if (selfZoom.current) {
			selfZoom.current = false;
			return;
		}
		const element = scroller.current;
		if (!element) return;
		const playView = toView(playback.get().time);
		const oldPlayX = playView * oldPps;
		const scroll = element.scrollLeft;
		const width = element.clientWidth;
		const anchorOffset = oldPlayX >= scroll && oldPlayX <= scroll + width ? oldPlayX - scroll : width / 2;
		const anchorTime = (scroll + anchorOffset) / oldPps;
		requestAnimationFrame(() => {
			element.scrollLeft = Math.max(0, anchorTime * props.pps - anchorOffset);
		});
	}, [props.pps, toView]);

	const drawBase = useCallback(() => {
		const canvas = base.current;
		if (!canvas) return;
		const context = canvas.getContext("2d");
		if (!context) return;
		const { project, timeline, mode, pps, selectedClips } = latest.current;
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

		const moving = movePreview.current;
		const displayProject = moving
			? moveClips(project, moving.clips, moving.deltaSession, moving.deltaOutput, moving.clips.length === 1 ? moving.targetTrackId : undefined)
			: project;

		let top = RULER;
		const voiceTop = RULER;
		let voiceBottom = RULER;

		displayProject.tracks.forEach((track, trackIndex) => {
			const lane = laneHeight(track);
			context.fillStyle = light
				? trackIndex % 2 === 0
					? "#f6f5f1"
					: "#f0efe9"
				: trackIndex % 2 === 0
					? "#111114"
					: "#0e0e11";
			context.fillRect(0, top, width, lane);
			if (latest.current.selectedTrackId === track.id) {
				context.fillStyle = hexAlpha(trackColor(displayProject, track), light ? 0.09 : 0.14);
				context.fillRect(0, top, width, lane);
			}
			if (track.locked) {
				context.fillStyle = light ? "rgba(24,24,27,0.035)" : "rgba(255,255,255,0.025)";
				context.fillRect(0, top, width, lane);
			}
			context.fillStyle = light ? "rgba(24,24,27,0.08)" : "rgba(255,255,255,0.07)";
			context.fillRect(0, top + lane - 1, width, 1);
			context.fillStyle = light ? "rgba(24,24,27,0.05)" : "rgba(255,255,255,0.045)";
			context.fillRect(0, Math.round(top + lane / 2), width, 1);

			const color = trackColor(displayProject, track);
			const audible = !track.muted;
			const alpha = audible ? 0.92 : 0.28;
			voiceBottom = top + lane;
			const middle = top + lane / 2;
			const amplitude = lane / 2 - 8;
			const span = 1 / pps;

			const voiceTrim = trimVoicePreview.current;
			const voiceClips = track.voiceClips.map((item) =>
				voiceTrim && voiceTrim.trackId === track.id && voiceTrim.clip.id === item.id ? voiceTrim.clip : item,
			);

			if (voiceClips.length === 0 && track.clips.length === 0) {
				context.fillStyle = light ? "#8b8a85" : "#6b6b76";
				context.fillText("空行：点左边 ● 从播放头录音，或右键插入音频、音乐", 10, middle - 6);
			}

			const trackSpd = trackSpeed(track);
			for (const clip of voiceClips) {
				const take = displayProject.takes.find((item) => item.id === clip.take);
				const clipLength = (clip.sourceOut - clip.sourceIn) / trackSpd;
				const endSec = clip.start + clipLength;
				const x0 = sessionToView(clip.start) * pps - scroll;
				const x1 = sessionToView(endSec) * pps - scroll;
				if (x1 < 0 || x0 > width || !take) continue;

				const chosen = hasSelected(selectedClips, { kind: "voice", trackId: track.id, clipId: clip.id });
				const hovered = hoverClip.current === clip.id;
				const clipMuted = isClipMuted(clip);
				const vGain = clipVisualGain(track, clip);

				context.fillStyle = hexAlpha(color, chosen ? 0.2 : hovered ? 0.11 : audible && !clipMuted ? 0.07 : 0.03);
				roundRectPath(context, x0 + 0.5, top + 2.5, Math.max(2, x1 - x0 - 1), lane - 5, CLIP_RADIUS);
				context.fill();

				for (const word of take.words) {
					if (!word.filler || (word.deleted && mode === "edited")) continue;
					if (word.start < clip.sourceIn || word.start >= clip.sourceOut) continue;
					const w0 = sessionToView(clip.start + (word.start - clip.sourceIn) / trackSpd) * pps - scroll;
					const w1 = sessionToView(clip.start + (word.end - clip.sourceIn) / trackSpd) * pps - scroll;
					context.fillStyle = word.deleted ? "rgba(248,113,113,0.2)" : "rgba(251,191,36,0.18)";
					context.fillRect(w0, top + 2, Math.max(2, w1 - w0), lane - 4);
				}

				const showOriginal = showOriginalRef.current;
				const enhancedActive = !showOriginal && track.useEnhanced && Boolean(take.enhancedAsset);
				const asset = enhancedActive ? (take.enhancedAsset as string) : take.asset;
				const peaks = peaksFor(displayProject.id, asset);
				if (peaks && peaks.length > 0) {
					if (vGain <= 0) {
						context.fillStyle = hexAlpha(color, 0.25);
						context.fillRect(Math.max(0, x0 + 2), Math.round(middle), Math.max(1, Math.min(width, x1 - 2) - Math.max(0, x0 + 2)), 1);
					} else {
						const buckets = peaks.length / 2;
						const grad = context.createLinearGradient(0, top + 6, 0, top + lane - 6);
						grad.addColorStop(0, hexAlpha(color, alpha * 0.72));
						grad.addColorStop(0.5, hexAlpha(color, alpha));
						grad.addColorStop(1, hexAlpha(color, alpha * 0.72));
						context.fillStyle = grad;
						for (let x = Math.max(0, Math.floor(x0)); x < Math.min(width, Math.ceil(x1)); x++) {
							const view = (scroll + x) / pps;
							if (mode === "edited" && view >= timeline.voiceDuration) break;
							const local = clip.sourceIn + (viewToSession(view) - clip.start) * trackSpd;
							if (local < clip.sourceIn || local >= clip.sourceOut) continue;
							const first = Math.floor(local * PEAKS_PER_SECOND);
							const last = Math.min(buckets, Math.max(first + 1, Math.floor((local + span * trackSpd) * PEAKS_PER_SECOND)));
							let low = 0;
							let high = 0;
							for (let index = first; index < last; index++) {
								const a = peaks[index * 2];
								const b = peaks[index * 2 + 1];
								if (a < low) low = a;
								if (b > high) high = b;
							}
							const pos = (local - clip.sourceIn) / trackSpd;
							let env = 1;
							if (clip.fadeIn > 0 && pos < clip.fadeIn) env *= Math.max(0, pos / clip.fadeIn);
							if (clip.fadeOut > 0 && clipLength - pos < clip.fadeOut) env *= Math.max(0, (clipLength - pos) / clip.fadeOut);
							const scale = amplitude * vGain * env;
							const y0 = Math.max(top + 4, middle - (high / 127) * scale);
							const y1 = Math.min(top + lane - 4, middle - (low / 127) * scale);
							context.fillRect(x, y0, 1, Math.max(1, y1 - y0));
						}
					}
				} else {
					context.fillStyle = "#5b6b84";
					context.fillText("加载波形…", Math.max(4, x0 + 6), middle - 6);
				}

				const boxW = Math.max(2, x1 - x0 - 1);
				const badgeParts: string[] = [];
				if (trackSpd !== 1) badgeParts.push(`${trackSpd.toFixed(2).replace(/0$/, "")}x`);
				if (enhancedActive) badgeParts.push("已降噪");
				if (badgeParts.length > 0 && boxW > 42) {
					context.fillStyle = light ? "rgba(24,24,27,0.62)" : "rgba(255,255,255,0.72)";
					context.fillText(badgeParts.join(" · "), Math.max(x0 + 8, 4), top + 7);
				}
				if (chosen) {
					const accent = cssVar("--accent");
					context.strokeStyle = accent;
					context.lineWidth = 2;
					roundRectPath(context, x0 + 1, top + 3, Math.max(2, x1 - x0 - 2), lane - 6, CLIP_RADIUS);
					context.stroke();
					if (!track.locked && boxW > TRIM_GRIP * 3) {
						context.fillStyle = accent;
						for (const hx of [x0 + 1, x1 - 1 - TRIM_GRIP]) {
							roundRectPath(context, hx, top + 3, TRIM_GRIP, lane - 6, 2);
							context.fill();
						}
						context.fillStyle = cssVar("--accent-ink");
						for (const hx of [x0 + 1 + TRIM_GRIP / 2, x1 - 1 - TRIM_GRIP / 2]) {
							context.fillRect(Math.round(hx) - 0.5, middle - 7, 1, 14);
						}
					}
				} else {
					context.strokeStyle = hexAlpha(color, hovered && !track.locked ? 0.6 : 0.28);
					context.lineWidth = 1;
					roundRectPath(context, x0 + 0.5, top + 2.5, boxW, lane - 5, CLIP_RADIUS);
					context.stroke();
				}

				if (clipMuted && x1 - x0 > 34) {
					context.fillStyle = light ? "rgba(24,24,27,0.55)" : "rgba(255,255,255,0.6)";
					context.fillText("静音", Math.max(x0 + 8, 4), top + 7);
				}

				context.strokeStyle = light ? "rgba(24,24,27,0.5)" : "rgba(255,255,255,0.55)";
				context.lineWidth = 1;
				if (clip.fadeIn > 0.01) {
					const fx = sessionToView(clip.start + clip.fadeIn) * pps - scroll;
					context.beginPath();
					context.moveTo(x0, top + lane - 4);
					context.lineTo(Math.min(x1, fx), top + 5);
					context.stroke();
				}
				if (clip.fadeOut > 0.01) {
					const fx = sessionToView(endSec - clip.fadeOut) * pps - scroll;
					context.beginPath();
					context.moveTo(Math.max(x0, fx), top + 5);
					context.lineTo(x1, top + lane - 4);
					context.stroke();
				}
			}

			const live = latest.current.liveRecording;
			const liveRow =
				live &&
				(live.trackId ?? (displayProject.tracks.find((item) => item.voiceClips.length > 0) ?? displayProject.tracks[0])?.id) ===
					track.id;
			if (live && liveRow) {
				const rx = sessionToView(live.start) * pps - scroll;
				const rw = Math.max(2, live.elapsed * pps);
				if (rx + rw >= 0 && rx <= width) {
					const rec = cssVar("--rec");
					context.fillStyle = "rgba(217,67,43,0.16)";
					roundRectPath(context, rx, top + 2.5, rw, lane - 5, CLIP_RADIUS);
					context.fill();
					context.strokeStyle = rec;
					context.lineWidth = 1.5;
					context.stroke();
					context.fillStyle = hexAlpha("#d9432b", 0.75);
					const stepPx = 0.05 * pps;
					live.levels.forEach((level, index) => {
						const bx = rx + index * stepPx;
						if (bx < -2 || bx > width) return;
						const h = Math.max(2, Math.pow(Math.min(1, level), 0.65) * amplitude * 2);
						context.fillRect(bx, middle - h / 2, Math.max(1, stepPx - 0.5), h);
					});
					context.fillStyle = rec;
					context.fillText(`● 录音中 ${clock(live.elapsed)}`, rx + 6, top + 8);
				}
			}

			const musicTrim = trimMusicPreview.current;
			track.clips.forEach((rawClip) => {
				const clip = musicTrim && musicTrim.trackId === track.id && musicTrim.clip.id === rawClip.id ? musicTrim.clip : rawClip;
				const clipLength = (clip.sourceOut - clip.sourceIn) / trackSpd;
				const clipEndOut = clip.start + clipLength;
				const x = toView(clip.start) * pps - scroll;
				const w = (toView(clipEndOut) - toView(clip.start)) * pps;
				if (x > width || x + w < 0) return;

				const musicColor = MUSIC_COLOR;
				const chosen = hasSelected(selectedClips, { kind: "music", trackId: track.id, clipId: clip.id });
				const clipMuted = isClipMuted(clip);
				const vGain = clipVisualGain(track, clip);

				context.fillStyle = hexAlpha(musicColor, chosen ? 0.26 : audible && !clipMuted ? 0.16 : 0.06);
				roundRectPath(context, x + 0.5, top + 2.5, Math.max(2, w - 1), lane - 5, CLIP_RADIUS);
				context.fill();

				const peaks = peaksFor(displayProject.id, clip.asset);
				if (peaks && peaks.length > 0) {
					const musicMiddle = top + lane / 2;
					const musicAmp = lane / 2 - 10;
					if (vGain <= 0) {
						context.fillStyle = hexAlpha(musicColor, 0.35);
						context.fillRect(Math.max(0, x + 2), Math.round(musicMiddle), Math.max(1, Math.min(width, x + w - 2) - Math.max(0, x + 2)), 1);
					} else {
						const buckets = peaks.length / 2;
						context.fillStyle = hexAlpha(musicColor, alpha * 0.8);
						const from = Math.max(0, Math.floor(x));
						const to = Math.min(width, Math.ceil(x + w));
						for (let px = from; px < to; px++) {
							const outPos = fromView((px + scroll) / pps);
							const source = clip.sourceIn + (outPos - clip.start) * trackSpd;
							const first = Math.floor(source * PEAKS_PER_SECOND);
							const last = Math.min(buckets, Math.max(first + 1, Math.floor((source + (1 / pps) * trackSpd) * PEAKS_PER_SECOND)));
							let low = 0;
							let high = 0;
							for (let index = first; index < last; index++) {
								if (peaks[index * 2] < low) low = peaks[index * 2];
								if (peaks[index * 2 + 1] > high) high = peaks[index * 2 + 1];
							}
							const pos = outPos - clip.start;
							let env = 1;
							if (clip.fadeIn > 0 && pos < clip.fadeIn) env *= Math.max(0, pos / clip.fadeIn);
							if (clip.fadeOut > 0 && clipLength - pos < clip.fadeOut) env *= Math.max(0, (clipLength - pos) / clip.fadeOut);
							const scale = musicAmp * vGain * env;
							const y0 = Math.max(top + 4, musicMiddle - (high / 127) * scale);
							const y1 = Math.min(top + lane - 4, musicMiddle - (low / 127) * scale);
							context.fillRect(px, y0, 1, Math.max(1, y1 - y0));
						}
					}
				}
				context.strokeStyle = hexAlpha(musicColor, 0.9);
				context.lineWidth = 1;
				context.beginPath();
				context.moveTo(x, top + lane - 4);
				context.lineTo(Math.min(x + w, toView(clip.start + clip.fadeIn) * pps - scroll), top + 6);
				context.lineTo(Math.max(x, toView(clipEndOut - clip.fadeOut) * pps - scroll), top + 6);
				context.lineTo(x + w, top + lane - 4);
				context.stroke();

				if (chosen) {
					const accent = cssVar("--accent");
					context.strokeStyle = accent;
					context.lineWidth = 2;
					roundRectPath(context, x + 1, top + 3, Math.max(2, w - 2), lane - 6, CLIP_RADIUS);
					context.stroke();
					if (!track.locked && w > TRIM_GRIP * 3) {
						context.fillStyle = accent;
						for (const hx of [x + 1, x + w - 1 - TRIM_GRIP]) {
							roundRectPath(context, hx, top + 3, TRIM_GRIP, lane - 6, 2);
							context.fill();
						}
					}
				} else {
					context.strokeStyle = hexAlpha(musicColor, 0.5);
					context.lineWidth = 1;
					roundRectPath(context, x + 0.5, top + 2.5, Math.max(2, w - 1), lane - 5, CLIP_RADIUS);
					context.stroke();
				}
				context.fillStyle = light ? "#5c4413" : "#f8fafc";
				const speedTag = trackSpd !== 1 ? ` · ${trackSpd.toFixed(2).replace(/0$/, "")}x` : "";
				context.fillText(clipMuted ? `${clip.name}（静音）` : `${clip.name}${speedTag}`, Math.max(x + 8, 4), top + 8);
			});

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

		for (const marker of displayProject.markers ?? []) {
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
		const { project, pps, selection, selectedGap } = latest.current;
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
		const light = document.documentElement.dataset.theme === "light";

		if (selectedGap) {
			const idx = project.tracks.findIndex((t) => t.id === selectedGap.trackId);
			if (idx >= 0) {
				let gy = RULER;
				for (let i = 0; i < idx; i++) gy += laneHeight(project.tracks[i]);
				const gh = laneHeight(project.tracks[idx]);
				const gx0 = (selectedGap.kind === "voice" ? sessionToView(selectedGap.start) : toView(selectedGap.start)) * pps - scroll;
				const gx1 = (selectedGap.kind === "voice" ? sessionToView(selectedGap.end) : toView(selectedGap.end)) * pps - scroll;
				const gw = gx1 - gx0;
				if (gx1 > 0 && gx0 < width && gw > 2) {
					const accent = cssVar("--accent");
					context.save();
					context.fillStyle = hexAlpha(accent, 0.13);
					context.fillRect(gx0 + 1, gy + 4, Math.max(2, gw - 2), gh - 8);
					context.strokeStyle = hexAlpha(accent, 0.72);
					context.lineWidth = 1.25;
					context.setLineDash([4, 3]);
					context.strokeRect(gx0 + 1.5, gy + 4.5, Math.max(1, gw - 3), gh - 9);
					context.setLineDash([]);
					if (gw >= 72) {
						context.fillStyle = accent;
						context.font = "500 11px ui-sans-serif, -apple-system, sans-serif";
						context.textAlign = "center";
						context.textBaseline = "middle";
						const secs = (selectedGap.end - selectedGap.start).toFixed(1);
						context.fillText(`空档 ${secs}s · ⌫合拢`, (gx0 + gx1) / 2, gy + gh / 2);
					}
					context.restore();
				}
			}
		}

		if (selection) {
			const x0 = selection.start * pps - scroll;
			const x1 = selection.end * pps - scroll;
			context.fillStyle = light ? "rgba(24,24,27,0.1)" : "rgba(255,255,255,0.1)";
			context.fillRect(x0, RULER, x1 - x0, height - RULER);
			context.fillStyle = light ? "rgba(24,24,27,0.45)" : "rgba(255,255,255,0.45)";
			context.fillRect(x0, RULER, 1, height - RULER);
			context.fillRect(x1, RULER, 1, height - RULER);
		}

		const active = drag.current;
		if (active?.kind === "marquee" && active.moved) {
			const rx = Math.min(active.startX, active.x);
			const ry = Math.max(RULER, Math.min(active.startY, active.y));
			const rw = Math.abs(active.x - active.startX);
			const rh = Math.max(active.startY, active.y) - ry;
			const accent = cssVar("--accent");
			context.fillStyle = hexAlpha(accent, 0.14);
			context.fillRect(rx, ry, rw, rh);
			context.strokeStyle = hexAlpha(accent, 0.78);
			context.lineWidth = 1;
			context.strokeRect(rx + 0.5, ry + 0.5, Math.max(1, rw - 1), Math.max(1, rh - 1));
		}

		const snapView =
			active && (active.kind === "move" || active.kind === "trimVoice" || active.kind === "trimMusic") ? active.snapView : null;
		if (snapView !== null) {
			const sx = Math.round(snapView * pps - scroll) + 0.5;
			context.save();
			context.strokeStyle = cssVar("--amber");
			context.lineWidth = 1;
			context.setLineDash([4, 3]);
			context.beginPath();
			context.moveTo(sx, RULER);
			context.lineTo(sx, height);
			context.stroke();
			context.restore();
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
	}, [sessionToView, toView]);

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
				selfZoom.current = true;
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

	const clipsInMarquee = (xA: number, yA: number, xB: number, yB: number): SelectedClip[] => {
		const { project, pps } = latest.current;
		const scroll = size.current.scroll;
		const rx0 = Math.min(xA, xB);
		const rx1 = Math.max(xA, xB);
		const ry0 = Math.max(RULER, Math.min(yA, yB));
		const ry1 = Math.max(yA, yB);
		const hits: SelectedClip[] = [];
		let top = RULER;
		for (const track of project.tracks) {
			const lane = laneHeight(track);
			const bottom = top + lane;
			if (!track.locked && bottom > ry0 && top < ry1) {
				const speed = trackSpeed(track);
				for (const clip of track.voiceClips) {
					const cx0 = sessionToView(clip.start) * pps - scroll;
					const cx1 = sessionToView(clipEnd(clip, speed)) * pps - scroll;
					if (cx1 >= rx0 && cx0 <= rx1) hits.push({ kind: "voice", trackId: track.id, clipId: clip.id });
				}
				for (const clip of track.clips) {
					const cx0 = toView(clip.start) * pps - scroll;
					const cx1 = toView(musicClipEnd(clip, speed)) * pps - scroll;
					if (cx1 >= rx0 && cx0 <= rx1) hits.push({ kind: "music", trackId: track.id, clipId: clip.id });
				}
			}
			top = bottom;
		}
		return hits;
	};

	const onDoubleClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
		const rect = event.currentTarget.getBoundingClientRect();
		const x = event.clientX - rect.left;
		const y = event.clientY - rect.top;
		if (y < RULER) return;
		const view = Math.max(0, (size.current.scroll + x) / latest.current.pps);
		latest.current.onSeek(fromView(view));
	};

	const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
		if (event.button !== 0) return;
		event.currentTarget.setPointerCapture(event.pointerId);
		const { x, y, view, trackIndex } = locate(event);
		const { project, timeline, mode, pps, selectedClips } = latest.current;
		const additive = event.metaKey || event.shiftKey;

		if (y < RULER) {
			for (const marker of project.markers ?? []) {
				const mx = sessionToView(marker.time) * pps - size.current.scroll;
				if (Math.abs(mx - x) < 7) {
					latest.current.onSeek(sessionToOutput(timeline, marker.time));
					return;
				}
			}
			const playheadX = toView(playback.get().time) * pps - size.current.scroll;
			if (Math.abs(x - playheadX) <= 10) {
				drag.current = { kind: "seek", startX: x, anchor: view, moved: false };
				latest.current.onSeek(fromView(view));
				return;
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
			drag.current = { kind: "select", startX: x, anchor: view, moved: false };
			return;
		}

		// 按住 ⌥ 在轨道区拖动 = 时间范围选区
		if (event.altKey) {
			drag.current = { kind: "select", startX: x, anchor: view, moved: false };
			return;
		}

		const track = project.tracks[trackIndex];
		if (track && !track.locked) {
			const speed = trackSpeed(track);
			for (const clip of track.clips) {
				const x0 = toView(clip.start) * pps - size.current.scroll;
				const x1 = toView(musicClipEnd(clip, speed)) * pps - size.current.scroll;
				if (x >= x0 - 2 && x <= x1 + 2) {
					latest.current.onSelectGap?.(null);
					const ref: SelectedClip = { kind: "music", trackId: track.id, clipId: clip.id };
					if (additive) {
						latest.current.onSelectClips(toggleSelected(selectedClips, ref));
						return;
					}
					const nextSel = hasSelected(selectedClips, ref) ? selectedClips : [ref];
					if (!hasSelected(selectedClips, ref)) latest.current.onSelectClips(nextSel);
					const side = x - x0 < 8 ? "left" : x1 - x < 8 ? "right" : null;
					if (side && nextSel.length === 1) {
						drag.current = { kind: "trimMusic", side, startX: x, anchorView: view, moved: false, trackId: track.id, clip, snapView: null };
						event.currentTarget.style.cursor = "ew-resize";
					} else {
						const startV = toView(clip.start);
						const endV = toView(musicClipEnd(clip, speed));
						drag.current = {
							kind: "move",
							startX: x,
							anchorView: view,
							moved: false,
							primary: ref,
							primaryStartView: startV,
							primaryEndView: endV,
							deltaView: 0,
							targetTrackId: track.id,
							snapView: null,
						};
						event.currentTarget.style.cursor = "grabbing";
					}
					dirty.current.base = true;
					return;
				}
			}

			const edge = voiceEdge(track, x);
			if (edge && (selectedClips.length <= 1 || hasSelected(selectedClips, { kind: "voice", trackId: track.id, clipId: edge.clip.id }))) {
				latest.current.onSelectGap?.(null);
				const ref: SelectedClip = { kind: "voice", trackId: track.id, clipId: edge.clip.id };
				const take = project.takes.find((item) => item.id === edge.clip.take);
				latest.current.onSelectClips([ref]);
				drag.current = {
					kind: "trimVoice",
					side: edge.side,
					startX: x,
					moved: false,
					trackId: track.id,
					clip: edge.clip,
					takeDuration: take?.duration ?? edge.clip.sourceOut,
					snapView: null,
				};
				event.currentTarget.style.cursor = "ew-resize";
				return;
			}

			const hit = clipAt(track, viewToSession(view));
			if (hit) {
				latest.current.onSelectGap?.(null);
				const ref: SelectedClip = { kind: "voice", trackId: track.id, clipId: hit.id };
				if (additive) {
					latest.current.onSelectClips(toggleSelected(selectedClips, ref));
					return;
				}
				const nextSel = hasSelected(selectedClips, ref) ? selectedClips : [ref];
				if (!hasSelected(selectedClips, ref)) latest.current.onSelectClips(nextSel);
				drag.current = {
					kind: "move",
					startX: x,
					anchorView: view,
					moved: false,
					primary: ref,
					primaryStartView: sessionToView(hit.start),
					primaryEndView: sessionToView(clipEnd(hit, speed)),
					deltaView: 0,
					targetTrackId: track.id,
					snapView: null,
				};
				event.currentTarget.style.cursor = "grabbing";
				return;
			}
		}

		// 轨道区空白处：可拖出矩形框选，未拖动松手则定位播放头并聚焦该音轨
		drag.current = {
			kind: "marquee",
			startX: x,
			startY: y,
			x,
			y,
			moved: false,
			additive,
			initial: additive ? selectedClips : [],
			trackId: track?.id,
		};
	};

	const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
		const current = drag.current;
		const { x, y, view, trackIndex } = locate(event);
		if (!current) {
			const { project, pps } = latest.current;
			let cursor = y < RULER ? "pointer" : "default";
			const track = project.tracks[trackIndex];
			let hover: string | null = null;
			if (y >= RULER && track && !track.locked) {
				const speed = trackSpeed(track);
				const edge = voiceEdge(track, x);
				const body = edge ? null : clipAt(track, viewToSession(view));
				if (edge) cursor = "ew-resize";
				else if (body) cursor = "grab";
				hover = edge?.clip.id ?? body?.id ?? null;
				for (const clip of track.clips) {
					const x0 = toView(clip.start) * pps - size.current.scroll;
					const x1 = toView(musicClipEnd(clip, speed)) * pps - size.current.scroll;
					if (x >= x0 - 2 && x <= x1 + 2) {
						cursor = x - x0 < 8 || x1 - x < 8 ? "ew-resize" : "grab";
						hover = clip.id;
					}
				}
			}
			if (hover !== hoverClip.current) {
				hoverClip.current = hover;
				dirty.current.base = true;
			}
			event.currentTarget.style.cursor = cursor;
			return;
		}

		if (Math.abs(x - current.startX) > 3 || (current.kind === "marquee" && Math.abs(y - current.startY) > 3)) {
			current.moved = true;
		}
		if (!current.moved) return;

		const { project, pps, snap, selectedClips } = latest.current;
		const useSnap = snap && !event.metaKey;

		if (current.kind === "seek") {
			latest.current.onSeek(fromView(view));
		} else if (current.kind === "select") {
			latest.current.setSelection({ start: Math.min(current.anchor, view), end: Math.max(current.anchor, view) });
		} else if (current.kind === "marquee") {
			current.x = x;
			current.y = y;
			latest.current.onSelectGap?.(null);
			const boxed = clipsInMarquee(current.startX, current.startY, x, y);
			const next = current.additive
				? [...current.initial, ...boxed.filter((item) => !hasSelected(current.initial, item))]
				: boxed;
			latest.current.onSelectClips(next);
			dirty.current.overlay = true;
		} else if (current.kind === "move") {
			event.currentTarget.style.cursor = "grabbing";
			let deltaV = view - current.anchorView;
			let snapAt: number | null = null;
			if (useSnap) {
				const points = snapPointsOnView(selectedClips);
				const len = Math.max(0.05, current.primaryEndView - current.primaryStartView);
				const snapped = snapStart(current.primaryStartView + deltaV, len, points, 8 / pps);
				if (snapped.at !== null) {
					deltaV = snapped.start - current.primaryStartView;
					snapAt = snapped.at;
				}
			}
			current.deltaView = deltaV;
			current.snapView = snapAt;
			const hoveredTrack = project.tracks[trackIndex];
			if (selectedClips.length === 1 && hoveredTrack && !hoveredTrack.locked) current.targetTrackId = hoveredTrack.id;
			movePreview.current = {
				clips: selectedClips,
				deltaSession: viewToSession(current.primaryStartView + deltaV) - viewToSession(current.primaryStartView),
				deltaOutput: fromView(current.primaryStartView + deltaV) - fromView(current.primaryStartView),
				targetTrackId: current.targetTrackId,
			};
			dirty.current.base = true;
			dirty.current.overlay = true;
		} else if (current.kind === "trimVoice") {
			const { clip, takeDuration, trackId, side } = current;
			let targetView = view;
			let snapAt: number | null = null;
			if (useSnap) {
				const points = snapPointsOnView([{ kind: "voice", trackId, clipId: clip.id }]);
				const snapped = snapStart(view, 0, points, 8 / pps);
				if (snapped.at !== null) {
					targetView = snapped.at;
					snapAt = snapped.at;
				}
			}
			current.snapView = snapAt;
			const speed = trackSpeed(project.tracks.find((item) => item.id === trackId));
			const session = viewToSession(targetView);
			const endSec = clipEnd(clip, speed);
			const next = { ...clip };
			if (side === "left") {
				const start = Math.min(endSec - 0.1, Math.max(clip.start - clip.sourceIn / speed, session));
				next.sourceIn = clip.sourceIn + (start - clip.start) * speed;
				next.start = start;
			} else {
				const stop = Math.max(clip.start + 0.1, Math.min(clip.start + (takeDuration - clip.sourceIn) / speed, session));
				next.sourceOut = clip.sourceIn + (stop - clip.start) * speed;
			}
			trimVoicePreview.current = { trackId, clip: next };
			dirty.current.base = true;
			dirty.current.overlay = true;
		} else if (current.kind === "trimMusic") {
			const { clip, trackId, side } = current;
			let targetView = view;
			let snapAt: number | null = null;
			if (useSnap) {
				const points = snapPointsOnView([{ kind: "music", trackId, clipId: clip.id }]);
				const snapped = snapStart(view, 0, points, 8 / pps);
				if (snapped.at !== null) {
					targetView = snapped.at;
					snapAt = snapped.at;
				}
			}
			current.snapView = snapAt;
			const speed = trackSpeed(project.tracks.find((item) => item.id === trackId));
			const outTime = fromView(targetView);
			const next = { ...clip };
			if (side === "left") {
				const maxStart = musicClipEnd(clip, speed) - 0.2;
				const start = Math.min(maxStart, Math.max(clip.start - clip.sourceIn / speed, outTime));
				next.sourceIn = clip.sourceIn + (start - clip.start) * speed;
				next.start = start;
			} else {
				const maxEnd = clip.start + (clip.assetDuration - clip.sourceIn) / speed;
				const stop = Math.max(clip.start + 0.2, Math.min(maxEnd, outTime));
				next.sourceOut = clip.sourceIn + (stop - clip.start) * speed;
			}
			trimMusicPreview.current = { trackId, clip: next };
			dirty.current.base = true;
			dirty.current.overlay = true;
		}
	};

	const onPointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
		const current = drag.current;
		drag.current = null;
		if (!current) return;

		// 未拖动的标尺点击 or 空白处点击：定位播放头并清空时间选区；点击两段之间空白高亮空档供一键合拢，否则清空选中并聚焦所在音轨
		if (!current.moved) {
			if (current.kind === "select" || current.kind === "marquee") {
				latest.current.setSelection(null);
				const upView = locate(event).view;
				if (current.kind === "marquee") {
					if (!current.additive) latest.current.onSelectClips([]);
					const { project } = latest.current;
					const track = current.trackId ? project.tracks.find((t) => t.id === current.trackId) : undefined;
					const clickTime =
						track && track.voiceClips.length === 0 && track.clips.length > 0 ? fromView(upView) : viewToSession(upView);
					const gap = track ? findGapAt(project, track.id, clickTime) : null;
					latest.current.onSelectGap?.(gap);
					if (current.trackId) latest.current.onSelectTrack?.(current.trackId);
				} else {
					latest.current.onSelectGap?.(null);
				}
				latest.current.onSeek(fromView(upView));
			}
		} else if (current.kind === "move") {
			const moved = movePreview.current;
			if (moved) {
				const { project, commit, onSelectClips } = latest.current;
				const next = moveClips(
					project,
					moved.clips,
					moved.deltaSession,
					moved.deltaOutput,
					moved.clips.length === 1 ? moved.targetTrackId : undefined,
				);
				commit(next);
				if (moved.clips.length === 1 && moved.targetTrackId !== moved.clips[0].trackId) {
					onSelectClips([{ ...moved.clips[0], trackId: moved.targetTrackId }]);
				}
			}
		} else if (current.kind === "trimVoice") {
			const trimmed = trimVoicePreview.current;
			if (trimmed) {
				const { project, commit } = latest.current;
				commit({
					...project,
					tracks: project.tracks.map((track) => (track.id === trimmed.trackId ? patchClip(track, trimmed.clip.id, trimmed.clip) : track)),
				});
			}
		} else if (current.kind === "trimMusic") {
			const trimmed = trimMusicPreview.current;
			if (trimmed) {
				const { project, commit } = latest.current;
				commit({
					...project,
					tracks: project.tracks.map((track) =>
						track.id === trimmed.trackId
							? { ...track, clips: track.clips.map((c) => (c.id === trimmed.clip.id ? trimmed.clip : c)) }
							: track,
					),
				});
			}
		}

		movePreview.current = null;
		trimVoicePreview.current = null;
		trimMusicPreview.current = null;
		event.currentTarget.style.cursor = "";
		dirty.current.base = true;
		dirty.current.overlay = true;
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
						onDoubleClick={onDoubleClick}
						onPointerDown={onPointerDown}
						onPointerMove={onPointerMove}
						onPointerUp={onPointerUp}
						onPointerCancel={() => {
							drag.current = null;
							movePreview.current = null;
							trimVoicePreview.current = null;
							trimMusicPreview.current = null;
							dirty.current.base = true;
							dirty.current.overlay = true;
						}}
					/>
				</div>
			</div>
		</div>
	);
}
