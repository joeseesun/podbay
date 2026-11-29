/**
 * [INPUT]: 依赖 @tauri-apps/plugin-dialog 的 open、@tauri-apps/plugin-opener 的 revealItemInDir；依赖 lib/{api,ai,defaults,notify,stores}、SettingsControls 与 Icons；依赖 ui/ 的 Select、Slider
 * [OUTPUT]: 导出 SettingsEdit（默认处理 + 口水词）与 SettingsStorage（存储 + FFmpeg 托管体检/一键安装更新）两个分区
 * [POS]: 设置页「默认处理」与「存储 / 运行环境」分区。「关于」分区已独立至 SettingsAbout.tsx
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { open } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useEffect, useState } from "react";
import { llmReady } from "../lib/ai";
import { api, type DenoiseMode, errorText, type FfmpegStatus, type ProcessingDefaults, type VoiceTimbre } from "../lib/api";
import { FALLBACK_DEFAULTS } from "../lib/defaults";
import { notify } from "../lib/notify";
import { onTask, tasks, useStore } from "../lib/stores";
import { IconDownload, IconFolder, IconRefresh, IconX } from "./Icons";
import { Block, Check, ListField, OptionRow, type SectionProps } from "./SettingsControls";
import { Slider } from "../ui/Slider";
import { Select } from "../ui/Select";

/* ============================== 默认处理 ============================== */

const DENOISE_MODES: Array<[DenoiseMode, string, string]> = [
	["isolate", "自然人声", "保留原声饱满音色与自然尾音，智能过滤背景音、键盘与切菜声（推荐）"],
	["deep", "强力去背景", "双重 AI 净化＋瞬态敲击拦截，专治重度环境声、大声音乐与嘈杂现场"],
];

const TIMBRES: Array<[VoiceTimbre, string, string]> = [
	["natural", "原味", "不改音色"],
	["warm", "温暖", "厚一点、闷声少一点"],
	["clear", "通透", "咬字更靠前"],
];

