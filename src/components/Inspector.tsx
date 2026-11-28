/**
 * [INPUT]: 依赖 lib/api 的 Project/Timeline/Track/Clip/VoiceClip/Take；依赖 lib/voiceClips 的 clipLabel；依赖 lib/useProject；
 *          依赖 ReviewPanel（ReviewQueue、TrimSummary）、VoicePanel（VoiceCard、VoiceCompare、VoiceRowsSummary）、Panels（MusicSection）、ClipInspector、VoiceClipInspector 与 Icons
 * [OUTPUT]: 导出 Inspector 检查器与 InspectorContext 类型
 * [POS]: 剪辑台右侧唯一的面板（DESIGN.md §4.6）。没有标签，内容跟着选中的东西变，优先级：
 *        审阅 → 音乐片段 → 人声片段 → 一行（说话人）→ 本期。顶部面包屑 + ×，× 一次退一层（与 Esc 相同）。
 *        自己不持有选中状态：Editor 持有，这里只呈现与转发
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { Clip, Project, Take, Timeline, Track, VoiceClip } from "../lib/api";
import type { ProjectHandle } from "../lib/useProject";
import { clipLabel } from "../lib/voiceClips";
import { ClipInspector } from "./ClipInspector";
import { IconX } from "./Icons";
import { MusicSection } from "./Panels";
import { ReviewQueue, TrimSummary } from "./ReviewPanel";
import { VoiceCard, VoiceCompare, VoiceRowsSummary } from "./VoicePanel";
import { VoiceClipInspector } from "./VoiceClipInspector";

/** 检查器当前显示什么，由 Editor 按优先级推导 */
export type InspectorContext =
	| { kind: "review" }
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
	onSplitClip: () => void;
	onDeleteClip: () => void;
	onSplitVoiceClip: () => void;
	onDeleteVoiceClip: () => void;
	/* 配乐与提示 */
	onImportMusic: () => void;
	onInfo: (text: string) => void;
	onError: (error: unknown) => void;
}

function crumbs(context: InspectorContext): string[] {
	switch (context.kind) {
		case "review":
			return ["本期", "审阅"];
		case "music":
			return ["本期", context.track.name, context.clip.name || "音乐片段"];
		case "voiceClip":
			return ["本期", context.track.name, clipLabel(context.track, context.clip.id)];
		case "row":
			return ["本期", context.track.name];
		case "episode":
			return ["本期"];
	}
}

export function Inspector(props: Props) {
	const { context, project, timeline, commit } = props;
	const trail = crumbs(context);
	const patchTrack = (track: Track, patch: Partial<Track>, coalesce?: string) =>
		commit({ ...project, tracks: project.tracks.map((item) => (item.id === track.id ? { ...item, ...patch } : item)) }, coalesce ? { coalesce } : undefined);

	return (
		<div className="inspector-pane">
			<div className="inspector-head">
				<nav className="inspector-crumbs" aria-label="检查器位置">
					{trail.map((label, index) => (
						<span key={`${index}-${label}`} className={index === trail.length - 1 ? "current" : ""}>
							{label}
						</span>
					))}
				</nav>
				{context.kind !== "episode" && (
					<button type="button" className="ghost icon" onClick={props.onBack} title="返回上一层 (Esc)" aria-label="返回上一层">
						<IconX size={14} />
					</button>
				)}
			</div>
			<div className="tab-body inspector-body">
				{context.kind === "review" && (
					<ReviewQueue
						project={project}
						timeline={timeline}
						commit={commit}
						active={props.reviewActive}
						startSignal={props.reviewSignal}
						onFocus={props.onReviewFocus}
						onDone={props.onDoneReview}
					/>
				)}

				{context.kind === "music" && (
					<div className="panel inspector-form">
						<ClipInspector project={project} track={context.track} clip={context.clip} commit={commit} onSplit={props.onSplitClip} onDelete={props.onDeleteClip} />
						<section className="voice-block">
							<div className="voice-block-title">整条 · {context.track.name}</div>
							<label className="inline">
								<input type="checkbox" checked={context.track.duck} onChange={(event) => patchTrack(context.track, { duck: event.target.checked })} />
								有人说话时自动压低音乐
							</label>
							<label className="slider-row">
								<span>压低</span>
								<input
									type="range"
									min={-30}
									max={-3}
									step={1}
									value={context.track.duckDb}
									disabled={!context.track.duck}
									onChange={(event) => patchTrack(context.track, { duckDb: Number(event.target.value) }, `duck-${context.track.id}`)}
								/>
								<span className="value">{context.track.duckDb} dB</span>
							</label>
						</section>
					</div>
				)}

				{context.kind === "voiceClip" && (
					<div className="panel inspector-form">
						<VoiceClipInspector
							project={project}
							track={context.track}
							clip={context.clip}
							take={context.take}
							commit={commit}
							onSplit={props.onSplitVoiceClip}
							onDelete={props.onDeleteVoiceClip}
						/>
						<div className="inspector-divider">
							<span>整行 · {context.track.name}</span>
							<span className="muted small-text">降噪与音色对这位说话人的所有片段生效</span>
						</div>
						<VoiceCard project={project} track={context.track} commit={commit} onError={props.onError} />
					</div>
				)}

				{context.kind === "row" && (
					<div className="panel inspector-form">
						<VoiceCard project={project} track={context.track} commit={commit} onError={props.onError} />
					</div>
				)}

				{context.kind === "episode" && (
					<div className="panel inspector-form">
						{props.transcribed ? (
							<TrimSummary
								project={project}
								timeline={timeline}
								commit={commit}
								reviewing={props.aiBusy}
								onAiReview={props.onAiReview}
								onRedetect={props.onRedetect}
								onStartReview={props.onStartReview}
							/>
						) : (
							<p className="inspector-note">转写后，这里会列出可剪的建议：语气词、重复、说一半重说与长停顿。</p>
						)}
						<VoiceCompare project={project} />
						<VoiceRowsSummary project={project} onError={props.onError} onSelectRow={props.onSelectRow} />
						<MusicSection project={project} commit={commit} onImportMusic={props.onImportMusic} onInfo={props.onInfo} onError={props.onError} />
					</div>
				)}
			</div>
		</div>
	);
}
