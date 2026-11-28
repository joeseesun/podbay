/**
 * [INPUT]: 依赖 lib/{api,format,useProject,voiceClips}、QuickInputMenu、TrackHeaders、TimelineCanvas 与 Icons
 * [OUTPUT]: 导出 EditorTimeline 可拖拽高度的多轨时间线面板组件
 * [POS]: Editor 底部波形工作区，封装高度分隔条、剪辑工具条（拆分 (S)、向左裁 (Q)、向右裁 (W)、删除 (⌫)、＋ 插入音频；录音中显示计时与停止）、「原始录音 / 加工后」视图切换、视图切换、选区动作与画布联动；片段属性在右侧检查器；把 Editor 选中的人声轨转交给音轨头高亮
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { Clip, Project, Span, Take, Timeline, Track, VoiceClip } from "../lib/api";
import { clock, duration } from "../lib/format";
import type { QuickRecording } from "../lib/useQuickRecord";
import type { ClipRef, TrimSide } from "../lib/voiceClips";
import type { ProjectHandle } from "../lib/useProject";
import { IconMaximize, IconPlay, IconPlus, IconScissors, IconTrash, IconTrimLeft, IconTrimRight } from "./Icons";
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
	selectedVoiceClip: ClipRef | null;
	voiceClipInfo: { track: Track; clip: VoiceClip; take: Take } | null;
	onSelectedVoiceClip: (clip: ClipRef | null) => void;
	onSplitVoiceClip: () => void;
	/** Q / W：选中的片段裁到播放头，去掉前面或后面 */
	onTrim: (side: TrimSide) => void;
	onDeleteVoiceClip: () => void;
	/** 录进哪一行；null = 没有人声行，按音源名新建 */
	onRecordInto: (trackId: string | null) => void;
	/** 录音中改录音音量 */
	onRecordGain: (gainDb: number) => void;
	onInsertAudio: (trackId: string | null) => void;
	/** 工具条 ● 与 ＋ 作用的行：选中的行，没选就是第一位说话人 */
	recordRowId: string | null;
	/** 剪辑台里正在录音 */
	recording: boolean;
	/** 正在录的这一段：画布画红色增长块，音轨头 ● 闪烁 */
	liveRecording: QuickRecording | null;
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
	selectedTrackId?: string | null;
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
	selectedVoiceClip,
	voiceClipInfo,
	onSelectedVoiceClip,
	onSplitVoiceClip,
	onTrim,
	onDeleteVoiceClip,
	onRecordInto,
	onRecordGain,
	onInsertAudio,
	recordRowId,
	recording,
	liveRecording,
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
	selectedTrackId,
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
					<div className="tl-tools" role="toolbar" aria-label="剪辑工具">
						<button
							type="button"
							className="ghost small icon-btn"
							disabled={!clipInfo && !voiceClipInfo}
							onClick={voiceClipInfo ? onSplitVoiceClip : onSplitClip}
							title="在播放头处把选中的片段拆成两段"
						>
							<IconScissors size={14} /> 拆分 <kbd className="tl-key">(S)</kbd>
						</button>
						<button
							type="button"
							className="ghost small icon-btn"
							disabled={!clipInfo && !voiceClipInfo}
							onClick={() => onTrim("left")}
							title="去掉选中片段在播放头之前的部分"
						>
							<IconTrimLeft size={14} /> 向左裁 <kbd className="tl-key">(Q)</kbd>
						</button>
						<button
							type="button"
							className="ghost small icon-btn"
							disabled={!clipInfo && !voiceClipInfo}
							onClick={() => onTrim("right")}
							title="去掉选中片段在播放头之后的部分"
						>
							<IconTrimRight size={14} /> 向右裁 <kbd className="tl-key">(W)</kbd>
						</button>
						<button
							type="button"
							className="ghost small icon-btn"
							disabled={!clipInfo && !voiceClipInfo}
							onClick={voiceClipInfo ? onDeleteVoiceClip : onDeleteClip}
							title="删除选中的片段"
						>
							<IconTrash size={14} /> 删除 <kbd className="tl-key">(⌫)</kbd>
						</button>
						<span className="tl-tools-sep" aria-hidden />
						<button type="button" className="ghost small icon-btn" onClick={() => onInsertAudio(recordRowId)} title="把音频文件插入到播放头处">
							<IconPlus size={14} /> 插入音频
						</button>
						{/* 录音从每条音轨的 ● 开始；这里只在录的时候显示计时和停止 */}
						{recording && (
							<button type="button" className="ghost small icon-btn tl-record on" onClick={() => onRecordInto(recordRowId)} title="停止录音">
								<span className="tl-record-dot" aria-hidden /> 停止 {clock(liveRecording?.elapsed ?? 0)} <kbd className="tl-key">(空格)</kbd>
							</button>
						)}
					</div>
					<div className="segmented" role="group" aria-label="时间线视图">
						<button
							type="button"
							className={mode === "original" ? "active" : ""}
							onClick={() => onMode("original")}
							title="按录音时间排开，看得到每一段原始录音"
						>
							原始录音
						</button>
						<button
							type="button"
							className={mode === "edited" ? "active" : ""}
							onClick={() => onMode("edited")}
							title="剪掉口误和停顿、做过声音处理之后的样子"
						>
							加工后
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
					<div className="spacer" />
					{!selection && <span className="muted small-text">点片段选中 · 拖两端裁剪 · ⌘滚轮缩放</span>}
				</div>
				<div className="timeline-body">
					<TrackHeaders
						project={project}
						commit={commit}
						onTranscribe={onTranscribe}
						onEnhance={onEnhance}
						selectedTrackId={selectedTrackId}
						onImportMusic={onImportMusic}
						onAlignClap={onAlignClap}
						onRecordInto={onRecordInto}
						onInsertAudio={onInsertAudio}
						liveRecording={liveRecording}
						recordRowId={recordRowId}
						onRecordGain={onRecordGain}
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
							selectedVoiceClip={selectedVoiceClip}
							setSelectedVoiceClip={onSelectedVoiceClip}
							liveRecording={liveRecording}
							selectedTrackId={selectedTrackId}
							onSelectTrack={onEnhance}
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
