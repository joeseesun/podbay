/**
 * [INPUT]: 依赖 @tauri-apps/plugin-dialog、@tauri-apps/plugin-opener、Panels 的 ExportPanel 与 NotesPanel、PosterStudio、lib/{api,format,poster,stores,timeline,voiceprint}
 * [OUTPUT]: 导出 PublishStage 发布台组件与 PublishItem 类型
 * [POS]: 工作台第三台（DESIGN.md §6）。统一持有当前封面草稿与音频导出配置，使「封面与海报」「成片与字幕（自动嵌入 ID3 封面/元数据）」与左栏「一键导出发布包」完全同步
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { open } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type CoverLayout, type CoverStyle, type ExportOptions, type Project, type Show, type Timeline, type VoiceprintFeatures } from "../lib/api";
import { duration } from "../lib/format";
import { COVER_LAYOUTS, renderPosterDataUrl, THEMES } from "../lib/poster";
import { onTask, runningTask, tasks, useStore } from "../lib/stores";
import { isVoice } from "../lib/timeline";
import { DEFAULT_VOICEPRINT_STYLE } from "../lib/voiceprint";
import { IconDownload, IconFileText, IconFolder, IconImage } from "./Icons";
import { ExportPanel, NotesPanel } from "./Panels";
import { type CoverDraft, PosterStudio } from "./PosterStudio";

export type PublishItem = "audio" | "notes" | "poster";

interface Props {
	project: Project;
	timeline: Timeline;
	item: PublishItem;
	notesBusy: boolean;
	onItem: (item: PublishItem) => void;
	commit: (project: Project) => void;
	onSeek: (time: number) => void;
	onInfo: (text: string) => void;
	onError: (error: unknown) => void;
	onNotesError: (error: unknown) => void;
}

export function PublishStage({ project, timeline, item, notesBusy, onItem, commit, onSeek, onInfo, onError, onNotesError }: Props) {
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
	const [lastBundlePath, setLastBundlePath] = useState<string | null>(null);

	useStore(tasks);
	const exporting = runningTask(project.id, "export");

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
			title: "成片与字幕",
			meta: hasAudio ? `${duration(timeline.outputDuration)} · 音频、SRT、章节` : "暂无成片音频",
			done: hasAudio,
			icon: <IconDownload size={15} />,
		},
		{
			id: "notes",
			title: "Show Notes",
			meta: hasNotes ? "已生成，可编辑或复制" : "基于文稿一键生成文案",
			done: hasNotes,
			icon: <IconFileText size={15} />,
		},
		{
			id: "poster",
			title: "封面与海报",
			meta: "1:1 封面、3:4 小红书、16:9",
			done: true,
			icon: <IconImage size={15} />,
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

				{/* 左栏底部：一键导出发布包 */}
				<div className="publish-bundle">
					<p className="publish-caption">一键发布包</p>
					<div className="bundle-checks">
						<label className={!hasAudio ? "disabled" : undefined}>
							<input
								type="checkbox"
								checked={bundleChecks.audio && hasAudio}
								disabled={!hasAudio}
								onChange={(e) => setBundleChecks((c) => ({ ...c, audio: e.target.checked }))}
							/>
							<span>成片音频（{exportOptions.format.toUpperCase()}）</span>
						</label>
						<label>
							<input
								type="checkbox"
								checked={bundleChecks.cover}
								onChange={(e) => setBundleChecks((c) => ({ ...c, cover: e.target.checked }))}
							/>
							<span>1:1 播客封面 PNG</span>
						</label>
						<label className={!hasNotes ? "disabled" : undefined}>
							<input
								type="checkbox"
								checked={bundleChecks.notes && hasNotes}
								disabled={!hasNotes}
								onChange={(e) => setBundleChecks((c) => ({ ...c, notes: e.target.checked }))}
							/>
							<span>Show Notes 文案</span>
						</label>
						<label className={!hasTranscript ? "disabled" : undefined}>
							<input
								type="checkbox"
								checked={bundleChecks.srt && hasTranscript}
								disabled={!hasTranscript}
								onChange={(e) => setBundleChecks((c) => ({ ...c, srt: e.target.checked }))}
							/>
							<span>SRT 字幕</span>
						</label>
						<label className={chapters === 0 ? "disabled" : undefined}>
							<input
								type="checkbox"
								checked={bundleChecks.chapters && chapters > 0}
								disabled={chapters === 0}
								onChange={(e) => setBundleChecks((c) => ({ ...c, chapters: e.target.checked }))}
							/>
							<span>章节时间轴</span>
						</label>
						<label className={!hasTranscript ? "disabled" : undefined}>
							<input
								type="checkbox"
								checked={bundleChecks.transcript && hasTranscript}
								disabled={!hasTranscript}
								onChange={(e) => setBundleChecks((c) => ({ ...c, transcript: e.target.checked }))}
							/>
							<span>纯文本逐字稿</span>
						</label>
					</div>
					<button
						type="button"
						className="primary bundle-go icon-btn"
						disabled={bundling || Boolean(exporting)}
						onClick={() => void exportBundle()}
					>
						<IconDownload size={14} />
						{exporting ? `打包中 ${Math.round(exporting.progress * 100)}%` : bundling ? "准备封面…" : "导出发布包"}
					</button>
					{lastBundlePath && (
						<button type="button" className="ghost small bundle-reveal icon-btn" onClick={() => void revealItemInDir(lastBundlePath)}>
							<IconFolder size={12} /> 在访达中打开上次发布包
						</button>
					)}
				</div>
			</nav>

			<section className={`publish-main ${item === "poster" ? "is-studio" : ""}`} aria-label={current.title}>
				{item === "poster" ? (
					<PosterStudio
						project={project}
						timeline={timeline}
						show={show}
						vpFeatures={vpFeatures}
						draft={coverDraft}
						onPatch={patchCover}
						onInfo={onInfo}
						onError={onError}
					/>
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
