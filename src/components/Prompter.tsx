/**
 * [INPUT]: 依赖 react；消费 lib/inkFollow 的 InkMode 状态语义与外部注入的 target/position
 * [OUTPUT]: 导出 Prompter 组件、PrompterMode/PrompterTarget 类型与 sentenceStarts 分句函数；# 标题行加粗、# 记号淡化
 * [POS]: 录制台跟读/匀速/手动提词器渲染核心，沿用 §8.1 墨迹跟随高亮语言（墨色/淡墨 + 渐进填充 + 滑动底色块）
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { type MutableRefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { InkMode } from "../lib/inkFollow";

export type PrompterMode = "follow" | "steady" | "manual";

/** Where the highlight should go. `snap` jumps there at once instead of
 * sweeping, which is what a click or a re-read should feel like. */
export interface PrompterTarget {
	offset: number;
	snap: boolean;
	id: number;
}

interface Props {
	text: string;
	mode: PrompterMode;
	rolling: boolean;
	cpm: number;
	fontSize: number;
	fontStyle?: "sans" | "wenkai";
	mirrored?: boolean;
	target: PrompterTarget;
	position: MutableRefObject<number>;
	onJump: (offset: number) => void;
}

interface Paragraph {
	start: number;
	end: number;
	text: string;
}

