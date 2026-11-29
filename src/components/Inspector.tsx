/**
 * [INPUT]: 依赖 lib/api 的 Project/Timeline/Track/Clip/VoiceClip/Take；依赖 lib/voiceClips 的 clipLabel；依赖 lib/useProject；
 *          依赖 ReviewPanel（ReviewQueue、TrimSummary）、VoicePanel（VoiceCard、VoiceCompare、VoiceRowsSummary）、Panels（MusicSection）、ClipInspector、VoiceClipInspector 与 Icons
 * [OUTPUT]: 导出 Inspector 检查器、InspectorContext / InspectorTab 类型、tabFor（选中 → 标签）与 relevant（选中与标签相关性）
 * [POS]: 剪辑台右侧唯一的面板（DESIGN.md §4.6）。三个标签按任务分：剪辑（精简建议、审阅、人声片段剪辑）、
 *        声音（整轨控制、某一行降噪与音色）、音乐（配乐曲库、音乐片段）。各标签只消费与自己相关的选中上下文（互不抢占「剪辑 / 音乐」主视图），
 *        选中变化时自动跳到对应标签；再次点击已激活标签可临时回到该页的全局视图
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect, useState } from "react";
import type { Clip, Project, Take, Timeline, Track, VoiceClip } from "../lib/api";
import type { SelectedClip } from "../lib/timelineClips";
import type { ProjectHandle } from "../lib/useProject";
import { clipLabel } from "../lib/voiceClips";
import { ClipInspector } from "./ClipInspector";
import { IconX } from "./Icons";
import { Section } from "./InspectorFields";
import { MultiClipInspector } from "./MultiClipInspector";
import { MusicSection } from "./Panels";
import { ReviewQueue, TrimSummary } from "./ReviewPanel";
import { TrackInspector } from "./TrackInspector";
import { VoiceCard, VoiceRowsSummary } from "./VoicePanel";
import { VoiceClipInspector } from "./VoiceClipInspector";

/** 检查器当前显示什么，由 Editor 按优先级推导 */
export type InspectorContext =
	| { kind: "review" }
	| { kind: "multiClips"; clips: SelectedClip[]; voiceCount: number; musicCount: number }
	| { kind: "music"; track: Track; clip: Clip }
	| { kind: "voiceClip"; track: Track; clip: VoiceClip; take: Take }
	| { kind: "row"; track: Track }
	| { kind: "episode" };

interface Props {
	context: InspectorContext;
	project: Project;
	timeline: Timeline;
	commit: ProjectHandle["commit"];
	transcribed: boolean;
	/** 文稿里选中的文字与对它的操作：有值时面板跳到「剪辑」并显示操作区 */
	textSelection: TextSelection | null;
	/** 待审建议数，显示在「剪辑」标签上 */
	pending: number;
	/** × / Esc：退一层 */
	onBack: () => void;
	onSelectRow: (trackId: string) => void;
	/* 审阅 */
	reviewActive: boolean;
	reviewSignal: number;
	onReviewFocus: (keys: Array<[number, number]> | null) => void;
	onStartReview: () => void;
	onDoneReview: () => void;
	aiBusy: boolean;
	onAiReview: () => void;
	onRedetect: () => void;
	/* 片段 */
	onSplitClips: () => void;
	onDeleteClips: () => void;
	/* 配乐与提示 */
	onImportMusic: () => void;
	onInfo: (text: string) => void;
	onError: (error: unknown) => void;
}

export type InspectorTab = "edit" | "sound" | "music";

export interface TextSelection {
	count: number;
	snippet: string;
	allDeleted: boolean;
	onToggle: () => void;
	onPlay: () => void;
	onEdit: () => void;
	onHighlight: () => void;
}

const TABS: Array<[InspectorTab, string]> = [
	["edit", "剪辑"],
	["sound", "声音"],
	["music", "音乐"],
];

/** 选中的东西归哪个标签：审阅、文字、人声片段的剪辑属性 → 剪辑；一行人声 → 声音；音乐片段或音乐行 → 音乐。
 *  什么都没选时返回 null，保持用户当前所在的标签 */
