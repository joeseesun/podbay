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
	["微调 0.1 秒（⇧ 为 1 秒，⌥ 为 5 秒）", "← / →"],
	["跳到上一个 / 下一个剪辑点或标记", "↑ / ↓"],
	["减速 / 恢复 1x / 加速播放", "⇧J / ⇧K / ⇧L"],
	["逐字稿搜索与批量替换", "⌘F"],
	["删除 / 恢复选中字词、选区或片段", "⌫"],
	["强制波纹删除并自动往前补位", "⇧⌫"],
	["选中两段间空白处一键合拢空档", "点空白 + ⌫"],
	["修改选中字词文字", "C"],
	["按住临时听原声（同响度），松开回到成片", "A"],
	["在播放头处添加章节标记", "M"],
	["拆分（有选中切选中，无选中切全轨，有选区两头切出）", "S"],
	["强制一刀切开播放头下所有未锁定音轨", "⇧S"],
	["选中片段裁到播放头：去掉前面 / 后面", "Q / W"],
	["静音 / 取消静音选中片段", "E"],
	["跨轨加选片段 / 空白处拖动框选多段", "⌘点选 / 拖动"],
	["全选片段 / 向右全选播放头之后片段", "⌘A / ⌘⇧→"],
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