const READING_LINE = 0.36;
const MANUAL_SCROLL_MS = 2500;
const SWEEP_SECONDS = 0.35;
const CLOSERS = /[\s”’"')）」』】》]/;

function split(text: string): Paragraph[] {
	const out: Paragraph[] = [];
	let start = 0;
	for (const line of text.split("\n")) {
		out.push({ start, end: start + line.length, text: line });
		start += line.length + 1;
	}
	return out;
}

/* Markdown 标题行：# 记号淡化但留在 DOM 里，点字跳转按文本长度累加，偏移不变 */
const HEADING = /^(#{1,4}\s+)/;

function lineBody(text: string) {
	const marker = text.match(HEADING)?.[1];
	if (!marker) return text;
	return (
		<>
			<span className="md-mark">{marker}</span>
			{text.slice(marker.length)}
		</>
	);
}

/** Offsets where sentences begin, for stepping with the arrow keys. */
export function sentenceStarts(text: string): number[] {
	const starts = [0];
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		const ends = /[。！？!?；;…\n]/.test(c) || (c === "." && /\s/.test(text[i + 1] ?? " "));
		if (!ends) continue;
		let j = i + 1;
		while (j < text.length && CLOSERS.test(text[j])) j++;
		if (j < text.length && j !== starts[starts.length - 1]) starts.push(j);
		i = j - 1;
	}
	return starts;
}

function isTyping(target: EventTarget | null): boolean {
	const element = target as HTMLElement | null;
	if (!element) return false;
	return element.tagName === "INPUT" || element.tagName === "TEXTAREA" || element.tagName === "SELECT" || element.isContentEditable;
}

function caretAt(x: number, y: number): { node: Node; offset: number } | null {
	const doc = document as Document & {
		caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
		caretRangeFromPoint?: (x: number, y: number) => Range | null;
	};
	if (doc.caretPositionFromPoint) {
		const position = doc.caretPositionFromPoint(x, y);
		return position ? { node: position.offsetNode, offset: position.offset } : null;
	}
	const range = doc.caretRangeFromPoint?.(x, y);
	return range ? { node: range.startContainer, offset: range.startOffset } : null;
}

export function Prompter({
	text,
	mode,
	rolling,
	cpm,
	fontSize,
	fontStyle = "sans",
	mirrored = false,
	target,
	position,
	onJump,
}: Props) {
	const paragraphs = useMemo(() => split(text), [text]);
	const starts = useMemo(() => sentenceStarts(text), [text]);
	const scroller = useRef<HTMLDivElement>(null);
	const singing = useRef<HTMLSpanElement>(null);
	const pillRef = useRef<HTMLDivElement>(null);
	const pillBodyRef = useRef<HTMLDivElement>(null);
	const pillModeRef = useRef<InkMode>("still");
	const lastAdvanceRef = useRef(0);
	const pendingLeapRef = useRef(false);
	const leapFlipRef = useRef(false);
	const exact = useRef(Math.min(position.current, text.length));
	const goal = useRef(exact.current);
	const [shown, setShown] = useState(Math.floor(exact.current));
	const shownRef = useRef(shown);
	const manualUntil = useRef(0);
	const live = useRef({ mode, rolling, cpm, length: text.length });
	live.current = { mode, rolling, cpm, length: text.length };

	const placePill = useCallback((leap: boolean) => {
		const box = scroller.current;
		const anchor = singing.current;
		const pill = pillRef.current;
		const body = pillBodyRef.current;
		if (!box || !pill) return;
		if (!anchor || anchor.offsetWidth === 0) {
			pill.style.opacity = "0";
			return;
		}
		// 先读位置再写样式
		let x: number;
		let y: number;
		let w: number;
		let h: number;
		if (anchor.offsetParent === box) {
			x = anchor.offsetLeft;
			y = anchor.offsetTop;
			w = anchor.offsetWidth;
			h = anchor.offsetHeight;
		} else {
			const ar = anchor.getBoundingClientRect();
			const br = box.getBoundingClientRect();
			x = ar.left - br.left + box.scrollLeft;
			y = ar.top - br.top + box.scrollTop;
			w = ar.width;
			h = ar.height;
		}
		pill.style.opacity = "1";
		pill.style.transform = `translate3d(${(x - 4).toFixed(1)}px, ${(y - 1).toFixed(1)}px, 0)`;
		pill.style.width = `${(w + 8).toFixed(1)}px`;
		pill.style.height = `${(h + 2).toFixed(1)}px`;
		if (leap && body) {
			leapFlipRef.current = !leapFlipRef.current;
			body.classList.remove("leap-a", "leap-b");
			body.classList.add(leapFlipRef.current ? "leap-a" : "leap-b");
		}
	}, []);

	useLayoutEffect(() => {
		const leap = pendingLeapRef.current;
		pendingLeapRef.current = false;
		placePill(leap);
	}, [shown, text, fontSize, fontStyle, mirrored, placePill]);

	useEffect(() => {
		const box = scroller.current;
		if (!box || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(() => placePill(false));
		observer.observe(box);
		return () => observer.disconnect();
	}, [placePill]);

	useEffect(() => {
		const offset = Math.max(0, Math.min(text.length, target.offset));
		const behind = offset < exact.current - 0.5;
		const bigSkip = Math.abs(offset - exact.current) > 1.2;
		if (target.snap || behind || offset - exact.current > 80) {
			if (bigSkip) pendingLeapRef.current = true;
			exact.current = offset;
			manualUntil.current = 0;
		}
		goal.current = offset;
	}, [target, text.length]);

	useEffect(() => {
		let frame = 0;
		let last = performance.now();
		const tick = (now: number) => {
			const dt = Math.min(0.1, (now - last) / 1000);
			last = now;
			const { mode, rolling, cpm, length } = live.current;
			const prev = Math.min(exact.current, length);
			let value = prev;
			if (mode === "steady") {
				if (rolling) value = Math.min(length, value + (cpm / 60) * dt);
				goal.current = value;
			} else {
				const gap = goal.current - value;
				if (gap > 0) value = Math.min(goal.current, value + Math.max(6, gap / SWEEP_SECONDS) * dt);
			}
			if (Math.abs(value - prev) > 0.0005) lastAdvanceRef.current = now;
			exact.current = value;
			position.current = value;
			const whole = Math.floor(value);
			if (whole !== shownRef.current) {
				shownRef.current = whole;
				setShown(whole);
			}
			singing.current?.style.setProperty("--fill", `${Math.round((value - whole) * 100)}%`);
			const nextMode: InkMode =
				mode === "steady"
					? rolling
						? "play"
						: "still"
					: mode === "manual"
						? goal.current - value > 0.05
							? "play"
							: "still"
						: goal.current - value > 0.05 || now - lastAdvanceRef.current < 180
							? "play"
							: "breathe";
			if (pillRef.current && nextMode !== pillModeRef.current) {
				pillModeRef.current = nextMode;
				pillRef.current.dataset.mode = nextMode;
			}
			const box = scroller.current;
			const anchor = singing.current;
			if (box && anchor && now > manualUntil.current) {
				const desired = Math.max(0, anchor.offsetTop - box.clientHeight * READING_LINE);
				const delta = desired - box.scrollTop;
				if (Math.abs(delta) > 0.5) box.scrollTop += delta * Math.min(1, dt * 5);
			}
			frame = requestAnimationFrame(tick);
		};
		frame = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(frame);
	}, [position]);

	useEffect(() => {
		const keydown = (event: KeyboardEvent) => {
			if (isTyping(event.target) || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
			event.preventDefault();
			const at = exact.current;
			const next =
				event.key === "ArrowDown"
					? (starts.find((start) => start > at + 0.5) ?? text.length)
					: ([...starts].reverse().find((start) => start < at - 2) ?? 0);
			onJump(next);
		};
		window.addEventListener("keydown", keydown);
		return () => window.removeEventListener("keydown", keydown);
	}, [onJump, starts, text.length]);

	const click = useCallback(
		(event: React.MouseEvent) => {
			const selection = window.getSelection();
			if (selection && !selection.isCollapsed) return;
			const caret = caretAt(event.clientX, event.clientY);
			if (!caret) return;
			const host = caret.node instanceof Element ? caret.node : caret.node.parentElement;
			const paragraph = host?.closest<HTMLElement>("[data-start]");
			if (!paragraph) return;
			let local = 0;
			if (caret.node.nodeType === Node.TEXT_NODE) {
				const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
				for (let node = walker.nextNode(); node; node = walker.nextNode()) {
					if (node === caret.node) {
						local += caret.offset;
						break;
					}
					local += node.textContent?.length ?? 0;
				}
			}
			onJump(Number(paragraph.dataset.start) + local);
		},
		[onJump],
	);

	return (
		<div
			className={`prompter${fontStyle === "wenkai" ? " wenkai" : ""}${mirrored ? " mirrored" : ""}`}
			ref={scroller}
			style={{ fontSize }}
			onClick={click}
			onWheel={() => {
				manualUntil.current = performance.now() + MANUAL_SCROLL_MS;
			}}
		>
			<div className="ink-pill" ref={pillRef} data-mode="still" aria-hidden="true">
				<div
					className="ink-pill-body"
					ref={pillBodyRef}
					onAnimationEnd={() => pillBodyRef.current?.classList.remove("leap-a", "leap-b")}
				/>
			</div>
			<div className="prompter-pad" style={{ height: `${READING_LINE * 100}%` }} />
			{paragraphs.map((paragraph) => {
				const gap = paragraph.text.trim() === "" ? " gap" : HEADING.test(paragraph.text) ? " heading" : "";
				if (paragraph.end < shown) {
					return (
						<p key={paragraph.start} data-start={paragraph.start} className={`pp read${gap}`}>
							{lineBody(paragraph.text)}
						</p>
					);
				}
				if (paragraph.start > shown) {
					return (
						<p key={paragraph.start} data-start={paragraph.start} className={`pp next${gap}`}>
							{lineBody(paragraph.text)}
						</p>
					);
				}
				const local = shown - paragraph.start;
				const size = (paragraph.text.codePointAt(local) ?? 0) > 0xffff ? 2 : 1;
				return (
					<p key={paragraph.start} data-start={paragraph.start} className={`pp current${gap}`}>
						<span className="sung">{paragraph.text.slice(0, local)}</span>
						<span className="singing" ref={singing}>
							{paragraph.text.slice(local, local + size)}
						</span>
						<span className="unseen">{paragraph.text.slice(local + size)}</span>
					</p>
				);
			})}
			<div className="prompter-pad" style={{ height: "60%" }} />
		</div>
	);
}
