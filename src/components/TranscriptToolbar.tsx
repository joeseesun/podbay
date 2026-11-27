/**
 * [INPUT]: 依赖 react 与 Icons 的书签、列表、搜索图标
 * [OUTPUT]: 导出 TranscriptToolbar 组件与 TranscriptFont 类型
 * [POS]: 剪辑台文稿区顶部的视图工具条：目录开关、字数统计、显示删改/纯享终稿、Aa 所见即所得排版弹层（字体/字号）、查找与加标记
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect, useRef, useState } from "react";
import { IconBookmark, IconChevronDown, IconList, IconSearch } from "./Icons";

export type TranscriptFont = "sans" | "wenkai" | "serif";

const FONT_OPTIONS: Array<{ id: TranscriptFont; label: string; sampleFont: string }> = [
	{ id: "wenkai", label: "霞鹜文楷", sampleFont: "var(--font-reading)" },
	{ id: "sans", label: "思源黑体", sampleFont: "var(--font)" },
	{ id: "serif", label: "思源宋体", sampleFont: "var(--font-serif)" },
];

interface Props {
	stats: string;
	hideDeleted: boolean;
	outlineOpen: boolean;
	chapterCount: number;
	font: TranscriptFont;
	fontSize: number;
	searchOpen: boolean;
	onToggleOutline: () => void;
	onHideDeleted: (hide: boolean) => void;
	onFont: (font: TranscriptFont) => void;
	onFontSize: (size: number) => void;
	onSearch: () => void;
	onMarker: () => void;
}

export function TranscriptToolbar({
	stats,
	hideDeleted,
	outlineOpen,
	chapterCount,
	font,
	fontSize,
	searchOpen,
	onToggleOutline,
	onHideDeleted,
	onFont,
	onFontSize,
	onSearch,
	onMarker,
}: Props) {
	const [typeOpen, setTypeOpen] = useState(false);
	const popRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!typeOpen) return;
		const onDown = (event: MouseEvent) => {
			if (popRef.current && !popRef.current.contains(event.target as Node)) setTypeOpen(false);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") setTypeOpen(false);
		};
		window.addEventListener("mousedown", onDown);
		window.addEventListener("keydown", onKey);
		return () => {
			window.removeEventListener("mousedown", onDown);
			window.removeEventListener("keydown", onKey);
		};
	}, [typeOpen]);

	return (
		<div className="transcript-toolbar">
			<button
				type="button"
				className={`ghost small icon-btn ${outlineOpen ? "active" : ""}`}
				onClick={onToggleOutline}
				title="展开或收起章节目录 (⌘⇧\)"
			>
				<IconList size={13} />
				章节
				{chapterCount > 0 && <span className="toolbar-badge">{chapterCount}</span>}
			</button>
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

			<div ref={popRef} className="menu-anchor">
				<button
					type="button"
					className={`ghost small icon-btn ${typeOpen ? "active" : ""}`}
					aria-expanded={typeOpen}
					aria-haspopup="dialog"
					onClick={() => setTypeOpen((v) => !v)}
					title="调整阅读字体与字号"
				>
					Aa
					<IconChevronDown size={11} />
				</button>
				{typeOpen && (
					<div className="menu right tx-type-pop" role="dialog" aria-label="阅读排版设置">
						<div className="tx-pop-section">
							<div className="tx-pop-label">阅读字体</div>
							<div className="tx-font-list" role="radiogroup" aria-label="阅读字体">
								{FONT_OPTIONS.map((item) => (
									<button
										key={item.id}
										type="button"
										role="radio"
										aria-checked={font === item.id}
										className={`tx-font-btn ${font === item.id ? "active" : ""}`}
										style={{ fontFamily: item.sampleFont }}
										onClick={() => onFont(item.id)}
									>
										{item.label}
									</button>
								))}
							</div>
						</div>
						<div className="tx-pop-section">
							<div className="tx-pop-label">字号</div>
							<div className="tx-size-stepper">
								<button
									type="button"
									className="ghost small"
									disabled={fontSize <= 14}
									onClick={() => onFontSize(Math.max(14, fontSize - 1))}
									aria-label="减小字号"
								>
									A−
								</button>
								<span
									className="tx-size-value mono"
									title="双击恢复默认 17px"
									onDoubleClick={() => onFontSize(17)}
								>
									{fontSize}px
								</span>
								<button
									type="button"
									className="ghost small"
									disabled={fontSize >= 24}
									onClick={() => onFontSize(Math.min(24, fontSize + 1))}
									aria-label="增大字号"
								>
									A+
								</button>
							</div>
						</div>
					</div>
				)}
			</div>

			<button type="button" className={`ghost icon ${searchOpen ? "active" : ""}`} onClick={onSearch} title="查找与替换 (⌘F)" aria-label="查找与替换">
				<IconSearch size={14} />
			</button>
			<button type="button" className="ghost small icon-btn" onClick={onMarker} title="在播放头位置加章节标记 (M)">
				<IconBookmark size={13} /> 标记
			</button>
		</div>
	);
}
