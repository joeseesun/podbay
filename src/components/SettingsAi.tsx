/**
 * [INPUT]: 依赖 lib/api 的 api、errorText、Settings、AgentConnection；依赖 lib/ai 的目录与就绪判定；依赖 ServiceEditor；依赖 SettingsControls 原语与 Icons
 * [OUTPUT]: 导出 SettingsAi 分区组件
 * [POS]: 设置页「AI」分区（照 Capwise 的模型设置）。三块：默认模型（服务商与本机助手的模型里选一个）、
 *        云端服务商（已添加的逐个展开编辑，「添加服务商」按中转 / 服务商 / 本机分组挑）、本机 AI 助手（ACP：进分区与启动时自动连上找得到的助手，每个助手可选模型、设为默认、断开；没装的可「获取并连接」）。
 *        AI 精修、节目文案、AI 写稿都用这里的默认模型
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect, useState } from "react";
import { agentChoiceId, LLM_GROUPS, llmChoices, llmProviderReady, useAiCatalog } from "../lib/ai";
import { type AgentConnection, api, errorText, type LlmProvider, type ServiceStore } from "../lib/api";
import { IconCheck, IconChevronDown, IconPlus } from "./Icons";
import { ServiceEditor } from "./ServiceEditor";
import { Block, Disclosure, OptionRow, type SectionProps } from "./SettingsControls";

/* ============================== 默认模型 ============================== */

function DefaultModel({ settings, save, catalog }: SectionProps & { catalog: ReturnType<typeof useAiCatalog> }) {
	const choices = llmChoices(settings, catalog);
	// 旧默认值 acp:{助手}:{模型} 也认作这个助手
	const chosen = settings.llmDefault?.startsWith("acp:") ? settings.llmDefault.split(":").slice(0, 2).join(":") : settings.llmDefault;
	const current = choices.find((choice) => choice.id === chosen) ?? choices[0];
	if (choices.length === 0) {
		return <p className="s-callout warn">还没有可用的模型。在下面添加一个云端服务商，或连接这台电脑上的 AI 助手。</p>;
	}
	return (
		<div className="option-list" role="radiogroup" aria-label="默认模型">
			{choices.map((choice) => (
				<OptionRow
					key={choice.id}
					on={choice.id === current?.id}
					title={choice.title}
					meta={<span className="mono">{choice.meta}</span>}
					onPick={() => void save({ llmDefault: choice.id })}
				/>
			))}
		</div>
	);
}

/* ============================== 云端服务商 ============================== */

function ProviderRow({
	provider,
	settings,
	open,
	onToggle,
	onStore,
	onRemove,
}: {
	provider: LlmProvider;
	settings: SectionProps["settings"];
	open: boolean;
	onToggle: () => void;
	onStore: (store: ServiceStore) => void;
	onRemove: () => void;
}) {
	const ready = llmProviderReady(settings, provider.id);
	const endpoint = settings.llmServices.endpoints[provider.id];
	return (
		<div className={`service-row ${open ? "open" : ""}`}>
			<button type="button" className="service-head" aria-expanded={open} onClick={onToggle}>
				<span className={`status-dot ${ready ? "ok" : "warn"}`} aria-hidden />
				<span className="service-name">{provider.name}</span>
				<span className="service-meta mono">{endpoint?.model || "未选模型"}</span>
				<span className={`service-state ${ready ? "ok-text" : "muted"}`}>{ready ? "已就绪" : "待配置"}</span>
				<IconChevronDown size={14} className="service-chev" />
			</button>
			{open && (
				<ServiceEditor
					kind="llm"
					info={{
						...provider,
						needsKey: provider.group !== "local",
						addressHint: provider.protocol === "openai" ? "https://…/v1/chat/completions" : provider.baseUrl || "https://…",
						discoverable: true,
					}}
					store={settings.llmServices}
					onChange={onStore}
					onTest={async () => `可用 · ${(await api.testLlm(provider.id)).slice(0, 40)}`}
					onRemove={onRemove}
				/>
			)}
		</div>
	);
}

