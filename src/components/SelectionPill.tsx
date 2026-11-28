/**
 * [INPUT]: 依赖 Icons
 * [OUTPUT]: 导出 SelectionPill 组件
 * [POS]: 文稿选中字词后浮出的操作条：剪掉/恢复、试听、修改（选中多少改多少）、标为金句
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { IconBookmark, IconPlay, IconX } from "./Icons";

interface Props {
	count: number;
	allDeleted: boolean;
	onToggle: () => void;
	onPlay: () => void;
	onEdit: () => void;
	onHighlight: () => void;
	onClose: () => void;
}

export function SelectionPill({ count, allDeleted, onToggle, onPlay, onEdit, onHighlight, onClose }: Props) {
	return (
		<div className="selection-pill" role="toolbar" aria-label="选中字词操作">
			<span className="small-text muted">已选 {count} 字</span>
			<button type="button" className="primary small" onClick={onToggle}>
				{allDeleted ? "恢复" : "剪掉"} <kbd>⌫</kbd>
			</button>
			<button type="button" className="secondary small icon-btn" onClick={onPlay}>
				<IconPlay size={12} /> 试听
			</button>
			<button type="button" className="secondary small" onClick={onEdit} title="修改选中的文字 (C)">
				修改 <kbd>C</kbd>
			</button>
			<button type="button" className="secondary small icon-btn" onClick={onHighlight} title="标为金句">
				<IconBookmark size={12} /> 金句
			</button>
			<button type="button" className="ghost icon" onClick={onClose} aria-label="取消选择">
				<IconX size={14} />
			</button>
		</div>
	);
}
