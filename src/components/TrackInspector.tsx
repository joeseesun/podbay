/**
 * [INPUT]: 依赖 react；依赖 lib/{api,format,stores,timeline,timelineClips,useProject}；依赖 VoicePanel（VoiceCompare、VoiceCard）、InspectorFields 与 Icons
 * [OUTPUT]: 导出 TrackInspector：选中整条音轨时的一体化检查器（整轨倍速 + 降噪/人声隔离 + 基础音量/静音/闪避）
 * [POS]: 检查器「整轨」视图：点击音轨头后打开，把跨片段批量操作（倍速不变调、背景音强力清除、同步到全部人声轨与整轨静音/音量）收敛到一屏之内
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { Project, Track } from "../lib/api";
import { duration } from "../lib/format";
import { runningTask, tasks, useStore } from "../lib/stores";
import { clipLength, trackSpeed } from "../lib/timeline";
import { MUTE_DB, setAllVoiceTracksSpeed, setTrackSpeed } from "../lib/timelineClips";
import type { ProjectHandle } from "../lib/useProject";
import { IconLock, IconTrash, IconUnlock, IconVolume, IconVolumeOff } from "./Icons";
import { InspectorTitle, Section, SliderField, ToggleField } from "./InspectorFields";
import { VoiceCard } from "./VoicePanel";

const SPEED_PRESETS = [0.75, 1, 1.15, 1.25, 1.5, 2];

interface Props {
	project: Project;
	track: Track;
	commit: ProjectHandle["commit"];
	onDeleteSelected: () => void;
	onError: (error: unknown) => void;
}

export function TrackInspector({ project, track, commit, onDeleteSelected, onError }: Props) {
	useStore(tasks);
	const speed = trackSpeed(track);
	const locked = Boolean(track.locked);
	const speedBusy = Boolean(runningTask(project.id, "speed", track.id));
	const clipCount = track.voiceClips.length + track.clips.length;
	const voiceTracksCount = project.tracks.filter((t) => !t.locked && t.voiceClips.length > 0).length;

	const rawDuration =
		track.voiceClips.reduce((sum, c) => sum + Math.max(0, c.sourceOut - c.sourceIn), 0) +
		track.clips.reduce((sum, c) => sum + Math.max(0, c.sourceOut - c.sourceIn), 0);
	const effectiveDuration =
		track.voiceClips.reduce((sum, c) => sum + clipLength(c, speed), 0) +
		track.clips.reduce((sum, c) => sum + Math.max(0, c.sourceOut - c.sourceIn) / speed, 0);

	const patchTrack = (patch: Partial<Track>, coalesce?: string) =>
		commit(
			{ ...project, tracks: project.tracks.map((item) => (item.id === track.id ? { ...item, ...patch } : item)) },
			coalesce ? { coalesce } : undefined,
		);

	const applySpeed = (nextSpeed: number) => {
		commit(setTrackSpeed(project, track.id, nextSpeed), { coalesce: `track-speed-${track.id}` });
	};

	const subtitleParts = [`${clipCount} 个片段`];
	if (rawDuration > 0.05) {
		subtitleParts.push(speed !== 1 ? `${duration(rawDuration)} → ${duration(effectiveDuration)}` : duration(rawDuration));
	}
	if (track.muted || track.gainDb <= MUTE_DB) subtitleParts.push("已静音");
	if (locked) subtitleParts.push("已锁定");

	return (
		<>
			<InspectorTitle
				title={`${track.name} · 整条音轨`}
				subtitle={subtitleParts.join(" · ")}
				actions={
					<>
						<button
							type="button"
							className={`ghost icon ${track.muted ? "active" : ""}`}
							onClick={() => patchTrack({ muted: !track.muted }, `track-mute-${track.id}`)}
							title={track.muted ? "恢复整轨声音" : "静音整条音轨"}
							aria-label={track.muted ? "取消静音" : "静音整条音轨"}
						>
							{track.muted ? <IconVolumeOff size={15} /> : <IconVolume size={15} />}
						</button>
						<button
							type="button"
							className={`ghost icon ${locked ? "active" : ""}`}
							onClick={() => patchTrack({ locked: !locked }, `track-lock-${track.id}`)}
							title={locked ? "解锁音轨" : "锁定音轨"}
							aria-label={locked ? "解锁音轨" : "锁定音轨"}
						>
							{locked ? <IconLock size={14} /> : <IconUnlock size={14} />}
						</button>
						{!locked && clipCount > 0 && (
							<button type="button" className="ghost icon danger" onClick={onDeleteSelected} title="删除整轨所选片段 (⌫)" aria-label="删除">
								<IconTrash size={15} />
							</button>
						)}
					</>
				}
			/>

			<Section
				title="整轨倍速"
				aside={
					speedBusy ? (
						<span className="ins-status busy">变速渲染中…</span>
					) : speed !== 1 ? (
						<span className="ins-status done">{speed.toFixed(2).replace(/0$/, "")}x · 导出生效</span>
					) : null
				}
			>
				<div className="speed-presets" role="group" aria-label="常用倍速">
					{SPEED_PRESETS.map((preset) => {
						const active = Math.abs(preset - speed) < 0.015;
						return (
							<button
								key={preset}
								type="button"
								disabled={locked}
								className={active ? "active" : ""}
								onClick={() => applySpeed(preset)}
							>
								{preset}x
							</button>
						);
					})}
				</div>
				<SliderField
					label="倍率"
					value={speed}
					min={0.5}
					max={2}
					step={0.05}
					unit="x"
					digits={2}
					resetTo={1}
					title="变速不变调；不会改动原始录音和文稿时间戳，随时可恢复 1.0x"
					onChange={(val) => {
						if (!locked) applySpeed(val);
					}}
				/>
				{locked && <p className="muted small-text">音轨已锁定，解锁后可调整倍速。</p>}
				{!locked && voiceTracksCount >= 2 && track.voiceClips.length > 0 && (
					<button
						type="button"
						className="secondary small"
						onClick={() => commit(setAllVoiceTracksSpeed(project, speed))}
						title="让所有未锁定的人声轨保持完全一致的倍速，避免多轨说话错位"
					>
						同步 {speed.toFixed(2).replace(/0$/, "")}x 到全部 {voiceTracksCount} 条人声轨
					</button>
				)}
			</Section>

			{track.voiceClips.length > 0 && <VoiceCard project={project} track={track} commit={commit} onError={onError} hideVolume />}

			<Section title="整轨基础">
				<SliderField
					label="音量"
					value={track.muted ? MUTE_DB : track.gainDb}
					min={MUTE_DB}
					max={12}
					step={0.5}
					unit="dB"
					resetTo={0}
					minLabel="静音"
					onChange={(gainDb) => patchTrack({ gainDb, muted: gainDb <= MUTE_DB }, `track-gain-${track.id}`)}
				/>
				<ToggleField
					label="静音整条音轨"
					checked={track.muted || track.gainDb <= MUTE_DB}
					onChange={(muted) => patchTrack({ muted, gainDb: !muted && track.gainDb <= MUTE_DB ? 0 : track.gainDb }, `track-mute-${track.id}`)}
				/>
				{track.clips.length > 0 && (
					<ToggleField
						label="有人说话时压低音乐"
						checked={track.duck}
						onChange={(duck) => patchTrack({ duck }, `track-duck-${track.id}`)}
					/>
				)}
			</Section>
		</>
	);
}
