/**
 * [INPUT]: 依赖 lib/api 的 api、errorText、Settings；依赖 SettingsControls 原语
 * [OUTPUT]: 导出 SettingsAi 分区组件与 llmReady 就绪判定
 * [POS]: 设置页「AI」分区：服务商预设 + OpenAI 兼容连接参数 + 连通性测试。AI 精修与节目文案共用这一套配置
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useState } from "react";
import { api, errorText, type Settings } from "../lib/api";
import { Block, type SectionProps, TextField } from "./SettingsControls";

const PRESETS: Array<{ name: string; baseUrl: string; model: string }> = [
	{ name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
	{ name: "豆包（火山方舟）", baseUrl: "https://ark.cn-beijing.volces.com/api/v3", model: "doubao-seed-1-6-250615" },
	{ name: "通义千问", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus" },
	{ name: "Kimi", baseUrl: "https://api.moonshot.cn/v1", model: "kimi-k2-0905-preview" },
	{ name: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4.1-mini" },
	{ name: "Ollama（本地）", baseUrl: "http://localhost:11434/v1", model: "qwen3:8b" },
];

const isLocal = (url: string) => url.includes("localhost") || url.includes("127.0.0.1");

export function llmReady(settings: Settings): boolean {
	const llm = settings.llm;
	return llm.baseUrl.trim() !== "" && llm.model.trim() !== "" && (llm.apiKey.trim() !== "" || isLocal(llm.baseUrl));
}

export function SettingsAi({ settings, save }: SectionProps) {
	const llm = settings.llm;
	const [test, setTest] = useState<{ state: "busy" | "ok" | "fail"; text: string } | null>(null);
	const patch = (next: Partial<Settings["llm"]>) => {
		setTest(null);
		void save({ llm: { ...llm, ...next } });
	};

	const runTest = async () => {
		setTest({ state: "busy", text: "正在连接…" });
		try {
			const reply = await api.testLlm(llm);
			setTest({ state: "ok", text: `可用 · ${reply.slice(0, 40)}` });
		} catch (failure) {
			setTest({ state: "fail", text: errorText(failure) });
		}
	};

	const preset = PRESETS.find((item) => item.baseUrl === llm.baseUrl);

	return (
		<>
			<Block title="模型服务" desc="AI 精修（找出口水词、重复与说错重来，修正错别字）和生成节目文案会用到。支持任何 OpenAI 兼容接口。">
				<div className="chip-row" role="radiogroup" aria-label="服务商">
					{PRESETS.map((item) => (
						<button
							key={item.name}
							type="button"
							role="radio"
							aria-checked={preset === item}
							className={`chip ${preset === item ? "on" : ""}`}
							onClick={() => patch({ baseUrl: item.baseUrl, model: item.model })}
						>
							{item.name}
						</button>
					))}
					<span className={`chip ghosted ${preset ? "" : "on"}`}>自定义</span>
				</div>
			</Block>

			<Block title={preset ? preset.name : "自定义接口"}>
				<TextField
					label="API Key"
					type="password"
					mono
					value={llm.apiKey}
					placeholder={isLocal(llm.baseUrl) ? "本地服务可以留空" : "sk-…"}
					onCommit={(apiKey) => patch({ apiKey })}
				/>
				<div className="s-grid-2">
					<TextField label="接口地址" mono value={llm.baseUrl} placeholder="https://…/v1" onCommit={(baseUrl) => patch({ baseUrl })} />
					<TextField label="模型" mono value={llm.model} placeholder="模型名" onCommit={(model) => patch({ model })} />
				</div>
				<div className="s-actions">
					<button type="button" className="secondary" disabled={test?.state === "busy" || !llmReady(settings)} onClick={() => void runTest()}>
						测试连接
					</button>
					{test && <span className={`small-text ${test.state === "ok" ? "ok-text" : test.state === "fail" ? "error-text" : "muted"}`}>{test.text}</span>}
				</div>
			</Block>
		</>
	);
}
