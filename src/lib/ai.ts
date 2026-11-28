/**
 * [INPUT]: 依赖 lib/api 的 api、AiCatalog、ModelInfo、Settings 类型；依赖 react 的 useEffect / useState
 * [OUTPUT]: 导出 useAiCatalog、llmReady、llmProviderReady、asrReady、llmChoices、LLM_GROUPS、agentChoiceId
 * [POS]: 设置页「AI」「转写」与节目库就绪提示共用的判定层。旧默认值 acp:{助手}:{模型} 也认作这个助手。目录从后端取一次并缓存；
 *        就绪规则与后端 llm::ready / llm::target 保持同一口径：地址、模型、需要时的 Key，或一个已连接的本机助手
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect, useState } from "react";
import { type AiCatalog, api, type LlmGroup, type ModelInfo, type Settings } from "./api";

let cached: Promise<AiCatalog> | null = null;

export function useAiCatalog(): AiCatalog | null {
	const [catalog, setCatalog] = useState<AiCatalog | null>(null);
	useEffect(() => {
		cached ??= api.aiCatalog();
		cached.then(setCatalog).catch(() => {
			cached = null;
		});
	}, []);
	return catalog;
}

export const LLM_GROUPS: Array<[LlmGroup, string]> = [
	["relay", "中转（一个 Key 用多家模型）"],
	["provider", "服务商"],
	["local", "本机服务"],
];

const LOCAL_IDS = new Set(["ollama", "lmstudio", "magpie"]);

export function llmProviderReady(settings: Settings, id: string): boolean {
	const endpoint = settings.llmServices.endpoints[id];
	if (!endpoint || !endpoint.baseUrl.trim() || !endpoint.model.trim()) return false;
	return LOCAL_IDS.has(id) || Boolean(settings.llmServices.keys[id]?.trim());
}

/** 默认模型选本机助手时的 id：模型跟着助手自己的选择走 */
export const agentChoiceId = (agent: string) => `acp:${agent}`;

/** 能被设为默认的模型：配好的服务商 + 每个已连接的助手（用它选中的模型） */
export function llmChoices(settings: Settings, catalog: AiCatalog | null): Array<{ id: string; title: string; meta: string }> {
	const name = (id: string) => catalog?.llm.find((p) => p.id === id)?.name ?? id;
	const providers = Object.keys(settings.llmServices.endpoints)
		.filter((id) => llmProviderReady(settings, id))
		.map((id) => ({ id, title: name(id), meta: settings.llmServices.endpoints[id].model }));
	const agents = settings.agents.map((agent) => ({
		id: agentChoiceId(agent.id),
		title: agent.name,
		meta: `${agent.models.find((model) => model.id === agent.model)?.name ?? "助手默认模型"} · 本机助手`,
	}));
	return [...providers, ...agents];
}

export function llmReady(settings: Settings): boolean {
	return Object.keys(settings.llmServices.endpoints).some((id) => llmProviderReady(settings, id)) || settings.agents.length > 0;
}

export function asrReady(settings: Settings, models: ModelInfo[]): boolean {
	if (settings.asrEngine === "local") return models.some((model) => model.path);
	const endpoint = settings.asrServices.endpoints[settings.asrEngine];
	const key = settings.asrServices.keys[settings.asrEngine]?.trim();
	return settings.asrEngine === "local-server" || settings.asrEngine === "custom" ? Boolean(endpoint?.model) : Boolean(key);
}