function AddProvider({ providers, onAdd }: { providers: LlmProvider[]; onAdd: (provider: LlmProvider) => void }) {
	const [open, setOpen] = useState(false);
	if (!open) {
		return (
			<button type="button" className="ghost small icon-btn add-service" onClick={() => setOpen(true)}>
				<IconPlus size={13} /> 添加服务商
			</button>
		);
	}
	return (
		<div className="provider-picker">
			{LLM_GROUPS.map(([group, label]) => {
				const items = providers.filter((provider) => provider.group === group);
				if (items.length === 0) return null;
				return (
					<div key={group} className="provider-group">
						<span className="s-label">{label}</span>
						<div className="chip-row">
							{items.map((provider) => (
								<button
									key={provider.id}
									type="button"
									className="chip"
									onClick={() => {
										setOpen(false);
										onAdd(provider);
									}}
								>
									{provider.name}
								</button>
							))}
						</div>
					</div>
				);
			})}
			<button type="button" className="link small-text" onClick={() => setOpen(false)}>
				收起
			</button>
		</div>
	);
}

/* ============================== 本机 AI 助手 ============================== */

function Agents({ settings, save, catalog }: SectionProps & { catalog: ReturnType<typeof useAiCatalog> }) {
	const [detected, setDetected] = useState<AgentConnection[] | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [autoConnecting, setAutoConnecting] = useState(false);

	/** 助手连接由后端命令落盘；这里用 save 拉回最新 Settings 同步界面（save_settings 不会改动连接） */
	const sync = (next: SectionProps["settings"]) => save({ llmDefault: next.llmDefault });

	/** 找一遍，再把找得到、没被断开过的助手静默连上：用户不用逐个点「连接」 */
	const detect = () => {
		setDetected(null);
		api
			.detectAgents()
			.then(async (found) => {
				setDetected(found);
				if (!found.some((agent) => !settings.agents.some((saved) => saved.id === agent.id) && !settings.agentsDisconnected.includes(agent.id))) return;
				setAutoConnecting(true);
				await sync(await api.autoConnectAgents());
			})
			.catch((failure) => setError(errorText(failure)))
			.finally(() => setAutoConnecting(false));
	};
	// biome-ignore lint/correctness/useExhaustiveDependencies: 只在进入分区时找一次
	useEffect(detect, []);

	const run = async (id: string, work: () => Promise<SectionProps["settings"]>) => {
		setBusy(id);
		setError(null);
		try {
			await sync(await work());
		} catch (failure) {
			setError(errorText(failure));
		} finally {
			setBusy(null);
		}
	};

	const presets = catalog?.agents ?? [];
	const installed = presets.filter((preset) => detected?.some((agent) => agent.id === preset.id) || settings.agents.some((agent) => agent.id === preset.id));
	const missing = presets.filter((preset) => !installed.includes(preset));

	const row = (preset: (typeof presets)[number], available: boolean) => {
		const connected = settings.agents.find((agent) => agent.id === preset.id);
		const working = busy === preset.id;
		return (
			<OptionRow
				key={preset.id}
				on={false}
				radio={false}
				title={preset.name}
				meta={
					connected
						? connected.models.length
							? `${connected.models.length} 个模型可选`
							: "使用助手自己的默认模型"
						: available
							? autoConnecting
								? "正在自动连接…"
								: settings.agentsDisconnected.includes(preset.id)
									? "已断开，需要时再连接"
									: "没连上：可能需要先在它的命令行里登录"
							: preset.canPrepare
								? "未安装 · 可自动获取适配器"
								: "未安装"
				}
				trailing={
					working ? (
						<span className="muted small-text">{available ? "正在连接…" : "正在准备…"}</span>
					) : connected ? (
						<>
							{connected.models.length > 0 ? (
								<select
									className="agent-model"
									aria-label={`${preset.name} 使用的模型`}
									value={connected.model}
									onChange={(event) => void run(preset.id, () => api.setAgentModel(preset.id, event.target.value))}
								>
									<option value="">助手默认模型</option>
									{connected.models.map((model) => (
										<option key={model.id} value={model.id}>
											{model.name}
										</option>
									))}
								</select>
							) : (
								<span className="ok-text small-text">
									<IconCheck size={12} /> 已连接
								</span>
							)}
							{settings.llmDefault !== agentChoiceId(preset.id) && (
								<button type="button" className="ghost small" onClick={() => void save({ llmDefault: agentChoiceId(preset.id) })}>
									设为默认
								</button>
							)}
							<button type="button" className="ghost small" onClick={() => void run(preset.id, () => api.connectAgent(preset.id))}>
								刷新模型
							</button>
							<button type="button" className="ghost small" onClick={() => void run(preset.id, () => api.disconnectAgent(preset.id))}>
								断开
							</button>
						</>
					) : available ? (
						<button type="button" className="secondary small" onClick={() => void run(preset.id, () => api.connectAgent(preset.id))}>
							连接
						</button>
					) : (
						preset.canPrepare && (
							<button type="button" className="secondary small" onClick={() => void run(preset.id, () => api.prepareAgent(preset.id))}>
								获取并连接
							</button>
						)
					)
				}
			/>
		);
	};

	return (
		<>
			<div className="option-list">
				{detected === null && settings.agents.length === 0 ? <p className="muted small-text">正在查找这台电脑上的助手…</p> : installed.map((preset) => row(preset, true))}
				{detected !== null && installed.length === 0 && <p className="muted small-text">这台电脑上还没找到 Claude Code、Codex、Gemini CLI 等助手。</p>}
			</div>
			{error && <p className="s-callout error">{error}</p>}
			{missing.length > 0 && (
				<Disclosure label="未安装的助手" meta={`${missing.length} 个`}>
					<div className="option-list">{missing.map((preset) => row(preset, false))}</div>
				</Disclosure>
			)}
			<button type="button" className="link small-text rescan" onClick={detect}>
				重新查找
			</button>
		</>
	);
}

