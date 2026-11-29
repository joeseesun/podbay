/**
 * [INPUT]: 依赖 @tauri-apps/plugin-dialog、@tauri-apps/plugin-opener、lib/{api,format,poster,voiceprint} 与 Icons；依赖 ui/ 的 Slider
 * [OUTPUT]: 导出 PosterStudio 播客封面与社媒海报工作室组件、CoverDraft 类型；转出 THEMES 保持兼容
 * [POS]: 发布台（PublishStage）双栏封面工作区：左侧大画布展台 + 55px 手机小图实测校验，右侧紧凑检查器（AI 封面文案一键切换与换一批 / 9 套现代版式 / 8 套预设 + 自定义背景强调字色 / 字体 / 纯色·背景纹理·本地图片底图与遮罩浓度 / 文案）
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { save } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type CoverCopy, type CoverCopyOption, type CoverLayout, type CoverStyle, type Project, type Show, type Timeline, type VoiceprintFeatures } from "../lib/api";
import { clock } from "../lib/format";
import {
	type BgMode,
	COVER_LAYOUTS,
	drawCoverPoster,
	type FontId,
	POSTER_FONTS,
	POSTER_RATIOS,
	type RatioId,
	resolveTheme,
	THEMES,
} from "../lib/poster";
import { VOICEPRINT_STYLES, type VoiceprintStyle } from "../lib/voiceprint";
import { IconDownload, IconFolder, IconImage, IconRefresh, IconSparkles, IconUpload, IconX } from "./Icons";
import { Slider } from "../ui/Slider";

export { THEMES };

export interface CoverDraft {
	ratio: RatioId;
	layout: CoverLayout;
	themeId: CoverStyle;
	fontId: FontId;
	bgMode: BgMode;
	scrimOpacity: number;
	customBg: string | null;
	customAccent: string | null;
	customInk: string | null;
	vpStyle: VoiceprintStyle;
	episodeTag: string;
	showName: string;
	title: string;
	subtitle: string;
	speakers: string;
	customImage: HTMLImageElement | null;
	customImageName: string;
}

function extractQuotes(project: Project): string[] {
	const quotes: string[] = [];
	for (const marker of project.markers ?? []) {
		if (marker.kind === "highlight" && marker.label.trim().length >= 4) {
			quotes.push(marker.label.trim());
		}
	}
	if (project.showNotes) {
		const match = project.showNotes.match(/##\s*[^\n]*金句[^\n]*\n([\s\S]*?)(?:\n##\s|$)/);
		if (match) {
			for (const raw of match[1].split("\n")) {
				const clean = raw
					.trim()
					.replace(/^[-*+>\d.]+\s*/, "")
					.replace(/^[“「"']|[”」"']$/g, "")
					.trim();
				if (clean.length >= 6) quotes.push(clean);
			}
		}
	}
	return [...new Set(quotes)].slice(0, 6);
}

