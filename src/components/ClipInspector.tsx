/**
 * [INPUT]: 依赖 lib/api 的 Clip/Project/Track、lib/format 的 clock、lib/useProject、InspectorFields 的字段原语与 Icons
 * [OUTPUT]: 导出 ClipInspector：选中音乐片段的标题（拆分、删除）、「基础」（音量、淡入、淡出）与「所在音轨」（说话时压低）
 * [POS]: 检查器「音乐片段」页，与 VoiceClipInspector 同一套字段版式。音乐片段的 start 是成片时间；淡入淡出上限取片段一半与 10 秒的较小值
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { Clip, Project, Track } from "../lib/api";
import { clock } from "../lib/format";
import { isClipMuted, MUTE_DB } from "../lib/timelineClips";
import type { ProjectHandle } from "../lib/useProject";
import { IconScissors, IconTrash, IconVolume, IconVolumeOff } from "./Icons";
import { InspectorTitle, Section, SliderField, ToggleField } from "./InspectorFields";

interface Props {
	project: Project;
	track: Track;
	clip: Clip;
	commit: ProjectHandle["commit"];
	onSplit: () => void;
	onDelete: () => void;
}

export function ClipInspector({ project, track, clip, commit, onSplit, onDelete }: Props) {
	const change = (patch: Partial<Clip>, key: string) =>
		commit(
			{
				...project,
				tracks: project.tracks.map((item) =>
					item.id === track.id ? { ...item, clips: item.clips.map((entry) => (entry.id === clip.id ? { ...entry, ...patch } : entry)) } : item,
				),
			},
			{ coalesce: `clip-${key}-${clip.id}` },
		);
	const changeTrack = (patch: Partial<Track>, key: string) =>
		commit({ ...project, tracks: project.tracks.map((item) => (item.id === track.id ? { ...item, ...patch } : item)) }, { coalesce: `track-${key}-${track.id}` });
	const length = clip.sourceOut - clip.sourceIn;
	const fadeMax = Math.max(0.1, Math.min(10, length / 2));
	const muted = isClipMuted(clip);
	const toggleMute = () => change({ muted: !muted, gainDb: muted && clip.gainDb <= MUTE_DB ? 0 : clip.gainDb }, "mute");
	return (
		<>
			<InspectorTitle
				title={clip.name || "音乐片段"}
				subtitle={`${clock(clip.start)} 起 · 长 ${length.toFixed(1)} 秒${muted ? " · 已静音" : ""}`}
				actions={
					<>
						<button
							type="button"
							className={`ghost icon ${muted ? "active" : ""}`}
							onClick={toggleMute}
							title={muted ? "取消静音此段 (E)" : "静音此段 (E)"}
							aria-label={muted ? "取消静音" : "静音"}
						>
							{muted ? <IconVolumeOff size={15} /> : <IconVolume size={15} />}
						</button>
						<button type="button" className="ghost icon" onClick={onSplit} title="在播放头处拆成两段 (S)" aria-label="拆分">
							<IconScissors size={15} />
						</button>
						<button type="button" className="ghost icon danger" onClick={onDelete} title="删除这一段 (⌫)" aria-label="删除">
							<IconTrash size={15} />
						</button>
					</>
				}
			/>
			<Section title="基础">
				<SliderField
					label="音量"
					value={clip.muted ? MUTE_DB : clip.gainDb}
					min={MUTE_DB}
					max={6}
					step={0.5}
					unit="dB"
					resetTo={0}
					minLabel="静音"
					onChange={(gainDb) => change({ gainDb, muted: gainDb <= MUTE_DB }, "gain")}
				/>
				<SliderField label="淡入" value={clip.fadeIn} min={0} max={fadeMax} step={0.1} unit="s" resetTo={0} onChange={(fadeIn) => change({ fadeIn }, "fadein")} />
				<SliderField label="淡出" value={clip.fadeOut} min={0} max={fadeMax} step={0.1} unit="s" resetTo={0} onChange={(fadeOut) => change({ fadeOut }, "fadeout")} />
			</Section>
			<Section title={`所在音轨 · ${track.name}`}>
				<ToggleField label="有人说话时压低音乐" checked={track.duck} onChange={(duck) => changeTrack({ duck }, "duck")} />
				<SliderField
					label="压低"
					value={track.duckDb}
					min={-30}
					max={-3}
					step={1}
					unit="dB"
					digits={0}
					resetTo={-14}
					disabled={!track.duck}
					onChange={(duckDb) => changeTrack({ duckDb }, "duckdb")}
				/>
			</Section>
		</>
	);
}