/* ============================== 分区 ============================== */

export function SettingsAi(props: SectionProps) {
	const { settings, save } = props;
	const catalog = useAiCatalog();
	const added = (catalog?.llm ?? []).filter((provider) => provider.id in settings.llmServices.endpoints);
	const [open, setOpen] = useState<string | null>(() => (added.length === 1 ? added[0].id : null));

	const storeLlm = (llmServices: ServiceStore) => void save({ llmServices });

	const add = (provider: LlmProvider) => {
		const endpoints = { ...settings.llmServices.endpoints, [provider.id]: { baseUrl: provider.baseUrl, model: provider.models[0] ?? "" } };
		void save({ llmServices: { ...settings.llmServices, endpoints } });
		setOpen(provider.id);
	};

	const remove = (id: string) => {
		const endpoints = { ...settings.llmServices.endpoints };
		const keys = { ...settings.llmServices.keys };
		delete endpoints[id];
		delete keys[id];
		void save({ llmServices: { endpoints, keys }, llmDefault: settings.llmDefault === id ? null : settings.llmDefault });
		setOpen(null);
	};

	return (
		<>
			<Block title="默认模型" desc="AI 精修（口水词、重复、说错重来、错别字）、节目文案和 AI 写稿都用它。">
				<DefaultModel {...props} catalog={catalog} />
			</Block>

			<Block title="云端服务商" desc="填 API Key 就能用。中转服务一个 Key 能调多家模型；地址可以粘 base URL，会自动补全路径。">
				<div className="service-list">
					{added.map((provider) => (
						<ProviderRow
							key={provider.id}
							provider={provider}
							settings={settings}
							open={open === provider.id}
							onToggle={() => setOpen(open === provider.id ? null : provider.id)}
							onStore={storeLlm}
							onRemove={() => remove(provider.id)}
						/>
					))}
					{catalog && added.length === 0 && <p className="muted small-text">还没有添加服务商。</p>}
				</div>
				{catalog && <AddProvider providers={catalog.llm.filter((provider) => !(provider.id in settings.llmServices.endpoints))} onAdd={add} />}
			</Block>

			<Block
				title="本机 AI 助手"
				desc={
					<>
						用你电脑上已登录的 Claude Code、Codex、Gemini CLI 等（ACP 协议），走它们自己的订阅额度，不需要 API Key。
						只读文字、不碰文件和终端。连接后可在上面设为默认模型。
					</>
				}
			>
				<Agents {...props} catalog={catalog} />
			</Block>
			{settings.llmDefault?.startsWith("acp:") && !settings.agents.some((agent) => settings.llmDefault === agentChoiceId(agent.id) || settings.llmDefault?.startsWith(`${agentChoiceId(agent.id)}:`)) && (
				<p className="s-callout warn">默认的本机助手已断开，会改用第一个可用的服务商。</p>
			)}
		</>
	);
}
