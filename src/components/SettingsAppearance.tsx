/**
 * [INPUT]: 依赖 lib/theme 的 ACCENTS、setAppearance、useAppearance；依赖 SettingsControls 的 Block；依赖 Icons
 * [OUTPUT]: 导出 SettingsAppearance 分区组件
 * [POS]: 设置页「外观」分区。外观只存本机浏览器存储，不进后端 Settings，所以不接收 SectionProps
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useId } from "react";
import { type Accent, ACCENTS, setAppearance, type ThemeMode, useAppearance } from "../lib/theme";
import { IconCheck, IconMonitor, IconMoon, IconSun } from "./Icons";
import { Block } from "./SettingsControls";

const MODES: Array<{ id: ThemeMode; name: string; desc: string; icon: typeof IconSun }> = [
	{ id: "light", name: "浅色", desc: "宣纸白，长时间剪辑不刺眼", icon: IconSun },
	{ id: "dark", name: "深色", desc: "碳黑录播室，适合夜间", icon: IconMoon },
	{ id: "system", name: "跟随系统", desc: "随 macOS 外观自动切换", icon: IconMonitor },
];

/* ============================== 主题缩略图 ============================== */

/** 两套主题的固定色值（取自 tokens.css）：缩略图表达「那个主题」，不随当前主题变 */
const SCHEMES = {
	light: { bg: "#f7f6f3", side: "#f1f0ec", card: "#ffffff", raise: "#ebe9e3", line: "rgba(28,26,22,0.10)", ink: "#1b1a18", text: "#c9c5bd", faint: "#ddd9d1", voice: "#2f6fec", music: "#7c3aed", rec: "#d9432b" },
	dark: { bg: "#0c0c0e", side: "#121215", card: "#17171b", raise: "#24242a", line: "rgba(255,255,255,0.08)", ink: "#f4f4f6", text: "#4a4a54", faint: "#2e2e36", voice: "#6b9ef8", music: "#a78bfa", rec: "#ef533b" },
} as const;

/** 确定性的波形高度：同一张图每次渲染都一样 */
const WAVE = Array.from({ length: 40 }, (_, i) => 2 + Math.abs(Math.sin(i * 1.7) * 4 + Math.sin(i * 0.45) * 3));

function Workbench({ scheme }: { scheme: keyof typeof SCHEMES }) {
	const c = SCHEMES[scheme];
	const clip = (x: number, y: number, width: number, color: string, from: number) => (
		<g>
			<rect x={x} y={y} width={width} height={16} rx={3} fill={color} fillOpacity={scheme === "dark" ? 0.22 : 0.13} />
			{WAVE.slice(from, from + Math.floor((width - 4) / 3)).map((h, i) => (
				<rect key={i} x={x + 3 + i * 3} y={y + 8 - h / 2} width={1.6} height={h} rx={0.8} fill={color} fillOpacity={0.85} />
			))}
		</g>
	);
	return (
		<g>
			<rect width={240} height={140} fill={c.bg} />
			{/* 标题栏与红绿灯 */}
			<circle cx={9} cy={8} r={2.4} fill="#ee6a5f" />
			<circle cx={17} cy={8} r={2.4} fill="#f5be4f" />
			<circle cx={25} cy={8} r={2.4} fill="#62c554" />
			{/* 侧栏 */}
			<rect x={0} y={16} width={54} height={124} fill={c.side} />
			<rect x={54} y={16} width={0.6} height={124} fill={c.line} />
			<rect x={8} y={24} width={8} height={8} rx={2} fill={c.ink} />
			<rect x={19} y={26} width={22} height={4} rx={2} fill={c.ink} />
			<rect x={5} y={40} width={44} height={11} rx={3} fill={c.raise} />
			<rect x={10} y={44} width={26} height={3} rx={1.5} fill={c.ink} />
			<rect x={10} y={58} width={30} height={3} rx={1.5} fill={c.text} />
			<rect x={10} y={68} width={22} height={3} rx={1.5} fill={c.text} />
			<rect x={10} y={78} width={27} height={3} rx={1.5} fill={c.text} />
			{/* 文稿：标题、正文、一处选中、一处删改 */}
			<rect x={64} y={26} width={64} height={6} rx={3} fill={c.ink} />
			<rect x={64} y={40} width={150} height={3.5} rx={1.75} fill={c.text} />
			<rect x={64} y={49} width={38} height={3.5} rx={1.75} fill={c.text} />
			<rect x={104} y={47} width={34} height={7.5} rx={2} fill={c.voice} fillOpacity={0.18} />
			<rect x={107} y={49} width={28} height={3.5} rx={1.75} fill={c.voice} />
			<rect x={141} y={49} width={56} height={3.5} rx={1.75} fill={c.text} />
			<rect x={64} y={58} width={22} height={3.5} rx={1.75} fill={c.faint} />
			<rect x={63} y={59.3} width={24} height={1} fill={c.text} />
			<rect x={90} y={58} width={96} height={3.5} rx={1.75} fill={c.text} />
			{/* 时间线：两条音轨与播放头 */}
			<rect x={58} y={76} width={178} height={58} rx={5} fill={c.card} stroke={c.line} strokeWidth={0.6} />
			<circle cx={66} cy={92} r={2.2} fill={c.rec} />
			<rect x={66} y={109} width={5} height={5} rx={1} fill={c.text} />
			{clip(76, 84, 70, c.voice, 0)}
			{clip(150, 84, 46, c.voice, 14)}
			{clip(76, 104, 120, c.music, 6)}
			<rect x={128} y={80} width={1.2} height={50} fill={c.ink} />
			<path d="M125.6 80h6l-3 3.5z" fill={c.ink} />
		</g>
	);
}