export function SettingsEdit({ settings, save }: SectionProps) {
	const defaults = { ...FALLBACK_DEFAULTS, ...settings.defaults };
	const set = (patch: Partial<ProcessingDefaults>) => void save({ defaults: { ...defaults, ...patch } });
	const setEnhance = (patch: Partial<ProcessingDefaults["enhance"]>) => set({ enhance: { ...defaults.enhance, ...patch } });
	const aiReady = llmReady(settings);
	return (
		<>
			<Block title="录完之后" desc="录音、导入人声后自动做哪些事。每期节目里随时还能手动重做。">
				<Check
					checked={defaults.autoTranscribe}
					onChange={(autoTranscribe) => set({ autoTranscribe })}
					label="自动整理：对齐多条音轨、降噪美化、转写文稿、标出可剪的地方"
					note="录制台底栏的「录完自动整理」是同一个开关。关掉后录完只放上时间线，转写要自己点。"
				/>
				<Check
					checked={defaults.autoEnhance}
					onChange={(autoEnhance) => set({ autoEnhance })}
					label="自动降噪美化新录音"
					note="关掉后新录音保持原样，需要时在「声音」标签里点处理。"
				/>
				<Check
					checked={defaults.autoAiReview}
					onChange={(autoAiReview) => set({ autoAiReview })}
					label="转写完自动 AI 精修（口水词、重复、错别字）"
					note={aiReady ? "会用 设置 › AI 的默认模型，按字数计费或占用助手额度。" : "需要先在 设置 › AI 配好模型；没配时会安静跳过。"}
				/>
			</Block>

			<Block title="新音轨的声音" desc="新建音轨、录进新的说话人时用这套设置。已有音轨不受影响，在「声音」标签里单独改。">
				<div className="option-list" role="radiogroup" aria-label="新音轨默认用">
					<OptionRow on={defaults.useEnhanced} title="处理后的声音" meta="降噪、整形、响度对齐后的版本，导出也用它" onPick={() => set({ useEnhanced: true })} />
					<OptionRow on={!defaults.useEnhanced} title="原声" meta="不处理，保留麦克风原本的声音。适合录音环境本来就好的情况" onPick={() => set({ useEnhanced: false })} />
				</div>
				{defaults.useEnhanced && (
					<div className="defaults-grid">
						<label className="s-field">
							<span className="s-label">降噪模式</span>
							<div className="segmented" role="radiogroup" aria-label="默认降噪模式">
								{DENOISE_MODES.map(([id, label, hint]) => {
									const active = (defaults.enhance.denoiseMode === "deep" ? "deep" : "isolate") === id;
									return (
										<button key={id} type="button" title={hint} className={active ? "active" : ""} onClick={() => setEnhance({ denoise: true, denoiseMode: id })}>
											{label}
										</button>
									);
								})}
							</div>
						</label>
						<label className="s-field">
							<span className="s-label">音色</span>
							<div className="segmented" role="radiogroup" aria-label="默认音色">
								{TIMBRES.map(([id, label, hint]) => (
									<button key={id} type="button" title={hint} className={defaults.enhance.timbre === id ? "active" : ""} onClick={() => setEnhance({ timbre: id })}>
										{label}
									</button>
								))}
							</div>
						</label>
						<label className="s-field">
							<span className="s-label">降噪力度 · {Math.round(defaults.enhance.strength * 100)}%</span>
							<Slider min={0} max={1} step={0.05} value={defaults.enhance.strength} disabled={!defaults.enhance.denoise} onChange={(strength) => setEnhance({ strength })} aria-label="降噪力度" />
						</label>
						<label className="s-field">
							<span className="s-label">响度目标</span>
							<Select
								value={String(defaults.enhance.targetLufs)}
								aria-label="响度目标"
								onChange={(lufs) => setEnhance({ targetLufs: Number(lufs) })}
								options={[
									{ value: "-16", label: "−16 LUFS", note: "播客平台通用" },
									{ value: "-14", label: "−14 LUFS", note: "更响，适合视频平台" },
									{ value: "-19", label: "−19 LUFS", note: "更安静，适合有声书" },
								]}
							/>
						</label>
						<Check checked={defaults.enhance.denoise} onChange={(denoise) => setEnhance({ denoise })} label="降噪" />
						<Check checked={defaults.enhance.deess} onChange={(deess) => setEnhance({ deess })} label="去齿音（嘶嘶声重时打开）" />
					</div>
				)}
			</Block>

			<Block title="配乐" desc="新加的音乐默认怎么和人声相处。">
				<Check checked={defaults.duck} onChange={(duck) => set({ duck })} label="有人说话时自动压低音乐" />
				{defaults.duck && (
					<label className="s-field">
						<span className="s-label">压低 {Math.abs(defaults.duckDb)} dB</span>
						<Slider min={-24} max={-6} value={defaults.duckDb} onChange={(duckDb) => set({ duckDb })} aria-label="压低幅度" />
					</label>
				)}
			</Block>

			<Block title="口水词" desc="转写后这些词会被标黄，在「精简」里可以一键删除。">
				<ListField
					label="词表"
					value={settings.fillers}
					joiner="、"
					rows={5}
					hint="用顿号、逗号或换行分隔。「然后、就是、那个」只有单独成句、重复或紧挨停顿时才会被标出；交给 AI 精修判断更准。"
					onCommit={(fillers) => void save({ fillers })}
				/>
			</Block>
		</>
	);
}

/* ============================== 存储与运行环境 ============================== */