/** 9 套现代版式的迷你结构线框，让用户一眼看懂排版结构 */
function LayoutThumb({ id }: { id: CoverLayout }) {
	switch (id) {
		case "editorial":
			return (
				<svg viewBox="0 0 40 40" className="layout-thumb" aria-hidden>
					<rect x="5" y="6" width="14" height="2.2" rx="1" opacity="0.4" />
					<rect x="27" y="5.5" width="8" height="3.2" rx="1.5" opacity="0.85" />
					<line x1="5" y1="11.5" x2="35" y2="11.5" stroke="currentColor" strokeWidth="0.8" opacity="0.24" />
					<rect x="5" y="16" width="26" height="4" rx="1" />
					<rect x="5" y="22.5" width="18" height="4" rx="1" />
					<line x1="5" y1="31.5" x2="35" y2="31.5" stroke="currentColor" strokeWidth="0.8" opacity="0.24" />
					<rect x="5" y="34" width="11" height="2" rx="1" opacity="0.4" />
				</svg>
			);
		case "minimal":
			return (
				<svg viewBox="0 0 40 40" className="layout-thumb" aria-hidden>
					<rect x="13" y="6.5" width="14" height="2" rx="1" opacity="0.4" />
					<rect x="7" y="15.5" width="26" height="4" rx="1" />
					<rect x="11" y="21.5" width="18" height="3.5" rx="1" />
					<rect x="16.5" y="27.5" width="7" height="1.8" rx="0.9" opacity="0.8" />
					<rect x="13" y="33.5" width="14" height="2" rx="1" opacity="0.35" />
				</svg>
			);
		case "signal":
			return (
				<svg viewBox="0 0 40 40" className="layout-thumb" aria-hidden>
					<rect x="3" y="3" width="3.5" height="34" rx="1" opacity="0.85" />
					<rect x="10" y="7" width="9" height="2.4" rx="1" opacity="0.65" />
					<rect x="10" y="22" width="24" height="4" rx="1" />
					<rect x="10" y="28" width="16" height="3.5" rx="1" />
					<rect x="10" y="34" width="11" height="1.8" rx="0.9" opacity="0.35" />
				</svg>
			);
		case "swiss":
			return (
				<svg viewBox="0 0 40 40" className="layout-thumb" aria-hidden>
					<line x1="5" y1="6" x2="35" y2="6" stroke="currentColor" strokeWidth="0.8" opacity="0.35" />
					<line x1="5" y1="17" x2="35" y2="17" stroke="currentColor" strokeWidth="0.8" opacity="0.35" />
					<line x1="18" y1="6" x2="18" y2="17" stroke="currentColor" strokeWidth="0.8" opacity="0.35" />
					<rect x="7" y="9" width="8" height="5" rx="1" opacity="0.85" />
					<rect x="21" y="9.5" width="11" height="2.4" rx="1" opacity="0.45" />
					<rect x="6" y="21" width="27" height="4.2" rx="1" />
					<rect x="6" y="27" width="19" height="4" rx="1" />
				</svg>
			);
		case "magazine":
			return (
				<svg viewBox="0 0 40 40" className="layout-thumb" aria-hidden>
					<line x1="5" y1="5" x2="35" y2="5" stroke="currentColor" strokeWidth="1" opacity="0.4" />
					<rect x="11" y="8" width="18" height="2.6" rx="1" opacity="0.7" />
					<rect x="8" y="17" width="24" height="4" rx="1" />
					<rect x="12" y="23" width="16" height="3.5" rx="1" />
					<line x1="5" y1="35" x2="35" y2="35" stroke="currentColor" strokeWidth="1" opacity="0.4" />
				</svg>
			);
		case "split":
			return (
				<svg viewBox="0 0 40 40" className="layout-thumb" aria-hidden>
					<rect x="0" y="0" width="40" height="16" opacity="0.28" />
					<rect x="5" y="9.5" width="11" height="4" rx="1" opacity="0.9" />
					<rect x="5" y="21" width="26" height="4" rx="1" />
					<rect x="5" y="27.5" width="18" height="3.8" rx="1" />
				</svg>
			);
		case "gallery":
			return (
				<svg viewBox="0 0 40 40" className="layout-thumb" aria-hidden>
					<rect x="5" y="5" width="30" height="17" rx="1.6" opacity="0.25" stroke="currentColor" strokeWidth="0.9" />
					<rect x="5" y="25.5" width="12" height="1.8" rx="0.9" opacity="0.45" />
					<rect x="5" y="29" width="23" height="3.2" rx="1" />
					<rect x="5" y="34" width="14" height="1.8" rx="0.9" opacity="0.4" />
				</svg>
			);
		case "aurora":
			return (
				<svg viewBox="0 0 40 40" className="layout-thumb" aria-hidden>
					<circle cx="30" cy="10" r="9" opacity="0.22" />
					<circle cx="11" cy="31" r="8" opacity="0.16" />
					<rect x="5" y="6" width="12" height="3.2" rx="1.6" opacity="0.45" />
					<rect x="5" y="21" width="26" height="4" rx="1" />
					<rect x="5" y="27.5" width="18" height="3.8" rx="1" />
				</svg>
			);
		default:
			return (
				<svg viewBox="0 0 40 40" className="layout-thumb" aria-hidden>
					<circle cx="15" cy="14" r="6" opacity="0.18" />
					<circle cx="26" cy="16" r="8" opacity="0.14" />
					<rect x="5" y="23.5" width="24" height="4" rx="1" />
					<rect x="5" y="29.5" width="17" height="3" rx="1" opacity="0.7" />
					<rect x="5" y="34.5" width="12" height="1.8" rx="0.9" opacity="0.4" />
				</svg>
			);
	}
}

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
	onPatch: (patch: Partial<CoverDraft>, userEdited?: keyof CoverDraft) => void;
	onInfo: (text: string) => void;
	onError: (err: unknown) => void;
}

