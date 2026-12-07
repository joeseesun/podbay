/**
 * [INPUT]: 无外部依赖，纯 React SVG 矢量图标集
 * [OUTPUT]: 导出播客工作台全套线性图标组件（含对话气泡 IconChat、视频分享 IconVideo、向左/向右裁 IconTrimLeft/IconTrimRight、缩放 IconZoomIn/IconZoomOut、波纹补位 IconRipple、设置页用的调色板、信息、硬盘、芯片、云、显示器）
 * [POS]: components/ 下的统一视觉图标原语，供 Home、Editor、Timeline、Panels、RecordStudio 与设置页复用
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function Svg({ size = 16, children, ...rest }: IconProps) {
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={1.8}
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			{...rest}
		>
			{children}
		</svg>
	);
}

export const IconMic = (p: IconProps) => (
	<Svg {...p}>
		<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
		<path d="M19 10v2a7 7 0 0 1-14 0v-2" />
		<line x1="12" x2="12" y1="19" y2="22" />
	</Svg>
);

export const IconPlay = (p: IconProps) => (
	<Svg {...p} fill="currentColor" stroke="none">
		<polygon points="6 4 20 12 6 20 6 4" />
	</Svg>
);

export const IconPause = (p: IconProps) => (
	<Svg {...p} fill="currentColor" stroke="none">
		<rect x="6" y="4" width="4.5" height="16" rx="1" />
		<rect x="13.5" y="4" width="4.5" height="16" rx="1" />
	</Svg>
);

export const IconStop = (p: IconProps) => (
	<Svg {...p} fill="currentColor" stroke="none">
		<rect x="5" y="5" width="14" height="14" rx="2.5" />
	</Svg>
);

export const IconSkipBack = (p: IconProps) => (
	<Svg {...p}>
		<path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
		<path d="M3 3v5h5" />
	</Svg>
);

export const IconSkipForward = (p: IconProps) => (
	<Svg {...p}>
		<path d="M21 12a9 9 0 1 1-3-6.7L21 8" />
		<path d="M21 3v5h-5" />
	</Svg>
);

export const IconUndo = (p: IconProps) => (
	<Svg {...p}>
		<path d="M9 14 4 9l5-5" />
		<path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
	</Svg>
);

export const IconRedo = (p: IconProps) => (
	<Svg {...p}>
		<path d="m15 14 5-5-5-5" />
		<path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" />
	</Svg>
);

export const IconChevronLeft = (p: IconProps) => (
	<Svg {...p}>
		<path d="m15 18-6-6 6-6" />
	</Svg>
);

export const IconChevronDown = (p: IconProps) => (
	<Svg {...p}>
		<path d="m6 9 6 6 6-6" />
	</Svg>
);

export const IconSettings = (p: IconProps) => (
	<Svg {...p}>
		<circle cx="12" cy="12" r="3" />
		<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
	</Svg>
);

export const IconUpload = (p: IconProps) => (
	<Svg {...p}>
		<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
		<polyline points="17 8 12 3 7 8" />
		<line x1="12" x2="12" y1="3" y2="15" />
	</Svg>
);

/** 对话气泡：设置页「AI 对谈」与录制台对谈舞台 */
export const IconChat = (p: IconProps) => (
	<Svg {...p}>
		<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.4A8 8 0 1 1 21 12Z" />
		<path d="M8.5 11h.01M12 11h.01M15.5 11h.01" />
	</Svg>
);

/** 羽毛笔：克制的编辑/写作/AI 创作图标 */
export const IconFeather = (p: IconProps) => (
	<Svg {...p}>
		<path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z" />
		<line x1="16" x2="2" y1="8" y2="22" />
		<line x1="17.5" x2="9" y1="15" y2="15" />
	</Svg>
);

/** 荧光笔：划重点/高光切片 */
export const IconHighlighter = (p: IconProps) => (
	<Svg {...p}>
		<path d="m9 11-6 6v3h9l3-3" />
		<path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" />
	</Svg>
);

