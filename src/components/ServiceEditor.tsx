/**
 * [INPUT]: 依赖 @tauri-apps/plugin-opener 打开「获取 API Key」网页；依赖 lib/api 的 discoverModels、errorText、Endpoint、ServiceStore；
 *          依赖 SettingsControls 的 TextField；依赖 Icons
 * [OUTPUT]: 导出 ServiceEditor 组件与 ServiceInfo 类型
 * [POS]: 设置页里一个云端服务的编辑面板，「AI」的大模型服务商与「转写」的云端识别共用：API Key、地址、模型（常用模型 +
 *        「获取模型列表」可搜索选择，模型可带中文名）、测试连接、移除。Key 可沿用别处（inheritedKey）只改 ServiceStore 里这一项，由外层 save 落盘
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { openUrl } from "@tauri-apps/plugin-opener";
import { useMemo, useState } from "react";
import { api, type DiscoveredModel, type Endpoint, errorText, type ServiceStore } from "../lib/api";
import { IconRefresh, IconSearch, IconTrash } from "./Icons";
import { TextField } from "./SettingsControls";

export interface ServiceInfo {
	id: string;
	name: string;
	baseUrl: string;
	keyUrl: string | null;
	models: string[];
	/** 与 models 一一对应的中文名；有就显示名字 */
	modelLabels?: string[];
	needsKey: boolean;
	/** Key 没填时沿用的来源，例如「设置 › AI 里 DeepSeek 的 Key」 */
	inheritedKey?: string;
	/** 地址字段的含义：完整请求地址（大模型）或 API 前缀（转写） */
	addressHint: string;
	/** 能不能「获取模型列表」 */
	discoverable: boolean;
}

interface Props {
	kind: "llm" | "asr";
	info: ServiceInfo;
	store: ServiceStore;
	onChange: (store: ServiceStore) => void;
	/** 测试已保存的配置，返回一行结果 */
	onTest: () => Promise<string>;
	onRemove?: () => void;
}

type Status = { state: "busy" | "ok" | "fail"; text: string } | null;

export function ServiceEditor({ kind, info, store, onChange, onTest, onRemove }: Props) {
	const endpoint: Endpoint = store.endpoints[info.id] ?? { baseUrl: info.baseUrl, model: info.models[0] ?? "" };
	const key = store.keys[info.id] ?? "";
	const [test, setTest] = useState<Status>(null);
	const [found, setFound] = useState<DiscoveredModel[] | null>(null);
	const [discovery, setDiscovery] = useState<Status>(null);
	const [query, setQuery] = useState("");

	const patch = (next: Partial<Endpoint>, nextKey?: string) => {
		setTest(null);
		const keys = { ...store.keys };
		if (nextKey !== undefined) {
			if (nextKey) keys[info.id] = nextKey;
			else delete keys[info.id];
		}
		onChange({ endpoints: { ...store.endpoints, [info.id]: { ...endpoint, ...next } }, keys });
	};

	const discover = async () => {
		setDiscovery({ state: "busy", text: "正在获取模型列表…" });
		try {
			const models = await api.discoverModels(kind, info.id, endpoint.baseUrl, key);
			setFound(models);
			setQuery("");
			setDiscovery(models.length ? { state: "ok", text: `找到 ${models.length} 个模型，点一个即可选用` } : { state: "fail", text: "服务没有返回模型，仍可手动填写" });
		} catch (failure) {
			setDiscovery({ state: "fail", text: errorText(failure) });
		}
	};

	const runTest = async () => {
		setTest({ state: "busy", text: "正在连接…" });
		try {
			setTest({ state: "ok", text: await onTest() });
		} catch (failure) {
			setTest({ state: "fail", text: errorText(failure) });
		}
	};

	const shown = useMemo(() => {
		const words = query.trim().toLowerCase();
		const list = found ?? [];
		return (words ? list.filter((m) => `${m.id} ${m.name ?? ""}`.toLowerCase().includes(words)) : list).slice(0, 200);
	}, [found, query]);

	const keyMissing = info.needsKey && !key.trim() && !info.inheritedKey;

	return (
		<div className="service-editor">
			<div className="service-key">
				<TextField
					label="API Key"
					type="password"
					mono
					value={key}
					placeholder={info.inheritedKey ? `留空则沿用${info.inheritedKey}` : info.needsKey ? "粘贴 API Key" : "本机服务通常不需要 Key"}
					onCommit={(value) => patch({}, value)}
				/>
				{info.keyUrl && (
					<button type="button" className="link small-text" onClick={() => void openUrl(info.keyUrl ?? "")}>
						获取 API Key ↗
					</button>
				)}
			</div>

			<div className="s-grid-2">
				<TextField label="地址" mono value={endpoint.baseUrl} placeholder={info.addressHint} onCommit={(baseUrl) => patch({ baseUrl })} />
				<TextField label="模型" mono value={endpoint.model} placeholder="模型名" onCommit={(model) => patch({ model })} />
			</div>

			{info.models.length > 0 && (
				<div className="model-chips" role="group" aria-label="常用模型">
					<span className="s-label">常用</span>
					{info.models.map((model, index) => (
						<button
							key={model}
							type="button"
							className={`chip ${info.modelLabels?.[index] ? "labeled" : ""} ${endpoint.model === model ? "on" : ""}`}
							title={model}
							onClick={() => patch({ model })}
						>
							{info.modelLabels?.[index] ?? model}
						</button>
					))}
				</div>
			)}

			{info.discoverable && (
				<div className="model-discovery">
					<div className="s-actions">
						<button type="button" className="ghost small icon-btn" disabled={discovery?.state === "busy" || keyMissing} onClick={() => void discover()} title={keyMissing ? "先填 API Key" : undefined}>
							<IconRefresh size={13} /> 获取模型列表
						</button>
						{discovery && <span className={`small-text ${discovery.state === "fail" ? "error-text" : "muted"}`}>{discovery.text}</span>}
					</div>
					{found && found.length > 0 && (
						<div className="model-picker">
							{found.length > 8 && (
								<label className="model-search">
									<IconSearch size={13} />
									<input value={query} placeholder="搜索模型" onChange={(event) => setQuery(event.target.value)} aria-label="搜索模型" />
								</label>
							)}
							<div className="model-list" role="listbox" aria-label="获取到的模型">
								{shown.map((model) => (
									<button
										key={model.id}
										type="button"
										role="option"
										aria-selected={endpoint.model === model.id}
										className={`model-item ${endpoint.model === model.id ? "on" : ""}`}
										onClick={() => patch({ model: model.id })}
									>
										<span className="mono">{model.id}</span>
										{model.name && <span className="muted">{model.name}</span>}
									</button>
								))}
								{shown.length === 0 && <p className="muted small-text">没有匹配的模型</p>}
							</div>
						</div>
					)}
				</div>
			)}

			<div className="s-actions service-foot">
				<button type="button" className="secondary small" disabled={test?.state === "busy" || keyMissing || !endpoint.model.trim()} onClick={() => void runTest()}>
					测试连接
				</button>
				{test && <span className={`small-text ${test.state === "ok" ? "ok-text" : test.state === "fail" ? "error-text" : "muted"}`}>{test.text}</span>}
				<div className="spacer" />
				{onRemove && (
					<button type="button" className="ghost small icon-btn danger" onClick={onRemove}>
						<IconTrash size={13} /> 移除
					</button>
				)}
			</div>
		</div>
	);
}
