/**
 * [INPUT]: 依赖 lib/format（clock）、lib/markdown 的 inline 与 Icons
 * [OUTPUT]: 导出 OutlineStage 访谈提纲卡片舞台及 parseTopics / serializeTopics / stepTopicState 纯函数
 * [POS]: 录音室主舞台的「提纲」视图。准备态：左侧话题栏可「添加话题」，右侧卡片原地改标题与要点、删除话题，失焦写回 Markdown；
 *        录音态：卡片只读，开启进度计数、话题计时与切话题自动打章节标记。提纲文本仍是 project.script，卡片只是它的另一种编辑面
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect, useMemo, useState } from "react";
import { clock } from "../lib/format";
import { inline } from "../lib/markdown";
import { IconBookmark, IconCheck, IconPlus, IconSparkles, IconTrash } from "./Icons";

export interface TopicCard {
	title: string;
	points: string[];
}

export function parseTopics(script: string): TopicCard[] {
	const lines = script.split("\n");
	const topics: TopicCard[] = [];
	let current: TopicCard | null = null;
	for (const raw of lines) {
		const line = raw.trim();
		if (!line) continue;
		const heading = line.match(/^#{1,3}\s+(.+)$/);
		if (heading) {
			if (current) topics.push(current);
			current = { title: heading[1].trim(), points: [] };
		} else if (!current) {
			const clean = line.replace(/^[-*+•\d.]+\s*/, "");
			current = { title: clean.slice(0, 32), points: clean.length > 32 ? [clean] : [] };
		} else {
			current.points.push(line.replace(/^[-*+•]\s*/, ""));
		}
	}
	if (current) topics.push(current);
	return topics;
}

/** 话题卡写回 Markdown：# 标题 + - 要点，话题之间空一行。parseTopics 的逆运算 */
export function serializeTopics(topics: TopicCard[]): string {
	return topics
		.map((topic) => [`# ${topic.title.trim() || "新话题"}`, ...topic.points.filter((point) => point.trim()).map((point) => `- ${point.trim()}`)].join("\n"))
		.join("\n\n");
}

const OUTLINE_TEMPLATE = `# 开场与嘉宾介绍
- 欢迎收听本期节目，一句话说明今天聊的核心问题
- 请嘉宾用 30 秒介绍自己最近的动态

# 核心话题一：为什么这件事现在很重要
- 背景故事与关键转折点
- 听众最容易踩的 2 个误区

# 核心话题二：实战方法与案例拆解
- 具体怎么做？拆解 3 个可执行步骤
- 分享一个印象最深的真实案例

# 快问快答与收尾总结
- 给听众的一条行动建议
- 下期预告与片尾致谢`;

interface Props {
	script: string;
	recording: boolean;
	paused: boolean;
	elapsed: number;
	onInsertTemplate: (template: string) => void;
	/** 卡片改动写回整份提纲 */
	onChange: (script: string) => void;
	onEditScript: () => void;
	onCompose: () => void;
	onTopicActivate: (title: string) => void;
}

/** 计算提纲话题切换后的纯状态：未开录时只浏览不记完成 */
export function stepTopicState(
	state: { activeIndex: number; done: number[]; topicStartedAt: number },
	nextIndex: number,
	total: number,
	elapsed: number,
	recording: boolean,
	markPrevDone: boolean,
): { activeIndex: number; done: number[]; topicStartedAt: number } {
	if (nextIndex < 0 || nextIndex >= total) return state;
	const done = recording && markPrevDone && !state.done.includes(state.activeIndex)
		? [...state.done, state.activeIndex]
		: state.done;
	return { activeIndex: nextIndex, done, topicStartedAt: elapsed };
}

