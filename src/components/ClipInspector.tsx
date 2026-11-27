/**
 * [INPUT]: 依赖 lib/api、lib/useProject 与 Icons
 * [OUTPUT]: 导出 ClipInspector 组件，用于调节选中音乐片段的音量、淡入淡出、在播放头分割及删除
 * [POS]: TimelineCanvas 工具栏的上下文检查器，在选中音乐片段时出现
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { Clip, Project, Track } from "../lib/api";
import type { ProjectHandle } from "../lib/useProject";
import { IconScissors, IconTrash } from "./Icons";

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
					item.id === track.id
						? { ...item, clips: item.clips.map((entry) => (entry.id === clip.id ? { ...entry, ...patch } : entry)) }
						: item,
				),
			},
			{ coalesce: `clip-${key}-${clip.id}` },
		);
	const length = clip.sourceOut - clip.sourceIn;
	return (
		<div className="clip-inspector">
			<strong title={clip.name}>{clip.name}</strong>
			<label className="inline small-text">
				音量
				<input
					type="range"
					min={-30}
					max={6}
					step={0.5}
					value={clip.gainDb}
					onChange={(event) => change({ gainDb: Number(event.target.value) }, "gain")}
				/>
				<span className="value">{clip.gainDb.toFixed(1)}</span>
			</label>
			<label className="inline small-text">
				淡入
				<input
					type="number"
					min={0}
					max={length}
					step={0.5}
					value={clip.fadeIn}
					onChange={(event) => change({ fadeIn: Math.max(0, Number(event.target.value)) }, "fadein")}
				/>
			</label>
			<label className="inline small-text">
				淡出
				<input
					type="number"
					min={0}
					max={length}
					step={0.5}
					value={clip.fadeOut}
					onChange={(event) => change({ fadeOut: Math.max(0, Number(event.target.value)) }, "fadeout")}
				/>
			</label>
			<button type="button" className="secondary small icon-btn" onClick={onSplit} title="在当前播放头处分割此音乐片段 (S)">
				<IconScissors size={13} /> 分割
			</button>
			<button type="button" className="ghost small danger icon-btn" onClick={onDelete} title="删除片段">
				<IconTrash size={13} />
			</button>
		</div>
	);
}