export function PosterStudio({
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
	onPatch,
	onInfo,
	onError,
}: Props) {
	const hasTranscript = useMemo(() => project.takes.some((t) => t.words.length > 0), [project.takes]);
	const quotes = useMemo(() => extractQuotes(project), [project]);
	const [exporting, setExporting] = useState(false);
	const [lastPath, setLastPath] = useState<string | null>(null);
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const miniCanvasRef = useRef<HTMLCanvasElement>(null);
	const fileInputRef = useRef<HTMLInputElement>(null);

	const activeTheme = useMemo(
		() => resolveTheme(draft.themeId, draft.customBg, draft.customAccent, draft.customInk),
		[draft.themeId, draft.customBg, draft.customAccent, draft.customInk],
	);
	const hasCustomColors = Boolean(draft.customBg || draft.customAccent || draft.customInk);

	const renderPoster = useCallback(async () => {
		const canvas = canvasRef.current;
		if (!canvas) return;
		await drawCoverPoster(canvas, {
			ratio: draft.ratio,
			layout: draft.layout,
			themeId: draft.themeId,
			fontId: draft.fontId,
			bgMode: draft.bgMode,
			scrimOpacity: draft.scrimOpacity,
			customBg: draft.customBg,
			customAccent: draft.customAccent,
			customInk: draft.customInk,
			episodeTag: draft.episodeTag,
			showName: draft.showName,
			title: draft.title || project.name,
			subtitle: draft.subtitle,
			speakers: draft.speakers,
			durationSeconds: timeline.outputDuration,
			vpStyle: draft.vpStyle,
			vpFeatures,
			customImage: draft.customImage,
		});
		const mini = miniCanvasRef.current;
		if (mini) {
			const size = 112;
			mini.width = size;
			mini.height = size;
			const mctx = mini.getContext("2d");
			if (mctx) {
				const sw = canvas.width;
				const sh = canvas.height;
				const side = Math.min(sw, sh);
				mctx.clearRect(0, 0, size, size);
				mctx.drawImage(canvas, (sw - side) / 2, (sh - side) / 2, side, side, 0, 0, size, size);
			}
		}
	}, [draft, project.name, timeline.outputDuration, vpFeatures]);

	useEffect(() => {
		void renderPoster();
	}, [renderPoster]);

	const handleUploadImage = (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		event.target.value = "";
		if (!file) return;
		const url = URL.createObjectURL(file);
		const img = new Image();
		img.onload = () => {
			onPatch({ customImage: img, customImageName: file.name, bgMode: "photo" });
			URL.revokeObjectURL(url);
		};
		img.onerror = () => {
			URL.revokeObjectURL(url);
			onError("无法读取这张图片，请换一张 PNG 或 JPG。");
		};
		img.src = url;
	};

	const exportPng = async () => {
		const canvas = canvasRef.current;
		if (!canvas) return;
		setExporting(true);
		try {
			await renderPoster();
			const safe = (draft.title || project.name || "podcast").replace(/[\\/:*?"<>|]/g, "_");
			const filename = `${safe}-${draft.ratio.replace(":", "x")}.png`;
			const dataUrl = canvas.toDataURL("image/png");
			if ((window as { __DEV_MOCK__?: boolean }).__DEV_MOCK__) {
				const link = document.createElement("a");
				link.href = dataUrl;
				link.download = filename;
				link.click();
				onInfo(`已导出高清 PNG（${filename}）`);
				return;
			}
			const path = await save({
				defaultPath: filename,
				filters: [{ name: "PNG 海报", extensions: ["png"] }],
			});
			if (!path) return;
			await api.savePosterPng(path, dataUrl);
			setLastPath(path);
			onInfo(`高清封面已导出到 ${path}`);
		} catch (failure) {
			onError(failure);
		} finally {
			setExporting(false);
		}
	};

	const ratioSpec = POSTER_RATIOS[draft.ratio];
	const showScrimSlider = (draft.bgMode === "photo" && Boolean(draft.customImage)) || draft.bgMode === "voiceprint" || draft.layout === "voiceprint";

	return (
		<div className="poster-studio">
			<div className="poster-stage-col">
				<div className="poster-stage-top">
					<div className="segmented">
						{(Object.keys(POSTER_RATIOS) as RatioId[]).map((id) => (
							<button key={id} type="button" className={draft.ratio === id ? "active" : ""} onClick={() => onPatch({ ratio: id })}>
								{POSTER_RATIOS[id].label}
							</button>
						))}
					</div>
					<span className="muted small-text mono">
						{ratioSpec.w} × {ratioSpec.h} · {ratioSpec.hint}
					</span>
				</div>

				<div className="poster-stage">
					<canvas ref={canvasRef} className={`poster-canvas ratio-${draft.ratio.replace(":", "-")}`} />
				</div>

				<div className="poster-stage-foot">
					<div className="poster-thumb-test" title="模拟小宇宙 / Apple Podcasts 手机列表 56px 缩略图，检验标题是否一眼可读">
						<canvas ref={miniCanvasRef} className="poster-mini-canvas" />
						<div className="poster-mini-copy">
							<span className="poster-mini-kicker">小图清晰度实测</span>
							<strong>{draft.title || project.name}</strong>
							<span>
								{draft.showName}
								{timeline.outputDuration > 0 ? ` · ${clock(timeline.outputDuration)}` : ""}
							</span>
						</div>
					</div>
					<div className="poster-export-actions">
						{lastPath && (
							<button type="button" className="secondary icon-btn" onClick={() => void revealItemInDir(lastPath)}>
								<IconFolder size={13} /> 在访达中显示
							</button>
						)}
						<button type="button" className="primary icon-btn" disabled={exporting} onClick={() => void exportPng()}>
							{exporting ? <IconImage size={14} /> : <IconDownload size={14} />}
							{exporting ? "渲染中…" : "导出高清 PNG"}
						</button>
					</div>
				</div>
			</div>

			<aside className="poster-inspector" aria-label="封面参数">
				{/* 12 种版式 */}
				<div className="poster-sec">
					<div className="poster-sec-head">
						<span className="poster-sec-label">封面风格（12 种）</span>
						<span className="muted small-text">{COVER_LAYOUTS.find((l) => l.id === draft.layout)?.label}</span>
					</div>
					<div className="poster-layout-grid">
						{COVER_LAYOUTS.map((item) => (
							<button
								key={item.id}
								type="button"
								className={`poster-layout-btn ${draft.layout === item.id ? "active" : ""}`}
								onClick={() => onPatch({ layout: item.id }, "layout")}
							>
								<LayoutThumb id={item.id} />
								<span className="poster-layout-copy">
									<strong>{item.label}</strong>
									<span>{item.desc}</span>
								</span>
							</button>
						))}
					</div>
				</div>

				{/* 预设色板 + 自定义配色 */}
				<div className="poster-sec">
					<div className="poster-sec-head">
						<span className="poster-sec-label">配色</span>
						{hasCustomColors ? (
							<button
								type="button"
								className="ghost small icon-btn"
								onClick={() => onPatch({ customBg: null, customAccent: null, customInk: null })}
							>
								<IconRefresh size={11} /> 恢复预设
							</button>
						) : (
							<span className="muted small-text">{THEMES[draft.themeId].label}</span>
						)}
					</div>
					<div className="poster-swatches">
						{(Object.keys(THEMES) as CoverStyle[]).map((id) => {
							const t = THEMES[id];
							const isSelected = !hasCustomColors && draft.themeId === id;
							return (
								<button
									key={id}
									type="button"
									className={`poster-swatch ${isSelected ? "active" : ""}`}
									title={t.label}
									aria-label={t.label}
									onClick={() => onPatch({ themeId: id, customBg: null, customAccent: null, customInk: null }, "themeId")}
								>
									<span className="poster-swatch-bg" style={{ background: t.bg }}>
										<span className="poster-swatch-dot" style={{ background: t.accent }} />
									</span>
								</button>
							);
						})}
					</div>

					<div className="poster-custom-colors">
						<label className="poster-color-pick">
							<span>背景色</span>
							<span className="poster-color-well">
								<input
									type="color"
									value={activeTheme.bg}
									aria-label="自定义背景色"
									onChange={(e) => onPatch({ customBg: e.target.value })}
								/>
								<span className="mono">{activeTheme.bg.toUpperCase()}</span>
							</span>
						</label>
						<label className="poster-color-pick">
							<span>强调色</span>
							<span className="poster-color-well">
								<input
									type="color"
									value={activeTheme.accent}
									aria-label="自定义强调色"
									onChange={(e) => onPatch({ customAccent: e.target.value })}
								/>
								<span className="mono">{activeTheme.accent.toUpperCase()}</span>
							</span>
						</label>
						<label className="poster-color-pick">
							<span>文字色</span>
							<span className="poster-color-well">
								<input
									type="color"
									value={activeTheme.ink.startsWith("#") ? activeTheme.ink : "#181613"}
									aria-label="自定义文字色"
									onChange={(e) => onPatch({ customInk: e.target.value })}
								/>
								<span className="mono">{activeTheme.ink.startsWith("#") ? activeTheme.ink.toUpperCase() : "AUTO"}</span>
							</span>
						</label>
					</div>
				</div>

				{/* 底图：纯色 / 背景纹理 / 本地图片（任意版式通用） */}
				<div className="poster-sec">
					<span className="poster-sec-label">背景底图</span>
					<div className="segmented poster-font-seg">
						<button type="button" className={draft.bgMode === "solid" ? "active" : ""} onClick={() => onPatch({ bgMode: "solid" })}>
							纯色
						</button>
						<button
							type="button"
							className={draft.bgMode === "voiceprint" ? "active" : ""}
							title="随当前配色与本期节奏生成的出版级背景纹理"
							onClick={() => onPatch({ bgMode: "voiceprint" })}
						>
							背景纹理
						</button>
						<button
							type="button"
							className={draft.bgMode === "photo" ? "active" : ""}
							onClick={() => {
								if (draft.customImage) onPatch({ bgMode: "photo" });
								else fileInputRef.current?.click();
							}}
						>
							上传图片
						</button>
					</div>

					<input ref={fileInputRef} type="file" accept="image/*" hidden onChange={handleUploadImage} />

					{(draft.bgMode === "voiceprint" || (draft.layout === "voiceprint" && draft.bgMode !== "photo")) && (
						<div className="preset-row">
							{VOICEPRINT_STYLES.map((item) => (
								<button
									key={item.id}
									type="button"
									className={`chip ${draft.vpStyle === item.id ? "active" : ""}`}
									onClick={() => onPatch({ vpStyle: item.id, bgMode: "voiceprint" })}
								>
									{item.label}
								</button>
							))}
						</div>
					)}

					{draft.bgMode === "photo" && (
						<div className="row">
							<button type="button" className="secondary small icon-btn" onClick={() => fileInputRef.current?.click()}>
								<IconUpload size={12} /> {draft.customImage ? "更换图片" : "选择本地图片"}
							</button>
							{draft.customImage && (
								<button
									type="button"
									className="ghost small icon-btn"
									onClick={() => onPatch({ customImage: null, customImageName: "", bgMode: "solid" })}
								>
									<IconX size={12} /> 移除{draft.customImageName ? `（${draft.customImageName.slice(0, 10)}）` : ""}
								</button>
							)}
						</div>
					)}

					{showScrimSlider && draft.layout !== "gallery" && (
						<label className="poster-scrim-row">
							<span>{draft.bgMode === "photo" ? "护字遮罩" : "纹理柔化"}</span>
							<Slider min={0} max={0.85} step={0.05} value={draft.scrimOpacity} onChange={(scrimOpacity) => onPatch({ scrimOpacity })} aria-label="遮罩强度" />
							<span className="mono">{Math.round(draft.scrimOpacity * 100)}%</span>
						</label>
					)}
				</div>

				{/* 字体 */}
				<div className="poster-sec">
					<span className="poster-sec-label">字体</span>
					<div className="segmented poster-font-seg">
						{(Object.keys(POSTER_FONTS) as FontId[]).map((id) => (
							<button key={id} type="button" className={draft.fontId === id ? "active" : ""} onClick={() => onPatch({ fontId: id })}>
								{POSTER_FONTS[id].label}
							</button>
						))}
					</div>
				</div>

				{/* 文案 */}
				<div className="poster-sec poster-copy-fields">
					<div className="poster-sec-head">
						<span className="poster-sec-label">文案</span>
						{aiReady && hasTranscript && (
							<button
								type="button"
								className="ghost small icon-btn"
								disabled={coverCopyBusy}
								onClick={onRegenerateCopy}
							>
								<IconRefresh size={11} /> {coverCopyBusy ? "AI 拟写中…" : "AI 换一批"}
							</button>
						)}
					</div>
					{coverCopy && coverCopy.options.length > 0 && (
						<div className="poster-quick-quotes">
							{coverCopy.options.map((opt, idx) => {
								const active = draft.title === opt.title;
								return (
									<button
										key={idx}
										type="button"
										className={`chip ${active ? "active" : ""}`}
										title={`${opt.title}\n${opt.subtitle}`}
										onClick={() => onApplyCopyOption(opt)}
									>
										<IconSparkles size={11} /> 方案 {idx + 1}：{opt.title.slice(0, 8)}{opt.title.length > 8 ? "…" : ""}
									</button>
								);
							})}
						</div>
					)}
					<div className="poster-row-2">
						<label className="field">
							<span>期号</span>
							<input
								className="mono"
								value={draft.episodeTag}
								onChange={(event) => onPatch({ episodeTag: event.target.value }, "episodeTag")}
								placeholder="EP.01"
							/>
						</label>
						<label className="field">
							<span>播客名</span>
							<input value={draft.showName} onChange={(event) => onPatch({ showName: event.target.value }, "showName")} />
						</label>
					</div>

					<label className="field">
						<span>单集标题</span>
						<textarea rows={2} value={draft.title} onChange={(event) => onPatch({ title: event.target.value }, "title")} placeholder="简短有力，小图也能一眼看清" />
					</label>

					<label className="field">
						<span>副标 / 金句（可选，留空最干净）</span>
						<textarea
							rows={2}
							value={draft.subtitle}
							onChange={(event) => onPatch({ subtitle: event.target.value })}
							placeholder="单集封面建议留空；3:4 社媒海报可填一句金句"
						/>
					</label>

					{(quotes.length > 0 || show?.description?.trim()) && (
						<div className="poster-quick-quotes">
							{draft.subtitle && (
								<button type="button" className="chip" onClick={() => onPatch({ subtitle: "" })}>
									清空副标
								</button>
							)}
							{show?.description?.trim() && (
								<button type="button" className="chip" onClick={() => onPatch({ subtitle: show.description ?? "" })}>
									填入播客简介
								</button>
							)}
							{quotes.map((q, idx) => (
								<button key={idx} type="button" className="chip" onClick={() => onPatch({ subtitle: q })}>
									“{q.length > 12 ? `${q.slice(0, 12)}…` : q}”
								</button>
							))}
						</div>
					)}

					<label className="field">
						<span>主播 / 嘉宾</span>
						<input value={draft.speakers} onChange={(event) => onPatch({ speakers: event.target.value }, "speakers")} placeholder="留空则不显示" />
					</label>
				</div>
			</aside>
		</div>
	);
}
