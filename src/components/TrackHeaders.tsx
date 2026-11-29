/**
 * [INPUT]: 依赖 lib/api、lib/useProject、InputPopover、Icons 与 TimelineCanvas 布局常量；依赖 ui/ 的 Slider
 * [OUTPUT]: 导出 TrackHeaders 组件：新建音轨（不分人声音乐）、每行的命名、● 录到这一行（右键 ● 选补录用的麦）、静音、音量、⋯ 菜单（补录用的麦、插入人声音频、插入音乐、转写、声音处理、闪避、对齐微调、排序、删除）
 * [POS]: 时间线左侧控制区，与 TimelineCanvas 按高度逐行对齐；音轨色用名称前的小圆点表达，不用侧边竖条，菜单含按拍手自动对齐入口。
 *        点人声轨的空白处 = 选中这条轨，右侧「声音」页定位到这位说话人的卡片（先选中、再处理）。不提供独奏与声像
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect, useRef, useState } from "react";
import type { Project, Take, Track } from "../lib/api";
import { type MenuAction, popupNativeMenu } from "../lib/nativeMenu";
import { blankTrack } from "../lib/tracks";
import { trackSpeed } from "../lib/timeline";
import type { QuickRecording } from "../lib/useQuickRecord";
import type { ProjectHandle } from "../lib/useProject";
import { InputPopover } from "./InputPopover";
import { IconLock, IconMore, IconPlus, IconUnlock, IconVolume, IconVolumeOff } from "./Icons";
import { MUTE_DB } from "../lib/timelineClips";
import { laneHeight, RULER, trackColor } from "./TimelineCanvas";
import { Slider } from "../ui/Slider";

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
	/** 录音中改录音音量 */
	onRecordGain: (gainDb: number) => void;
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

/** 每行第二行的状态：几段录音（处理、转写进度）与几段音乐，用人话说 */
function rowStatus(project: Project, track: Track): string {
	const speed = trackSpeed(track);
	const speedBadge = speed !== 1 ? `${speed.toFixed(2).replace(/0$/, "")}x` : "";
	const music = track.clips.length > 0 ? `${track.clips.length} 段音乐` : "";
	if (track.voiceClips.length === 0) return [music || "空行 · 点 ● 录音", speedBadge].filter(Boolean).join(" · ");
	return [voiceStatus(project, track), music, speedBadge].filter(Boolean).join(" · ");
}

