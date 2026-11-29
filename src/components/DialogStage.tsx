/**
 * [INPUT]: 依赖 react；依赖 lib/api 的 api 与 Settings；依赖 lib/ai 的 llmReady；依赖 lib/dialog 的 DialogFeed；依赖 lib/markdown 的 Markdown；依赖 SettingsDialog 的 dialogSettings、VoicePicker；依赖 lib/notify
 * [OUTPUT]: 导出 DialogStage：录制台「AI 对谈」舞台
 * [POS]: RecordStudio 的第四个舞台。准备态只放三样：这期聊什么、风格（chip）、声音（VoicePicker 卡片可试听），改了直接存进设置，底下一行提示；
 *        开录备课期间显示备课进度；主麦是蓝牙（AirPods 当麦）时多一行琥珀色提醒：蓝牙收音是通话音质；
 *        录音态：AI 与你的一问一答滚动显示（AI 说的话实时出字），状态（AI 在说 / 在听你说 / 重连中）、克制的导演耳麦提词条、可折叠备课提纲抽屉、本场已用 token 与「让 AI 接话」。
 *        开录、停止仍由 RecordStudio 负责，这里不碰录音
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect, useRef, useState } from "react";
import { api, errorText, type Settings } from "../lib/api";
import { llmReady } from "../lib/ai";
import type { DialogFeed } from "../lib/dialog";
import { Markdown } from "../lib/markdown";
import { notify } from "../lib/notify";
import { dialogSettings } from "./SettingsDialog";
import { VoicePicker } from "./VoicePicker";

interface Props {
	recording: boolean;
	starting?: boolean;
	topic: string;
	onTopic: (topic: string) => void;
	feed: DialogFeed;
	onCommit: () => void;
	onSettings: () => void;
	/** 主麦是蓝牙设备（AirPods 等）时的设备名：蓝牙当麦会降成通话音质，要提醒 */
	bluetoothMic?: string | null;
}

const STATE_LABEL: Record<DialogFeed["state"], string> = {
	idle: "正在连接…",
	preparing: "正在备课…",
	listening: "在听你说",
	user: "在听你说",
	ai: "AI 在说",
	reconnecting: "重连中…",
	ended: "AI 已离开",
};

export function DialogStage({ recording, starting = false, topic, onTopic, feed, onCommit, onSettings, bluetoothMic }: Props) {
	const [settings, setSettings] = useState<Settings | null>(null);
	const [showOutline, setShowOutline] = useState(false);
	const list = useRef<HTMLDivElement>(null);

	useEffect(() => {
		api.getSettings().then(setSettings).catch((failure) => notify(errorText(failure), { kind: "error" }));
	}, []);

	useEffect(() => {
		if (!recording) setShowOutline(false);
	}, [recording]);

	// 新的一句出来就滚到底
	useEffect(() => {
		list.current?.scrollTo({ top: list.current.scrollHeight, behavior: "smooth" });
	}, [feed.lines]);

	const dialog = settings ? dialogSettings(settings) : null;
	const update = async (patch: Partial<NonNullable<typeof dialog>>) => {
		if (!settings || !dialog) return;
		try {
			setSettings(await api.saveSettings({ ...settings, dialog: { ...dialog, ...patch } }));
		} catch (failure) {
			notify(errorText(failure), { kind: "error" });
		}
	};
	const bot = dialog?.botName || "小泊";
	const hasLlm = settings ? llmReady(settings) : true;

	if (recording) {
		return (
			<div className="dialog-stage live">
				<div className="dialog-status">
					<span className={`dialog-dot ${feed.state}`} aria-hidden />
					<span>{STATE_LABEL[feed.state]}</span>
					{feed.message && <span className="muted small-text">· {feed.message}</span>}
					<span className="spacer" />
					{feed.outline && (
						<button type="button" className={`ghost small ${showOutline ? "active" : ""}`} onClick={() => setShowOutline((v) => !v)}>
							采访提纲
						</button>
					)}
					{feed.tokens > 0 && (
						<span className="muted small-text mono" title="豆包实时语音本场已用的 token（含声音）">
							已用 {Math.round(feed.tokens / 1000)}k tokens
						</span>
					)}
					<button type="button" className="secondary small" onClick={onCommit} disabled={feed.state === "ai" || feed.state === "ended"} title="我说完了，让 AI 马上接话（空格）">
						让 AI 接话 <kbd>Space</kbd>
					</button>
				</div>
				{feed.cue && (
					<div className="dialog-cue" title={feed.cue}>
						<span className="dialog-cue-tag">导演</span>
						<span className="dialog-cue-text">{feed.cue}</span>
					</div>
				)}
				{showOutline && feed.outline && (
					<div className="dialog-outline-drawer">
						<Markdown text={feed.outline} />
					</div>
				)}
				<div className="dialog-lines" ref={list}>
					{feed.lines.length === 0 && <p className="muted dialog-wait">{bot} 马上开场…</p>}
					{feed.lines.map((line, index) => (
						<div key={index} className={`dialog-line ${line.who} ${line.done ? "" : "pending"}`}>
							<span className="dialog-who">{line.who === "ai" ? bot : "你"}</span>
							<p>{line.text}</p>
						</div>
					))}
				</div>
			</div>
		);
	}

	return (
		<div className="dialog-stage">
			<div className="dialog-setup">
				<header className="dialog-head">
					<h3>和 AI 对谈</h3>
					<p className="muted">{bot} 主持提问，你来聊。录完是两条对齐的音轨。</p>
				</header>
				<textarea
					className="dialog-topic"
					rows={3}
					value={topic}
					disabled={starting}
					aria-label="这期聊什么"
					placeholder="这期聊什么？比如：普通人怎么在 AI 时代做个人品牌"
					onChange={(event) => onTopic(event.target.value)}
				/>
				{starting && (
					<p className="dialog-prep-status small-text" role="status">
						<span className="voice-spin" aria-hidden />
						<span>{feed.message ?? "正在准备对谈…"}</span>
					</p>
				)}
				{dialog && (
					<>
						<section className="dialog-row">
							<div className="dialog-row-head">
								<span>风格</span>
								<button type="button" className="link small-text" onClick={onSettings}>
									编辑
								</button>
							</div>
							<div className="dialog-chips" role="radiogroup" aria-label="主持风格">
								{dialog.styles.map((style) => (
									<button
										key={style.id}
										type="button"
										role="radio"
										aria-checked={dialog.style === style.id}
										className={`chip ${dialog.style === style.id ? "active" : ""}`}
										title={style.prompt}
										disabled={starting}
										onClick={() => void update({ style: style.id })}
									>
										{style.name}
									</button>
								))}
							</div>
						</section>
						<section className="dialog-row">
							<div className="dialog-row-head">
								<span>声音</span>
							</div>
							<VoicePicker value={dialog.voice} onChange={(voice) => void update({ voice })} />
						</section>
					</>
				)}
				{bluetoothMic && (
					<p className="dialog-warn small-text">
						正在用「{bluetoothMic}」当麦克风：蓝牙收音会降成通话音质，AI 的声音也会跟着变差。麦克风换成电脑或外接麦，{bluetoothMic} 只用来听。
					</p>
				)}
				<p className="dialog-tip muted small-text">
					建议戴耳机 · 停顿一下 AI 就接话，按空格让它马上接
					{!starting && dialog && (dialog.prep || dialog.director) && !hasLlm && " · 在 设置 › AI 配好大模型后可自动备课与导演提词"}
				</p>
			</div>
		</div>
	);
}
