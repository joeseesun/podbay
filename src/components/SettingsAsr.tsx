/**
 * [INPUT]: 依赖 lib/api 的 api、errorText、ModelInfo、AsrService；依赖 lib/ai 的 useAiCatalog；依赖 ServiceEditor；依赖 lib/stores 的 tasks、onTask、useStore；依赖 SettingsControls 原语与 Icons；依赖 ui/ 的 Select
 * [OUTPUT]: 导出 SettingsAsr 分区组件
 * [POS]: 设置页「转写」分区：先选引擎（本机 / 云端）。本机模型列表含 Qwen3-ASR 与 Whisper，并标出复用自哪个软件；
 *        云端列出 asr::cloud 的服务（豆包只要 API Key），选中项就地展开 ServiceEditor；最后是识别偏好
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect, useState } from "react";
import { asrKey, useAiCatalog } from "../lib/ai";
import { api, type AsrService, errorText, type ModelInfo } from "../lib/api";
import { onTask, tasks, useStore } from "../lib/stores";
import { IconCheck, IconCloud, IconCpu } from "./Icons";
import { ServiceEditor } from "./ServiceEditor";
import { Block, Check, EngineCard, ListField, OptionRow, type SectionProps } from "./SettingsControls";
import { Select } from "../ui/Select";

const LANGUAGES: Array<[string, string]> = [
	["zh", "中文"],
	["en", "英语"],
	["ja", "日语"],
	["yue", "粤语"],
	["auto", "自动识别"],
];

function size(mb: number): string {
	return mb >= 1000 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`;
}

/* ============================== 本机模型列表 ============================== */

function LocalModels({ settings, save, models, onError, onRescan }: SectionProps & { models: ModelInfo[]; onError: (message: string) => void; onRescan: () => void }) {
	const running = useStore(tasks).filter((task) => task.kind === "model" && task.status === "running");
	const installed = models.filter((model) => model.path);
	const hasFast = models.some((model) => model.engine === "whisper" && model.path && /base|small|tiny/.test(model.name.toLowerCase() + model.id));
	const hasQwen = models.some((model) => model.engine === "qwen3" && model.path);

	const download = (id: string) => {
		api.downloadModel(id).catch((failure) => onError(errorText(failure)));
	};

	return (
		<Block title="本机模型" desc="会先查找这台电脑上其他软件（SubCast、Whisper 类应用、Hugging Face 缓存等）已下载的模型，找到就原地使用，不重复下载。">
			<div className="option-list" role="radiogroup" aria-label="转写模型">
				<OptionRow
					on={!settings.whisperModel}
					disabled={installed.length === 0}
					title="自动选择"
					meta={installed.length ? "有 Qwen3-ASR 时优先用它，否则用最准的 Whisper" : "先下载下面任意一个模型"}
					onPick={() => void save({ whisperModel: null })}
				/>
				{models.map((model) => {
					const task = running.find((item) => item.trackId === model.id);
					const chosen = settings.whisperModel === model.id || (model.path !== null && settings.whisperModel === model.path);
					return (
						<OptionRow
							key={model.id}
							on={chosen}
							disabled={!model.path}
							title={model.name}
							meta={[model.note, size(model.sizeMb)].filter(Boolean).join(" · ")}
							onPick={() => void save({ whisperModel: model.id })}
							trailing={
								model.path ? (
									model.source ? (
										<span className="tag" title={model.path}>
											来自 {model.source}
										</span>
									) : (
										<span className="ok-text small-text">
											<IconCheck size={12} /> 已下载
										</span>
									)
								) : task ? (
									<>
										<span className="mono small-text muted">{Math.round(task.progress * 100)}%</span>
										<button type="button" className="ghost small" onClick={() => void api.cancelTask(task.id)}>
											取消
										</button>
									</>
								) : (
									model.downloadable && (
										<button type="button" className="secondary small" onClick={() => download(model.id)}>
											下载
										</button>
									)
								)
							}
						>
							{task && (
								<div className="option-progress" aria-hidden>
									<div style={{ width: `${Math.max(2, task.progress * 100)}%` }} />
								</div>
							)}
						</OptionRow>
					);
				})}
			</div>
			{!hasFast && installed.length > 0 && (
				<p className="s-callout warn">
					{hasQwen
						? "Qwen3-ASR 的逐字时间和提词跟读都靠「Base（量化）」（约 60 MB），建议下载。没有它时，Qwen 的时间只能按句估算。"
						: "没有小模型时，提词器会用大模型跟读，可能明显滞后。建议再下载「Base（量化）」（约 60 MB）。"}
				</p>
			)}
			<button type="button" className="link small-text rescan" onClick={onRescan}>
				重新查找本机已有的模型
			</button>
			<Check checked={settings.hfMirror} onChange={(hfMirror) => void save({ hfMirror })} label="优先从国内镜像 hf-mirror.com 下载模型" />
		</Block>
	);
}

/* ============================== 云端识别 ============================== */