function voiceStatus(project: Project, track: Track): string {
	const takes = track.voiceClips
		.map((clip) => project.takes.find((take) => take.id === clip.take))
		.filter((take): take is Take => Boolean(take));
	const parts = [`${track.voiceClips.length} 段`];
	if (takes.every((take) => take.enhancedAsset)) parts.push(track.useEnhanced ? "已处理" : "成片用原声");
	else parts.push("未处理");
	if (takes.some((take) => take.words.length > 0)) parts.push("已转写");
	return parts.join(" · ");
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
	onRecordGain,
}: Props) {
	const [menu, setMenu] = useState<{ trackId: string; anchor: DOMRect } | null>(null);
	/** 哪一行在看「补录用的麦」弹层，贴在那一行音轨头右边 */
	const [inputFor, setInputFor] = useState<{ trackId: string; anchor: DOMRect } | null>(null);
	const rows = useRef(new Map<string, HTMLDivElement>());
	const openInput = (trackId: string) => {
		const anchor = rows.current.get(trackId)?.getBoundingClientRect();
		if (anchor) setInputFor({ trackId, anchor });
	};
	/** 先弹原生菜单（不会被裁切）；浏览器开发环境退回 DOM 菜单 */
	const openMenu = async (trackId: string, anchor: DOMRect, actions: MenuAction[], above = false) => {
		if (!(await popupNativeMenu(actions, above ? anchor : undefined))) setMenu({ trackId, anchor });
	};
	const multiVoice = project.tracks.filter((track) => track.voiceClips.length > 0).length >= 2;
	const addTrack = () => commit({ ...project, tracks: [...project.tracks, blankTrack(project)] });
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
				<button
					type="button"
					className="ghost small icon-btn"
					style={{ padding: "1px 6px" }}
					title="新建一条音轨：可以录音，也可以放音频和音乐"
					onClick={addTrack}
				>
					<IconPlus size={12} /> 新建音轨
				</button>
			</div>
			{project.tracks.map((track) => {
				const color = trackColor(project, track);
				// 每一行都能录音、放人声音频和音乐；⋯ 只放不常用的，录音在 ● 上
				const voice = track.voiceClips.length > 0;
				const locked = Boolean(track.locked);
				// 只放常用、一看就懂的：放东西进来、转文字、调声音、锁定、排序、删除。录音在 ● 上
				const actions: MenuAction[] = [
					{ label: "选中整条音轨（调倍速 / 降噪）", run: () => onEnhance(track.id) },
					{ label: locked ? "解锁这条音轨" : "锁定这条音轨", run: () => change(track.id, { locked: !locked }) },
					{ label: "补录用的麦…", run: () => openInput(track.id) },
					{ label: "插入录音文件…", run: () => onInsertAudio(track.id) },
					{ label: "插入音乐或音效…", run: () => onImportMusic(track.id) },
					...(voice
						? [
								{ label: "转成文字", run: () => onTranscribe(track.id) },
								{ label: "降噪与音色…", run: () => onEnhance(track.id) },
								...(multiVoice && onAlignClap ? [{ label: "按拍手对齐多条录音", run: onAlignClap }] : []),
							]
						: []),
					...(track.clips.length > 0
						? [{ label: track.duck ? "有人说话时不再压低音乐" : "有人说话时压低音乐", run: () => change(track.id, { duck: !track.duck }) }]
						: []),
					{ label: "上移一条", run: () => move(track.id, -1) },
					{ label: "下移一条", run: () => move(track.id, 1) },
					...(locked ? [] : [{ label: "删除这条音轨", run: () => remove(track.id), danger: true }]),
				];
				const live = liveRecording && (liveRecording.trackId ?? recordRowId) === track.id;
				return (
					<div
						key={track.id}
						ref={(node) => {
							if (node) rows.current.set(track.id, node);
							else rows.current.delete(track.id);
						}}
						className={`track-header ${selectedTrackId === track.id ? "selected" : ""} ${locked ? "locked" : ""} ${live ? "recording" : ""}`}
						style={{ height: laneHeight(track) }}
						title="点击选中整条音轨（一键调节倍速、强力降噪与整轨音量）"
						onContextMenu={(event) => {
							event.preventDefault();
							void openMenu(track.id, new DOMRect(event.clientX, event.clientY, 0, 0), actions);
						}}
						onClick={(event) => {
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
								disabled={locked}
								aria-label="音轨名称"
								onChange={(event) => change(track.id, { name: event.target.value }, "name")}
							/>
							<button
								type="button"
								className={`toggle icon th-record ${live ? "on" : ""}`}
								aria-pressed={Boolean(live)}
								aria-label={live ? "停止录音" : "从播放头录进这条音轨"}
								title={live ? "停止录音（再点一次、空格或 Esc）；右键调录音音量" : "从播放头录进这条音轨；右键选补录用的麦"}
								disabled={locked || (Boolean(liveRecording) && !live)}
								onClick={() => onRecordInto(track.id)}
								onContextMenu={(event) => {
									event.preventDefault();
									event.stopPropagation();
									openInput(track.id);
								}}
							>
								<span className="th-record-dot" aria-hidden />
							</button>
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
								className={`toggle icon ${locked ? "on" : ""}`}
								aria-pressed={locked}
								aria-label={locked ? "解锁音轨" : "锁定音轨"}
								title={locked ? "已锁定（不受全轨拆分、框选或删除影响），点一下解锁" : "锁定这条音轨，防止全轨拆分或误删"}
								onClick={() => change(track.id, { locked: !locked })}
							>
								{locked ? <IconLock size={13} /> : <IconUnlock size={13} />}
							</button>
							<button
								type="button"
								className="toggle"
								aria-label="更多操作"
								aria-expanded={menu?.trackId === track.id}
								onClick={(event) => void openMenu(track.id, event.currentTarget.getBoundingClientRect(), actions, true)}
							>
								<IconMore size={13} />
							</button>
							{menu?.trackId === track.id && (
								<Menu label={`${track.name} 操作`} anchor={menu.anchor} onClose={() => setMenu(null)} actions={actions} />
							)}
							{inputFor?.trackId === track.id && (
								<InputPopover
									rowName={track.name}
									live={live ? (liveRecording?.source ?? null) : null}
									anchor={inputFor.anchor}
									onClose={() => setInputFor(null)}
									onLiveGain={onRecordGain}
								/>
							)}
						</div>
						<label className="th-row th-slider">
							<span>音量</span>
							<Slider min={MUTE_DB} max={12} step={0.5} value={Math.max(MUTE_DB, track.gainDb)} aria-label={`${track.name} 音量`} onChange={(gainDb) => change(track.id, { gainDb }, "gain")} onReset={() => change(track.id, { gainDb: 0 })} />
							<span className="value">
								{track.gainDb <= MUTE_DB ? "静音" : `${track.gainDb > 0 ? "+" : ""}${track.gainDb.toFixed(1)}`}
							</span>
						</label>
						<div className="th-row th-status muted">{rowStatus(project, track)}</div>
					</div>
				);
			})}
		</div>
	);
}