export const IconScissors = (p: IconProps) => (
	<Svg {...p}>
		<circle cx="6" cy="6" r="3" />
		<circle cx="6" cy="18" r="3" />
		<line x1="20" x2="8.12" y1="4" y2="15.88" />
		<line x1="14.47" x2="20" y1="14.48" y2="20" />
		<line x1="8.12" x2="12" y1="8.12" y2="12" />
	</Svg>
);

/** 向左裁（Q）：竖线是播放头，留下右边的片段，左边虚线是被去掉的 */
export const IconTrimLeft = (p: IconProps) => (
	<Svg {...p}>
		<line x1="9" x2="9" y1="3" y2="21" />
		<rect x="12" y="7" width="9" height="10" rx="1.5" />
		<path d="M3 7h2M3 17h2M3 10v4" strokeDasharray="2 2" />
	</Svg>
);

/** 向右裁（W）：留下左边的片段，右边虚线是被去掉的 */
export const IconTrimRight = (p: IconProps) => (
	<Svg {...p}>
		<line x1="15" x2="15" y1="3" y2="21" />
		<rect x="3" y="7" width="9" height="10" rx="1.5" />
		<path d="M19 7h2M19 17h2M21 10v4" strokeDasharray="2 2" />
	</Svg>
);

export const IconWand = (p: IconProps) => (
	<Svg {...p}>
		<path d="m15 4-1 1 5 5 1-1a2.12 2.12 0 0 0-3-3l-2-2Z" />
		<path d="m14 5-9.5 9.5a2.12 2.12 0 0 0 3 3L17 8" />
		<path d="M5 3v4" />
		<path d="M3 5h4" />
	</Svg>
);

export const IconFileText = (p: IconProps) => (
	<Svg {...p}>
		<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2Z" />
		<polyline points="14 2 14 8 20 8" />
		<line x1="16" x2="8" y1="13" y2="13" />
		<line x1="16" x2="8" y1="17" y2="17" />
	</Svg>
);

export const IconDownload = (p: IconProps) => (
	<Svg {...p}>
		<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
		<polyline points="7 10 12 15 17 10" />
		<line x1="12" x2="12" y1="15" y2="3" />
	</Svg>
);

export const IconBookmark = (p: IconProps) => (
	<Svg {...p}>
		<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z" />
	</Svg>
);

export const IconSearch = (p: IconProps) => (
	<Svg {...p}>
		<circle cx="11" cy="11" r="8" />
		<path d="m21 21-4.3-4.3" />
	</Svg>
);

export const IconTrash = (p: IconProps) => (
	<Svg {...p}>
		<path d="M3 6h18" />
		<path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
		<path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
	</Svg>
);

export const IconMore = (p: IconProps) => (
	<Svg {...p}>
		<circle cx="12" cy="12" r="1.2" fill="currentColor" />
		<circle cx="19" cy="12" r="1.2" fill="currentColor" />
		<circle cx="5" cy="12" r="1.2" fill="currentColor" />
	</Svg>
);

export const IconFolder = (p: IconProps) => (
	<Svg {...p}>
		<path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" />
	</Svg>
);

export const IconKeyboard = (p: IconProps) => (
	<Svg {...p}>
		<rect width="20" height="14" x="2" y="5" rx="2" />
		<path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M8 13h.01M12 13h.01M16 13h.01M7 16h10" />
	</Svg>
);

export const IconEye = (p: IconProps) => (
	<Svg {...p}>
		<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
		<circle cx="12" cy="12" r="3" />
	</Svg>
);

export const IconEyeOff = (p: IconProps) => (
	<Svg {...p}>
		<path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
		<path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
		<path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
		<line x1="2" x2="22" y1="2" y2="22" />
	</Svg>
);

export const IconPanelRight = (p: IconProps) => (
	<Svg {...p}>
		<rect width="18" height="18" x="3" y="3" rx="2" />
		<path d="M15 3v18" />
	</Svg>
);

