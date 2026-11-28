/**
 * [INPUT]: 依赖 lib/api、lib/useProject、Icons 与 TimelineCanvas 布局常量
 * [OUTPUT]: 导出 TrackHeaders 组件：新建音轨、每行的命名、● 录到这一行、静音、音量、⋯ 菜单（插入音频、转写、声音处理、对齐微调、排序、删除）
 * [POS]: 时间线左侧控制区，与 TimelineCanvas 按高度逐行对齐；音轨色用名称前的小圆点表达，不用侧边竖条，菜单含按拍手自动对齐入口。
 *        点人声轨的空白处 = 选中这条轨，右侧「声音」页定位到这位说话人的卡片（先选中、再处理）。不提供独奏与声像
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect, useRef, useState } from "react";
import type { Project, Take, Track, TrackKind } from "../lib/api";
import { type MenuAction, popupNativeMenu } from "../lib/nativeMenu";
import { blankTrack } from "../lib/tracks";
import type { QuickRecording } from "../lib/useQuickRecord";
import type { ProjectHandle } from "../lib/useProject";
import { IconMic, IconMore, IconMusic, IconPlus, IconVolume, IconVolumeOff } from "./Icons";
import { laneHeight, RULER, trackColor } from "./TimelineCanvas";

interface Props {
	project: Project;
	commit: ProjectHandle["commit"];
	onTranscribe: (trackId: string) => void;
	/** 选中一条人声轨：右侧打开「声音」页并定位到它 */
	onEnhance: (trackId: string) => void;
	selectedTrackId?: string | null;
	/** 从播放头录进这一行（再点停止）；不离开剪辑台 */
	onRecordInto: (trackId: string) => void;
	/** 选音频文件，放进这一行的播放头处 */
	onInsertAudio: (trackId: string) => void;
	/** 正在录的这一段：对应行的 ● 变成停止 */
	liveRecording: QuickRecording | null;
	/** 录音没指定行时落到的行 */
	recordRowId: string | null;
	onImportMusic: (trackId?: string) => void;
	onAlignClap?: () => void;
}

/** DOM 菜单（只在没有原生菜单的浏览器开发环境出现）：固定定位在按钮旁，放不下就往上翻 */
function Menu({
	label,
	anchor,
	onClose,
	actions,
}: {
	label: string;
	anchor: DOMRect;
	onClose: () => void;
	actions: MenuAction[];
}) {
	const ref = useRef<HTMLDivElement>(null);
	const [top, setTop] = useState(anchor.bottom + 4);
	useEffect(() => {
		const height = ref.current?.offsetHeight ?? 0;
		if (anchor.bottom + 4 + height > window.innerHeight - 8) setTop(Math.max(8, anchor.top - height - 4));
	}, [anchor]);
	useEffect(() => {
		const close = (event: MouseEvent) => {
			if (ref.current && !ref.current.contains(event.target as Node)) onClose();
		};
		window.addEventListener("mousedown", close);
		return () => window.removeEventListener("mousedown", close);
	}, [onClose]);
	return (
		<div className="menu menu-floating" ref={ref} role="menu" aria-label={label} style={{ top, left: anchor.left }}>
			{actions.map((action) => (
				<button
					key={action.label}
					type="button"
					role="menuitem"
					className={action.danger ? "danger" : undefined}
					onClick={() => {
						onClose();
						action.run();
					}}
				>
					{action.label}
				</button>
			))}
		</div>
	);
}

/** 人声行第二行的状态：几段、处理与转写进度，用人话说 */
function voiceStatus(project: Project, track: Track): string {
	if (track.voiceClips.length === 0) return "空行";
	const takes = track.voiceClips
		.map((clip) => project.takes.find((take) => take.id === clip.take))
		.filter((take): take is Take => Boolean(take));
	const parts = [`${track.voiceClips.length} 段`];
	if (takes.every((take) => take.enhancedAsset)) parts.push(track.useEnhanced ? "已处理" : "成片用原声");
	else parts.push("未处理");
	if (takes.some((take) => take.words.length > 0)) parts.push("已转写");
	return parts.join(" · ");
}

/** 整行人声片段一起挪（多轨对齐微调） */
function shiftRow(track: Track, delta: number): Track {
	const earliest = Math.min(...track.voiceClips.map((clip) => clip.start));
	const by = Math.max(-earliest, delta);
	return { ...track, voiceClips: track.voiceClips.map((clip) => ({ ...clip, start: clip.start + by })) };
}

