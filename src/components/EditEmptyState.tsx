/**
 * [INPUT]: 依赖 lib/format 的 clock；依赖 Icons
 * [OUTPUT]: 导出 EditEmptyState 组件
 * [POS]: 剪辑台在「没有文稿」时唯一的空状态（DESIGN.md §4.1）。没有人声轨时引导去录制或导入；有人声轨未转写时给出音轨数、时长、引擎与「转写文稿」
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { clock } from "../lib/format";
import { IconMic, IconUpload, IconWaveform } from "./Icons";

interface Props {
	voiceTracks: number;
	duration: number;
	engine: string;
	transcribing: number | null;
	onRecord: () => void;
	onImport: () => void;
	onImportSplit: () => void;
	onTranscribe: () => void;
}

export function EditEmptyState({ voiceTracks, duration, engine, transcribing, onRecord, onImport, onImportSplit, onTranscribe }: Props) {
	if (voiceTracks === 0) {
		return (
			<div className="empty-card">
				<h2>还没有声音</h2>
				<p className="muted">去录制台录一段，或者导入已有的录音。也可以直接把音频、视频文件拖进窗口。</p>
				<div className="row">
					<button type="button" className="record-button" onClick={onRecord}>
						<IconMic size={14} /> 去录制
					</button>
					<button type="button" className="secondary icon-btn" onClick={onImport}>
						<IconUpload size={14} /> 导入音频
					</button>
				</div>
				<button type="button" className="link small-text" onClick={onImportSplit}>
					双声道录音？导入并把左右声道拆成两轨
				</button>
			</div>
		);
	}
	return (
		<div className="empty-card">
			<h2>{transcribing !== null ? "正在转写文稿…" : "先转写，再像改文档一样剪"}</h2>
			<dl className="empty-facts">
				<div>
					<dt>人声轨</dt>
					<dd>{voiceTracks} 条</dd>
				</div>
				<div>
					<dt>时长</dt>
					<dd className="mono">{clock(duration)}</dd>
				</div>
				<div>
					<dt>引擎</dt>
					<dd>{engine}</dd>
				</div>
			</dl>
			{transcribing !== null ? (
				<div className="empty-progress" aria-label={`转写 ${transcribing}%`}>
					<div style={{ width: `${Math.max(3, transcribing)}%` }} />
				</div>
			) : (
				<button type="button" className="primary icon-btn" onClick={onTranscribe}>
					<IconWaveform size={14} /> 转写文稿
				</button>
			)}
			<p className="muted small-text">转写后单击字词定位播放，拖选按退格键无损剪掉，双击或按 C 修改。</p>
		</div>
	);
}
