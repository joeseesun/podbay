/**
 * [INPUT]: 依赖 lib/review 的建议队列与接受/拒绝；依赖 lib/api、lib/stores 的 playback 做片段试听；依赖 lib/notify 提供批量撤销；依赖 lib/timeline、lib/format 与 Icons
 * [OUTPUT]: 导出 ReviewQueue（审阅时的当前建议卡片）与 TrimSummary（本期精简概览）
 * [POS]: 检查器里精简相关的两块（DESIGN.md §4.3、§4.6），不再是单独的标签。
 *        TrimSummary 在「本期」页：剪后时长、已精简、待审、开始审阅、按类全部剪掉、AI 精修、长停顿规则。
 *        ReviewQueue 在审阅时占满检查器：像审代码 diff 一样逐条过建议；active 时在捕获阶段接管 J/K/Enter/X/Space/O，优先于 Editor 的全局快捷键
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type Project, type Timeline } from "../lib/api";
import { clock, duration } from "../lib/format";
import { notify } from "../lib/notify";
import { acceptKind, acceptSuggestion, buildQueue, rejectSuggestion, SUGGESTION_KINDS, type Suggestion } from "../lib/review";
import { playback } from "../lib/stores";
import { sessionToOutput } from "../lib/timeline";
import type { ProjectHandle } from "../lib/useProject";
import { IconChevronDown, IconRefresh, IconSparkles } from "./Icons";
import { Section } from "./InspectorFields";

const PAD = 1.5;
const LABEL = Object.fromEntries(SUGGESTION_KINDS.map((kind) => [kind.id, kind.label])) as Record<string, string>;

/* ============================== 片段试听 ============================== */

/** 依次播放若干输出时间段；返回取消函数。用户手动暂停即视为取消 */
function playSegments(segments: Array<[number, number]>): () => void {
	let index = 0;
	let jumping = true;
	const off = playback.subscribe(() => {
		const status = playback.get();
		const [from, to] = segments[index];
		if (jumping) {
			if (status.playing && status.time >= from - 0.1 && status.time < to) jumping = false;
			return;
		}
		if (!status.playing) return off();
		if (status.time < to - 0.02) return;
		index++;
		if (index >= segments.length) {
			off();
			void api.pause();
			return;
		}
		jumping = true;
		void api.play(segments[index][0]);
	});
	void api.play(Math.max(0, segments[0][0]));
	return off;
}

function isTyping(target: EventTarget | null): boolean {
	const element = target as HTMLElement | null;
	return Boolean(element && (element.tagName === "INPUT" || element.tagName === "TEXTAREA" || element.tagName === "SELECT" || element.isContentEditable));
}

/* ============================== 面板 ============================== */

interface QueueProps {
	project: Project;
	timeline: Timeline;
	commit: ProjectHandle["commit"];
	/** 正在审阅且检查器可见时才接管键盘 */
	active: boolean;
	/** 「开始审阅」递增信号：立即聚焦第 1 条建议、高亮文稿并试听 */
	startSignal?: number;
	/** 把当前建议的字词告诉文稿，用于滚动与高亮 */
	onFocus: (keys: Array<[number, number]> | null) => void;
	/** 完成审阅，检查器回到原来的内容 */
	onDone: () => void;
}

