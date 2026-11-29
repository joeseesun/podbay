/**
 * [INPUT]: 依赖 react
 * [OUTPUT]: 导出 Slider（自绘滑杆）
 * [POS]: src/ui 原语，取代原生 <input type="range">。轨道用 --line-strong（浅色主题也看得见），走过的部分墨色加深，圆点可拖；
 *        点轨道直接跳过去；←↓ 减一步、→↑ 加一步、Shift 十步、Home/End 到头；双击复位（onReset）。
 *        与原生 range 同样的 min/max/step 语义，调用方把 onChange 里的数字直接用
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useRef } from "react";

interface Props {
	value: number;
	min: number;
	max: number;
	step?: number;
	onChange: (value: number) => void;
	/** 双击复位 */
	onReset?: () => void;
	disabled?: boolean;
	title?: string;
	"aria-label"?: string;
	className?: string;
}

function snap(raw: number, min: number, max: number, step: number) {
	const clamped = Math.min(max, Math.max(min, raw));
	const snapped = min + Math.round((clamped - min) / step) * step;
	// 去掉浮点尾巴：0.1 + 0.2
	return Number(Math.min(max, snapped).toFixed(6));
}

export function Slider({ value, min, max, step = 1, onChange, onReset, disabled, title, className = "", ...rest }: Props) {
	const track = useRef<HTMLDivElement>(null);
	const span = max - min || 1;
	const ratio = Math.min(1, Math.max(0, (value - min) / span));

	const fromPointer = (clientX: number) => {
		const rect = track.current?.getBoundingClientRect();
		if (!rect || rect.width === 0) return value;
		return snap(min + ((clientX - rect.left) / rect.width) * span, min, max, step);
	};
	const set = (next: number) => {
		if (next !== value) onChange(next);
	};

	const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
		if (disabled || event.button !== 0) return;
		event.currentTarget.setPointerCapture(event.pointerId);
		event.currentTarget.focus();
		set(fromPointer(event.clientX));
	};
	const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
		if (disabled || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
		set(fromPointer(event.clientX));
	};
	const onKeyDown = (event: React.KeyboardEvent) => {
		if (disabled) return;
		const big = event.shiftKey ? 10 : 1;
		let next: number | null = null;
		if (event.key === "ArrowRight" || event.key === "ArrowUp") next = value + step * big;
		else if (event.key === "ArrowLeft" || event.key === "ArrowDown") next = value - step * big;
		else if (event.key === "Home") next = min;
		else if (event.key === "End") next = max;
		if (next === null) return;
		event.preventDefault();
		event.stopPropagation();
		set(snap(next, min, max, step));
	};

	return (
		<div
			ref={track}
			role="slider"
			tabIndex={disabled ? -1 : 0}
			aria-label={rest["aria-label"]}
			aria-valuemin={min}
			aria-valuemax={max}
			aria-valuenow={value}
			aria-disabled={disabled || undefined}
			title={title}
			className={`ui-slider ${disabled ? "disabled" : ""} ${className}`}
			onPointerDown={onPointerDown}
			onPointerMove={onPointerMove}
			onKeyDown={onKeyDown}
			onDoubleClick={onReset}
		>
			<span className="ui-slider-rail" />
			<span className="ui-slider-fill" style={{ width: `${ratio * 100}%` }} />
			<span className="ui-slider-thumb" style={{ left: `${ratio * 100}%` }} />
		</div>
	);
}
