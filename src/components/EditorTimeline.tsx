/**
 * [INPUT]: 依赖 lib/{api,format,timelineClips,useProject,voiceClips}、TrackHeaders、TimelineCanvas 与 Icons；依赖 ui/ 的 Slider、Switch
 * [OUTPUT]: 导出 EditorTimeline 可拖拽高度的多轨时间线面板组件
 * [POS]: Editor 底部波形工作区，封装高度分隔条、剪辑工具条（拆分 (S/⇧S)、向左裁 (Q)、向右裁 (W)、静音 (E)、删除/合拢空档 (⌫)、拖动吸附与自动补位开关、＋ 插入音频；录音中显示计时与停止）、纯图标缩放簇（缩小/滑杆/放大/适合窗口）、选区动作（含切出 (S)）与画布联动；片段属性在右侧检查器；把 Editor 选中的人声轨转交给音轨头高亮
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { Project, Span, Timeline } from "../lib/api";
import { clock, duration } from "../lib/format";
import type { SelectedClip, TimelineGap } from "../lib/timelineClips";
import type { ProjectHandle } from "../lib/useProject";
import type { QuickRecording } from "../lib/useQuickRecord";
import type { TrimSide } from "../lib/voiceClips";
import { Slider } from "../ui/Slider";
import { Switch } from "../ui/Switch";
import { IconMagnet, IconMaximize, IconPlay, IconPlus, IconRipple, IconScissors, IconTrash, IconTrimLeft, IconTrimRight, IconVolumeOff, IconZoomIn, IconZoomOut } from "./Icons";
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
	snap: boolean;
	ripple: boolean;
	selection: Span | null;
	selectedClips: SelectedClip[];
	selectedGap: TimelineGap | null;
	onSelectClips: (clips: SelectedClip[]) => void;
	onSelectGap: (gap: TimelineGap | null) => void;
	onCloseGap: () => void;
	onSplit: (forceAll?: boolean) => void;
	onSplitSelection: () => void;
	onTrim: (side: TrimSide) => void;
	onToggleMuteClips: () => void;
	onDeleteClips: () => void;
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
	onFollow: (follow: boolean) => void;
	onToggleSnap: () => void;
	onToggleRipple: () => void;
	onPps: (pps: number) => void;
	onFit: () => void;
	onSelection: (span: Span | null) => void;
	onCutSelection: () => void;
	onRestoreSelection: () => void;
	onPlaySelection: () => void;
	onSeek: (output: number) => void;
	onRestoreCut: (span: Span) => void;
	onTranscribe: (trackId: string) => void;
	onEnhance: (trackId: string) => void;
	onFocusTrack?: (trackId: string) => void;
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
	snap,
	ripple,
	selection,
	selectedClips,
	selectedGap,
	onSelectClips,
	onSelectGap,
	onCloseGap,
	onSplit,
	onSplitSelection,
	onTrim,
	onToggleMuteClips,
	onDeleteClips,
	onRecordInto,
	onRecordGain,
	onInsertAudio,
	recordRowId,
	recording,
	liveRecording,
	commit,
	onStartResize,
	onResetHeight,
	onFollow,
	onToggleSnap,
	onToggleRipple,
	onPps,
	onFit,
	onSelection,
	onCutSelection,
	onRestoreSelection,
	onPlaySelection,
	onSeek,
	onRestoreCut,
	onTranscribe,
	onEnhance,
	onFocusTrack,
	selectedTrackId,
	onImportMusic,
	onAlignClap,
}: Props) {
	const hasUnlockedClips = project.tracks.some((t) => !t.locked && (t.voiceClips.length > 0 || t.clips.length > 0));
	const hasSelected = selectedClips.length > 0;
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
							disabled={!selection && !hasUnlockedClips}
							onClick={() => (selection ? onSplitSelection() : onSplit(false))}
							title={
								selection
									? "在时间选区两端各切一刀并选中截出片段 (S)"
									: hasSelected
										? "在播放头处拆分选中的片段（按 ⇧S 强切所有未锁定轨）"
										: "未选中片段时一刀切开播放头下所有未锁定音轨 (S)"
							}
						>
							<IconScissors size={14} /> {selection ? "切出" : hasSelected ? "拆分" : "全轨切"} <kbd className="tl-key">(S)</kbd>
						</button>
						<button
							type="button"
							className="ghost small icon-btn"
							disabled={!hasSelected}
							onClick={() => onTrim("left")}
							title="去掉选中片段在播放头之前的部分 (Q)"
						>
							<IconTrimLeft size={14} /> 向左裁 <kbd className="tl-key">(Q)</kbd>
						</button>
						<button
							type="button"
							className="ghost small icon-btn"
							disabled={!hasSelected}
							onClick={() => onTrim("right")}
							title="去掉选中片段在播放头之后的部分 (W)"
						>
							<IconTrimRight size={14} /> 向右裁 <kbd className="tl-key">(W)</kbd>
						</button>
						<button
							type="button"
							className="ghost small icon-btn"
							disabled={!hasSelected}
							onClick={onToggleMuteClips}
							title="静音 / 取消静音选中片段 (E)"
						>
							<IconVolumeOff size={14} /> 静音 <kbd className="tl-key">(E)</kbd>
						</button>
						<button
							type="button"
							className="ghost small icon-btn"
							disabled={!hasSelected && !selectedGap}
							onClick={() => (hasSelected ? onDeleteClips() : onCloseGap())}
							title={selectedGap && !hasSelected ? "合拢选中空档，后面片段往前接上 (⌫)" : ripple ? "删除选中片段并自动往前补位 (⌫)" : "删除选中片段 (⌫，按 ⇧⌫ 自动补位)"}
						>
							<IconTrash size={14} /> {selectedGap && !hasSelected ? "合拢空档" : "删除"} <kbd className="tl-key">(⌫)</kbd>
						</button>
						<span className="tl-tools-sep" aria-hidden />
						<button
							type="button"
							className={`ghost small icon-btn ${snap ? "active" : ""}`}
							aria-pressed={snap}
							onClick={onToggleSnap}
							title={snap ? "拖动对齐已开（拖动与裁剪边缘自动贴齐播放头和片段边；按住 ⌘ 临时关闭）" : "拖动对齐已关，点一下开启"}
						>
							<IconMagnet size={13} /> 吸附
						</button>
						<button
							type="button"
							className={`ghost small icon-btn ${ripple ? "active" : ""}`}
							aria-pressed={ripple}
							onClick={onToggleRipple}
							title={
								ripple
									? "自动补位已开（删掉或裁剪片段后，后面自动往前接上；未锁定人声轨同步防错位）"
									: "自动补位已关（删除原地留空；按 ⇧⌫ 可单次波纹删除补位）"
							}
						>
							<IconRipple size={13} /> 自动补位
						</button>
						<button type="button" className="ghost small icon-btn" onClick={() => onInsertAudio(recordRowId)} title="把音频文件插入到播放头处">
							<IconPlus size={14} /> 插入音频
						</button>
						{recording && (
							<button type="button" className="ghost small icon-btn tl-record on" onClick={() => onRecordInto(recordRowId)} title="停止录音">
								<span className="tl-record-dot" aria-hidden /> 停止 {clock(liveRecording?.elapsed ?? 0)} <kbd className="tl-key">(空格)</kbd>
							</button>
						)}
					</div>
					{selection && (
						<div className="selection-actions">
							<span className="muted small-text">选区 {duration(selection.end - selection.start)}</span>
							<button type="button" className="secondary small" onClick={onSplitSelection} title="在选区起点和终点对全部未锁定轨各切一刀并选中">
								切出 (S)
							</button>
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
					<div className="tl-right">
						{!selection && (
							<span className="muted small-text">
								{selectedClips.length > 1 ? `已选 ${selectedClips.length} 段` : "空白框选 · ⌘点选多段 · 标尺拉选区 · ⌘滚轮缩放"}
							</span>
						)}
						<Switch className="small-text" size="compact" checked={follow} onChange={onFollow} label="跟随播放" />
						<span className="tl-tools-sep" aria-hidden />
						<div className="tl-zoom" role="group" aria-label="时间线缩放">
							<button
								type="button"
								className="ghost small icon-btn tl-zoom-btn"
								onClick={() => onPps(Math.max(2, pps / 1.4))}
								title="缩小时间线 (-)"
								aria-label="缩小时间线"
							>
								<IconZoomOut size={13} />
							</button>
							<Slider
								className="tl-zoom-slider"
								min={Math.log(2)}
								max={Math.log(400)}
								step={0.01}
								value={Math.log(pps)}
								onChange={(value) => onPps(Math.exp(value))}
								title="缩放时间线 · ⌘滚轮"
								aria-label="缩放时间线"
							/>
							<button
								type="button"
								className="ghost small icon-btn tl-zoom-btn"
								onClick={() => onPps(Math.min(400, pps * 1.4))}
								title="放大时间线 (+)"
								aria-label="放大时间线"
							>
								<IconZoomIn size={13} />
							</button>
							<button
								type="button"
								className="ghost small icon-btn tl-zoom-btn"
								onClick={onFit}
								title="适合窗口 (⌘0)"
								aria-label="适合窗口"
							>
								<IconMaximize size={13} />
							</button>
						</div>
					</div>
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
							snap={snap}
							selection={selection}
							setSelection={onSelection}
							selectedClips={selectedClips}
							onSelectClips={onSelectClips}
							selectedGap={selectedGap}
							onSelectGap={onSelectGap}
							liveRecording={liveRecording}
							selectedTrackId={selectedTrackId}
							onSelectTrack={onFocusTrack ?? onEnhance}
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