export const IconMaximize = (p: IconProps) => (
	<Svg {...p}>
		<path d="M8 3H5a2 2 0 0 0-2 2v3" />
		<path d="M21 8V5a2 2 0 0 0-2-2h-3" />
		<path d="M3 16v3a2 2 0 0 0 2 2h3" />
		<path d="M16 21h3a2 2 0 0 0 2-2v-3" />
	</Svg>
);

export const IconPlus = (p: IconProps) => (
	<Svg {...p}>
		<path d="M5 12h14" />
		<path d="M12 5v14" />
	</Svg>
);

export const IconX = (p: IconProps) => (
	<Svg {...p}>
		<path d="M18 6 6 18" />
		<path d="m6 6 12 12" />
	</Svg>
);

export const IconCheck = (p: IconProps) => (
	<Svg {...p}>
		<path d="M20 6 9 17l-5-5" />
	</Svg>
);

export const IconVolume = (p: IconProps) => (
	<Svg {...p}>
		<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
		<path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
		<path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
	</Svg>
);

/** lucide pencil：改名 */
export const IconPencil = (p: IconProps) => (
	<Svg {...p}>
		<path d="M21.17 6.81a1 1 0 0 0-3.99-3.98L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z" />
		<path d="m15 5 4 4" />
	</Svg>
);

/** lucide volume-x：静音中 */
export const IconVolumeOff = (p: IconProps) => (
	<Svg {...p}>
		<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
		<line x1="22" x2="16" y1="9" y2="15" />
		<line x1="16" x2="22" y1="9" y2="15" />
	</Svg>
);

export const IconWaveform = (p: IconProps) => (
	<Svg {...p}>
		<path d="M2 12h2" />
		<path d="M6 8v8" />
		<path d="M10 4v16" />
		<path d="M14 7v10" />
		<path d="M18 9v6" />
		<path d="M20 12h2" />
	</Svg>
);

export const IconCopy = (p: IconProps) => (
	<Svg {...p}>
		<rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
		<path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
	</Svg>
);

export const IconMusic = (p: IconProps) => (
	<Svg {...p}>
		<path d="M9 18V5l12-2v13" />
		<circle cx="6" cy="18" r="3" />
		<circle cx="18" cy="16" r="3" />
	</Svg>
);

export const IconRefresh = (p: IconProps) => (
	<Svg {...p}>
		<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
		<path d="M21 3v5h-5" />
		<path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
		<path d="M8 16H3v5" />
	</Svg>
);

export const IconSun = (p: IconProps) => (
	<Svg {...p}>
		<circle cx="12" cy="12" r="4" />
		<path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
	</Svg>
);

export const IconMoon = (p: IconProps) => (
	<Svg {...p}>
		<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
	</Svg>
);

export const IconImage = (p: IconProps) => (
	<Svg {...p}>
		<rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
		<circle cx="9" cy="9" r="2" />
		<path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
	</Svg>
);

export const IconArrowRight = (p: IconProps) => (
	<Svg {...p}>
		<path d="M5 12h14" />
		<path d="m12 5 7 7-7 7" />
	</Svg>
);

export const IconPalette = (p: IconProps) => (
	<Svg {...p}>
		<circle cx="13.5" cy="6.5" r="1" fill="currentColor" />
		<circle cx="17.5" cy="10.5" r="1" fill="currentColor" />
		<circle cx="8.5" cy="7.5" r="1" fill="currentColor" />
		<circle cx="6.5" cy="12.5" r="1" fill="currentColor" />
		<path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.93 0 1.65-.75 1.65-1.69 0-.44-.18-.84-.44-1.13-.29-.29-.44-.65-.44-1.13a1.64 1.64 0 0 1 1.67-1.67h2c3.05 0 5.55-2.5 5.55-5.55C21.97 6.01 17.46 2 12 2Z" />
	</Svg>
);

export const IconInfo = (p: IconProps) => (
	<Svg {...p}>
		<circle cx="12" cy="12" r="10" />
		<path d="M12 16v-4" />
		<path d="M12 8h.01" />
	</Svg>
);

