/**
 * [INPUT]: 依赖 react 的 useState / useEffect；依赖 Icons 的 IconCheck、IconChevronDown；依赖 lib/api 的 AppInfo、Settings 类型
 * [OUTPUT]: 导出 SectionProps 类型与设置页原语 Block、TextField、ListField、Check、EngineCard、Disclosure、OptionRow
 * [POS]: 设置页的唯一控件层。各分区文件只组合这些原语，不自写表单样式。离散控件即改即存，文本控件失焦或回车提交；TextField 给 rows 时为多行
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { type ReactNode, useEffect, useState } from "react";
import type { AppInfo, Settings } from "../lib/api";
import { IconCheck, IconChevronDown } from "./Icons";

/* ============================== 分区契约 ============================== */

export interface SectionProps {
	settings: Settings;
	info: AppInfo | null;
	/** 合并补丁并立即持久化 */
	save: (patch: Partial<Settings>) => Promise<void>;
}

/* ============================== 分组 ============================== */

export function Block({ title, desc, id, children }: { title: string; desc?: ReactNode; id?: string; children?: ReactNode }) {
	return (
		<section className="setup-block" id={id}>
			<h2 className="setup-title">{title}</h2>
			{desc && <p className="setup-desc">{desc}</p>}
			{children}
		</section>
	);
}

/* ============================== 文本输入 ============================== */

interface TextFieldProps {
	label: string;
	value: string;
	onCommit: (value: string) => void;
	type?: "text" | "password";
	placeholder?: string;
	mono?: boolean;
	hint?: ReactNode;
	/** 给出行数时渲染多行文本框，回车换行，只在失焦时提交 */
	rows?: number;
}

/** 本地草稿，失焦或回车才提交，避免逐键写盘 */
export function TextField({ label, value, onCommit, type = "text", placeholder, mono, hint, rows }: TextFieldProps) {
	const [draft, setDraft] = useState(value);
	useEffect(() => {
		setDraft(value);
	}, [value]);
	const commit = () => {
		if (draft !== value) onCommit(draft.trim());
	};
	return (
		<label className="s-field">
			<span className="s-label">{label}</span>
			{rows ? (
				<textarea rows={rows} value={draft} placeholder={placeholder} onChange={(event) => setDraft(event.target.value)} onBlur={commit} />
			) : (
				<input
					type={type}
					className={mono ? "mono" : undefined}
					value={draft}
					placeholder={placeholder}
					autoComplete="off"
					spellCheck={false}
					onChange={(event) => setDraft(event.target.value)}
					onBlur={commit}
					onKeyDown={(event) => event.key === "Enter" && (event.currentTarget as HTMLInputElement).blur()}
				/>
			)}
			{hint && <span className="s-hint">{hint}</span>}
		</label>
	);
}

/** 多行词表：按换行、逗号、顿号切分 */
export function ListField({
	label,
	value,
	onCommit,
	rows = 4,
	joiner = "\n",
	hint,
}: {
	label: string;
	value: string[];
	onCommit: (value: string[]) => void;
	rows?: number;
	joiner?: string;
	hint?: ReactNode;
}) {
	const joined = value.join(joiner);
	const [draft, setDraft] = useState(joined);
	useEffect(() => {
		setDraft(joined);
	}, [joined]);
	const commit = () => {
		const next = draft
			.split(/[\n,，、]/)
			.map((item) => item.trim())
			.filter(Boolean);
		if (next.join(joiner) !== joined) onCommit(next);
	};
	return (
		<label className="s-field">
			<span className="s-label">{label}</span>
			<textarea rows={rows} value={draft} onChange={(event) => setDraft(event.target.value)} onBlur={commit} />
			{hint && <span className="s-hint">{hint}</span>}
		</label>
	);
}

/* ============================== 开关与选择 ============================== */

export function Check({ checked, onChange, label, note }: { checked: boolean; onChange: (checked: boolean) => void; label: ReactNode; note?: ReactNode }) {
	return (
		<div className="s-check">
			<label>
				<input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
				<span>{label}</span>
			</label>
			{note && <p className="s-hint s-check-note">{note}</p>}
		</div>
	);
}

/** 二选一的大卡片：引擎、模式等互斥选择 */
export function EngineCard({ on, icon, title, desc, onClick }: { on: boolean; icon: ReactNode; title: string; desc: string; onClick: () => void }) {
	return (
		<button type="button" className={`engine ${on ? "on" : ""}`} aria-pressed={on} onClick={onClick}>
			<span className="engine-icon">{icon}</span>
			<span className="engine-copy">
				<strong>{title}</strong>
				<span>{desc}</span>
			</span>
		</button>
	);
}

/** 单选列表行：左侧圆点，右侧放状态或动作 */
export function OptionRow({
	on,
	disabled,
	title,
	meta,
	onPick,
	trailing,
	children,
	radio = true,
}: {
	on: boolean;
	/** false 时不画单选圆点：只是一行状态 + 动作 */
	radio?: boolean;
	disabled?: boolean;
	title: ReactNode;
	meta?: ReactNode;
	onPick?: () => void;
	trailing?: ReactNode;
	children?: ReactNode;
}) {
	const pickable = Boolean(onPick) && !disabled;
	return (
		<div className={`option-row ${on ? "on" : ""} ${pickable ? "pickable" : ""}`}>
			<div
				className="option-main"
				role={pickable ? "radio" : undefined}
				aria-checked={pickable ? on : undefined}
				tabIndex={pickable ? 0 : undefined}
				onClick={pickable ? onPick : undefined}
				onKeyDown={(event) => {
					if (pickable && (event.key === "Enter" || event.key === " ")) {
						event.preventDefault();
						onPick?.();
					}
				}}
			>
				{radio && <span className={`radio ${on ? "on" : ""} ${disabled ? "off" : ""}`} aria-hidden />}
				<span className="option-copy">
					<span className="option-title">{title}</span>
					{meta && <span className="option-meta">{meta}</span>}
				</span>
			</div>
			{trailing && <div className="option-trailing">{trailing}</div>}
			{children}
		</div>
	);
}

/** 可折叠行：收纳低频的高级项 */
export function Disclosure({ icon, label, meta, children, defaultOpen = false }: { icon?: ReactNode; label: string; meta?: ReactNode; children: ReactNode; defaultOpen?: boolean }) {
	const [open, setOpen] = useState(defaultOpen);
	return (
		<div className={`disclosure ${open ? "open" : ""}`}>
			<button type="button" className="setting-row" aria-expanded={open} onClick={() => setOpen(!open)}>
				{icon}
				<span className="setting-row-label">{label}</span>
				{meta && <span className="setting-row-meta">{meta}</span>}
				<IconChevronDown size={14} className="setting-row-chev" />
			</button>
			{open && <div className="disclosure-body">{children}</div>}
		</div>
	);
}

export function Saved({ show }: { show: boolean }) {
	return (
		<span className={`s-saved ${show ? "show" : ""}`} aria-live="polite">
			<IconCheck size={11} /> 已保存
		</span>
	);
}
