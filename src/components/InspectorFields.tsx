/**
 * [INPUT]: 依赖 react 的 useEffect、useState；依赖 Icons；依赖 ui/ 的 Slider、Switch
 * [OUTPUT]: 导出 InspectorTitle、Section、SliderField、ChoiceField、ToggleField、Disclosure
 * [POS]: 检查器的字段原语（DESIGN.md §4.7）。所有属性都用同一套版式：左标签 56px、中间滑块、右边可直接输入的数值框（带单位），
 *        双击标签复位；分区之间用细线分隔，不套卡片。参考剪映「基础」页（滑块 + 时长输入）与 Figma 属性面板（左标签、紧凑、可扫读）
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { type ReactNode, useEffect, useState } from "react";
import { IconChevronDown } from "./Icons";
import { Slider } from "../ui/Slider";
import { Switch } from "../ui/Switch";

/** 检查器顶部：标题、副标题与右侧图标按钮 */
export function InspectorTitle({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
	return (
		<header className="ins-title">
			<div className="grow">
				<h2>{title}</h2>
				{subtitle && <p className="muted small-text">{subtitle}</p>}
			</div>
			{actions && <div className="ins-title-actions">{actions}</div>}
		</header>
	);
}

/** 一个分区：标题行（右侧可放状态或动作）+ 内容。collapsible 时标题可点开合 */
export function Section({
	title,
	aside,
	children,
	collapsible = false,
	defaultOpen = true,
}: {
	title: string;
	aside?: ReactNode;
	children: ReactNode;
	collapsible?: boolean;
	defaultOpen?: boolean;
}) {
	const [open, setOpen] = useState(defaultOpen);
	const shown = !collapsible || open;
	return (
		<section className="ins-section">
			<div className="ins-section-head">
				{collapsible ? (
					<button type="button" className="ins-section-toggle" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
						<IconChevronDown size={12} className={open ? "" : "ins-chevron-closed"} />
						<h3>{title}</h3>
					</button>
				) : (
					<h3>{title}</h3>
				)}
				{aside && <div className="ins-section-aside">{aside}</div>}
			</div>
			{shown && <div className="ins-section-body">{children}</div>}
		</section>
	);
}

interface SliderProps {
	label: string;
	value: number;
	min: number;
	max: number;
	step: number;
	/** 数值框后面的单位，如 dB、s、% */
	unit: string;
	/** 数值框里显示几位小数 */
	digits?: number;
	onChange: (value: number) => void;
	/** 双击标签复位到这个值 */
	resetTo?: number;
	/** 拉到最小值时显示的别名（如「静音」），此时隐藏单位 */
	minLabel?: string;
	title?: string;
	disabled?: boolean;
}

/** 滑块 + 数值框：拖滑块粗调，数值框直接输入精确值（回车或失焦生效，超出范围自动夹住） */
export function SliderField({ label, value, min, max, step, unit, digits = 1, onChange, resetTo, minLabel, title, disabled = false }: SliderProps) {
	const [draft, setDraft] = useState<string | null>(null);
	const clamped = Math.min(max, Math.max(min, value));
	const atMinLabel = Boolean(minLabel) && clamped <= min;
	const clamp = (next: number) => Math.min(max, Math.max(min, next));
	const commitDraft = () => {
		if (draft === null) return;
		const parsed = Number.parseFloat(draft);
		if (Number.isFinite(parsed)) onChange(clamp(parsed));
		setDraft(null);
	};
	return (
		<div className={`ins-field ${disabled ? "disabled" : ""}`} title={title}>
			<span
				className="ins-label"
				onDoubleClick={() => resetTo !== undefined && !disabled && onChange(resetTo)}
				title={resetTo !== undefined ? "双击复位" : undefined}
			>
				{label}
			</span>
			<Slider
				className="ins-range"
				min={min}
				max={max}
				step={step}
				value={clamped}
				disabled={disabled}
				aria-label={label}
				onChange={onChange}
				onReset={resetTo !== undefined ? () => onChange(resetTo) : undefined}
			/>
			<label className="ins-num">
				<input
					type="text"
					inputMode="decimal"
					value={draft ?? (atMinLabel ? minLabel : clamped.toFixed(digits))}
					disabled={disabled}
					aria-label={`${label}（${unit}）`}
					onFocus={(event) => {
						if (atMinLabel) setDraft(String(clamped));
						event.currentTarget.select();
					}}
					onChange={(event) => setDraft(event.target.value)}
					onBlur={commitDraft}
					onKeyDown={(event) => {
						if (event.key === "Enter") event.currentTarget.blur();
						if (event.key === "Escape") setDraft(null);
					}}
				/>
				{(!atMinLabel || draft !== null) && <span>{unit}</span>}
			</label>
		</div>
	);
}

/** 一行单选：左标签，右边等宽分段按钮 */
export function ChoiceField<T extends string>({
	label,
	value,
	options,
	onChange,
}: {
	label: string;
	value: T;
	options: Array<{ id: T; label: string; title?: string }>;
	onChange: (value: T) => void;
}) {
	return (
		<div className="ins-field ins-choice">
			<span className="ins-label">{label}</span>
			<div className="segmented small" role="radiogroup" aria-label={label} style={{ gridTemplateColumns: `repeat(${options.length}, 1fr)` }}>
				{options.map((item) => (
					<button
						key={item.id}
						type="button"
						role="radio"
						aria-checked={value === item.id}
						title={item.title}
						className={value === item.id ? "active" : ""}
						onClick={() => onChange(item.id)}
					>
						{item.label}
					</button>
				))}
			</div>
		</div>
	);
}

/** 一行开关：文字在左，勾选框在右 */
export function ToggleField({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (checked: boolean) => void }) {
	return (
		<label className="ins-toggle">
			<span className="grow">
				{label}
				{hint && <span className="muted small-text"> · {hint}</span>}
			</span>
			<Switch checked={checked} onChange={onChange} aria-label={typeof label === "string" ? label : undefined} />
		</label>
	);
}

/** 次要内容的折叠区 */
export function Disclosure({ title, children, open: initial = false }: { title: string; children: ReactNode; open?: boolean }) {
	const [open, setOpen] = useState(initial);
	useEffect(() => setOpen(initial), [initial]);
	return (
		<div className="ins-disclosure">
			<button type="button" className="ins-disclosure-head" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
				<IconChevronDown size={12} className={open ? "" : "ins-chevron-closed"} />
				<span>{title}</span>
			</button>
			{open && <div className="ins-disclosure-body">{children}</div>}
		</div>
	);
}
