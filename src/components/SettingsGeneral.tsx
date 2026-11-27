/**
 * [INPUT]: 依赖 @tauri-apps/plugin-dialog 的 open、@tauri-apps/plugin-opener 的 revealItemInDir；依赖 SettingsControls 原语与 Icons
 * [OUTPUT]: 导出 SettingsEdit（剪辑）、SettingsStorage（存储）、SettingsAbout（关于）三个低频分区
 * [POS]: 设置页的低频分区集合。三者都短小，合在一个文件里避免碎片化
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { open } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import type { AppInfo } from "../lib/api";
import { IconFolder } from "./Icons";
import { Block, ListField, type SectionProps } from "./SettingsControls";

/* ============================== 剪辑 ============================== */

export function SettingsEdit({ settings, save }: SectionProps) {
	return (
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
