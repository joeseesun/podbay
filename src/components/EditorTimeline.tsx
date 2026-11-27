/**
 * [INPUT]: 依赖 lib/{api,format,useProject}、ClipInspector、TrackHeaders、TimelineCanvas 与 Icons
 * [OUTPUT]: 导出 EditorTimeline 可拖拽高度的多轨时间线面板组件
 * [POS]: Editor 底部波形工作区，封装高度分隔条、视图切换、选区/片段检查器与画布联动
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { Clip, Project, Span, Timeline, Track } from "../lib/api";
import { duration } from "../lib/format";
import type { ProjectHandle } from "../lib/useProject";
import { ClipInspector } from "./ClipInspector";
import { IconMaximize, IconPlay } from "./Icons";
import { TimelineCanvas, type ViewMode } from "./TimelineCanvas";
import { TrackHeaders } from "./TrackHeaders";

interface Props {
	project: Project;
	timeline: Timeline;
	height: number;
	splitting: boolean;
	mode: ViewMode;
	pps: number;
	fitSignal: number;
	follow: boolean;
	selection: Span | null;
	selectedClip: string | null;
	clipInfo: { track: Track; clip: Clip } | null;
	commit: ProjectHandle["commit"];
	onStartResize: (event: React.MouseEvent) => void;
	onResetHeight: () => void;
	onMode: (mode: ViewMode) => void;
	onFollow: (follow: boolean) => void;
	onPps: (pps: number) => void;
	onFit: () => void;
	onSelection: (span: Span | null) => void;
	onSelectedClip: (id: string | null) => void;
	onCutSelection: () => void;
	onRestoreSelection: () => void;
	onPlaySelection: () => void;
	onSplitClip: () => void;
	onDeleteClip: () => void;
	onSeek: (output: number) => void;
	onRestoreCut: (span: Span) => void;
	onTranscribe: (trackId: string) => void;
	onEnhance: (trackId: string) => void;
	onImportMusic: (trackId?: string) => void;
	onAlignClap?: () => void;
}

export function EditorTimeline({
	project,
	timeline,
	height,
	splitting,
	mode,
	pps,
	fitSignal,
	follow,
	selection,
	selectedClip,
	clipInfo,
	commit,
	onStartResize,
	onResetHeight,
	onMode,
	onFollow,
	onPps,
	onFit,
	onSelection,
	onSelectedClip,
	onCutSelection,
	onRestoreSelection,
	onPlaySelection,
	onSplitClip,
	onDeleteClip,
	onSeek,
	onRestoreCut,
	onTranscribe,
	onEnhance,
	onImportMusic,
	onAlignClap,
}: Props) {
	return (
		<>
			<div
				className={`timeline-splitter ${splitting ? "dragging" : ""}`}
				onMouseDown={onStartResize}
				onDoubleClick={onResetHeight}
				title="上下拖动调整时间线高度 · 双击重置"
			/>
			<section className="timeline-panel" style={{ height }}>
				<div className="timeline-toolbar">
					<div className="segmented" role="group" aria-label="时间线视图">
						<button type="button" className={mode === "edited" ? "active" : ""} onClick={() => onMode("edited")}>
							剪辑后
						</button>
						<button type="button" className={mode === "original" ? "active" : ""} onClick={() => onMode("original")}>
							原始录音
						</button>
					</div>
					<label className="inline small-text">
						<input type="checkbox" checked={follow} onChange={(event) => onFollow(event.target.checked)} />
						跟随播放
					</label>
					<label className="inline zoom small-text">
						缩放
						<input
							type="range"
							min={Math.log(2)}
							max={Math.log(400)}
							step={0.01}
							value={Math.log(pps)}
							onChange={(event) => onPps(Math.exp(Number(event.target.value)))}
						/>
					</label>
					<button type="button" className="ghost small icon-btn" onClick={onFit} title="缩放时间线以适应整个节目 (⌘0)">
						<IconMaximize size={12} /> 适合窗口
					</button>
					{selection && (
						<div className="selection-actions">
							<span className="muted small-text">选区 {duration(selection.end - selection.start)}</span>
							<button type="button" className="primary small" onClick={onCutSelection}>
								剪掉 (⌫)
							</button>
							<button type="button" className="secondary small" onClick={onRestoreSelection}>
								恢复
							</button>
							<button type="button" className="secondary small icon-btn" onClick={onPlaySelection}>
								<IconPlay size={11} /> 试听
							</button>
						</div>
					)}
					{clipInfo && (
						<ClipInspector
							project={project}
							track={clipInfo.track}
							clip={clipInfo.clip}
							commit={commit}
							onSplit={onSplitClip}
							onDelete={onDeleteClip}
						/>
					)}
					<div className="spacer" />
					<span className="muted small-text">⌘滚轮缩放 · ⇧滚轮平移 · 点红色标尺恢复剪辑</span>
				</div>
				<div className="timeline-body">
					<TrackHeaders
						project={project}
						commit={commit}
						onTranscribe={onTranscribe}
						onEnhance={onEnhance}
						onImportMusic={onImportMusic}
						onAlignClap={onAlignClap}
					/>
					{project.tracks.length > 0 ? (
						<TimelineCanvas
							project={project}
							timeline={timeline}
							mode={mode}
							pps={pps}
							setPps={onPps}
							fitSignal={fitSignal}
							selection={selection}
							setSelection={onSelection}
							selectedClip={selectedClip}
							setSelectedClip={onSelectedClip}
							onSeek={onSeek}
							commit={commit}
							follow={follow}
							onRestoreCut={onRestoreCut}
						/>
					) : (
						<div className="timeline-empty muted">还没有音轨，可拖入音频文件或点击上方「录音」</div>
					)}
				</div>
			</section>
		</>
	);
}
