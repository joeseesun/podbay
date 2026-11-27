/**
 * [INPUT]: 依赖 lib/api、lib/useProject、Icons 与 TimelineCanvas 布局常量
 * [OUTPUT]: 导出 TrackHeaders 组件，管理每条音轨的命名、静音/独奏、音量、声像、美化对比与对齐偏移
 * [POS]: 时间线左侧控制区，与 TimelineCanvas 按高度逐行对齐；音轨色用名称前的小圆点表达，不用侧边竖条，菜单含按拍手自动对齐入口
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect, useRef, useState } from "react";
import type { Project, Track } from "../lib/api";
import type { ProjectHandle } from "../lib/useProject";
import { IconMore, IconMusic } from "./Icons";
import { laneHeight, RULER, trackColor } from "./TimelineCanvas";

interface Props {
	project: Project;
	commit: ProjectHandle["commit"];
	onTranscribe: (trackId: string) => void;
	onEnhance: (trackId: string) => void;
	onImportMusic: (trackId?: string) => void;
	onAlignClap?: () => void;
}

function Menu({
	track,
	onClose,
	actions,
}: {
	track: Track;
	onClose: () => void;
	actions: Array<[string, () => void, boolean?]>;
}) {
	const ref = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const close = (event: MouseEvent) => {
			if (ref.current && !ref.current.contains(event.target as Node)) onClose();
		};
		window.addEventListener("mousedown", close);
		return () => window.removeEventListener("mousedown", close);
	}, [onClose]);
	return (
		<div className="menu" ref={ref} role="menu" aria-label={`${track.name} 操作`}>
			{actions.map(([label, action, danger]) => (
				<button
					key={label}
					type="button"
					role="menuitem"
					className={danger ? "danger" : undefined}
					onClick={() => {
						onClose();
						action();
					}}
				>
					{label}
				</button>
			))}
		</div>
	);
}

export function TrackHeaders({ project, commit, onTranscribe, onEnhance, onImportMusic, onAlignClap }: Props) {
	const [menu, setMenu] = useState<string | null>(null);
	const multiVoice = project.tracks.filter((track) => track.kind === "voice" && track.asset).length >= 2;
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
					title="导入背景音乐或音效"
					onClick={() => onImportMusic()}
				>
					<IconMusic size={12} />+ 音乐
				</button>
			</div>
			{project.tracks.map((track) => {
				const color = trackColor(project, track);
				const voice = track.kind === "voice";
				const actions: Array<[string, () => void, boolean?]> = voice
					? [
							["转写此轨", () => onTranscribe(track.id)],
							["Studio Sound 美化", () => onEnhance(track.id)],
							...(multiVoice && onAlignClap ? ([["按拍手自动对齐（多轨同步）", onAlignClap]] as Array<[string, () => void]>) : []),
							["提前 0.05 秒（多轨对齐）", () => change(track.id, { offset: Math.max(0, track.offset - 0.05) })],
							["延后 0.05 秒（多轨对齐）", () => change(track.id, { offset: track.offset + 0.05 })],
							...(track.offset > 0.001 ? ([["对齐偏移归零", () => change(track.id, { offset: 0 })]] as Array<[string, () => void]>) : []),
						]
					: [
							["导入音乐到此轨", () => onImportMusic(track.id)],
							[track.duck ? "关闭人声闪避" : "开启人声闪避", () => change(track.id, { duck: !track.duck })],
						];
				actions.push(
					["上移音轨", () => move(track.id, -1)],
					["下移音轨", () => move(track.id, 1)],
					["删除音轨", () => remove(track.id), true],
				);
				return (
					<div key={track.id} className="track-header" style={{ height: laneHeight(track) }}>
						<div className="th-row">
							<span className="th-dot" style={{ background: color }} aria-hidden />
							<input
								className="th-name"
								value={track.name}
								aria-label="音轨名称"
								onChange={(event) => change(track.id, { name: event.target.value }, "name")}
							/>
							<button
								type="button"
								className={`toggle ${track.muted ? "on mute" : ""}`}
								aria-pressed={track.muted}
								title="静音 (Mute)"
								onClick={() => change(track.id, { muted: !track.muted })}
							>
								M
							</button>
							<button
								type="button"
								className={`toggle ${track.solo ? "on solo" : ""}`}
								aria-pressed={track.solo}
								title="独奏 (Solo)"
								onClick={() => change(track.id, { solo: !track.solo })}
							>
								S
							</button>
							<div className="menu-anchor">
								<button
									type="button"
									className="toggle"
									aria-label="更多操作"
									aria-expanded={menu === track.id}
									onClick={() => setMenu(menu === track.id ? null : track.id)}
								>
									<IconMore size={13} />
								</button>
								{menu === track.id && <Menu track={track} onClose={() => setMenu(null)} actions={actions} />}
							</div>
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
						{voice && (
							<div className="th-row th-slider">
								<span>声像</span>
								<input
									type="range"
									min={-1}
									max={1}
									step={0.05}
									value={track.pan}
									aria-label="声像"
									onChange={(event) => change(track.id, { pan: Number(event.target.value) }, "pan")}
									onDoubleClick={() => change(track.id, { pan: 0 })}
								/>
								{track.enhancedAsset ? (
									<button
										type="button"
										className={`chip ${track.useEnhanced ? "active" : ""}`}
										title="切换美化 / 原声对比"
										onClick={() => change(track.id, { useEnhanced: !track.useEnhanced })}
									>
										{track.useEnhanced ? "美化" : "原声"}
									</button>
								) : track.offset > 0.001 ? (
									<span className="value muted" title="音轨起始偏移">
										+{track.offset.toFixed(2)}s
									</span>
								) : (
									<span className="value muted">{track.words.length > 0 ? "已转写" : ""}</span>
								)}
							</div>
						)}
					</div>
				);
			})}
		</div>
	);
}
