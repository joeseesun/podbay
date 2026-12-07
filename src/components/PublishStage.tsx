/**
 * [INPUT]: 依赖 @tauri-apps/plugin-dialog、@tauri-apps/plugin-opener、Panels 的 ExportPanel 与 NotesPanel、PosterStudio、VideoStudio、lib/{ai,api,format,poster,stores,timeline,voiceprint}；依赖 ui/ 的 Checkbox
 * [OUTPUT]: 导出 PublishStage 发布台组件与 PublishItem 类型（含 audio / notes / poster / video）
 * [POS]: 工作台第三台（DESIGN.md §6）。统一持有当前封面草稿、AI 封面文案/高光切片缓存与音频导出配置，使「封面与海报」「分享视频」「音频成片（自动嵌入 ID3 封面/元数据）」与左栏默认收起的「一键导出发布包」完全同步
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { open } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { lazy, type ReactNode, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type CoverCopyOption, type CoverLayout, type CoverStyle, type ExportOptions, type Project, type Settings, type Show, type Timeline, type VoiceprintFeatures } from "../lib/api";
import { llmReady } from "../lib/ai";
import { duration } from "../lib/format";
import { COVER_LAYOUTS, renderPosterDataUrl, THEMES } from "../lib/poster";
import { onTask, runningTask, tasks, useStore } from "../lib/stores";
import { isVoice } from "../lib/timeline";
import { DEFAULT_VOICEPRINT_STYLE } from "../lib/voiceprint";
import { IconDownload, IconFileText, IconFolder, IconImage, IconVideo } from "./Icons";
import { ExportPanel, NotesPanel } from "./Panels";
import type { CoverDraft } from "./PosterStudio";
import { Checkbox } from "../ui/Checkbox";

const PosterStudio = lazy(() => import("./PosterStudio").then((m) => ({ default: m.PosterStudio })));
const VideoStudio = lazy(() => import("./VideoStudio").then((m) => ({ default: m.VideoStudio })));

export type PublishItem = "audio" | "notes" | "poster" | "video";

interface Props {
	project: Project;
	timeline: Timeline;
	settings: Settings | null;
	item: PublishItem;
	notesBusy: boolean;
	onItem: (item: PublishItem) => void;
	commit: (project: Project) => void;
	onSeek: (time: number) => void;
	onInfo: (text: string) => void;
	onError: (error: unknown) => void;
	onNotesError: (error: unknown) => void;
}

export function PublishStage({ project, timeline, settings, item, notesBusy, onItem, commit, onSeek, onInfo, onError, onNotesError }: Props) {
	const [show, setShow] = useState<Show | null>(null);
	const [vpFeatures, setVpFeatures] = useState<VoiceprintFeatures | null>(null);
	const [embedCover, setEmbedCover] = useState(true);
	const [exportOptions, setExportOptions] = useState<ExportOptions>({
		path: "",
		format: "mp3",
		normalize: true,
		targetLufs: -16,
		stereo: true,
		bitrate: 192,
		title: "",
	});
	const [bundleChecks, setBundleChecks] = useState({
		audio: true,
		cover: true,
		notes: true,
		srt: true,
		chapters: true,
		transcript: false,
	});
	const [bundling, setBundling] = useState(false);
	const [bundleOpen, setBundleOpen] = useState(false);
	const [lastBundlePath, setLastBundlePath] = useState<string | null>(null);

	useStore(tasks);
	const exporting = runningTask(project.id, "export");
	const coverCopyBusy = Boolean(runningTask(project.id, "cover-copy"));
	const aiReady = Boolean(settings && llmReady(settings));
	const autoCopyTriedRef = useRef<Set<string>>(new Set());

	const trackSpeakers = useMemo(
		() =>
			project.tracks
				.filter(isVoice)
				.map((t) => t.name.trim())
				.filter(Boolean)
				.join(" · "),
		[project.tracks],
	);

	const [coverDraft, setCoverDraft] = useState<CoverDraft>(() => ({
		ratio: "1:1",
		layout: "editorial",
		themeId: "paper",
		fontId: "sans",
		bgMode: "solid",
		scrimOpacity: 0.45,
		customBg: null,
		customAccent: null,
		customInk: null,
		vpStyle: DEFAULT_VOICEPRINT_STYLE,
		episodeTag: "EP.01",
		showName: "我的播客",
		title: project.name,
		subtitle: "",
		speakers: trackSpeakers,
		customImage: null,
		customImageName: "",
	}));
	const editedCoverFields = useRef<Set<keyof CoverDraft>>(new Set());

	const patchCover = useCallback((patch: Partial<CoverDraft>, userEdited?: keyof CoverDraft) => {
		if (userEdited) editedCoverFields.current.add(userEdited);
		setCoverDraft((prev) => ({ ...prev, ...patch }));
	}, []);

	useEffect(() => {
		if (!editedCoverFields.current.has("title")) {
			setCoverDraft((prev) => (prev.title === project.name ? prev : { ...prev, title: project.name }));
		}
	}, [project.name]);

	useEffect(() => {
		let cancelled = false;
		api
			.listShows()
			.then((lib) => {
				if (cancelled) return;
				const matched = lib.shows.find((s) => s.id === project.showId) ?? lib.shows.find((s) => s.id === lib.currentId) ?? lib.shows[0] ?? null;
				setShow(matched);
				if (!matched) return;
				setCoverDraft((prev) => ({
					...prev,
					showName: !editedCoverFields.current.has("showName") && matched.name.trim() ? matched.name : prev.showName,
					themeId:
						!editedCoverFields.current.has("themeId") && matched.coverStyle && matched.coverStyle in THEMES
							? (matched.coverStyle as CoverStyle)
							: prev.themeId,
					layout:
						!editedCoverFields.current.has("layout") && matched.coverLayout && COVER_LAYOUTS.some((l) => l.id === matched.coverLayout)
							? (matched.coverLayout as CoverLayout)
							: prev.layout,
					episodeTag:
						!editedCoverFields.current.has("episodeTag") && matched.episodePrefix?.trim()
							? `${matched.episodePrefix.trim()}01`
							: prev.episodeTag,
					speakers:
						!editedCoverFields.current.has("speakers") && !trackSpeakers && matched.hosts.length > 0
							? matched.hosts.join(" · ")
							: prev.speakers,
				}));
			})
			.catch(() => undefined);
		return () => {
			cancelled = true;
		};
	}, [project.showId, trackSpeakers]);

	useEffect(() => {
		let cancelled = false;
		api
			.voiceprint(project.id)
			.then((features) => {
				if (!cancelled) setVpFeatures(features);
			})
			.catch(() => {
				if (!cancelled) setVpFeatures(null);
			});
		return () => {
			cancelled = true;
		};
	}, [project.id, project.updatedAt]);

	useEffect(
		() =>
			onTask((task) => {
				if (task.projectId !== project.id || task.kind !== "export" || task.status !== "done") return;
				const result = (task.result ?? {}) as { path?: string; bundle?: boolean };
				if (result.bundle && result.path) setLastBundlePath(result.path);
			}),
		[project.id],
	);

	const renderCover1x1 = useCallback(async (): Promise<string> => {
		return renderPosterDataUrl({
			ratio: "1:1",
			layout: coverDraft.layout,
			themeId: coverDraft.themeId,
			fontId: coverDraft.fontId,
			bgMode: coverDraft.bgMode,
			scrimOpacity: coverDraft.scrimOpacity,
			customBg: coverDraft.customBg,
			customAccent: coverDraft.customAccent,
			customInk: coverDraft.customInk,
			episodeTag: coverDraft.episodeTag,
			showName: coverDraft.showName,
			title: coverDraft.title || project.name,
			subtitle: coverDraft.subtitle,
			speakers: coverDraft.speakers,
			durationSeconds: timeline.outputDuration,
			vpStyle: coverDraft.vpStyle,
			vpFeatures,
			customImage: coverDraft.customImage,
		});
	}, [coverDraft, project.name, timeline.outputDuration, vpFeatures]);

	const chapters = (project.markers ?? []).filter((m) => m.kind === "chapter").length;
	const hasAudio = timeline.outputDuration > 0;
	const hasNotes = Boolean(project.showNotes?.trim());
	const hasTranscript = project.takes.some((take) => take.words.length > 0);

	// 已配 AI 且有逐字稿时，首次进入发布台静默提炼封面文案与高光切片；结果落盘于 project.coverCopy，不覆盖用户手改文案
	useEffect(() => {
		if (!aiReady || !hasTranscript || project.coverCopy || coverCopyBusy) return;
		if (autoCopyTriedRef.current.has(project.id)) return;
		autoCopyTriedRef.current.add(project.id);
		void api.aiCoverCopy(project.id).catch(() => undefined);
	}, [aiReady, hasTranscript, project.id, project.coverCopy, coverCopyBusy]);

	useEffect(() => {
		const first = project.coverCopy?.options?.[0];
		if (!first) return;
		setCoverDraft((prev) => ({
			...prev,
			title: !editedCoverFields.current.has("title") && (prev.title === project.name || !prev.title) ? first.title : prev.title,
			subtitle: !editedCoverFields.current.has("subtitle") && !prev.subtitle ? first.subtitle : prev.subtitle,
		}));
	}, [project.coverCopy, project.name]);

	const applyCoverOption = useCallback((opt: CoverCopyOption) => {
		setCoverDraft((prev) => ({
			...prev,
			title: opt.title,
			subtitle: opt.subtitle,
		}));
	}, []);

	const regenerateCoverCopy = useCallback(() => {
		void api.aiCoverCopy(project.id).catch(onError);
	}, [project.id, onError]);

	const exportBundle = async () => {
		const includeAudio = bundleChecks.audio && hasAudio;
		const includeCover = bundleChecks.cover;
		const includeNotes = bundleChecks.notes && hasNotes;
		const includeSrt = bundleChecks.srt && hasTranscript;
		const includeChapters = bundleChecks.chapters && chapters > 0;
		const includeTranscript = bundleChecks.transcript && hasTranscript;
		if (!includeAudio && !includeCover && !includeNotes && !includeSrt && !includeChapters && !includeTranscript) {
			onError("请至少勾选一项已有内容的发布物料。");
			return;
		}
		const picked = (window as { __DEV_MOCK__?: boolean }).__DEV_MOCK__
			? "~/Desktop"
			: await open({ directory: true, multiple: false, title: "选择发布包保存位置" });
		if (!picked || Array.isArray(picked)) return;
		setBundling(true);
		try {
			const coverPngBase64 = includeCover || (includeAudio && embedCover) ? await renderCover1x1() : null;
			await api.exportPublishBundle({
				projectId: project.id,
				parentDir: picked,
				audio: {
					...exportOptions,
					title: coverDraft.title || project.name,
					album: coverDraft.showName || show?.name || "",
					artist: coverDraft.speakers || show?.hosts.join("、") || "",
					comment: show?.description ?? "",
					coverPngBase64: embedCover || includeCover ? coverPngBase64 : null,
				},
				includeAudio,
				includeCover,
				includeNotes,
				includeSrt,
				includeChapters,
				includeTranscript,
				notesText: project.showNotes ?? null,
			});
			if ((window as { __DEV_MOCK__?: boolean }).__DEV_MOCK__) {
				onInfo(`模拟发布包已导出到 ${picked}/${project.name}-发布包`);
			}
		} catch (failure) {
			onError(failure);
		} finally {
			setBundling(false);
		}
	};

	const items: Array<{ id: PublishItem; title: string; meta: string; done: boolean; icon: ReactNode }> = [
		{
			id: "audio",
			title: "音频成片",
			meta: hasAudio ? "MP3 / M4A · 字幕与章节" : "暂无成片音频",
			done: hasAudio,
			icon: <IconDownload size={15} />,
		},
		{
			id: "poster",
			title: "封面与海报",
			meta: "1:1 封面 · 3:4 / 16:9",
			done: true,
			icon: <IconImage size={15} />,
		},
		{
			id: "video",
			title: "分享视频",
			meta: hasAudio ? "9:16 / 16:9 · 声波字幕 MP4" : "需先有成片音频",
			done: hasAudio,
			icon: <IconVideo size={15} />,
		},
		{
			id: "notes",
			title: "Show Notes",
			meta: hasNotes ? "已生成，可编辑或复制" : "AI 简介 · 时间轴 · 金句",
			done: hasNotes,
			icon: <IconFileText size={15} />,
		},
	];
	const current = items.find((entry) => entry.id === item) ?? items[0];

	return (
		<div className="publish">
			<nav className="publish-list" aria-label="发布清单">
				<div className="publish-ep-card">
					<span className="publish-ep-show">{show?.name || "播客"}</span>
					<strong className="publish-ep-name">{project.name}</strong>
					<div className="publish-ep-stats">
						<span className="mono">{hasAudio ? duration(timeline.outputDuration) : "00:00"}</span>
						<span>{chapters} 章节</span>
					</div>
				</div>

				<p className="publish-caption">发布物料</p>
				{items.map((entry) => (
					<button
						key={entry.id}
						type="button"
						className={`publish-item ${item === entry.id ? "on" : ""}`}
						aria-current={item === entry.id ? "page" : undefined}
						onClick={() => onItem(entry.id)}
					>
						<span className={`publish-state ${entry.done ? "done" : ""}`} aria-hidden />
						<span className="publish-copy">
							<strong>
								{entry.icon}
								{entry.title}
							</strong>
							<span>{entry.meta}</span>
						</span>
					</button>
				))}

				{/* 左栏底部：默认收起的一键打包抽屉，避免与当前单页主动作抢视觉焦点 */}
				<div className="publish-bundle">
					<button
						type="button"
						className={`secondary bundle-toggle icon-btn ${bundleOpen ? "on" : ""}`}
						aria-expanded={bundleOpen}
						onClick={() => setBundleOpen((openState) => !openState)}
					>
						<IconDownload size={14} />
						{exporting ? `打包中 ${Math.round(exporting.progress * 100)}%` : "一键导出发布包"}
					</button>
					{bundleOpen && (
						<div className="bundle-drawer">
							<div className="bundle-checks">
								<Checkbox checked={bundleChecks.audio && hasAudio} disabled={!hasAudio} onChange={(on) => setBundleChecks((c) => ({ ...c, audio: on }))} label={<>音频母带（{exportOptions.format.toUpperCase()}）</>} />
								<Checkbox checked={bundleChecks.cover} onChange={(on) => setBundleChecks((c) => ({ ...c, cover: on }))} label={<>1:1 播客封面 PNG</>} />
								<Checkbox checked={bundleChecks.notes && hasNotes} disabled={!hasNotes} onChange={(on) => setBundleChecks((c) => ({ ...c, notes: on }))} label={<>Show Notes 文案</>} />
								<Checkbox checked={bundleChecks.srt && hasTranscript} disabled={!hasTranscript} onChange={(on) => setBundleChecks((c) => ({ ...c, srt: on }))} label={<>SRT 字幕</>} />
								<Checkbox checked={bundleChecks.chapters && chapters > 0} disabled={chapters === 0} onChange={(on) => setBundleChecks((c) => ({ ...c, chapters: on }))} label={<>章节时间轴</>} />
								<Checkbox checked={bundleChecks.transcript && hasTranscript} disabled={!hasTranscript} onChange={(on) => setBundleChecks((c) => ({ ...c, transcript: on }))} label={<>纯文本逐字稿</>} />
							</div>
							<button
								type="button"
								className="primary bundle-go icon-btn"
								disabled={bundling || Boolean(exporting)}
								onClick={() => void exportBundle()}
							>
								<IconDownload size={14} />
								{exporting ? `打包中 ${Math.round(exporting.progress * 100)}%` : bundling ? "准备封面…" : "开始打包导出"}
							</button>
						</div>
					)}
					{lastBundlePath && (
						<button type="button" className="ghost small bundle-reveal icon-btn" onClick={() => void revealItemInDir(lastBundlePath)}>
							<IconFolder size={12} /> 打开上次发布包
						</button>
					)}
				</div>
			</nav>

			<section className={`publish-main ${item === "poster" || item === "video" ? "is-studio" : ""}`} aria-label={current.title}>
				{item === "poster" ? (
					<Suspense fallback={null}>
						<PosterStudio
							project={project}
							timeline={timeline}
							show={show}
							vpFeatures={vpFeatures}
							draft={coverDraft}
							coverCopy={project.coverCopy ?? null}
							coverCopyBusy={coverCopyBusy}
							aiReady={aiReady}
							onApplyCopyOption={applyCoverOption}
							onRegenerateCopy={regenerateCoverCopy}
							onPatch={patchCover}
							onInfo={onInfo}
							onError={onError}
						/>
					</Suspense>
				) : item === "video" ? (
					<Suspense fallback={null}>
						<VideoStudio
							project={project}
							timeline={timeline}
							show={show}
							vpFeatures={vpFeatures}
							draft={coverDraft}
							coverCopy={project.coverCopy ?? null}
							coverCopyBusy={coverCopyBusy}
							aiReady={aiReady}
							onApplyCopyOption={applyCoverOption}
							onRegenerateCopy={regenerateCoverCopy}
							onOpenPosterStudio={() => onItem("poster")}
							onInfo={onInfo}
							onError={onError}
						/>
					</Suspense>
				) : (
					<div className="publish-sheet">
						<header className="publish-sheet-head">
							<h2 className="publish-title">{current.title}</h2>
							<p className="muted small-text">
								{item === "audio"
									? "导出剪辑后的完整混音母带、字幕与章节时间轴；MP3 / M4A / FLAC 自动写入封面与播客元数据。"
									: "基于剪辑后逐字稿与章节生成 Show Notes；点击时间戳可随时核对音频。"}
							</p>
						</header>
						{item === "audio" && (
							<ExportPanel
								project={project}
								timeline={timeline}
								show={show}
								options={exportOptions}
								onOptionsChange={setExportOptions}
								embedCover={embedCover}
								onEmbedCoverChange={setEmbedCover}
								coverMeta={{
									title: coverDraft.title || project.name,
									album: coverDraft.showName || show?.name || "",
									artist: coverDraft.speakers || show?.hosts.join("、") || "",
								}}
								renderCover={renderCover1x1}
								onError={onError}
								onInfo={onInfo}
							/>
						)}
						{item === "notes" && (
							<NotesPanel
								project={project}
								timeline={timeline}
								show={show}
								commit={commit}
								onSeek={onSeek}
								onInfo={onInfo}
								onError={onNotesError}
								busy={notesBusy}
							/>
						)}
					</div>
				)}
			</section>
		</div>
	);
}