export function ReviewQueue({ project, timeline, commit, active, startSignal = 0, onFocus, onDone }: QueueProps) {
	const queue = useMemo(() => buildQueue(project), [project]);
	const [cursor, setCursor] = useState(0);
	const [pulsing, setPulsing] = useState(false);
	const index = Math.min(cursor, Math.max(0, queue.length - 1));
	const current: Suggestion | undefined = queue[index];
	const stopPreview = useRef<() => void>(() => undefined);
	const cardRef = useRef<HTMLElement>(null);
	/** 用户动过队列或点击「开始审阅」后「进入即试听」 */
	const armed = useRef(false);

	const out = useCallback((session: number) => sessionToOutput(timeline, session), [timeline]);

	const preview = useCallback(
		(item: Suggestion | undefined, original = false) => {
			stopPreview.current();
			if (!item) return;
			const start = out(item.span.start);
			const end = out(item.span.end);
			stopPreview.current = playSegments(
				original
					? [[Math.max(0, start - PAD), end + PAD]]
					: [
							[Math.max(0, start - PAD), start],
							[end, end + PAD],
						],
			);
		},
		[out],
	);

	useEffect(() => () => stopPreview.current(), []);

	useEffect(() => {
		onFocus(active && current ? current.keys : null);
	}, [active, current, onFocus]);

	useEffect(() => {
		if (active && armed.current && current) preview(current);
	}, [active, current?.id, preview]);

	const triggerRef = useRef({ current, preview, onFocus });
	triggerRef.current = { current, preview, onFocus };
	useEffect(() => {
		if (!startSignal) return;
		const { current: item, preview: playItem, onFocus: focus } = triggerRef.current;
		if (!item) {
			notify("没有待审的建议了。");
			return;
		}
		armed.current = true;
		focus(item.keys);
		playItem(item);
		cardRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
		setPulsing(true);
		const timer = setTimeout(() => setPulsing(false), 650);
		return () => clearTimeout(timer);
	}, [startSignal]);

	const move = useCallback((delta: number) => {
		armed.current = true;
		setCursor((value) => Math.max(0, Math.min(queue.length - 1, Math.min(value, queue.length - 1) + delta)));
	}, [queue.length]);

	const decide = useCallback(
		(accept: boolean) => {
			if (!current) return;
			armed.current = true;
			commit(accept ? acceptSuggestion(project, current) : rejectSuggestion(project, current));
		},
		[commit, current, project],
	);

	/* ---------- 键盘：捕获阶段接管，先于 Editor 的全局快捷键 ---------- */
	useEffect(() => {
		if (!active || queue.length === 0) return;
		const keydown = (event: KeyboardEvent) => {
			if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || isTyping(event.target)) return;
			const key = event.key.toLowerCase();
			const handled =
				key === "j" ? (move(1), true)
				: key === "k" ? (move(-1), true)
				: key === "enter" ? (decide(true), true)
				: key === "x" ? (decide(false), true)
				: key === " " ? (preview(current), true)
				: key === "o" ? (preview(current, true), true)
				: false;
			if (handled) {
				event.preventDefault();
				event.stopImmediatePropagation();
			}
		};
		window.addEventListener("keydown", keydown, true);
		return () => window.removeEventListener("keydown", keydown, true);
	}, [active, current, decide, move, preview, queue.length]);

	return (
		<div className="panel review">
			<div className="review-banner">
				<strong>审阅建议</strong>
				<span className="muted small-text">{queue.length > 0 ? `还剩 ${queue.length} 条` : "全部过完了"}</span>
				<span className="spacer" />
				<button type="button" className="secondary small" onClick={onDone} title="完成审阅 (Esc)">
					完成
				</button>
			</div>
			{current ? (
				<section ref={cardRef} className={`review-card${pulsing ? " pulse" : ""}`} aria-label="当前建议">
					<header className="review-head">
						<span className="kind-tag">{LABEL[current.kind]}</span>
						<button type="button" className="review-time mono" onClick={() => preview(current, true)} title="听原声 (O)">
							{clock(out(current.span.start))}
						</button>
						<span className="review-count">
							{index + 1} / {queue.length}
						</span>
					</header>
					<p className="review-context">
						<span>{current.context[0]}</span>
						<mark>{current.context[1]}</mark>
						<span>{current.context[2]}</span>
					</p>
					<div className="review-decide">
						<button type="button" className="primary small" onClick={() => decide(true)}>
							剪掉 <kbd>↵</kbd>
						</button>
						<button type="button" className="secondary small" onClick={() => decide(false)}>
							保留 <kbd>X</kbd>
						</button>
					</div>
					<footer className="review-nav">
						<button type="button" className="ghost small" onClick={() => preview(current)} title="试听剪掉后的效果 (空格)">
							试听 <kbd>␣</kbd>
						</button>
						<button type="button" className="ghost small" onClick={() => preview(current, true)} title="听原声 (O)">
							原声 <kbd>O</kbd>
						</button>
						<span className="spacer" />
						<button type="button" className="ghost icon" disabled={index === 0} onClick={() => move(-1)} title="上一条 (K)" aria-label="上一条">
							<IconChevronDown size={14} className="flip-up" />
						</button>
						<button type="button" className="ghost icon" disabled={index >= queue.length - 1} onClick={() => move(1)} title="下一条 (J)" aria-label="下一条">
							<IconChevronDown size={14} />
						</button>
					</footer>
				</section>
			) : (
				<p className="review-done">没有待审的建议了。</p>
			)}

		</div>
	);
}