export const IconHardDrive = (p: IconProps) => (
	<Svg {...p}>
		<line x1="22" x2="2" y1="12" y2="12" />
		<path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11Z" />
		<line x1="6" x2="6.01" y1="16" y2="16" />
		<line x1="10" x2="10.01" y1="16" y2="16" />
	</Svg>
);

export const IconCpu = (p: IconProps) => (
	<Svg {...p}>
		<rect x="4" y="4" width="16" height="16" rx="2" />
		<rect x="9" y="9" width="6" height="6" />
		<path d="M15 2v2M15 20v2M2 15h2M2 9h2M20 15h2M20 9h2M9 2v2M9 20v2" />
	</Svg>
);

export const IconCloud = (p: IconProps) => (
	<Svg {...p}>
		<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />
	</Svg>
);

export const IconMonitor = (p: IconProps) => (
	<Svg {...p}>
		<rect x="2" y="3" width="20" height="14" rx="2" />
		<line x1="8" x2="16" y1="21" y2="21" />
		<line x1="12" x2="12" y1="17" y2="21" />
	</Svg>
);

export const IconList = (p: IconProps) => (
	<Svg {...p}>
		<line x1="8" x2="21" y1="6" y2="6" />
		<line x1="8" x2="21" y1="12" y2="12" />
		<line x1="8" x2="21" y1="18" y2="18" />
		<line x1="3" x2="3.01" y1="6" y2="6" />
		<line x1="3" x2="3.01" y1="12" y2="12" />
		<line x1="3" x2="3.01" y1="18" y2="18" />
	</Svg>
);

export const IconLock = (p: IconProps) => (
	<Svg {...p}>
		<rect x="4" y="11" width="16" height="10" rx="2" />
		<path d="M8 11V7a4 4 0 0 1 8 0v4" />
	</Svg>
);

export const IconUnlock = (p: IconProps) => (
	<Svg {...p}>
		<rect x="4" y="11" width="16" height="10" rx="2" />
		<path d="M8 11V7a4 4 0 0 1 7.6-1.8" />
	</Svg>
);

export const IconMagnet = (p: IconProps) => (
	<Svg {...p}>
		<path d="m6 15-4-4 6.75-6.77a7.79 7.79 0 0 1 11 11L13 22l-4-4 6.39-6.36a2.14 2.14 0 0 0-3-3L6 15" />
		<path d="m5 8 4 4" />
		<path d="m12 15 4 4" />
	</Svg>
);

export const IconZoomOut = (p: IconProps) => (
	<Svg {...p}>
		<circle cx="11" cy="11" r="7" />
		<line x1="21" x2="16.65" y1="21" y2="16.65" />
		<line x1="8" x2="14" y1="11" y2="11" />
	</Svg>
);

export const IconZoomIn = (p: IconProps) => (
	<Svg {...p}>
		<circle cx="11" cy="11" r="7" />
		<line x1="21" x2="16.65" y1="21" y2="16.65" />
		<line x1="11" x2="11" y1="8" y2="14" />
		<line x1="8" x2="14" y1="11" y2="11" />
	</Svg>
);

/** 波纹补位：左侧固定块与右侧块向左靠拢合拢空档 */
export const IconRipple = (p: IconProps) => (
	<Svg {...p}>
		<rect x="3" y="6" width="5" height="12" rx="1.2" />
		<rect x="16" y="6" width="5" height="12" rx="1.2" />
		<path d="M14 12H10" />
		<path d="m12 9.5-2.5 2.5L12 14.5" />
	</Svg>
);

export const IconVideo = (p: IconProps) => (
	<Svg {...p}>
		<rect x="2" y="5" width="15" height="14" rx="2.2" />
		<path d="m17 10 5-3v10l-5-3Z" />
	</Svg>
);

export const IconTerminal = (p: IconProps) => (
	<Svg {...p}>
		<polyline points="4 17 10 11 4 5" />
		<line x1="12" x2="20" y1="19" y2="19" />
	</Svg>
);
