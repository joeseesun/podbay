/**
 * [INPUT]: 依赖 Icons 的书签与搜索图标
 * [OUTPUT]: 导出 TranscriptToolbar 组件与 TranscriptFont 类型
 * [POS]: 剪辑台文稿区顶部的视图工具条：字数统计、显示删改/纯享终稿、阅读字体与字号、查找、加标记。只在已有文稿时出现
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { IconBookmark, IconSearch } from "./Icons";

export type TranscriptFont = "sans" | "wenkai" | "serif";

const FONTS: TranscriptFont[] = ["sans", "wenkai", "serif"];
const FONT_LABEL: Record<TranscriptFont, string> = { sans: "黑体", wenkai: "文楷", serif: "宋体" };

interface Props {
	stats: string;
	hideDeleted: boolean;
	font: TranscriptFont;
	searchOpen: boolean;
	onHideDeleted: (hide: boolean) => void;
	onFont: (font: TranscriptFont) => void;
	onBumpSize: () => void;
	onSearch: () => void;
	onMarker: () => void;
}

export function TranscriptToolbar({ stats, hideDeleted, font, searchOpen, onHideDeleted, onFont, onBumpSize, onSearch, onMarker }: Props) {
	return (
		<div className="transcript-toolbar">
			<span className="muted small-text">{stats}</span>
			<div className="spacer" />
			<div className="segmented small" role="group" aria-label="文稿视图">
				<button type="button" className={!hideDeleted ? "active" : ""} onClick={() => onHideDeleted(false)}>
					显示删改
				</button>
				<button type="button" className={hideDeleted ? "active" : ""} onClick={() => onHideDeleted(true)}>
					纯享终稿
				</button>
			</div>
			<button
				type="button"
				className="ghost small"
				onClick={() => onFont(FONTS[(FONTS.indexOf(font) + 1) % FONTS.length])}
				title="切换阅读字体（黑体 / 文楷 / 宋体）"
			>
				{FONT_LABEL[font]}
			</button>
			<button type="button" className="ghost small" onClick={onBumpSize} title="调整阅读字号">
				A±
			</button>
			<button type="button" className={`ghost icon ${searchOpen ? "active" : ""}`} onClick={onSearch} title="查找与替换 (⌘F)" aria-label="查找与替换">
				<IconSearch size={14} />
			</button>
			<button type="button" className="ghost small icon-btn" onClick={onMarker} title="在播放头位置加章节标记 (M)">
				<IconBookmark size={13} /> 标记
			</button>
		</div>
	);
}
