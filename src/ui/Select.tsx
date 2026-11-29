/**
 * [INPUT]: 依赖 react 与 react-dom 的 createPortal
 * [OUTPUT]: 导出 Select（自绘下拉）与 SelectOption 类型
 * [POS]: src/ui 原语，取代原生 <select>。按钮显示当前项 + 小箭头；点开是浮在 body 上的面板（固定定位，不被滚动容器裁切，
 *        下面放不下就往上翻），每项可带一行说明。键盘：↑↓ 移动、Enter/空格 选中、Esc 关、Tab 关。值的类型由调用方决定（string）
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface SelectOption {
	value: string;
	label: string;
	/** 第二行灰字说明 */
	note?: string;
	disabled?: boolean;
}

interface Props {
	value: string;
	options: SelectOption[];
	onChange: (value: string) => void;
	"aria-label"?: string;
	title?: string;
	disabled?: boolean;
	/** compact = 22px 高，用在工具条 */
	size?: "default" | "compact";
	className?: string;
	/** 没有匹配项时按钮上显示的字 */
	placeholder?: string;
}

const PANEL_GAP = 4;
const MAX_PANEL = 320;

export function Select({ value, options, onChange, title, disabled, size = "default", className = "", placeholder = "请选择", ...rest }: Props) {
	const [open, setOpen] = useState(false);
	const [active, setActive] = useState(0);
	const [place, setPlace] = useState<{ left: number; top: number; width: number; up: boolean } | null>(null);
	const button = useRef<HTMLButtonElement>(null);
	const panel = useRef<HTMLDivElement>(null);
	const listId = useId();
	const current = options.find((option) => option.value === value);

	const show = () => {
		if (disabled) return;
		const rect = button.current?.getBoundingClientRect();
		if (!rect) return;
		const below = window.innerHeight - rect.bottom;
		const up = below < Math.min(MAX_PANEL, options.length * 34 + 12) && rect.top > below;
		setPlace({ left: rect.left, top: up ? rect.top - PANEL_GAP : rect.bottom + PANEL_GAP, width: rect.width, up });
		setActive(Math.max(0, options.findIndex((option) => option.value === value)));
		setOpen(true);
	};
	const close = (focus = true) => {
		setOpen(false);
		if (focus) button.current?.focus();
	};
	const pick = (index: number) => {
		const option = options[index];
		if (!option || option.disabled) return;
		if (option.value !== value) onChange(option.value);
		close();
	};

	// 点面板外关闭；窗口尺寸变了也关，免得面板悬在错的位置
	useEffect(() => {
		if (!open) return;
		const onDown = (event: MouseEvent) => {
			const target = event.target as Node;
			if (!panel.current?.contains(target) && !button.current?.contains(target)) close(false);
		};
		const onResize = () => close(false);
		window.addEventListener("mousedown", onDown, true);
		window.addEventListener("resize", onResize);
		return () => {
			window.removeEventListener("mousedown", onDown, true);
			window.removeEventListener("resize", onResize);
		};
	}, [open]); // eslint-disable-line react-hooks/exhaustive-deps

	// 高亮项滚进视野
	useLayoutEffect(() => {
		if (!open) return;
		panel.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
	}, [active, open]);

	const step = (delta: number) => {
		if (options.length === 0) return;
		let next = active;
		for (let i = 0; i < options.length; i++) {
			next = (next + delta + options.length) % options.length;
			if (!options[next].disabled) break;
		}
		setActive(next);
	};

	const onKeyDown = (event: React.KeyboardEvent) => {
		if (!open) {
			if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) {
				event.preventDefault();
				show();
			}
			return;
		}
		if (event.key === "ArrowDown") step(1);
		else if (event.key === "ArrowUp") step(-1);
		else if (event.key === "Enter" || event.key === " ") pick(active);
		else if (event.key === "Escape") {
			event.stopPropagation();
			close();
		} else if (event.key === "Tab") close(false);
		else return;
		event.preventDefault();
	};

	return (
		<>
			<button
				ref={button}
				type="button"
				className={`ui-select ${size} ${open ? "open" : ""} ${className}`}
				aria-haspopup="listbox"
				aria-expanded={open}
				aria-controls={open ? listId : undefined}
				aria-label={rest["aria-label"]}
				title={title}
				disabled={disabled}
				onClick={() => (open ? close() : show())}
				onKeyDown={onKeyDown}
			>
				<span className="ui-select-label">{current?.label ?? placeholder}</span>
				<svg className="ui-select-caret" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
					<path d="M2.5 3.75 5 6.25l2.5-2.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
				</svg>
			</button>
			{open &&
				place &&
				createPortal(
					<div
						ref={panel}
						id={listId}
						role="listbox"
						className="ui-select-panel"
						style={{
							left: Math.min(place.left, window.innerWidth - Math.max(place.width, 180) - 8),
							minWidth: place.width,
							...(place.up ? { bottom: window.innerHeight - place.top } : { top: place.top }),
						}}
					>
						{options.map((option, index) => (
							<div
								key={option.value}
								role="option"
								data-index={index}
								aria-selected={option.value === value}
								aria-disabled={option.disabled || undefined}
								className={`ui-select-option ${index === active ? "active" : ""} ${option.value === value ? "chosen" : ""} ${option.disabled ? "disabled" : ""}`}
								onMouseEnter={() => setActive(index)}
								onMouseDown={(event) => event.preventDefault()}
								onClick={() => pick(index)}
							>
								<span className="ui-select-check" aria-hidden="true">
									{option.value === value && (
										<svg width="12" height="12" viewBox="0 0 12 12">
											<path d="m2.5 6.2 2.3 2.3 4.7-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
										</svg>
									)}
								</span>
								<span className="ui-select-copy">
									<span>{option.label}</span>
									{option.note && <span className="ui-select-note">{option.note}</span>}
								</span>
							</div>
						))}
					</div>,
					document.body,
				)}
		</>
	);
}
