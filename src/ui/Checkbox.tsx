/**
 * [INPUT]: 依赖 react
 * [OUTPUT]: 导出 Checkbox（自绘勾选框）
 * [POS]: src/ui 原语，只用在「从一组里勾几项」的清单（发布包要哪些文件）。单个开关一律用 Switch。
 *        墨色方块 + 白勾，不用朱红；整行可点，role="checkbox"
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { ReactNode } from "react";

interface Props {
	checked: boolean;
	onChange: (checked: boolean) => void;
	label: ReactNode;
	disabled?: boolean;
	className?: string;
}

export function Checkbox({ checked, onChange, label, disabled, className = "" }: Props) {
	return (
		<button
			type="button"
			role="checkbox"
			aria-checked={checked}
			disabled={disabled}
			className={`ui-check ${checked ? "on" : ""} ${className}`}
			onClick={() => onChange(!checked)}
		>
			<span className="ui-check-box" aria-hidden="true">
				{checked && (
					<svg width="10" height="10" viewBox="0 0 10 10">
						<path d="m2 5.2 2 2 4-4.4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
					</svg>
				)}
			</span>
			<span className="ui-check-label">{label}</span>
		</button>
	);
}