export function TrackHeaders({
	project,
	commit,
	onTranscribe,
	onEnhance,
	selectedTrackId,
	onImportMusic,
	onAlignClap,
	onRecordInto,
	onInsertAudio,
	liveRecording,
	recordRowId,
}: Props) {
	const [menu, setMenu] = useState<{ trackId: string; anchor: DOMRect } | null>(null);
	/** 先弹原生菜单（不会被裁切）；浏览器开发环境退回 DOM 菜单 */
	const openMenu = async (trackId: string, anchor: DOMRect, actions: MenuAction[]) => {
		if (!(await popupNativeMenu(actions))) setMenu({ trackId, anchor });
	};
	const [adding, setAdding] = useState(false);
	const multiVoice = project.tracks.filter((track) => track.kind === "voice" && track.voiceClips.length > 0).length >= 2;
	const addTrack = (kind: TrackKind) => {
		setAdding(false);
		commit({ ...project, tracks: [...project.tracks, blankTrack(project, kind)] });
	};
	const change = (trackId: string, patch: Partial<Track>, coalesce?: string) =>
		commit(
			{ ...project, tracks: project.tracks.map((track) => (track.id === trackId ? { ...track, ...patch } : track)) },
			coalesce ? { coalesce: `${coalesce}:${trackId}` } : undefined,
		);
	const remove = (trackId: string) =>
		commit({ ...project, tracks: project.tracks.filter((track) => track.id !== trackId) });
	const move = (trackId: string, delta: number) => {
		const index = project.tracks.findIndex((track) => track.id === trackId);
		const target = index + delta;
		if (target < 0 || target >= project.tracks.length) return;
		const tracks = [...project.tracks];
		[tracks[index], tracks[target]] = [tracks[target], tracks[index]];
		commit({ ...project, tracks });
	};

	return (
		<div className="track-headers">
			<div className="ruler-corner" style={{ height: RULER }}>
				<span>音轨 ({project.tracks.length})</span>
				<div className="menu-anchor">
					<button
						type="button"
						className="ghost small icon-btn"
						style={{ padding: "1px 6px" }}
						aria-expanded={adding}
						title="新建一行人声或音乐"
						onClick={() => setAdding((value) => !value)}
					>
						<IconPlus size={12} /> 新建音轨
					</button>
					{adding && (
						<div className="menu" role="menu" aria-label="新建音轨">
							<button type="button" role="menuitem" onClick={() => addTrack("voice")}>
								<IconMic size={12} /> 人声轨（可在里面录音）
							</button>
							<button type="button" role="menuitem" onClick={() => addTrack("music")}>
								<IconMusic size={12} /> 音乐轨
							</button>
						</div>
					)}
				</div>
			</div>
			{project.tracks.map((track) => {
				const color = trackColor(project, track);
				const voice = track.kind === "voice";
				// ⋯ 只放不常用的；录音与插入在按钮与工具条上
				const actions: MenuAction[] = voice
					? [
							{ label: "插入音频到这一行…", run: () => onInsertAudio(track.id) },
							{ label: "转写这一行", run: () => onTranscribe(track.id) },
							{ label: "声音处理…", run: () => onEnhance(track.id) },
							...(multiVoice && onAlignClap ? [{ label: "按拍手自动对齐（多轨同步）", run: onAlignClap }] : []),
							...(track.voiceClips.length > 0
								? [
										{ label: "整行提前 0.05 秒（多轨对齐）", run: () => change(track.id, shiftRow(track, -0.05)) },
										{ label: "整行延后 0.05 秒（多轨对齐）", run: () => change(track.id, shiftRow(track, 0.05)) },
									]
								: []),
						]
					: [
							{ label: "插入音乐到这一行…", run: () => onImportMusic(track.id) },
							{ label: track.duck ? "关闭人声闪避" : "开启人声闪避", run: () => change(track.id, { duck: !track.duck }) },
						];
				actions.push(
					{ label: "上移", run: () => move(track.id, -1) },
					{ label: "下移", run: () => move(track.id, 1) },
					{ label: "删除这一行", run: () => remove(track.id), danger: true },
				);
				const live = liveRecording && (liveRecording.trackId ?? recordRowId) === track.id;
				return (
					<div
						key={track.id}
						className={`track-header ${voice && selectedTrackId === track.id ? "selected" : ""} ${live ? "recording" : ""}`}
						style={{ height: laneHeight(track) }}
						onContextMenu={(event) => {
							event.preventDefault();
							void openMenu(track.id, new DOMRect(event.clientX, event.clientY, 0, 0), actions);
						}}
						onClick={(event) => {
							if (!voice) return;
							const target = event.target as HTMLElement;
							if (target.closest("input, button, .menu")) return;
							onEnhance(track.id);
						}}
					>
						<div className="th-row">
							<span className="th-dot" style={{ background: color }} aria-hidden />
							<input
								className="th-name"
								value={track.name}
								aria-label="音轨名称"
								onChange={(event) => change(track.id, { name: event.target.value }, "name")}
							/>
							{voice && (
								<button
									type="button"
									className={`toggle icon th-record ${live ? "on" : ""}`}
									aria-pressed={Boolean(live)}
									aria-label={live ? "停止录音" : "从播放头录进这一行"}
									title={live ? "停止录音（再点一次、空格或 Esc）" : "从播放头录进这一行"}
									disabled={Boolean(liveRecording) && !live}
									onClick={() => onRecordInto(track.id)}
								>
									<span className="th-record-dot" aria-hidden />
								</button>
							)}
							<button
								type="button"
								className={`toggle icon ${track.muted ? "on mute" : ""}`}
								aria-pressed={track.muted}
								aria-label={track.muted ? "取消静音" : "静音"}
								title={track.muted ? "已静音，点一下恢复" : "静音这条轨"}
								onClick={() => change(track.id, { muted: !track.muted })}
							>
								{track.muted ? <IconVolumeOff size={14} /> : <IconVolume size={14} />}
							</button>
							<button
								type="button"
								className="toggle"
								aria-label="更多操作"
								aria-expanded={menu?.trackId === track.id}
								onClick={(event) => void openMenu(track.id, event.currentTarget.getBoundingClientRect(), actions)}
							>
								<IconMore size={13} />
							</button>
							{menu?.trackId === track.id && (
								<Menu label={`${track.name} 操作`} anchor={menu.anchor} onClose={() => setMenu(null)} actions={actions} />
							)}
						</div>
						<label className="th-row th-slider">
							<span>音量</span>
							<input
								type="range"
								min={-30}
								max={12}
								step={0.5}
								value={track.gainDb}
								onChange={(event) => change(track.id, { gainDb: Number(event.target.value) }, "gain")}
								onDoubleClick={() => change(track.id, { gainDb: 0 })}
							/>
							<span className="value">
								{track.gainDb > 0 ? "+" : ""}
								{track.gainDb.toFixed(1)}
							</span>
						</label>
						{voice && <div className="th-row th-status muted">{voiceStatus(project, track)}</div>}
					</div>
				);
			})}
		</div>
	);
}
