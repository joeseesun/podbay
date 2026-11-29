/**
 * [INPUT]: 依赖 react；依赖 lib/api 的 api 与 Settings；依赖 lib/dialog 的 DIALOG_VOICES、voiceName、DialogFeed；依赖 SettingsDialog 的 dialogSettings；依赖 lib/notify
 * [OUTPUT]: 导出 DialogStage：录制台「AI 对谈」舞台
 * [POS]: RecordStudio 的第四个舞台。准备态：这期聊什么、主持风格、声音（改了直接存进设置），以及戴耳机、Key 的提示；
 *        录音态：AI 与你的一问一答滚动显示（AI 说的话实时出字），状态（AI 在说 / 在听你说 / 重连中）、本场已用 token 与「让 AI 接话」。
 *        开录、停止仍由 RecordStudio 负责，这里不碰录音
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect, useRef, useState } from "react";
import { api, errorText, type Settings } from "../lib/api";
import { DIALOG_VOICES, type DialogFeed, voiceName } from "../lib/dialog";
import { notify } from "../lib/notify";
import { dialogSettings } from "./SettingsDialog";

interface Props {
	recording: boolean;
	topic: string;
	onTopic: (topic: string) => void;
	feed: DialogFeed;
	onCommit: () => void;
	onSettings: () => void;
}

const STATE_LABEL: Record<DialogFeed["state"], string> = {
	idle: "正在连接…",
	listening: "在听你说",
	user: "在听你说",
	ai: "AI 在说",
	reconnecting: "重连中…",
	ended: "AI 已离开",
};

export function DialogStage({ recording, topic, onTopic, feed, onCommit, onSettings }: Props) {
	const [settings, setSettings] = useState<Settings | null>(null);
	const list = useRef<HTMLDivElement>(null);

	useEffect(() => {
		api.getSettings().then(setSettings).catch((failure) => notify(errorText(failure), { kind: "error" }));
	}, []);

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

	if (recording) {
		return (
			<div className="dialog-stage live">
				<div className="dialog-status">
					<span className={`dialog-dot ${feed.state}`} aria-hidden />
					<span>{STATE_LABEL[feed.state]}</span>
					{feed.message && <span className="muted small-text">· {feed.message}</span>}
					<span className="spacer" />
					{feed.tokens > 0 && (
						<span className="muted small-text mono" title="豆包实时语音本场已用的 token（含声音）">
							已用 {Math.round(feed.tokens / 1000)}k tokens
						</span>
					)}
					<button type="button" className="secondary small" onClick={onCommit} disabled={feed.state === "ai" || feed.state === "ended"} title="我说完了，让 AI 马上接话（空格）">
						让 AI 接话 <kbd>Space</kbd>
					</button>
				</div>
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
				<h3>和 AI 对谈</h3>
				<p className="muted">
					{bot} 当主持人提问、追问，你来回答。录完得到两条对齐的音轨：你和 {bot}，{bot} 那条自带文稿。
				</p>
				<label className="dialog-field">
					<span>这期聊什么</span>
					<textarea
						rows={3}
						value={topic}
						placeholder="比如：普通人怎么在 AI 时代做个人品牌。可以多写几句背景，AI 会围绕它提问。"
						onChange={(event) => onTopic(event.target.value)}
					/>
				</label>
				{dialog && (
					<>
						<div className="dialog-field">
							<span>主持风格</span>
							<div className="dialog-chips" role="radiogroup" aria-label="主持风格">
								{dialog.styles.map((style) => (
									<button
										key={style.id}
										type="button"
										role="radio"
										aria-checked={dialog.style === style.id}
										className={`chip ${dialog.style === style.id ? "active" : ""}`}
										title={style.prompt}
										onClick={() => void update({ style: style.id })}
									>
										{style.name}
									</button>
								))}
								<button type="button" className="ghost small" onClick={onSettings}>
									改提示词…
								</button>
							</div>
						</div>
						<label className="dialog-field">
							<span>声音</span>
							<select value={dialog.voice} onChange={(event) => void update({ voice: event.target.value })} title={voiceName(dialog.voice)}>
								{DIALOG_VOICES.map((voice) => (
									<option key={voice.id} value={voice.id}>
										{voice.name}（{voice.note}）
									</option>
								))}
							</select>
						</label>
					</>
				)}
				<ul className="dialog-tips muted small-text">
					<li>建议戴耳机：外放也能聊（AI 说话时不听麦克风），但你的音轨会录进一点 AI 的声音。</li>
					<li>你停下约一两秒 AI 就接话；想让它马上接，按空格。AI 说话时插不了话，对谈中不能暂停。</li>
					<li>用的是豆包实时语音（转写里豆包的 Key），按用量计费。</li>
				</ul>
			</div>
		</div>
	);
}
