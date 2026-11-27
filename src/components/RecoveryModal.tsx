/**
 * [INPUT]: 依赖 lib/api（RecoveryInfo）、lib/format（date, duration）与 Icons
 * [OUTPUT]: 导出 RecoveryModal 录音崩溃自动恢复弹窗组件
 * [POS]: 打开项目检测到上次异常中断的录音残余时弹出，提供一键恢复或安全清理
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { RecoveryInfo } from "../lib/api";
import { date, duration } from "../lib/format";
import { IconWaveform } from "./Icons";

interface Props {
	info: RecoveryInfo;
	busy: boolean;
	onRecover: () => void;
	onDiscard: () => void;
}

export function RecoveryModal({ info, busy, onRecover, onDiscard }: Props) {
	return (
		<div className="modal-backdrop">
			<div className="modal" role="dialog" aria-modal="true" aria-labelledby="recovery-title">
				<header className="modal-head">
					<IconWaveform size={18} />
					<h2 id="recovery-title">发现未保存的录音数据</h2>
				</header>
				<p className="muted">
					上次录音于 <strong>{date(info.startedAt)}</strong> 异常中断，但系统已为你保留了完整的本地无损音频：
				</p>
				<div className="group">
					<div className="row">
						<span className="badge ok">已抢救时长：{duration(info.duration)}</span>
						<span className="badge">{info.tracks.length} 条独立音轨</span>
					</div>
					<div className="small-text muted">音轨列表：{info.tracks.join("、")}</div>
				</div>
				<footer className="modal-actions">
					<button type="button" className="ghost danger" disabled={busy} onClick={onDiscard}>
						丢弃残余文件
					</button>
					<button type="button" className="primary" disabled={busy} onClick={onRecover}>
						{busy ? "正在恢复…" : "一键恢复到时间线"}
					</button>
				</footer>
			</div>
		</div>
	);
}
