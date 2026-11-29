/**
 * [INPUT]: 依赖 lib/api 的 Project/Take/Track/VoiceClip/PartSource、lib/voiceClips 的 patchClip/clipLabel、lib/format 的 clock、lib/useProject、
 *          InspectorFields 的字段原语与 Icons
 * [OUTPUT]: 导出 VoiceClipInspector：选中人声片段的标题（拆分、删除）、「基础」（音量、淡入、淡出）与「声音」（用哪一版）
 * [POS]: 检查器「人声片段」页的上半部分，下半部分是 Inspector 装配的整行声音处理。
 *        字段统一为「滑块 + 数值框」（参考剪映基础页）；淡入淡出上限取片段一半与 5 秒的较小值。改动经 patchClip 写回 Track.voiceClips
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { PartSource, Project, Take, Track, VoiceClip } from "../lib/api";
import { clock } from "../lib/format";
import { isClipMuted, MUTE_DB } from "../lib/timelineClips";
import type { ProjectHandle } from "../lib/useProject";
import { clipLabel, patchClip } from "../lib/voiceClips";
import { IconScissors, IconTrash, IconVolume, IconVolumeOff } from "./Icons";
import { ChoiceField, InspectorTitle, Section, SliderField } from "./InspectorFields";

interface Props {
	project: Project;
	track: Track;
	clip: VoiceClip;
	take: Take;
	commit: ProjectHandle["commit"];
	onSplit: () => void;
	onDelete: () => void;
}

const SOURCES: Array<{ id: PartSource; label: string; title: string }> = [
	{ id: "auto", label: "跟随整行", title: "和这一行的设置一致" },
	{ id: "enhanced", label: "处理后", title: "这一段用降噪美化后的声音" },
	{ id: "original", label: "原声", title: "这一段用原始录音（处理过度时用）" },
];

export function VoiceClipInspector({ project, track, clip, take, commit, onSplit, onDelete }: Props) {
	const change = (patch: Partial<VoiceClip>, key: string) =>
		commit(
			{ ...project, tracks: project.tracks.map((item) => (item.id === track.id ? patchClip(item, clip.id, patch) : item)) },
			{ coalesce: `vclip-${key}-${clip.id}` },
		);
	const length = clip.sourceOut - clip.sourceIn;
	const fadeMax = Math.max(0.1, Math.min(5, length / 2));
	const muted = isClipMuted(clip);
	const toggleMute = () => change({ muted: !muted, gainDb: muted && clip.gainDb <= MUTE_DB ? 0 : clip.gainDb }, "mute");
	return (
		<>
			<InspectorTitle
				title={`${track.name} · ${clipLabel(track, clip.id)}`}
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
					max={12}
					step={0.5}
					unit="dB"
					resetTo={0}
					minLabel="静音"
					onChange={(gainDb) => change({ gainDb, muted: gainDb <= MUTE_DB }, "gain")}
				/>
				<SliderField
					label="淡入"
					value={clip.fadeIn}
					min={0}
					max={fadeMax}
					step={0.1}
					unit="s"
					resetTo={0}
					title="开头从无声渐强到正常的时长"
					onChange={(fadeIn) => change({ fadeIn }, "fadein")}
				/>
				<SliderField
					label="淡出"
					value={clip.fadeOut}
					min={0}
					max={fadeMax}
					step={0.1}
					unit="s"
					resetTo={0}
					title="结尾从正常渐弱到无声的时长"
					onChange={(fadeOut) => change({ fadeOut }, "fadeout")}
				/>
			</Section>
			{take.enhancedAsset && (
				<Section title="声音">
					<ChoiceField label="用" value={clip.source} options={SOURCES} onChange={(source) => change({ source }, "source")} />
				</Section>
			)}
		</>
	);
}
