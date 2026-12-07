/**
 * [INPUT]: 依赖 @tauri-apps/plugin-dialog、@tauri-apps/plugin-opener、lib/{api,format,stores,videoCaptions,videoRender}、PosterStudio 的 CoverDraft、Icons 与 ui/{Slider,Switch}
 * [OUTPUT]: 导出 VideoStudio 播客「分享视频」双栏工作室组件
 * [POS]: 发布台（PublishStage）第 4 个物料工作区：复用封面样式、混音母带与 AI 提炼的封面文案/高光切片；左侧全高自适应画布与独立播控条（不与剪辑底栏重叠），右侧 3 步精简检查器 + 底部固定主导出按钮
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { listen } from "@tauri-apps/api/event";
import { save } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	api,
	type CoverCopy,
	type CoverCopyOption,
	type Project,
	type Show,
	type Timeline,
	type VoiceprintFeatures,
} from "../lib/api";
import { clock, formatEditableClock, parseEditableClock } from "../lib/format";
import { POSTER_FONTS, resolveTheme } from "../lib/poster";
import { playback, useStore } from "../lib/stores";
import { sessionToOutput } from "../lib/timeline";
import { buildCaptionPages, extractOutputWords } from "../lib/videoCaptions";
import {
	buildCaptionEvents,
	computeVideoLayout,
	drawVideoFrame,
	type PreparedVideoAssets,
	prepareVideoAssets,
	renderCaptionSpriteRgba,
	renderStaticVideoPosterDataUrl,
	renderTurboBaseRgba,
	VIDEO_RATIOS,
	VIDEO_TEMPLATES,
	type VideoRatioId,
	type VideoSpec,
	type VideoTemplateId,
} from "../lib/videoRender";
import { Slider } from "../ui/Slider";
import { Switch } from "../ui/Switch";
import { IconDownload, IconFolder, IconHighlighter, IconPalette, IconPause, IconPlay, IconRefresh, IconX } from "./Icons";
import type { CoverDraft } from "./PosterStudio";

interface Props {
	project: Project;
	timeline: Timeline;
	show: Show | null;
	vpFeatures: VoiceprintFeatures | null;
	draft: CoverDraft;
	coverCopy: CoverCopy | null;
	coverCopyBusy: boolean;
	aiReady: boolean;
	onApplyCopyOption: (opt: CoverCopyOption) => void;
	onRegenerateCopy: () => void;
	onOpenPosterStudio: () => void;
	onInfo: (text: string) => void;
	onError: (err: unknown) => void;
}

interface ExportProgress {
	active: boolean;
	progress: number;
	message: string;
}

const LONG_VIDEO_HINT_SEC = 300;
const EXPORT_FPS = 30;
const TEMPLATE_LABELS: Record<VideoTemplateId, { name: string; hint: string }> = {
	card: { name: "封面卡", hint: "封面+声波" },
	quote: { name: "金句卡", hint: "大字逐词亮" },
	minimal: { name: "极简图", hint: "静态高效率" },
};

export function VideoStudio({
	project,
	timeline,
	show,
	vpFeatures,
	draft,
	coverCopy,
	coverCopyBusy,
	aiReady,
	onApplyCopyOption,
	onRegenerateCopy,
	onOpenPosterStudio,
	onInfo,
	onError,
}: Props) {
	const totalDur = Math.max(0, timeline.outputDuration);
	const hasTranscript = useMemo(() => project.takes.some((t) => t.words.length > 0), [project.takes]);
	const pb = useStore(playback);

	const [ratio, setRatio] = useState<VideoRatioId>("9:16");
	const [template, setTemplate] = useState<VideoTemplateId>("card");
	const [showCaptions, setShowCaptions] = useState(true);
	const [showWaveform, setShowWaveform] = useState(true);
	const [showSafeZone, setShowSafeZone] = useState(false);
	const [normalize, setNormalize] = useState(true);
	const [targetLufs, setTargetLufs] = useState<-14 | -16>(-14);
	const [exportMode, setExportMode] = useState<"turbo" | "quality">("turbo");

	const initialRange = useMemo<[number, number]>(() => {
		if (totalDur <= 0) return [0, 0];
		const firstHighlight = coverCopy?.highlights?.[0];
		if (totalDur > 120 && firstHighlight && firstHighlight.end > firstHighlight.start) {
			return [Math.max(0, firstHighlight.start), Math.min(totalDur, firstHighlight.end)];
		}
		return totalDur > 120 ? [0, Math.min(totalDur, 60)] : [0, totalDur];
	}, [project.id]); // eslint-disable-line react-hooks/exhaustive-deps

	const [range, setRange] = useState<[number, number]>(initialRange);
	const [startInput, setStartInput] = useState(() => formatEditableClock(initialRange[0]));
	const [endInput, setEndInput] = useState(() => formatEditableClock(initialRange[1]));
	const [scrubTime, setScrubTime] = useState(initialRange[0]);
	const [previewPlaying, setPreviewPlaying] = useState(false);
	const [envelope, setEnvelope] = useState<number[]>([]);
	const [exportProgress, setExportProgress] = useState<ExportProgress>({ active: false, progress: 0, message: "" });
	const [lastVideoPath, setLastVideoPath] = useState<string | null>(null);

	const previewCanvasRef = useRef<HTMLCanvasElement>(null);
	const assetsRef = useRef<PreparedVideoAssets | null>(null);
	const sawPlayingRef = useRef(false);
	const scrubTimeRef = useRef(scrubTime);
	scrubTimeRef.current = scrubTime;
	const cancelExportRef = useRef(false);
	const activeJobRef = useRef<string | null>(null);

	// 切换节目或总时长收缩时同步区间边界
	const setBoundedRange = useCallback(
		(nextStart: number, nextEnd: number) => {
			if (totalDur <= 0) {
				setRange([0, 0]);
				setStartInput("00:00");
				setEndInput("00:00");
				setScrubTime(0);
				return;
			}
			const s = Math.max(0, Math.min(totalDur - 0.5, nextStart));
			const e = Math.max(s + 0.5, Math.min(totalDur, nextEnd));
			setRange([s, e]);
			setStartInput(formatEditableClock(s));
			setEndInput(formatEditableClock(e));
			setScrubTime(s);
			if (previewPlaying) {
				setPreviewPlaying(false);
				void api.pause().catch(() => undefined);
			}
		},
		[totalDur, previewPlaying],
	);

	useEffect(() => {
		if (range[1] > totalDur && totalDur > 0) {
			setBoundedRange(Math.min(range[0], Math.max(0, totalDur - 1)), totalDur);
		} else if (totalDur > 0 && range[1] === 0) {
			setBoundedRange(0, totalDur > 120 ? 60 : totalDur);
		}
	}, [totalDur]); // eslint-disable-line react-hooks/exhaustive-deps

	const rangeStart = range[0];
	const rangeEnd = range[1];
	const clipDuration = Math.max(0, rangeEnd - rangeStart);

	// 当 AI 高光切片刚就绪且尚未手改长片默认切片时，若超过 2 分钟则自动切换到第一段 AI 推荐切片
	const autoPickedRef = useRef<string | null>(null);
	useEffect(() => {
		const first = coverCopy?.highlights?.[0];
		if (!first || autoPickedRef.current === project.id) return;
		autoPickedRef.current = project.id;
		if (totalDur > 120 && rangeStart === 0 && Math.abs(rangeEnd - 60) < 0.2) {
			setBoundedRange(first.start, first.end);
		}
	}, [coverCopy?.highlights, project.id, rangeStart, rangeEnd, totalDur, setBoundedRange]);

	// 章节/用户金句转换为输出时间轴切片候选
	const markerSlices = useMemo(() => {
		const list = (project.markers ?? [])
			.filter((m) => m.kind === "highlight" || m.kind === "chapter")
			.map((m) => {
				const outStart = Math.max(0, Math.min(totalDur - 2, sessionToOutput(timeline, m.time)));
				return {
					id: m.id,
					label: m.label.trim() || (m.kind === "highlight" ? "金句标记" : "章节"),
					start: outStart,
					end: Math.min(totalDur, outStart + 45),
				};
			})
			.filter((item) => item.end - item.start >= 3);
		return list.slice(0, 4);
	}, [project.markers, timeline, totalDur]);

	// 字幕词与分页
	const ratioMeta = VIDEO_RATIOS[ratio];
	const outputWords = useMemo(
		() => (hasTranscript && totalDur > 0 ? extractOutputWords(project, timeline, rangeStart, rangeEnd) : []),
		[project, timeline, hasTranscript, totalDur, rangeStart, rangeEnd],
	);
	const captionPages = useMemo(() => {
		const charsPerLine = template === "quote" ? ratioMeta.quoteChars : ratioMeta.maxCaptionChars;
		const maxLines = template === "quote" ? 3 : 2;
		return buildCaptionPages(outputWords, charsPerLine, maxLines);
	}, [outputWords, template, ratioMeta]);
	const captionTextPool = useMemo(() => outputWords.map((w) => w.text).join(""), [outputWords]);

	const videoSpec: VideoSpec = useMemo(
		() => ({
			ratio,
			template,
			layout: draft.layout,
			themeId: draft.themeId,
			fontId: draft.fontId,
			bgMode: draft.bgMode,
			scrimOpacity: draft.scrimOpacity,
			customBg: draft.customBg,
			customAccent: draft.customAccent,
			customInk: draft.customInk,
			vpStyle: draft.vpStyle,
			vpFeatures,
			customImage: draft.customImage,
			episodeTag: draft.episodeTag,
			showName: draft.showName,
			title: draft.title || project.name,
			subtitle: draft.subtitle,
			speakers: draft.speakers,
			totalDuration: totalDur,
			showCaptions: showCaptions && hasTranscript,
			showWaveform,
		}),
		[ratio, template, draft, vpFeatures, project.name, totalDur, showCaptions, hasTranscript, showWaveform],
	);

	// 异步加载预览区声波包络
	useEffect(() => {
		if (clipDuration <= 0.1) {
			setEnvelope([]);
			return;
		}
		let cancelled = false;
		api
			.videoEnvelope(project.id, rangeStart, rangeEnd, EXPORT_FPS)
			.then((env) => {
				if (!cancelled) setEnvelope(env);
			})
			.catch(() => {
				if (!cancelled) setEnvelope([]);
			});
		return () => {
			cancelled = true;
		};
	}, [project.id, project.updatedAt, rangeStart, rangeEnd, clipDuration]);

	// 预烘焙静态底图与字体，保证预览与导出流畅
	const [assetsVersion, setAssetsVersion] = useState(0);
	useEffect(() => {
		let cancelled = false;
		void prepareVideoAssets(videoSpec, captionTextPool).then((prepared) => {
			if (cancelled) return;
			assetsRef.current = prepared;
			setAssetsVersion((v) => v + 1);
		});
		return () => {
			cancelled = true;
		};
	}, [videoSpec, captionTextPool]);

	// 绘制静态时刻画面（严格校验底图资产与当前比例/版式一致，异常兜底防白屏）
	const paintAt = useCallback(
		(absSec: number) => {
			const canvas = previewCanvasRef.current;
			const assets = assetsRef.current;
			if (!canvas || !assets) return;
			if (assets.ratio !== videoSpec.ratio || assets.template !== videoSpec.template) return;
			if (canvas.width !== assets.width || canvas.height !== assets.height) {
				canvas.width = assets.width;
				canvas.height = assets.height;
			}
			const ctx = canvas.getContext("2d");
			if (!ctx) return;
			const clamped = Math.max(rangeStart, Math.min(rangeEnd, absSec));
			try {
				drawVideoFrame(ctx, assets, videoSpec, {
					timeSec: clamped,
					relTimeSec: Math.max(0, clamped - rangeStart),
					clipDuration: Math.max(0.1, clipDuration),
					envelope,
					fps: EXPORT_FPS,
					pages: captionPages,
					showSafeZone,
				});
			} catch (err) {
				console.warn("Video preview paint skipped:", err);
			}
		},
		[videoSpec, rangeStart, rangeEnd, clipDuration, envelope, captionPages, showSafeZone],
	);

	useEffect(() => {
		if (!previewPlaying) {
			paintAt(scrubTime);
		}
	}, [paintAt, scrubTime, assetsVersion, previewPlaying]);

	// 音画同步实时预览播放循环（同时监听 playback store，避免 rAF 降频时计时停滞）
	useEffect(() => {
		if (!previewPlaying) return;
		if (pb.playing) {
			sawPlayingRef.current = true;
			if (pb.time >= rangeEnd - 0.04) {
				setPreviewPlaying(false);
				setScrubTime(rangeStart);
				void api.pause().catch(() => undefined);
				paintAt(rangeStart);
			} else {
				setScrubTime(Math.max(rangeStart, pb.time));
				paintAt(pb.time);
			}
		} else if (sawPlayingRef.current) {
			setPreviewPlaying(false);
		}
	}, [previewPlaying, pb.playing, pb.time, rangeStart, rangeEnd, paintAt]);

	useEffect(() => {
		if (!previewPlaying) return;
		let raf = 0;
		const tick = () => {
			const snap = playback.get();
			if (!sawPlayingRef.current) {
				if (snap.playing) sawPlayingRef.current = true;
				else {
					paintAt(scrubTimeRef.current);
					raf = requestAnimationFrame(tick);
					return;
				}
			}
			const cur = snap.time;
			if (cur >= rangeEnd - 0.04) {
				setPreviewPlaying(false);
				setScrubTime(rangeStart);
				void api.pause().catch(() => undefined);
				paintAt(rangeStart);
				return;
			}
			setScrubTime(Math.max(rangeStart, cur));
			paintAt(cur);
			raf = requestAnimationFrame(tick);
		};
		raf = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(raf);
	}, [previewPlaying, rangeStart, rangeEnd, paintAt]);

	useEffect(() => {
		return () => {
			if (activeJobRef.current) {
				cancelExportRef.current = true;
				void api.videoTurboCancel(activeJobRef.current).catch(() => undefined);
			}
			void api.pause().catch(() => undefined);
		};
	}, []);

	const togglePlay = async () => {
		if (clipDuration <= 0.1) return;
		if (previewPlaying) {
			sawPlayingRef.current = false;
			setPreviewPlaying(false);
			await api.pause().catch(() => undefined);
			return;
		}
		const startFrom = scrubTime >= rangeEnd - 0.2 ? rangeStart : Math.max(rangeStart, scrubTime);
		sawPlayingRef.current = false;
		setScrubTime(startFrom);
		try {
			await api.play(startFrom);
			setPreviewPlaying(true);
		} catch (err) {
			onError(err);
		}
	};

	const commitStartInput = () => {
		const parsed = parseEditableClock(startInput);
		if (parsed === null) {
			setStartInput(formatEditableClock(rangeStart));
			return;
		}
		setBoundedRange(parsed, Math.max(parsed + 1, rangeEnd));
	};

	const commitEndInput = () => {
		const parsed = parseEditableClock(endInput);
		if (parsed === null) {
			setEndInput(formatEditableClock(rangeEnd));
			return;
		}
		setBoundedRange(Math.min(rangeStart, parsed - 1), parsed);
	};

	const startExport = async () => {
		if (clipDuration <= 0.2) {
			onError("当前导出区间为空，请先录制或导入音频。");
			return;
		}
		if (previewPlaying) {
			setPreviewPlaying(false);
			await api.pause().catch(() => undefined);
		}
		const safeTitle = (draft.title || project.name || "播客").replace(/[\\/:*?"<>|]/g, "_").trim();
		const defaultName = `${safeTitle}-${ratio.replace(":", "x")}.mp4`;
		const path = (window as { __DEV_MOCK__?: boolean }).__DEV_MOCK__
			? `~/Desktop/${defaultName}`
			: await save({
					defaultPath: defaultName,
					filters: [{ name: "MP4 视频", extensions: ["mp4"] }],
				});
		if (!path) return;

		cancelExportRef.current = false;
		const t0 = performance.now();
		setExportProgress({ active: true, progress: 0.04, message: "准备音频、响度与底图…" });

		const title = draft.title || project.name;
		const album = draft.showName || show?.name || "";
		const artist = draft.speakers || show?.hosts.join("、") || "";
		const useStaticPath = template === "minimal" && (!showCaptions || !hasTranscript);

		try {
			if (useStaticPath) {
				setExportProgress({ active: true, progress: 0.35, message: "正在高速封装高清 MP4…" });
				const posterPngBase64 = await renderStaticVideoPosterDataUrl(videoSpec);
				if (cancelExportRef.current) return;
				const saved = await api.videoExportStatic({
					projectId: project.id, path, startSec: rangeStart, endSec: rangeEnd,
					posterPngBase64, normalize, targetLufs, title, artist, album,
				});
				setLastVideoPath(saved);
				onInfo(`MP4 视频已导出（耗时 ${((performance.now() - t0) / 1000).toFixed(1)}s）：${saved}`);
				return;
			}

			const layout = computeVideoLayout(videoSpec);
			const started = await api.videoTurboStart({
				projectId: project.id, path, width: ratioMeta.w, height: ratioMeta.h, fps: EXPORT_FPS,
				startSec: rangeStart, endSec: rangeEnd, normalize, targetLufs, mode: exportMode,
				waveform: layout.waveform, progress: layout.progress, title, artist, album,
			});
			activeJobRef.current = started.jobId;

			setExportProgress({ active: true, progress: 0.1, message: "正在上传静态底图…" });
			const base = await renderTurboBaseRgba(videoSpec, started.duration, captionPages.length > 0, captionTextPool);
			if (cancelExportRef.current) {
				await api.videoTurboCancel(started.jobId);
				activeJobRef.current = null;
				return;
			}
			await api.videoTurboSetBase(started.jobId, base.rgba);

			const capBox = layout.caption;
			if (capBox && videoSpec.showCaptions && captionPages.length > 0) {
				const events = buildCaptionEvents(captionPages, rangeStart, started.totalFrames, EXPORT_FPS);
				const spriteCanvas = document.createElement("canvas");
				for (let idx = 0; idx < events.length; idx++) {
					if (cancelExportRef.current) {
						await api.videoTurboCancel(started.jobId);
						activeJobRef.current = null;
						return;
					}
					const ev = events[idx];
					const rgba = renderCaptionSpriteRgba(videoSpec, capBox, ev.page, ev.activeWordIndex, spriteCanvas);
					await api.videoTurboAddSprite(
						started.jobId,
						{ startFrame: ev.startFrame, endFrame: ev.endFrame, x: capBox.x, y: capBox.y, w: capBox.width, h: capBox.height },
						rgba,
					);
					if (idx % 6 === 0 || idx === events.length - 1) {
						setExportProgress({
							active: true,
							progress: 0.12 + ((idx + 1) / Math.max(1, events.length)) * 0.16,
							message: `生成字幕贴图 ${idx + 1} / ${events.length} 张`,
						});
					}
				}
			}

			setExportProgress({
				active: true,
				progress: 0.3,
				message: exportMode === "turbo" ? "启动多核极速并行编码…" : "启动高质量单轨编码…",
			});
			let unlisten: (() => void) | null = null;
			try {
				unlisten = await listen<{ jobId: string; progress: number; message: string }>("video-export-progress", (ev) => {
					if (ev.payload.jobId === started.jobId) {
						setExportProgress({ active: true, progress: ev.payload.progress, message: ev.payload.message });
					}
				});
				const saved = await api.videoTurboRun(started.jobId);
				activeJobRef.current = null;
				setLastVideoPath(saved);
				const sec = ((performance.now() - t0) / 1000).toFixed(1);
				onInfo(`分享视频已导出（耗时 ${sec}s）：${saved}`);
			} finally {
				unlisten?.();
			}
		} catch (failure) {
			if (activeJobRef.current) {
				await api.videoTurboCancel(activeJobRef.current).catch(() => undefined);
				activeJobRef.current = null;
			}
			if (!cancelExportRef.current) onError(failure);
		} finally {
			setExportProgress({ active: false, progress: 0, message: "" });
		}
	};

	const cancelExport = () => {
		cancelExportRef.current = true;
		if (activeJobRef.current) {
			const job = activeJobRef.current;
			activeJobRef.current = null;
			void api.videoTurboCancel(job).catch(() => undefined);
		}
		setExportProgress({ active: false, progress: 0, message: "" });
	};

	const activeTheme = resolveTheme(draft.themeId, draft.customBg, draft.customAccent, draft.customInk);
	const activeFontLabel = POSTER_FONTS[draft.fontId]?.label ?? "思源黑体";
	const showLongTip = clipDuration > LONG_VIDEO_HINT_SEC && template !== "minimal";

	return (
		<div className="video-studio">
			{/* 左：自适应画布展台 + 唯一播控条 */}
			<div className="video-stage">
				<div className="video-stage-bar">
					<div className="segmented" role="group" aria-label="画面比例">
						{(Object.keys(VIDEO_RATIOS) as VideoRatioId[]).map((id) => (
							<button key={id} type="button" aria-pressed={ratio === id} className={ratio === id ? "active" : ""} onClick={() => setRatio(id)}>
								{id}
							</button>
						))}
					</div>
					<div className="video-stage-meta">
						<span className="muted small-text mono">{ratioMeta.w} × {ratioMeta.h} · {ratioMeta.hint}</span>
						<div className="video-safe-toggle">
							<Switch checked={showSafeZone} onChange={setShowSafeZone} label="安全区" />
						</div>
					</div>
				</div>

				<div className="video-canvas-wrap">
					<div className="video-canvas-inner">
						<canvas
							ref={previewCanvasRef}
							className="video-canvas"
							aria-label="分享视频实时预览"
						/>
					</div>
				</div>

				<div className="video-transport">
					<button
						type="button"
						className="primary video-play-btn"
						disabled={clipDuration <= 0.1 || exportProgress.active}
						onClick={() => void togglePlay()}
						aria-label={previewPlaying ? "暂停预览" : "播放预览"}
					>
						{previewPlaying ? <IconPause size={14} /> : <IconPlay size={14} />}
					</button>
					<span className="mono video-time">{clock(Math.max(0, scrubTime - rangeStart))}</span>
					<Slider
						min={rangeStart}
						max={Math.max(rangeStart + 0.1, rangeEnd)}
						step={0.05}
						value={scrubTime}
						disabled={clipDuration <= 0.1 || exportProgress.active}
						onChange={(next) => {
							setScrubTime(next);
							if (previewPlaying) void api.seek(next);
						}}
						aria-label="预览进度条"
					/>
					<span className="mono video-time muted">{clock(clipDuration)}</span>
				</div>

				{exportProgress.active && (
					<div className="video-export-progress">
						<div className="video-export-head">
							<span className="small-text">{exportProgress.message}</span>
							<span className="mono small-text">{Math.round(exportProgress.progress * 100)}%</span>
						</div>
						<div className="video-progress-track">
							<div className="video-progress-fill" style={{ width: `${Math.round(exportProgress.progress * 100)}%` }} />
						</div>
					</div>
				)}
			</div>

			{/* 右：三步检查器 + 底部固定主导出按钮 */}
			<aside className="video-inspector" aria-label="分享视频参数">
				<div className="video-inspector-body">
					{/* 1. 选片段 */}
					<div className="poster-sec">
						<div className="poster-sec-head">
							<span className="poster-sec-label">1. 选片段（{clock(clipDuration)}）</span>
							{aiReady && hasTranscript && (
								<button
									type="button"
									className="ghost small icon-btn"
									disabled={coverCopyBusy}
									onClick={onRegenerateCopy}
								>
									<IconRefresh size={11} /> {coverCopyBusy ? "分析中…" : "AI 挑高光"}
								</button>
							)}
						</div>

						<div className="video-slice-pills">
							<button
								type="button"
								className={`chip ${rangeStart === 0 && Math.abs(rangeEnd - totalDur) < 0.2 ? "active" : ""}`}
								onClick={() => setBoundedRange(0, totalDur)}
							>
								整期完整 · {clock(totalDur)}
							</button>
							{(coverCopy?.highlights ?? []).map((hl, idx) => {
								const active = Math.abs(rangeStart - hl.start) < 0.5 && Math.abs(rangeEnd - hl.end) < 0.5;
								return (
									<button
										key={`hl-${idx}`}
										type="button"
										className={`chip ${active ? "active" : ""}`}
										title={`${hl.title}：${hl.quote}`}
										onClick={() => setBoundedRange(hl.start, hl.end)}
									>
										<IconHighlighter size={11} /> {hl.title} · {Math.round(hl.end - hl.start)}s
									</button>
								);
							})}
							{markerSlices.map((mk) => (
								<button
									key={mk.id}
									type="button"
									className={`chip ${Math.abs(rangeStart - mk.start) < 0.5 && Math.abs(rangeEnd - mk.end) < 0.5 ? "active" : ""}`}
									onClick={() => setBoundedRange(mk.start, mk.end)}
								>
									{mk.label}
								</button>
							))}
						</div>

						<div className="video-range-inputs">
							{[
								{ label: "开始", value: startInput, setValue: setStartInput, commit: commitStartInput },
								{ label: "结束", value: endInput, setValue: setEndInput, commit: commitEndInput },
							].map((f) => (
								<label key={f.label} className="field">
									<span>{f.label}</span>
									<input
										className="mono"
										value={f.value}
										onChange={(e) => f.setValue(e.target.value)}
										onBlur={f.commit}
										onKeyDown={(e) => e.key === "Enter" && f.commit()}
									/>
								</label>
							))}
						</div>
					</div>

					{/* 2. 选样式 */}
					<div className="poster-sec">
						<span className="poster-sec-label">2. 选样式</span>
						<div className="video-template-grid">
							{VIDEO_TEMPLATES.map((tpl) => {
								const meta = TEMPLATE_LABELS[tpl.id];
								return (
									<button
										key={tpl.id}
										type="button"
										className={`video-template-card ${template === tpl.id ? "active" : ""}`}
										title={tpl.desc}
										onClick={() => setTemplate(tpl.id)}
									>
										<strong>{meta.name}</strong>
										<span>{meta.hint}</span>
									</button>
								);
							})}
						</div>
						{showLongTip && (
							<div className="video-long-tip">
								<span>超过 5 分钟建议切「极简图」并关字幕，编码速度更快。</span>
								<button type="button" className="ghost small" onClick={() => { setTemplate("minimal"); setShowCaptions(false); }}>
									切换
								</button>
							</div>
						)}

						<div className="video-switch-list">
							<div className="video-switch-row">
								<span>逐字高亮字幕</span>
								<Switch checked={showCaptions && hasTranscript} disabled={!hasTranscript} onChange={setShowCaptions} aria-label="逐字高亮字幕" />
							</div>
							{!hasTranscript && <p className="muted tiny-text">需先在剪辑台转写文稿才可叠加字幕。</p>}
							{template !== "minimal" && (
								<div className="video-switch-row">
									<span>实时律动声波</span>
									<Switch checked={showWaveform} onChange={setShowWaveform} aria-label="实时律动声波" />
								</div>
							)}
						</div>

						<div className="video-style-summary">
							<span className="video-style-info">
								<span className="video-style-dot" style={{ background: activeTheme.bg, borderColor: activeTheme.accent }} />
								<span>{activeTheme.label} · {activeFontLabel}</span>
							</span>
							<button type="button" className="ghost small icon-btn" onClick={onOpenPosterStudio}>
								<IconPalette size={12} /> 调配色
							</button>
						</div>

						{coverCopy && coverCopy.options.length > 0 && (
							<div className="video-copy-pills">
								{coverCopy.options.map((opt, idx) => {
									const isCurrent = draft.title === opt.title;
									return (
										<button
											key={idx}
											type="button"
											className={`chip ${isCurrent ? "active" : ""}`}
											title={`${opt.title}\n${opt.subtitle}`}
											onClick={() => onApplyCopyOption(opt)}
										>
											标题 {idx + 1}：{opt.title.slice(0, 9)}{opt.title.length > 9 ? "…" : ""}
										</button>
									);
								})}
							</div>
						)}
					</div>

					{/* 3. 编码与音频规格 */}
					<div className="poster-sec">
						<span className="poster-sec-label">3. 编码与音频封装（256k AAC）</span>
						<div className="segmented video-lufs-seg">
							<button type="button" className={exportMode === "turbo" ? "active" : ""} onClick={() => setExportMode("turbo")}>
								极速导出 · 多核并行
							</button>
							<button type="button" className={exportMode === "quality" ? "active" : ""} onClick={() => setExportMode("quality")}>
								画质优先 · 精细编码
							</button>
						</div>
						<div className="video-switch-list">
							<div className="video-switch-row">
								<span>响度标准化</span>
								<Switch checked={normalize} onChange={setNormalize} aria-label="响度标准化" />
							</div>
						</div>
						{normalize && (
							<div className="segmented video-lufs-seg">
								<button type="button" className={targetLufs === -14 ? "active" : ""} onClick={() => setTargetLufs(-14)}>
									−14 LUFS · 视频推荐
								</button>
								<button type="button" className={targetLufs === -16 ? "active" : ""} onClick={() => setTargetLufs(-16)}>
									−16 LUFS · 播客标准
								</button>
							</div>
						)}
					</div>
				</div>

				<div className="video-inspector-foot">
					{exportProgress.active ? (
						<button type="button" className="secondary video-export-cta icon-btn" onClick={cancelExport}>
							<IconX size={14} /> 取消导出
						</button>
					) : (
						<button
							type="button"
							className="primary video-export-cta icon-btn"
							disabled={clipDuration <= 0.2}
							onClick={() => void startExport()}
						>
							<IconDownload size={14} /> 导出 MP4 视频
						</button>
					)}
					{lastVideoPath && !exportProgress.active && (
						<button type="button" className="ghost small video-reveal icon-btn" onClick={() => void revealItemInDir(lastVideoPath)}>
							<IconFolder size={13} /> 在访达中显示 MP4
						</button>
					)}
				</div>
			</aside>
		</div>
	);
}