export function tabFor(context: InspectorContext, textSelected: boolean): InspectorTab | null {
	if (textSelected) return "edit";
	switch (context.kind) {
		case "review":
		case "multiClips":
		case "voiceClip":
			return "edit";
		case "music":
			return "music";
		case "row":
			return context.track.voiceClips.length === 0 && context.track.clips.length > 0 ? "music" : "sound";
		case "episode":
			return null;
	}
}

/** 选中内容在这个标签里是否有专属内容：有就显示面包屑与 ×。
 *  整轨（row）只在「声音」页接管（音乐整轨直接落回「音乐」配乐库），绝不挡住「剪辑」与「音乐」标签 */
export function relevant(context: InspectorContext, tab: InspectorTab): boolean {
	switch (context.kind) {
		case "review":
		case "multiClips":
			return tab === "edit";
		case "voiceClip":
			return tab === "edit" || tab === "sound";
		case "music":
			return tab === "music";
		case "row":
			return context.track.voiceClips.length === 0 && context.track.clips.length > 0 ? false : tab === "sound";
		case "episode":
			return false;
	}
}

/** 选中的身份：变了才自动跳标签，选中不变时用户手动切的标签不被抢回 */
function selectionKey(context: InspectorContext, textSelected: boolean): string {
	const tail = textSelected ? ":text" : "";
	switch (context.kind) {
		case "multiClips":
			return `multi:${context.clips.length}${tail}`;
		case "music":
			return `music:${context.clip.id}${tail}`;
		case "voiceClip":
			return `voice:${context.clip.id}${tail}`;
		case "row":
			return `row:${context.track.id}${tail}`;
		default:
			return `${context.kind}${tail}`;
	}
}

function crumbs(context: InspectorContext): string[] {
	switch (context.kind) {
		case "review":
			return ["本期", "审阅"];
		case "multiClips":
			return ["本期", `已选 ${context.clips.length} 个片段`];
		case "music":
			return ["本期", context.track.name, context.clip.name || "音乐片段"];
		case "voiceClip":
			return ["本期", context.track.name, clipLabel(context.track, context.clip.id)];
		case "row":
			return ["本期", `${context.track.name}（整轨）`];
		case "episode":
			return ["本期"];
	}
}

/** 选中文字的操作区：与文稿里浮出的工具条同一组动作，放在面板里方便对照精简建议 */
function TextSelectionSection({ selection }: { selection: TextSelection }) {
	return (
		<Section title="选中的文字" aside={<span className="muted small-text">{selection.count} 字</span>}>
			<p className="ins-quote">「{selection.snippet}{selection.count > 14 ? "…" : ""}」</p>
			<div className="ins-actions">
				<button type="button" className="secondary small" onClick={selection.onToggle}>
					{selection.allDeleted ? "恢复" : "剪掉"} <kbd>⌫</kbd>
				</button>
				<button type="button" className="ghost small" onClick={selection.onPlay}>
					试听
				</button>
				<button type="button" className="ghost small" onClick={selection.onEdit}>
					修改
				</button>
				<button type="button" className="ghost small" onClick={selection.onHighlight}>
					标为金句
				</button>
			</div>
		</Section>
	);
}