export function OutlineStage({
	script,
	recording,
	paused,
	elapsed,
	onInsertTemplate,
	onChange,
	onEditScript,
	onCompose,
	onTopicActivate,
}: Props) {
	const topics = useMemo(() => parseTopics(script), [script]);
	const [activeIndex, setActiveIndex] = useState(0);
	const [doneSet, setDoneSet] = useState<Set<number>>(() => new Set());
	const [topicStartedAt, setTopicStartedAt] = useState(0);

	// 每次开录重置已完成话题与单题计时起点，防止准备态残留影响进度
	useEffect(() => {
		setDoneSet(new Set());
		setTopicStartedAt(recording ? elapsed : 0);
		// 仅在录音态切换时重置
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [recording]);

	useEffect(() => {
		if (activeIndex >= topics.length && topics.length > 0) setActiveIndex(0);
	}, [activeIndex, topics.length]);

	/* ---------- 卡片编辑：草稿留在本地，失焦才写回，打字中的空行不会被解析吞掉 ---------- */
	const [draft, setDraft] = useState<{ index: number; title: string; points: string } | null>(null);
	const saveDraft = () => {
		if (!draft) return;
		const next = topics.map((topic, index) =>
			index === draft.index ? { title: draft.title, points: draft.points.split("\n") } : topic,
		);
		setDraft(null);
		const text = serializeTopics(next);
		if (text !== serializeTopics(topics)) onChange(text);
	};
	const addTopic = () => {
		onChange(serializeTopics([...topics, { title: "新话题", points: [] }]));
		setActiveIndex(topics.length);
		setDraft({ index: topics.length, title: "", points: "" });
	};
	const removeTopic = (index: number) => {
		setDraft(null);
		onChange(serializeTopics(topics.filter((_, at) => at !== index)));
		setActiveIndex(Math.max(0, Math.min(index, topics.length - 2)));
	};

	const selectTopic = (index: number, markPrevDone = false) => {
		if (index < 0 || index >= topics.length) return;
		const nextState = stepTopicState(
			{ activeIndex, done: [...doneSet], topicStartedAt },
			index,
			topics.length,
			elapsed,
			recording,
			markPrevDone,
		);
		if (nextState.done.length !== doneSet.size) {
			setDoneSet(new Set(nextState.done));
		}
		setActiveIndex(nextState.activeIndex);
		setTopicStartedAt(nextState.topicStartedAt);
		if (recording && index !== activeIndex) onTopicActivate(topics[index].title);
	};

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (!recording) return;
			const el = event.target as HTMLElement | null;
			if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT")) return;
			if (event.key.toLowerCase() === "n" && topics.length > 0) {
				event.preventDefault();
				selectTopic(Math.min(topics.length - 1, activeIndex + 1), true);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	});

	if (topics.length === 0) {
		return (
			<div className="stage-empty">
				<h3>提纲卡片模式（最适合访谈与双人对谈）</h3>
				<p className="muted" style={{ maxWidth: 460 }}>
					用 Markdown <code># 话题标题</code> 写好本期提纲。录音时点击「下一话题」会自动在时间线上打下同名章节标记，并统计每个话题的聊天时长。
				</p>
				<div className="row">
					<button type="button" className="primary icon-btn" onClick={onCompose}>
						<IconSparkles size={14} /> AI 生成提纲
					</button>
					<button type="button" className="secondary icon-btn" onClick={() => onInsertTemplate(OUTLINE_TEMPLATE)}>
						<IconPlus size={14} /> 套用访谈模板
					</button>
					<button type="button" className="secondary" onClick={onEditScript}>
						自己编写提纲
					</button>
				</div>
			</div>
		);
	}
	const editing = !recording && draft?.index === activeIndex ? draft : null;

	const active = topics[activeIndex] ?? topics[0];
	const next = topics[activeIndex + 1];
	const topicElapsed = recording ? Math.max(0, elapsed - topicStartedAt) : 0;

	return (
		<div className="outline-stage">
			<aside className="outline-rail">
				<div className="outline-rail-head">
					<span className="small-text muted">
						{recording ? `话题进度 ${doneSet.size}/${topics.length}` : `提纲 · ${topics.length} 个话题`}
					</span>
				</div>
				<ul className="outline-list">
					{topics.map((topic, index) => {
						const isDone = recording && doneSet.has(index);
						return (
							<li key={`${index}-${topic.title}`}>
								<button
									type="button"
									className={`outline-item ${index === activeIndex ? "active" : ""} ${isDone ? "done" : ""}`}
									onClick={() => selectTopic(index)}
								>
									<span className="outline-num">{isDone ? <IconCheck size={11} /> : index + 1}</span>
									<span className="outline-title">{topic.title}</span>
								</button>
							</li>
						);
					})}
				</ul>
				{!recording && (
					<div className="outline-rail-foot">
						<button type="button" className="ghost small icon-btn" onClick={addTopic}>
							<IconPlus size={13} /> 添加话题
						</button>
						<button type="button" className="ghost small icon-btn" onClick={onCompose}>
							<IconSparkles size={13} /> AI 补充
						</button>
					</div>
				)}
			</aside>

			<div className="outline-main">
				<div className="outline-card">
					<div className="row">
						<span className="badge blue">
							话题 {activeIndex + 1} / {topics.length}
						</span>
						{recording && (
							<span className="badge ok mono">
								本话题已聊 {clock(topicElapsed)}
								{paused ? "（暂停）" : ""}
							</span>
						)}
					</div>
					{editing ? (
						<div
							className="outline-card-edit"
							onBlur={(event) => {
								if (!event.currentTarget.contains(event.relatedTarget as Node | null)) saveDraft();
							}}
						>
							<input
								// biome-ignore lint/a11y/noAutofocus: 点卡片即编辑
								autoFocus
								className="outline-card-title"
								value={editing.title}
								placeholder="话题标题"
								aria-label="话题标题"
								onChange={(event) => setDraft({ ...editing, title: event.target.value })}
							/>
							<textarea
								className="outline-points-edit"
								rows={Math.max(3, editing.points.split("\n").length + 1)}
								value={editing.points}
								placeholder="一行一个要点或问题"
								aria-label="要点，一行一个"
								onChange={(event) => setDraft({ ...editing, points: event.target.value })}
							/>
						</div>
					) : (
						// biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: 准备态点卡片原地编辑；键盘走「编辑提纲」
						<div
							className={`outline-card-view ${recording ? "" : "editable"}`}
							title={recording ? undefined : "点一下直接修改"}
							onClick={() => !recording && setDraft({ index: activeIndex, title: active.title, points: active.points.join("\n") })}
						>
							<h1 className="outline-card-title">{inline(active.title)}</h1>
							{active.points.length > 0 ? (
								<ul className="outline-points">
									{active.points.map((point, idx) => (
										<li key={idx}>{inline(point)}</li>
									))}
								</ul>
							) : (
								<p className="muted">{recording ? "围绕本话题自由展开讨论。" : "点这里写要点，一行一个。"}</p>
							)}
						</div>
					)}
					<div className="outline-card-actions">
						{recording ? (
							<>
								<button
									type="button"
									className="secondary icon-btn"
									onClick={() => onTopicActivate(active.title)}
									title="以当前话题名称在当前时间打一个章节标记"
								>
									<IconBookmark size={14} /> 打当前章节标
								</button>
								{next ? (
									<button
										type="button"
										className="primary"
										onClick={() => selectTopic(activeIndex + 1, true)}
									>
										下一话题：{next.title.slice(0, 18)} (N) →
									</button>
								) : (
									<button
										type="button"
										className="primary icon-btn"
										onClick={() => setDoneSet((prev) => new Set(prev).add(activeIndex))}
									>
										<IconCheck size={14} /> 标记全部聊完
									</button>
								)}
							</>
						) : (
							<>
								<button
									type="button"
									className="ghost small"
									disabled={activeIndex === 0}
									onClick={() => selectTopic(activeIndex - 1)}
								>
									← 上一话题
								</button>
								<button
									type="button"
									className="ghost small"
									disabled={!next}
									onClick={() => selectTopic(activeIndex + 1)}
								>
									下一话题 →
								</button>
								<div className="spacer" />
								<button type="button" className="ghost small icon-btn danger" onClick={() => removeTopic(activeIndex)}>
									<IconTrash size={13} /> 删除话题
								</button>
								<button type="button" className="ghost small" onClick={onEditScript}>
									编辑全文
								</button>
							</>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}
