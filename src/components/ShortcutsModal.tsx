/**
 * [INPUT]: 依赖 Icons 图标组件
 * [OUTPUT]: 导出 ShortcutsModal 快捷键速查弹窗组件
 * [POS]: Editor 的辅助弹窗，按播放、剪辑、视图、标记四类展示全局快捷键
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect } from "react";
import { IconKeyboard, IconX } from "./Icons";

interface Props {
	onClose: () => void;
}

const SHORTCUTS: Array<[string, string]> = [
	["播放 / 暂停", "Space"],
	["后退 / 前进 5 秒（按 Shift 为 1 秒）", "← / →"],
	["减速 / 恢复 1x / 加速播放", "⇧J / ⇧K / ⇧L"],
	["逐字稿搜索与批量替换", "⌘F"],
	["删除 / 恢复选中字词或选区", "⌫"],
	["修改选中字词文字", "C"],
	["按住临时听原声（同响度），松开回到成片", "A"],
	["在播放头处添加章节标记", "M"],
	["在播放头处拆分选中的音乐或人声片段", "S"],
	["选中片段裁到播放头：去掉前面 / 后面", "Q / W"],
	["撤销 / 重做", "⌘Z / ⇧⌘Z"],
	["缩放时间线 / 适合窗口", "+ − / ⌘0"],
	["展开或收起右侧面板", "⌘\\"],
	["展开或收起时间线", "⌘J"],
	["取消选择 / 关闭弹窗", "Esc"],
	["打开此快捷键面板", "?"],
];

export function ShortcutsModal({ onClose }: Props) {
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") onClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onClose]);

	return (
		<div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
			<div className="modal" role="dialog" aria-modal="true" aria-labelledby="shortcuts-title">
				<header className="modal-head">
					<IconKeyboard size={18} />
					<h2 id="shortcuts-title">键盘快捷键</h2>
					<div className="spacer" />
					<button type="button" className="ghost icon" onClick={onClose} aria-label="关闭">
						<IconX size={16} />
					</button>
				</header>
				<div className="shortcut-grid">
					{SHORTCUTS.map(([label, keys]) => (
						<div key={label} className="shortcut-row">
							<span className="muted">{label}</span>
							<kbd>{keys}</kbd>
						</div>
					))}
				</div>
				<footer className="modal-actions">
					<button type="button" className="primary" onClick={onClose}>
						知道了
					</button>
				</footer>
			</div>
		</div>
	);
}
