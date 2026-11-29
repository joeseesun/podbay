/**
 * [INPUT]: 依赖 lib/api 的 Project；依赖 lib/timelineClips 的 SelectedClip、isClipMuted、MUTE_DB、setClipsGain、toggleMuteClips；依赖 InspectorFields 与 Icons
 * [OUTPUT]: 导出 MultiClipInspector：多选片段（≥ 2 段）时的批量检查器
 * [POS]: 检查器「剪辑」页的多选面板，支持一次拆分、批量静音与统一调节音量
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { Project } from "../lib/api";
import { isClipMuted, MUTE_DB, type SelectedClip, setClipsGain, toggleMuteClips } from "../lib/timelineClips";
import type { ProjectHandle } from "../lib/useProject";
import { IconScissors, IconTrash, IconVolume, IconVolumeOff } from "./Icons";
import { InspectorTitle, Section, SliderField, ToggleField } from "./InspectorFields";

interface Props {
	project: Project;
	clips: SelectedClip[];
	voiceCount: number;
	musicCount: number;
	commit: ProjectHandle["commit"];
	onSplit: () => void;
	onDelete: () => void;
	onSelectTrack?: (trackId: string) => void;
}

export function MultiClipInspector({ project, clips, voiceCount, musicCount, commit, onSplit, onDelete, onSelectTrack }: Props) {
	const trackIds = [...new Set(clips.map((item) => item.trackId))];
	const singleTrack = trackIds.length === 1 ? project.tracks.find((t) => t.id === trackIds[0]) : undefined;
	const resolved = clips.flatMap((item) => {
		const track = project.tracks.find((t) => t.id === item.trackId);
		if (!track) return [];
		const found =
			item.kind === "voice"
				? track.voiceClips.find((c) => c.id === item.clipId)
				: track.clips.find((c) => c.id === item.clipId);
		return found ? [found] : [];
	});
	const allMuted = resolved.length > 0 && resolved.every(isClipMuted);
	const avgGain =
		resolved.length > 0
			? resolved.reduce((sum, item) => sum + (item.muted ? MUTE_DB : item.gainDb), 0) / resolved.length
			: 0;
	const parts: string[] = [];
	if (voiceCount > 0) parts.push(`${voiceCount} 段人声`);
	if (musicCount > 0) parts.push(`${musicCount} 段音乐`);

	return (
		<>
			<InspectorTitle
				title={`已选 ${clips.length} 个片段`}
				subtitle={parts.join(" · ") || undefined}
				actions={
					<>
						<button
							type="button"
							className={`ghost icon ${allMuted ? "active" : ""}`}
							onClick={() => commit(toggleMuteClips(project, clips).project, { coalesce: `multi-mute` })}
							title={allMuted ? "取消静音所选片段 (E)" : "静音所选片段 (E)"}
							aria-label={allMuted ? "取消静音" : "静音"}
						>
							{allMuted ? <IconVolumeOff size={15} /> : <IconVolume size={15} />}
						</button>
						<button type="button" className="ghost icon" onClick={onSplit} title="在播放头处一起拆分 (S)" aria-label="拆分">
							<IconScissors size={15} />
						</button>
						<button type="button" className="ghost icon danger" onClick={onDelete} title="删除所选片段 (⌫)" aria-label="删除">
							<IconTrash size={15} />
						</button>
					</>
				}
			/>
			<Section title="批量基础">
				<SliderField
					label="音量"
					value={allMuted ? MUTE_DB : avgGain}
					min={MUTE_DB}
					max={12}
					step={0.5}
					unit="dB"
					resetTo={0}
					minLabel="静音"
					onChange={(gainDb) => commit(setClipsGain(project, clips, gainDb), { coalesce: "multi-gain" })}
				/>
				<ToggleField
					label="静音所选片段"
					checked={allMuted}
					onChange={(next) => {
						if (next !== allMuted) commit(toggleMuteClips(project, clips).project, { coalesce: "multi-mute" });
					}}
				/>
				{singleTrack && onSelectTrack && (
					<button
						type="button"
						className="secondary small"
						onClick={() => onSelectTrack(singleTrack.id)}
						title="切换为整轨选中视图，一次性调节整条音轨的倍速、降噪与音量"
					>
						进入「{singleTrack.name}」整轨控制（倍速 / 降噪）
					</button>
				)}
			</Section>
		</>
	);
}