export function Inspector(props: Props) {
	const { context, project, timeline, commit } = props;
	const textSelected = props.textSelection !== null;
	const [tab, setTab] = useState<InspectorTab>(() => tabFor(context, textSelected) ?? "edit");
	const [bypassSelection, setBypassSelection] = useState(false);
	// 文字选区也算进身份：换一段文字也会把面板带回「剪辑」
	const key = `${selectionKey(context, textSelected)}${props.textSelection ? `:${props.textSelection.count}:${props.textSelection.snippet}` : ""}`;
	// 选中变了就把面板带到对应标签并解除临时切回；什么都没选时不动
	// biome-ignore lint/correctness/useExhaustiveDependencies: 只跟随选中身份变化
	useEffect(() => {
		setBypassSelection(false);
		const next = tabFor(context, textSelected);
		if (next) setTab(next);
	}, [key]);
	const effectiveContext: InspectorContext = bypassSelection ? { kind: "episode" } : context;
	const trail = crumbs(effectiveContext);
	const showTrail = relevant(effectiveContext, tab);
	const voiceTrack = effectiveContext.kind === "voiceClip" || effectiveContext.kind === "row" ? effectiveContext.track : null;

	const handleTabClick = (id: InspectorTab) => {
		if (id !== tab) {
			setTab(id);
			setBypassSelection(false);
		} else if (showTrail) {
			// 再点一次已激活的标签：临时回到该标签的全局本期视图
			setBypassSelection(true);
		}
	};

	return (
		<div className="inspector-pane">
			<div className="inspector-tabs" role="tablist" aria-label="检查器">
				{TABS.map(([id, label]) => (
					<button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? "active" : ""} onClick={() => handleTabClick(id)}>
						{label}
						{id === "edit" && props.pending > 0 && <span className="tab-count">{props.pending}</span>}
					</button>
				))}
			</div>
			{showTrail && (
				<div className="inspector-head">
					<nav className="inspector-crumbs" aria-label="当前选中">
						{trail.map((label, index) => (
							<span key={`${index}-${label}`} className={index === trail.length - 1 ? "current" : ""}>
								{label}
							</span>
						))}
					</nav>
					<button type="button" className="ghost icon" onClick={props.onBack} title="取消选中 (Esc)" aria-label="取消选中">
						<IconX size={14} />
					</button>
				</div>
			)}
			<div className="tab-body inspector-body" role="tabpanel">
				{/* ---------- 剪辑：精简建议、审阅、选中人声片段的剪辑属性 ---------- */}
				{tab === "edit" && props.textSelection && effectiveContext.kind !== "review" && <TextSelectionSection selection={props.textSelection} />}
				{tab === "edit" &&
					(effectiveContext.kind === "review" ? (
						<ReviewQueue
							project={project}
							timeline={timeline}
							commit={commit}
							active={props.reviewActive}
							startSignal={props.reviewSignal}
							onFocus={props.onReviewFocus}
							onDone={props.onDoneReview}
						/>
					) : effectiveContext.kind === "multiClips" ? (
						<MultiClipInspector
							project={project}
							clips={effectiveContext.clips}
							voiceCount={effectiveContext.voiceCount}
							musicCount={effectiveContext.musicCount}
							commit={commit}
							onSplit={props.onSplitClips}
							onDelete={props.onDeleteClips}
							onSelectTrack={props.onSelectRow}
						/>
					) : effectiveContext.kind === "voiceClip" ? (
						<VoiceClipInspector
							project={project}
							track={effectiveContext.track}
							clip={effectiveContext.clip}
							take={effectiveContext.take}
							commit={commit}
							onSplit={props.onSplitClips}
							onDelete={props.onDeleteClips}
						/>
					) : props.transcribed ? (
						<>
							<TrimSummary
								project={project}
								timeline={timeline}
								commit={commit}
								reviewing={props.aiBusy}
								onAiReview={props.onAiReview}
								onRedetect={props.onRedetect}
								onStartReview={props.onStartReview}
							/>
						</>
					) : (
						<p className="inspector-note ins-pad">转写后，这里会列出可剪的建议：语气词、重复、说一半重说与长停顿。</p>
					))}

				{/* ---------- 声音：整轨选中时显示一体化整轨检查器，否则显示选中说话人或摘要 ---------- */}
				{tab === "sound" &&
					(effectiveContext.kind === "row" ? (
						<TrackInspector
							project={project}
							track={effectiveContext.track}
							commit={commit}
							onDeleteSelected={props.onDeleteClips}
							onError={props.onError}
						/>
					) : voiceTrack && voiceTrack.voiceClips.length > 0 ? (
						<VoiceCard project={project} track={voiceTrack} commit={commit} onError={props.onError} />
					) : (
						<VoiceRowsSummary project={project} onError={props.onError} onSelectRow={props.onSelectRow} />
					))}

				{/* ---------- 音乐：选中的音乐片段，否则显示本期配乐与曲库 ---------- */}
				{tab === "music" &&
					(effectiveContext.kind === "music" ? (
						<ClipInspector project={project} track={effectiveContext.track} clip={effectiveContext.clip} commit={commit} onSplit={props.onSplitClips} onDelete={props.onDeleteClips} />
					) : (
						<MusicSection project={project} commit={commit} onImportMusic={props.onImportMusic} onInfo={props.onInfo} onError={props.onError} />
					))}
			</div>
		</div>
	);
}
