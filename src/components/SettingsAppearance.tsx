/**
 * [INPUT]: 依赖 lib/theme 的 ACCENTS、setAppearance、useAppearance；依赖 SettingsControls 的 Block；依赖 Icons
 * [OUTPUT]: 导出 SettingsAppearance 分区组件
 * [POS]: 设置页「外观」分区。外观只存本机浏览器存储，不进后端 Settings，所以不接收 SectionProps
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { type Accent, ACCENTS, setAppearance, type ThemeMode, useAppearance } from "../lib/theme";
import { IconCheck, IconMonitor, IconMoon, IconSun } from "./Icons";
import { Block } from "./SettingsControls";

const MODES: Array<{ id: ThemeMode; name: string; desc: string; icon: typeof IconSun }> = [
	{ id: "light", name: "浅色", desc: "宣纸白，长时间剪辑不刺眼", icon: IconSun },
	{ id: "dark", name: "深色", desc: "碳黑录播室，适合夜间", icon: IconMoon },
	{ id: "system", name: "跟随系统", desc: "随 macOS 外观自动切换", icon: IconMonitor },
];

/** 主题缩略图：用固定色值画一个迷你工作台，选中前就能看到效果 */
function Preview({ scheme }: { scheme: "light" | "dark" | "system" }) {
	return (
		<span className={`theme-preview ${scheme}`} aria-hidden>
			<span className="tp-side">
				<i className="tp-rec" />
				<i />
				<i />
			</span>
			<span className="tp-main">
				<i className="tp-title" />
				<i />
				<i className="short" />
				<span className="tp-wave">
					{[5, 9, 6, 11, 7, 4, 8, 10, 5, 7].map((height, index) => (
						<b key={index} style={{ height }} />
					))}
				</span>
			</span>
		</span>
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