interface SummaryProps {
	project: Project;
	timeline: Timeline;
	commit: ProjectHandle["commit"];
	/** AI 精修正在跑 */
	reviewing: boolean;
	onAiReview: () => void;
	onRedetect: () => void;
	onStartReview: () => void;
}

/** 本期精简概览：三个数字、开始审阅、按类全部剪掉、AI 精修、长停顿规则 */
export function TrimSummary({ project, timeline, commit, reviewing, onAiReview, onRedetect, onStartReview }: SummaryProps) {
	const queue = useMemo(() => buildQueue(project), [project]);
	const [ruleOpen, setRuleOpen] = useState(project.pauseRule.enabled);
	const batch = (kind: Suggestion["kind"], count: number) => {
		const before = project;
		commit(acceptKind(project, queue, kind));
		notify(`已接受 ${count} 条${LABEL[kind]}`, { action: { label: "撤销", run: () => commit(before) } });
	};
	const saved = timeline.sessionDuration - timeline.voiceDuration;
	const rule = project.pauseRule;
	const setRule = (patch: Partial<typeof rule>) => commit({ ...project, pauseRule: { ...rule, ...patch } }, { coalesce: "pause" });
	const kinds = SUGGESTION_KINDS.map((kind) => ({ ...kind, count: queue.filter((item) => item.kind === kind.id).length })).filter((kind) => kind.count > 0);

	return (
		<Section title="精简">
			<div className="panel review">
			<div className="stat-row">
				<div>
					<div className="stat">{clock(timeline.voiceDuration)}</div>
					<div className="muted small-text">剪后时长</div>
				</div>
				<div>
					<div className="stat">{saved > 0.05 ? duration(saved) : "—"}</div>
					<div className="muted small-text">已精简</div>
				</div>
				<div>
					<div className="stat">{queue.length}</div>
					<div className="muted small-text">待审</div>
				</div>
			</div>
			{queue.length > 0 && (
				<button type="button" className="primary" onClick={onStartReview}>
					逐条审阅 {queue.length} 条建议
				</button>
			)}
			{kinds.length > 0 && (
				<ul className="review-kinds">
					{kinds.map((kind) => (
						<li key={kind.id}>
							<span className="review-kind-name">
								<strong>{kind.label}</strong>
								<span className="muted small-text">{kind.hint}</span>
							</span>
							<button type="button" className="ghost small" onClick={() => batch(kind.id, kind.count)}>
								全部剪掉 {kind.count}
							</button>
						</li>
					))}
				</ul>
			)}

			<div className="row">
				<button type="button" className="secondary grow icon-btn" disabled={reviewing} onClick={onAiReview}>
					<IconSparkles size={13} />
					{reviewing ? "AI 精修中…" : "AI 精修（语义判断与纠错）"}
				</button>
				<button type="button" className="ghost icon" onClick={onRedetect} title="按设置里的口水词表重新检测" aria-label="重新检测">
					<IconRefresh size={14} />
				</button>
			</div>

			<div className={`review-rule ${ruleOpen ? "open" : ""}`}>
				<button type="button" className="review-rule-head" aria-expanded={ruleOpen} onClick={() => setRuleOpen(!ruleOpen)}>
					<span>长停顿规则</span>
					<span className="muted small-text">{rule.enabled ? `长于 ${rule.longerThan.toFixed(1)} 秒压缩` : "关闭"}</span>
					<IconChevronDown size={13} />
				</button>
				{ruleOpen && (
					<div className="review-rule-body">
						<label className="inline">
							<input type="checkbox" checked={rule.enabled} onChange={(event) => setRule({ enabled: event.target.checked })} />
							自动缩短长于 {rule.longerThan.toFixed(1)} 秒的静音
						</label>
						<label className="slider-row">
							<span>触发阈值</span>
							<input type="range" min={0.4} max={4} step={0.1} value={rule.longerThan} onChange={(event) => setRule({ longerThan: Number(event.target.value) })} />
							<span className="value">{rule.longerThan.toFixed(1)} s</span>
						</label>
						<label className="slider-row">
							<span>保留气口</span>
							<input
								type="range"
								min={0.1}
								max={1.5}
								step={0.05}
								value={rule.keep}
								onChange={(event) => setRule({ keep: Math.min(Number(event.target.value), rule.longerThan) })}
							/>
							<span className="value">{rule.keep.toFixed(2)} s</span>
						</label>
						<p className="muted small-text">只裁能量判定的真正静音，笑声和自然呼吸会保留。</p>
					</div>
				)}
			</div>
			</div>
		</Section>
	);
}
