/**
 * [INPUT]: 依赖 lib/api 的 Project/Take/Track/VoiceClip/PartSource、lib/voiceClips 的 patchClip/clipLabel、lib/format 的 clock、lib/useProject 与 Icons
 * [OUTPUT]: 导出 VoiceClipInspector：选中人声片段的音量、淡入淡出、声音版本、拆分与删除
 * [POS]: 时间线工具栏的上下文检查器，在选中人声片段时出现，与音乐片段的 ClipInspector 同一套版式。
 *        改动经 patchClip 写回 Track.voiceClips，播放与导出都由 mixer.rs 按片段执行
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { PartSource, Project, Take, Track, VoiceClip } from "../lib/api";
import { clock } from "../lib/format";
import type { ProjectHandle } from "../lib/useProject";
import { clipLabel, patchClip } from "../lib/voiceClips";
import { IconScissors, IconTrash } from "./Icons";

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
	return (
		<div className="clip-inspector">
			<strong title={`录音时间 ${clock(clip.start)}，长 ${clock(length)}`}>
				{track.name} · {clipLabel(track, clip.id)}
			</strong>
			<label className="inline small-text" title="这一段大声或小声一点，双击归零">
				音量
				<input
					type="range"
					min={-18}
					max={12}
					step={0.5}
					value={clip.gainDb}
					onChange={(event) => change({ gainDb: Number(event.target.value) }, "gain")}
					onDoubleClick={() => change({ gainDb: 0 }, "gain")}
				/>
				<span className="value">{clip.gainDb.toFixed(1)}</span>
			</label>
			<label className="inline small-text" title="开头渐强的秒数">
				淡入
				<input
					type="number"
					min={0}
					max={length}
					step={0.1}
					value={clip.fadeIn}
					onChange={(event) => change({ fadeIn: Math.min(length, Math.max(0, Number(event.target.value))) }, "fadein")}
				/>
			</label>
			<label className="inline small-text" title="结尾渐弱的秒数">
				淡出
				<input
					type="number"
					min={0}
					max={length}
					step={0.1}
					value={clip.fadeOut}
					onChange={(event) => change({ fadeOut: Math.min(length, Math.max(0, Number(event.target.value))) }, "fadeout")}
				/>
			</label>
			{take.enhancedAsset && (
				<div className="segmented small" role="radiogroup" aria-label="这一段用哪版声音">
					{SOURCES.map((item) => (
						<button
							key={item.id}
							type="button"
							role="radio"
							aria-checked={clip.source === item.id}
							title={item.title}
							className={clip.source === item.id ? "active" : ""}
							onClick={() => change({ source: item.id }, "source")}
						>
							{item.label}
						</button>
					))}
				</div>
			)}
			<button type="button" className="secondary small icon-btn" onClick={onSplit} title="在播放头处把这一段拆成两段 (S)">
				<IconScissors size={13} /> 拆分 <kbd>S</kbd>
			</button>
			<button type="button" className="ghost small danger icon-btn" onClick={onDelete} title="删除这一段；没有别人说话时后面的内容自动往前补 (⌫)">
				<IconTrash size={13} />
			</button>
		</div>
	);
}