export function SettingsStorage({ settings, save, info }: SectionProps) {
	const dir = settings.projectsDir ?? info?.projectsDir ?? "";
	const [ffmpeg, setFfmpeg] = useState<FfmpegStatus | null>(info?.ffmpegInfo ?? null);
	const [probing, setProbing] = useState(false);

	const taskList = useStore(tasks);
	const installing = taskList.find((t) => t.kind === "ffmpeg" && t.status === "running") ?? null;

	useEffect(() => {
		if (info?.ffmpegInfo) setFfmpeg(info.ffmpegInfo);
	}, [info?.ffmpegInfo]);

	useEffect(
		() =>
			onTask((task) => {
				if (task.kind === "ffmpeg" && task.status !== "running") {
					void api.ffmpegStatus().then(setFfmpeg).catch(() => undefined);
				}
			}),
		[],
	);

	const rescanFfmpeg = async () => {
		setProbing(true);
		try {
			setFfmpeg(await api.ffmpegStatus());
		} catch (failure) {
			notify(errorText(failure), { kind: "error" });
		} finally {
			setProbing(false);
		}
	};

	const startInstall = async () => {
		try {
			await api.installFfmpeg();
		} catch (failure) {
			notify(errorText(failure), { kind: "error" });
		}
	};

	const pickFfmpeg = async () => {
		const picked = await open({ directory: false, multiple: false, title: "选择 ffmpeg 可执行文件" });
		if (typeof picked === "string") {
			await save({ ffmpegPath: picked });
			await rescanFfmpeg();
		}
	};

	const clearCustomFfmpeg = async () => {
		await save({ ffmpegPath: null });
		await rescanFfmpeg();
	};

	const chooseProjectsDir = async () => {
		const picked = await open({ directory: true, multiple: false, defaultPath: dir || undefined });
		if (typeof picked === "string") void save({ projectsDir: picked });
	};

	const ffStatus = ffmpeg?.status ?? (info?.ffmpeg ? "ok" : "missing");
	const ffPath = ffmpeg?.path ?? info?.ffmpeg ?? null;

	return (
		<>
			<Block title="节目保存位置" desc="每期节目是一个文件夹，含无损原始录音、工程文件与导出物。">
				<div className="path-row">
					<IconFolder size={15} />
					<span className="path-text mono" title={dir}>
						{dir || "—"}
					</span>
					{!settings.projectsDir && <span className="tag">默认</span>}
				</div>
				<div className="s-actions">
					<button type="button" className="secondary small" onClick={() => void chooseProjectsDir()}>
						选择文件夹…
					</button>
					{dir && (
						<button type="button" className="ghost small" onClick={() => void revealItemInDir(dir).catch(() => undefined)}>
							在访达中显示
						</button>
					)}
					{settings.projectsDir && (
						<button type="button" className="ghost small" onClick={() => void save({ projectsDir: null })}>
							恢复默认
						</button>
					)}
				</div>
			</Block>

			<Block title="音频引擎（FFmpeg）" desc="用于导入音视频、响度标准化与导出 MP3 / M4A / 封面标签。优先复用泊声托管版、SubCast 或系统已有副本。">
				<div className="ffmpeg-card">
					<div className="ffmpeg-head">
						<span className={`status-dot ${ffStatus === "ok" ? "ok" : "warn"}`} />
						<strong className="ffmpeg-title">
							{ffStatus === "missing"
								? "未检测到 FFmpeg"
								: ffStatus === "outdated"
									? `FFmpeg ${ffmpeg?.version ?? ""}（建议更新）`
									: `FFmpeg ${ffmpeg?.version ?? "已就绪"}`}
						</strong>
						{ffmpeg?.source && <span className="tag">{ffmpeg.source}</span>}
					</div>

					{ffPath && (
						<p className="ffmpeg-path mono" title={ffPath}>
							{ffPath}
						</p>
					)}
					{ffmpeg?.hint && <p className="s-hint">{ffmpeg.hint}</p>}

					{installing && (
						<div className="ffmpeg-progress">
							<div className="ffmpeg-progress-meta">
								<span>{installing.message || "正在安装 FFmpeg…"}</span>
								<span className="mono">{Math.round(installing.progress * 100)}%</span>
							</div>
							<div className="option-progress">
								<div style={{ width: `${Math.max(4, Math.round(installing.progress * 100))}%` }} />
							</div>
						</div>
					)}

					<div className="s-actions">
						{installing ? (
							<button type="button" className="secondary small icon-btn" onClick={() => void api.cancelTask(installing.id)}>
								<IconX size={12} /> 取消安装
							</button>
						) : (
							(ffmpeg?.canInstall ?? true) && (
								<button
									type="button"
									className={`${ffStatus === "ok" ? "secondary" : "primary"} small icon-btn`}
									onClick={() => void startInstall()}
								>
									<IconDownload size={12} />
									{ffStatus === "missing"
										? "一键安装 FFmpeg（约 25 MB）"
										: ffmpeg?.managed
											? "更新泊声托管版"
											: ffStatus === "outdated"
												? "一键切换到最新托管版"
												: "安装泊声托管版"}
								</button>
							)
						)}
						<button type="button" className="secondary small" disabled={Boolean(installing)} onClick={() => void pickFfmpeg()}>
							手动选择…
						</button>
						<button type="button" className="ghost small icon-btn" disabled={probing || Boolean(installing)} onClick={() => void rescanFfmpeg()}>
							<IconRefresh size={12} /> {probing ? "检测中…" : "重新检测"}
						</button>
						{settings.ffmpegPath && (
							<button type="button" className="ghost small" onClick={() => void clearCustomFfmpeg()}>
								恢复自动查找
							</button>
						)}
					</div>
				</div>
				<p className="s-hint">
					支持自动清除 macOS 隔离属性并校验版本。开发用户也可在终端通过 <code>brew install ffmpeg</code> 安装。
				</p>
			</Block>

			<Block title="应用数据目录">
				<dl className="facts">
					<div>
						<dt>数据目录</dt>
						<dd>{info?.dataDir ?? "—"}</dd>
					</div>
					{info?.osArch && (
						<div>
							<dt>运行平台</dt>
							<dd>{info.osArch}</dd>
						</div>
					)}
				</dl>
			</Block>
		</>
	);
}
