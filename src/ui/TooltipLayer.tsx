/**
 * [INPUT]: 依赖 react 的 useEffect / useLayoutEffect / useRef / useState；样式位于 ui/ui.css（.ui-tooltip）
 * [OUTPUT]: 导出 TooltipLayer（全局事件委托自定义提示层，零包裹节点，自动接管 data-tip 与原生 title 属性）
 * [POS]: 挂载于 App.tsx 根节点。以单一 fixed 浮层替代全站原生浏览器 title tooltip，支持鼠标悬停与键盘焦点、自动避让视口边缘且零布局抖动
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";

interface TipState {
	text: string;
	anchor: DOMRect;
}

const SHOW_DELAY_MS = 280;
const VIEWPORT_PAD = 10;
const GAP = 7;

/** 向上寻找最近带 data-tip 或原生 title 的元素；遇到原生 title 立刻升格为 data-tip 并移除原生属性 */
function findTipTarget(start: EventTarget | null): { el: HTMLElement; text: string } | null {
	let node = start instanceof HTMLElement ? start : start instanceof Node ? start.parentElement : null;
	while (node && node !== document.body) {
		const nativeTitle = node.getAttribute("title");
		if (nativeTitle && nativeTitle.trim()) {
			node.setAttribute("data-tip", nativeTitle.trim());
			node.removeAttribute("title");
		}
		const tip = node.getAttribute("data-tip");
		if (tip && tip.trim()) {
			return { el: node, text: tip.trim() };
		}
		node = node.parentElement;
	}
	return null;
}

export function TooltipLayer() {
	const [tip, setTip] = useState<TipState | null>(null);
	const [pos, setPos] = useState<{ left: number; top: number; ready: boolean }>({ left: 0, top: 0, ready: false });
	const boxRef = useRef<HTMLDivElement>(null);
	const activeEl = useRef<HTMLElement | null>(null);
	const timer = useRef<number | null>(null);

	useEffect(() => {
		const clearTimer = () => {
			if (timer.current !== null) {
				window.clearTimeout(timer.current);
				timer.current = null;
			}
		};

		const hide = () => {
			clearTimer();
			activeEl.current = null;
			setTip(null);
		};

		const scheduleShow = (el: HTMLElement, text: string, immediate: boolean) => {
			clearTimer();
			activeEl.current = el;
			const open = () => {
				if (activeEl.current !== el || !document.contains(el)) return;
				const rect = el.getBoundingClientRect();
				if (rect.width === 0 && rect.height === 0) return;
				setPos((prev) => ({ ...prev, ready: false }));
				setTip({ text, anchor: rect });
			};
			if (immediate) open();
			else timer.current = window.setTimeout(open, SHOW_DELAY_MS);
		};

		const onPointerOver = (event: PointerEvent) => {
			if (event.pointerType === "touch") return;
			const hit = findTipTarget(event.target);
			if (!hit) {
				if (activeEl.current) hide();
				return;
			}
			if (activeEl.current === hit.el) return;
			scheduleShow(hit.el, hit.text, false);
		};

		const onPointerOut = (event: PointerEvent) => {
			if (!activeEl.current) return;
			const next = event.relatedTarget;
			if (next instanceof Node && activeEl.current.contains(next)) return;
			hide();
		};

		const onFocusIn = (event: FocusEvent) => {
			const hit = findTipTarget(event.target);
			if (!hit) return;
			scheduleShow(hit.el, hit.text, true);
		};

		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") hide();
		};

		document.addEventListener("pointerover", onPointerOver, true);
		document.addEventListener("pointerout", onPointerOut, true);
		document.addEventListener("pointerdown", hide, true);
		document.addEventListener("focusin", onFocusIn, true);
		document.addEventListener("focusout", hide, true);
		document.addEventListener("scroll", hide, true);
		document.addEventListener("keydown", onKeyDown, true);
		window.addEventListener("blur", hide);

		return () => {
			clearTimer();
			document.removeEventListener("pointerover", onPointerOver, true);
			document.removeEventListener("pointerout", onPointerOut, true);
			document.removeEventListener("pointerdown", hide, true);
			document.removeEventListener("focusin", onFocusIn, true);
			document.removeEventListener("focusout", hide, true);
			document.removeEventListener("scroll", hide, true);
			document.removeEventListener("keydown", onKeyDown, true);
			window.removeEventListener("blur", hide);
		};
	}, []);

	useLayoutEffect(() => {
		if (!tip || !boxRef.current) return;
		const box = boxRef.current.getBoundingClientRect();
		const vw = window.innerWidth;
		const vh = window.innerHeight;
		let left = tip.anchor.left + tip.anchor.width / 2 - box.width / 2;
		left = Math.max(VIEWPORT_PAD, Math.min(left, vw - box.width - VIEWPORT_PAD));

		let top = tip.anchor.top - box.height - GAP;
		if (top < VIEWPORT_PAD) {
			top = Math.min(tip.anchor.bottom + GAP, vh - box.height - VIEWPORT_PAD);
		}
		setPos({ left: Math.round(left), top: Math.round(top), ready: true });
	}, [tip]);

	if (!tip) return null;

	return (
		<div
			ref={boxRef}
			role="tooltip"
			className={`ui-tooltip${pos.ready ? " show" : ""}`}
			style={{ left: pos.left, top: pos.top }}
		>
			{tip.text}
		</div>
	);
}
