/**
 * [INPUT]: 依赖 lib/api 的 aiCompose 与 errorText；依赖 lib/markdown 的 Markdown；依赖 Icons
 * [OUTPUT]: 导出 AiComposeDialog 弹窗组件
 * [POS]: 录音室「AI 写稿 / AI 写提纲」弹窗。一句要求（或点一个快捷提示）→ 生成 → 渲染预览 → 插到末尾或替换全部。
 *        快捷提示按稿子 / 提纲各一组，照 SubCast 问答的做法：点一下填进要求框，可再改。结果只在用户确认后写回节目
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect, useRef, useState } from "react";
import { api, errorText } from "../lib/api";
import { Markdown } from "../lib/markdown";
import { IconRefresh, IconSparkles, IconX } from "./Icons";

export type ComposeKind = "script" | "outline";

const QUICK: Record<ComposeKind, Array<[string, string]>> = {
	script: [
		["开场白", "写一段 30 秒的开场白：问好、一句话说清今天聊什么、为什么值得听"],
		["5 分钟口播稿", "围绕这个主题写一篇约 5 分钟的口播稿："],
		["要点扩写", "把现有内容里的要点扩写成能直接念的口语稿，保留原意"],
		["改得更口语", "把现有稿子改得更口语、更好念：拆长句，去书面腔"],
		["压缩到 3 分钟", "把现有稿子压缩到 3 分钟左右能念完，保留最重要的观点"],
		["结尾与预告", "写一段结尾：总结一句、感谢收听、预告下期"],
	],
	outline: [
		["访谈提纲", "围绕这个主题写一份 4 到 6 个话题的访谈提纲："],
		["单口提纲", "写一份单人口播的提纲，开场、3 个要点、收尾："],
		["加追问", "给现有提纲的每个话题补 2 个值得追问的问题"],
		["补开场收尾", "给现有提纲补上开场破冰和收尾总结两个话题"],
		["快问快答", "加一个「快问快答」话题，5 个轻松的问题"],
	],
};

interface Props {
	kind: ComposeKind;
	/** 当前稿子或提纲全文：作为参考材料发给大模型，也决定能否「插到末尾」 */
	current: string;
	onApply: (text: string) => void;
	onClose: () => void;
}

export function AiComposeDialog({ kind, current, onApply, onClose }: Props) {
	const [instruction, setInstruction] = useState("");
	const [useCurrent, setUseCurrent] = useState(current.trim().length > 0);
	const [result, setResult] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const input = useRef<HTMLTextAreaElement>(null);
	const noun = kind === "outline" ? "提纲" : "稿子";

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.stopPropagation();
				onClose();
			}
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [onClose]);

	const generate = async () => {
		if (!instruction.trim() || busy) return;
		setBusy(true);
		setError(null);
		try {
			setResult(await api.aiCompose(kind, instruction, useCurrent ? current : ""));
		} catch (failure) {
			setError(errorText(failure));
		} finally {
			setBusy(false);
		}
	};

	const pick = (text: string) => {
		setInstruction(text);
		input.current?.focus();
	};

	const apply = (mode: "append" | "replace") => {
		const base = current.trimEnd();
		onApply(mode === "replace" || !base ? result : `${base}\n\n${result}`);
		onClose();
	};

	return (
		<div className="modal-backdrop" onPointerDown={(event) => event.target === event.currentTarget && onClose()}>
			<div className="modal compose-modal" role="dialog" aria-modal="true" aria-labelledby="compose-title">
				<header className="modal-head">
					<IconSparkles size={18} />
					<h2 id="compose-title">AI 写{noun}</h2>
					<div className="spacer" />
					<button type="button" className="ghost icon" aria-label="关闭" onClick={onClose}>
						<IconX size={14} />
					</button>
				</header>

				<div className="compose-quick" role="group" aria-label="快捷提示">
					{QUICK[kind].map(([label, text]) => (
						<button key={label} type="button" className="chip" title={text} onClick={() => pick(text)}>
							{label}
						</button>
					))}
				</div>
				<textarea
					ref={input}
					// biome-ignore lint/a11y/noAutofocus: 弹窗打开即写要求
					autoFocus
					className="compose-input"
					rows={3}
					value={instruction}
					placeholder={`说说你想要什么${noun}，例如：主题、嘉宾、时长、语气。⌘↩ 生成`}
					onChange={(event) => setInstruction(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void generate();
					}}
				/>
				<div className="row">
					{current.trim() && (
						<label className="inline small-text">
							<input type="checkbox" checked={useCurrent} onChange={(event) => setUseCurrent(event.target.checked)} />
							参考现有{noun}
						</label>
					)}
					<div className="spacer" />
					<button type="button" className="primary icon-btn" disabled={!instruction.trim() || busy} onClick={() => void generate()}>
						{result ? <IconRefresh size={13} /> : <IconSparkles size={13} />}
						{busy ? "正在写…" : result ? "重新生成" : "生成"}
					</button>
				</div>

				{error && <p className="banner error">{error}</p>}
				{result && !busy && <Markdown className="compose-result" text={result} />}
				{busy && <div className="compose-result muted small-text">大模型正在写，通常十几秒…</div>}

				{result && !busy && (
					<footer className="modal-actions">
						<button type="button" className="ghost" onClick={() => apply("replace")}>
							替换全部
						</button>
						<button type="button" className="primary" onClick={() => apply("append")}>
							{current.trim() ? "插到末尾" : `用这份${noun}`}
						</button>
					</footer>
				)}
			</div>
		</div>
	);
}
