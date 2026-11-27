/**
 * [INPUT]: 依赖 lib/api 的 api、errorText、ModelInfo；依赖 lib/stores 的 tasks、onTask、useStore；依赖 SettingsControls 原语与 Icons
 * [OUTPUT]: 导出 SettingsAsr 分区组件与 asrReady 就绪判定
 * [POS]: 设置页「转写」分区：先选引擎（本机 / 豆包），本机模型列表含 Qwen3-ASR 与 Whisper，并标出复用自哪个软件；最后是识别偏好
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect, useState } from "react";
import { api, errorText, type ModelInfo, type Settings } from "../lib/api";
import { onTask, tasks, useStore } from "../lib/stores";
import { IconCheck, IconCloud, IconCpu } from "./Icons";
import { Block, Check, Disclosure, EngineCard, ListField, OptionRow, type SectionProps, TextField } from "./SettingsControls";

const LANGUAGES: Array<[string, string]> = [
	["zh", "中文"],
	["en", "英语"],
	["ja", "日语"],
	["yue", "粤语"],
	["auto", "自动识别"],
];

export function doubaoReady(settings: Settings): boolean {
	const d = settings.doubao;
	return d.apiKey.trim() !== "" || (d.appId.trim() !== "" && d.accessToken.trim() !== "");
}

export function asrReady(settings: Settings, models: ModelInfo[]): boolean {
	return settings.asrEngine === "doubao" ? doubaoReady(settings) : models.some((model) => model.path);
}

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

/* ============================== 豆包云端 ============================== */

function Doubao({ settings, save }: SectionProps) {
	const doubao = settings.doubao;
	const patch = (next: Partial<Settings["doubao"]>) => void save({ doubao: { ...doubao, ...next } });
	return (
		<Block
			title="豆包语音"
			desc="在火山引擎控制台「豆包语音」开通「录音文件识别大模型 · 极速版」。识别时音频会上传到火山引擎。"
		>
			<TextField label="API Key" type="password" mono value={doubao.apiKey} placeholder="新版控制台只需填这一项" onCommit={(apiKey) => patch({ apiKey })} />
			{!doubaoReady(settings) && <p className="s-callout warn">还没填密钥，转写会失败。</p>}
			<Disclosure label="旧版控制台与高级参数" meta={doubao.appId ? "已填写" : undefined}>
				<div className="s-grid-2">
					<TextField label="App ID" mono value={doubao.appId} onCommit={(appId) => patch({ appId })} />
					<TextField label="Access Token" type="password" mono value={doubao.accessToken} onCommit={(accessToken) => patch({ accessToken })} />
				</div>
				<TextField
					label="Resource ID"
					mono
					value={doubao.resourceId}
					placeholder="volc.bigasr.auc_turbo"
					hint="留空使用默认值"
					onCommit={(resourceId) => patch({ resourceId })}
				/>
			</Disclosure>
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

	const local = settings.asrEngine !== "doubao";

	return (
		<>
			<Block title="转写引擎" desc="录音或导入后，用它把语音转成带时间戳的文稿。">
				<div className="engine-switch">
					<EngineCard on={local} icon={<IconCpu size={18} />} title="本机模型" desc="Qwen3-ASR 或 Whisper，免费离线" onClick={() => void save({ asrEngine: "whisper" })} />
					<EngineCard on={!local} icon={<IconCloud size={18} />} title="豆包云端" desc="中文更准更快，需要火山引擎 Key" onClick={() => void save({ asrEngine: "doubao" })} />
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
				<Doubao {...props} />
			)}
			{error && <p className="s-callout error">{error}</p>}

			<Block title="识别偏好">
				<label className="s-field">
					<span className="s-label">默认说话语言</span>
					<select value={settings.language} onChange={(event) => void save({ language: event.target.value })}>
						{LANGUAGES.map(([id, label]) => (
							<option key={id} value={id}>
								{label}
							</option>
						))}
					</select>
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