function CloudServices({ settings, save, models }: SectionProps & { models: ModelInfo[] }) {
	const catalog = useAiCatalog();
	const services = catalog?.asr ?? [];
	const chosen = services.find((service) => service.id === settings.asrEngine) ?? services[0];
	const hasTiming = models.some((model) => model.engine === "whisper" && model.path);

	const pick = (service: AsrService) => {
		const endpoints = settings.asrServices.endpoints[service.id]
			? settings.asrServices.endpoints
			: { ...settings.asrServices.endpoints, [service.id]: { baseUrl: service.baseUrl, model: service.models[0] ?? "" } };
		void save({ asrEngine: service.id, asrServices: { ...settings.asrServices, endpoints } });
	};

	return (
		<Block title="云端识别" desc="音频会上传到服务商识别，按量计费。泊声按字剪辑：豆包自带逐字时间；其他服务的逐字时间由本机 Whisper 对齐补上。">
			<div className="option-list" role="radiogroup" aria-label="云端识别服务">
				{services.map((service) => {
					const on = service.id === chosen?.id && settings.asrEngine !== "local";
					const configured = Boolean(asrKey(settings, service)) || !service.needsKey;
					const sharedFrom = service.llmKey && settings.llmServices.keys[service.llmKey]?.trim() ? catalog?.llm.find((p) => p.id === service.llmKey)?.name : undefined;
					return (
						<OptionRow
							key={service.id}
							on={on}
							title={service.name}
							meta={service.note}
							onPick={() => pick(service)}
							trailing={
								<>
									{service.wordTimes && <span className="tag">逐字时间</span>}
									{configured && settings.asrServices.endpoints[service.id] && (
										<span className="ok-text small-text">
											<IconCheck size={12} /> 已配置
										</span>
									)}
								</>
							}
						>
							{on && (
								<ServiceEditor
									kind="asr"
									info={{
										...service,
										addressHint: "https://…/v1",
										discoverable: service.protocol !== "doubao" && service.protocol !== "deepSeek",
										inheritedKey: sharedFrom ? ` 设置 › AI 里 ${sharedFrom} 的 Key` : undefined,
									}}
									store={settings.asrServices}
									onChange={(asrServices) => void save({ asrServices })}
									onTest={() => api.testAsr(service.id)}
								/>
							)}
						</OptionRow>
					);
				})}
			</div>
			{chosen && !chosen.wordTimes && settings.asrEngine !== "local" && !hasTiming && (
				<p className="s-callout warn">还没有本机 Whisper 模型，逐字时间只能按句估算。到「本机模型」下载「Base（量化）」（约 60 MB）即可。</p>
			)}
		</Block>
	);
}

/* ============================== 分区 ============================== */

export function SettingsAsr(props: SectionProps) {
	const { settings, save } = props;
	const [models, setModels] = useState<ModelInfo[]>([]);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		const refresh = () =>
			api
				.listModels()
				.then(setModels)
				.catch((failure) => setError(errorText(failure)));
		refresh();
		return onTask((task) => {
			if (task.kind === "model" && task.status !== "running") refresh();
		});
	}, []);

	const local = settings.asrEngine === "local";

	return (
		<>
			<Block title="转写引擎" desc="录音或导入后，用它把语音转成带时间戳的文稿。">
				<div className="engine-switch">
					<EngineCard on={local} icon={<IconCpu size={18} />} title="本机模型" desc="Qwen3-ASR 或 Whisper，免费离线，音频不出电脑" onClick={() => void save({ asrEngine: "local" })} />
					<EngineCard
						on={!local}
						icon={<IconCloud size={18} />}
						title="云端识别"
						desc="豆包、硅基流动、智谱、Groq、OpenAI 等，需要 API Key"
						onClick={() => void save({ asrEngine: local ? "doubao" : settings.asrEngine })}
					/>
				</div>
			</Block>

			{local ? (
				<LocalModels
					{...props}
					models={models}
					onError={setError}
					onRescan={() =>
						void api
							.rescanModels()
							.then(setModels)
							.catch((failure) => setError(errorText(failure)))
					}
				/>
			) : (
				<CloudServices {...props} models={models} />
			)}
			{error && <p className="s-callout error">{error}</p>}

			<Block title="识别偏好">
				<label className="s-field">
					<span className="s-label">默认说话语言</span>
					<Select
						value={settings.language}
						aria-label="默认说话语言"
						onChange={(language) => void save({ language })}
						options={LANGUAGES.map(([id, label]) => ({ value: id, label }))}
					/>
				</label>
				<Check
					checked={settings.verbatim}
					onChange={(verbatim) => void save({ verbatim })}
					label="逐字转写"
					note="保留「呃、嗯」等口水词，剪辑时才能自动识别并一键删除。"
				/>
				<ListField
					label="专有名词与热词"
					value={settings.hints}
					rows={4}
					hint="每行一个。人名、品牌、术语写在这里，识别更准。"
					onCommit={(hints) => void save({ hints })}
				/>
			</Block>
		</>
	);
}