/** 主题缩略图：迷你工作台；「跟随系统」沿对角线一半浅一半深 */
function Preview({ scheme }: { scheme: ThemeMode }) {
	const id = useId();
	return (
		<svg className="theme-preview" viewBox="0 0 240 140" aria-hidden="true" preserveAspectRatio="xMidYMid slice">
			{scheme === "system" ? (
				<>
					<defs>
						<clipPath id={`${id}-dark`}>
							<path d="M150 0H240V140H70Z" />
						</clipPath>
					</defs>
					<Workbench scheme="light" />
					<g clipPath={`url(#${id}-dark)`}>
						<Workbench scheme="dark" />
					</g>
				</>
			) : (
				<Workbench scheme={scheme} />
			)}
		</svg>
	);
}

export function SettingsAppearance() {
	const appearance = useAppearance();
	return (
		<>
			<Block title="主题" desc="界面明暗即点即换，偏好保存在本机。">
				<div className="theme-grid" role="radiogroup" aria-label="主题">
					{MODES.map((mode) => {
						const on = appearance.mode === mode.id;
						const Icon = mode.icon;
						return (
							<button
								key={mode.id}
								type="button"
								role="radio"
								aria-checked={on}
								className={`theme-card ${on ? "on" : ""}`}
								onClick={() => setAppearance({ mode: mode.id })}
							>
								<Preview scheme={mode.id} />
								<span className="theme-card-copy">
									<strong>
										<Icon size={13} /> {mode.name}
									</strong>
									<span>{mode.desc}</span>
								</span>
							</button>
						);
					})}
				</div>
			</Block>

			<Block title="强调色" desc="用于选中、进度、播放头与链接。朱红只代表「正在录」，琥珀只代表待审建议，所以它们不在可选范围。">
				<div className="accent-row" role="radiogroup" aria-label="强调色">
					{ACCENTS.map((accent) => {
						const on = appearance.accent === accent.id;
						return (
							<button
								key={accent.id}
								type="button"
								role="radio"
								aria-checked={on}
								className={`accent-swatch ${on ? "on" : ""}`}
								onClick={() => setAppearance({ accent: accent.id as Accent })}
							>
								<span className="accent-dot" style={{ background: accent.swatch }}>
									{on && <IconCheck size={13} />}
								</span>
								<span className="accent-name">{accent.name}</span>
							</button>
						);
					})}
				</div>
				<div className="accent-sample" aria-hidden>
					<span className="sample-chip">已选中片段</span>
					<span className="sample-bar">
						<span />
					</span>
					<span className="sample-link">查看章节</span>
				</div>
			</Block>
		</>
	);
}
