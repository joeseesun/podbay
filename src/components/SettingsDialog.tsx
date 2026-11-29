/**
 * [INPUT]: 依赖 lib/api 的 DialogSettings/DialogStyle；依赖 lib/ai 的 llmReady；依赖 lib/dialog 的 DIALOG_VOICES；依赖 VoicePicker；依赖 SettingsControls 的 Block/Check/OptionRow/TextField/SectionProps
 * [OUTPUT]: 导出 SettingsDialog 分区与 dialogSettings（补齐缺省字段，含 prep / director）
 * [POS]: 设置页「AI 对谈」分区：AI 主持人的名字与音色、主持风格（预设可改提示词、可新建删除，至少留一个）、
 *        备课与后台导演开关（借用 设置 › AI 默认大模型）、豆包 Key（留空沿用 设置 › 转写 里豆包的 Key）。
 *        录制台的「AI 对谈」舞台读同一份设置，那里只换风格和音色
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { DialogSettings, DialogStyle, Settings } from "../lib/api";
import { llmReady } from "../lib/ai";
import { DIALOG_VOICES } from "../lib/dialog";
import { VoicePicker } from "./VoicePicker";
import { Block, Check, OptionRow, type SectionProps, TextField } from "./SettingsControls";

/** 旧设置没有 dialog 或 prep/director 字段时的兜底（真正的默认预设由后端给出） */
export function dialogSettings(settings: Settings): DialogSettings {
	const fallback: DialogSettings = {
		botName: "小泊",
		voice: DIALOG_VOICES[0].id,
		style: "",
		styles: [],
		key: "",
		prep: true,
		director: true,
	};
	return { ...fallback, ...settings.dialog };
}

export function SettingsDialog({ settings, save }: SectionProps) {
	const dialog = dialogSettings(settings);
	const set = (patch: Partial<DialogSettings>) => void save({ dialog: { ...dialog, ...patch } });
	const setStyle = (id: string, patch: Partial<DialogStyle>) =>
		set({ styles: dialog.styles.map((style) => (style.id === id ? { ...style, ...patch } : style)) });
	const addStyle = () => {
		const id = `custom-${Date.now().toString(36)}`;
		set({ style: id, styles: [...dialog.styles, { id, name: "我的风格", prompt: "描述你想要的主持语气、节奏和追问方式。" }] });
	};
	const removeStyle = (id: string) => {
		const styles = dialog.styles.filter((style) => style.id !== id);
		set({ styles, style: dialog.style === id ? (styles[0]?.id ?? "") : dialog.style });
	};
	const sharedKey = Boolean(settings.asrServices.keys.doubao?.trim());

	return (
		<>
			<Block title="AI 主持人" desc="录制台选「AI 对谈」时，AI 当主持人提问、追问，你当嘉宾回答。录完是两条对齐的音轨，AI 那条自带文稿。">
				<TextField label="名字" value={dialog.botName} placeholder="小泊" onCommit={(botName) => set({ botName: botName || "小泊" })} hint="开场白里的自称，也是 AI 那条音轨的名字。" />
				<div className="s-field">
					<span className="s-label">声音</span>
					<VoicePicker value={dialog.voice} onChange={(voice) => set({ voice })} />
				</div>
			</Block>

			<Block title="主持风格" desc="风格只改语气和追问方式；「一次只问一个问题、把时间留给嘉宾」这些规则总是生效。">
				{dialog.styles.map((style) => (
					<OptionRow
						key={style.id}
						on={dialog.style === style.id}
						title={style.name}
						meta={style.prompt}
						onPick={() => set({ style: style.id })}
						trailing={
							dialog.styles.length > 1 && (
								<button type="button" className="ghost small" onClick={() => removeStyle(style.id)}>
									删除
								</button>
							)
						}
					>
						{dialog.style === style.id && (
							<div className="dialog-style-edit">
								<TextField label="名称" value={style.name} onCommit={(name) => setStyle(style.id, { name: name || style.name })} />
								<TextField label="提示词" rows={3} value={style.prompt} onCommit={(prompt) => setStyle(style.id, { prompt })} />
							</div>
						)}
					</OptionRow>
				))}
				<button type="button" className="secondary small" onClick={addStyle}>
					新建风格
				</button>
			</Block>

			<Block title="备课与后台导演" desc="借用 设置 › AI 里配好的大模型给豆包「当大脑」：不拖慢实时接话，让追问更有深度。没配大模型时自动跳过。">
				<Check
					checked={dialog.prep}
					onChange={(prep) => set({ prep })}
					label="开录前先备课"
					note="点「开始对谈」后多等十几秒，结合主题、播客定位与这档播客往期文稿，生成 3–5 条主线、深问题与避坑点放进人设。"
				/>
				<Check
					checked={dialog.director}
					onChange={(director) => set({ director })}
					label="对谈中导演提词"
					note="每次你说完一段，后台大模型读一遍文稿决定深挖、换题或呼应前文，悄悄更新人设不影响实时响应。"
				/>
				{!llmReady(settings) && (
					<p className="s-hint">当前还没有可用的大模型：去 设置 › AI 配好 DeepSeek 或连接 Claude / Codex 后会自动生效。</p>
				)}
			</Block>

			<Block title="豆包 API Key" desc="用的是豆包「端到端实时语音大模型」（全双工），按用量计费。">
				<TextField
					label="单独的 Key（可留空）"
					type="password"
					mono
					value={dialog.key}
					placeholder={sharedKey ? "留空：用 设置 › 转写 里豆包的 Key" : "sk-…"}
					onCommit={(key) => set({ key })}
					hint={
						sharedKey
							? "留空就用转写里已经配好的豆包 Key。那个 Key 要在火山引擎控制台开通「端到端实时语音大模型」。"
							: "转写里还没有豆包 Key：在这里填一个，或去 设置 › 转写 配好豆包。"
					}
				/>
			</Block>
		</>
	);
}
