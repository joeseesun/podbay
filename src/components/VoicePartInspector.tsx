/**
 * [INPUT]: 依赖 lib/api 的 Project/Track/VoicePart/PartSource、lib/voiceParts 的 patchPart/partLabel、lib/useClipEdits 的 newId、lib/format 的 clock、lib/useProject 与 Icons
 * [OUTPUT]: 导出 VoicePartInspector：选中人声片段的音量、淡入淡出、声音版本、拆分与剪掉
 * [POS]: 时间线工具栏的上下文检查器，在选中人声片段时出现，与音乐片段的 ClipInspector 并列、同一套版式。
 *        改动经 patchPart 写回 Track.parts，播放与导出都由 mixer.rs 按片段执行
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { PartSource, Project, Track, VoicePart } from "../lib/api";
import { clock } from "../lib/format";
import { newId } from "../lib/useClipEdits";
import type { ProjectHandle } from "../lib/useProject";
import { patchPart, partLabel } from "../lib/voiceParts";
import { IconScissors, IconTrash } from "./Icons";

interface Props {
	project: Project;
	track: Track;
	part: VoicePart;
	commit: ProjectHandle["commit"];
	onSplit: () => void;
	/** 剪掉这一段（所有人声轨在这段时间一起剪，保持多轨同步） */
	onCut: () => void;
}

const SOURCES: Array<{ id: PartSource; label: string; title: string }> = [
	{ id: "auto", label: "跟随整条", title: "和这位说话人的整体设置一致" },
	{ id: "enhanced", label: "处理后", title: "这一段用降噪美化后的声音" },
	{ id: "original", label: "原声", title: "这一段用原始录音（处理过度时用）" },
];

export function VoicePartInspector({ project, track, part, commit, onSplit, onCut }: Props) {
	const change = (patch: Partial<VoicePart>, key: string) =>
		commit(
			{
				...project,
				tracks: project.tracks.map((item) => (item.id === track.id ? patchPart(item, part.id, patch, newId) : item)),
			},
			{ coalesce: `part-${key}-${track.id}-${part.id}` },
		);
	const length = part.end - part.start;
	return (
		<div className="clip-inspector part-inspector">
			<strong title={`${clock(track.offset + part.start)}–${clock(track.offset + part.end)}`}>
				{track.name} · {partLabel(track, part.id)}
			</strong>
			<label className="inline small-text" title="这一段大声或小声一点，双击归零">
				音量
				<input
					type="range"
					min={-18}
					max={12}
					step={0.5}
					value={part.gainDb}
					onChange={(event) => change({ gainDb: Number(event.target.value) }, "gain")}
					onDoubleClick={() => change({ gainDb: 0 }, "gain")}
				/>
				<span className="value">{part.gainDb.toFixed(1)}</span>
			</label>
			<label className="inline small-text" title="开头渐强的秒数">
				淡入
				<input
					type="number"
					min={0}
					max={length}
					step={0.1}
					value={part.fadeIn}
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
					value={part.fadeOut}
					onChange={(event) => change({ fadeOut: Math.min(length, Math.max(0, Number(event.target.value))) }, "fadeout")}
				/>
			</label>
			{track.enhancedAsset && (
				<div className="segmented small" role="radiogroup" aria-label="这一段用哪版声音">
					{SOURCES.map((item) => (
						<button
							key={item.id}
							type="button"
							role="radio"
							aria-checked={part.source === item.id}
							title={item.title}
							className={part.source === item.id ? "active" : ""}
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
			{track.parts.length > 1 && (
				<button type="button" className="ghost small danger icon-btn" onClick={onCut} title="剪掉这一段的时间（所有人声一起剪）(⌫)">
					<IconTrash size={13} />
				</button>
			)}
		</div>
	);
}
