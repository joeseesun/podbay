import { type MutableRefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";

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
	const exact = useRef(Math.min(position.current, text.length));
	const goal = useRef(exact.current);
	const [shown, setShown] = useState(Math.floor(exact.current));
	const shownRef = useRef(shown);
	const manualUntil = useRef(0);
	const live = useRef({ mode, rolling, cpm, length: text.length });
	live.current = { mode, rolling, cpm, length: text.length };

	useEffect(() => {
		const offset = Math.max(0, Math.min(text.length, target.offset));
		const behind = offset < exact.current - 0.5;
		if (target.snap || behind || offset - exact.current > 80) {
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
			let value = Math.min(exact.current, length);
			if (mode === "steady") {
				if (rolling) value = Math.min(length, value + (cpm / 60) * dt);
				goal.current = value;
			} else {
				const gap = goal.current - value;
				if (gap > 0) value = Math.min(goal.current, value + Math.max(6, gap / SWEEP_SECONDS) * dt);
			}
			exact.current = value;
			position.current = value;
			const whole = Math.floor(value);
			if (whole !== shownRef.current) {
				shownRef.current = whole;
				setShown(whole);
			}
			singing.current?.style.setProperty("--fill", `${Math.round((value - whole) * 100)}%`);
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
			<div className="prompter-pad" style={{ height: `${READING_LINE * 100}%` }} />
			{paragraphs.map((paragraph) => {
				const gap = paragraph.text.trim() === "" ? " gap" : "";
				if (paragraph.end < shown) {
					return (
						<p key={paragraph.start} data-start={paragraph.start} className={`pp read${gap}`}>
							{paragraph.text}
						</p>
					);
				}
				if (paragraph.start > shown) {
					return (
						<p key={paragraph.start} data-start={paragraph.start} className={`pp next${gap}`}>
							{paragraph.text}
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
						<span>{paragraph.text.slice(local + size)}</span>
					</p>
				);
			})}
			<div className="prompter-pad" style={{ height: "60%" }} />
		</div>
	);
}
