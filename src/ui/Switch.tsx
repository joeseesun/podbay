/**
 * [INPUT]: 依赖 react
 * [OUTPUT]: 导出 Switch（开关）
 * [POS]: src/ui 原语，取代原生 checkbox（DESIGN.md §8：布尔选项用 Switch）。墨色底表示开，不用朱红。
 *        role="switch"，空格/回车切换。带 label 时整行可点；不带时只是开关本身，调用方自己放文字
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { ReactNode } from "react";

interface Props {
	checked: boolean;
	onChange: (checked: boolean) => void;
	label?: ReactNode;
	disabled?: boolean;
	title?: string;
	"aria-label"?: string;
	size?: "default" | "compact";
	className?: string;
}

export function Switch({ checked, onChange, label, disabled, title, size = "default", className = "", ...rest }: Props) {
	const toggle = (
		<button
			type="button"
			role="switch"
			aria-checked={checked}
			aria-label={rest["aria-label"] ?? (typeof label === "string" ? label : undefined)}
			disabled={disabled}
			title={label ? undefined : title}
			className={`ui-switch ${size} ${checked ? "on" : ""}`}
			onClick={(event) => {
				event.stopPropagation();
				onChange(!checked);
			}}
		>
			<span className="ui-switch-knob" />
		</button>
	);
	if (!label) return <span className={className}>{toggle}</span>;
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: 整行可点，开关本身仍是可聚焦的 switch
		<span className={`ui-switch-row ${disabled ? "disabled" : ""} ${className}`} title={title} onClick={() => !disabled && onChange(!checked)}>
			{toggle}
			<span className="ui-switch-label">{label}</span>
		</span>
	);
}
