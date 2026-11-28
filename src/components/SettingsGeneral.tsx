/**
 * [INPUT]: 依赖 @tauri-apps/plugin-dialog 的 open、@tauri-apps/plugin-opener 的 revealItemInDir；依赖 SettingsControls 原语与 Icons
 * [OUTPUT]: 导出 SettingsEdit（剪辑：默认处理 + 口水词）、SettingsStorage（存储）、SettingsAbout（关于）三个分区
 * [POS]: 设置页的低频分区集合。三者都短小，合在一个文件里避免碎片化
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { open } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { llmReady } from "../lib/ai";
import type { AppInfo, ProcessingDefaults, VoiceTimbre } from "../lib/api";
import { FALLBACK_DEFAULTS } from "../lib/defaults";
import { IconFolder } from "./Icons";
import { Block, Check, ListField, OptionRow, type SectionProps } from "./SettingsControls";

/* ============================== 剪辑 ============================== */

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
							<input
								type="range"
								min={0}
								max={1}
								step={0.05}
								value={defaults.enhance.strength}
								style={{ "--pct": `${defaults.enhance.strength * 100}%` } as React.CSSProperties}
								disabled={!defaults.enhance.denoise}
								onChange={(event) => setEnhance({ strength: Number(event.target.value) })}
							/>
						</label>
						<label className="s-field">
							<span className="s-label">响度目标</span>
							<select value={defaults.enhance.targetLufs} onChange={(event) => setEnhance({ targetLufs: Number(event.target.value) })}>
								<option value={-16}>−16 LUFS（播客平台通用）</option>
								<option value={-14}>−14 LUFS（更响，适合视频平台）</option>
								<option value={-19}>−19 LUFS（更安静，适合有声书）</option>
							</select>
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
						<input
							type="range"
							min={-24}
							max={-6}
							step={1}
							value={defaults.duckDb}
							style={{ "--pct": `${((defaults.duckDb + 24) / 18) * 100}%` } as React.CSSProperties}
							onChange={(event) => set({ duckDb: Number(event.target.value) })} />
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

/* ============================== 存储 ============================== */

export function SettingsStorage({ settings, save, info }: SectionProps) {
	const dir = settings.projectsDir ?? info?.projectsDir ?? "";
	const choose = async () => {
		const picked = await open({ directory: true, multiple: false, defaultPath: dir || undefined });
		if (typeof picked === "string") void save({ projectsDir: picked });
	};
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
					<button type="button" className="secondary small" onClick={() => void choose()}>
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
			<Block title="运行环境">
				<Facts info={info} />
			</Block>
		</>
	);
}

function Facts({ info }: { info: AppInfo | null }) {
	return (
		<dl className="facts">
			<div>
				<dt>FFmpeg</dt>
				<dd>
					{info?.ffmpeg ? (
						<>
							<span className="status-dot ok" /> {info.ffmpeg}
						</>
					) : (
						<>
							<span className="status-dot warn" /> 未找到，在终端运行 <code>brew install ffmpeg</code>
						</>
					)}
				</dd>
			</div>
			<div>
				<dt>数据目录</dt>
				<dd>{info?.dataDir ?? "—"}</dd>
			</div>
		</dl>
	);
}

/* ============================== 关于 ============================== */

export function SettingsAbout({ info }: { info: AppInfo | null }) {
	return (
		<section className="about">
			<img src="/icon.png" alt="" width={72} height={72} className="about-icon" />
			<h2>泊声</h2>
			<p className="about-en">Podbay</p>
			<p className="muted">版本 {info?.version ?? "—"}</p>
			<p className="about-line">从录音、转写、文稿式精剪到母带与宣发，一台 Mac 上做完一期播客。</p>
			<p className="about-line muted small-text">录音与模型都在本机处理；只有你启用云端转写或 AI 时，相应数据才会发送到对应服务。</p>
		</section>
	);
}
