/**
 * [INPUT]: 依赖 lib/format 的 clock；依赖 lib/pipeline 的 PipelineFacts；依赖 Icons 的返回、撤销、重做图标
 * [OUTPUT]: 导出 WorkbenchBar 标题栏组件、deriveBar 状态推导函数、Stage、PrimaryAction 与 BarState 类型
 * [POS]: 工作台外壳的标题栏（DESIGN.md §3.1）：左侧返回与节目名，正中三台切换，右侧一行状态文字加唯一主动作。
 *        剪辑台上，一键成片流水线的进度（或停下的步骤）优先于其余阶段状态；失败原因与修复方法悬停状态文字可见
 *        主题、设置、快捷键、检查器开关不在这里，它们在原生菜单里（lib/commands）
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { clock } from "../lib/format";
import type { PipelineFacts } from "../lib/pipeline";
import { IconChevronLeft, IconRedo, IconUndo } from "./Icons";

export type Stage = "record" | "edit" | "publish";

export interface PrimaryAction {
	label: string;
	run: () => void;
	/** rec 只在「开始录音」时使用；其余主动作都是墨色 */
	tone?: "primary" | "rec" | "secondary";
	disabled?: boolean;
}

/* ============================== 状态推导 ============================== */

export interface BarFacts {
	stage: Stage;
	recording: boolean;
	voiceTracks: number;
	transcribed: boolean;
	/** 转写进度百分比；未在转写时为 null */
	transcribing: number | null;
	pending: number;
	trimmed: number;
	chars: number;
	outputDuration: number;
	onAudioItem: boolean;
	/** 一键成片流水线正在跑或停在某一步；没有时为 null */
	pipeline: PipelineFacts | null;
}

export interface BarActions {
	importVoice: () => void;
	transcribe: () => void;
	cancelTranscribe: () => void;
	review: () => void;
	publish: () => void;
	exportAudio: () => void;
	cancelPipeline: () => void;
	/** 重跑失败的那一步 */
	retryPipeline: () => void;
	/** 从取消的那一步继续 */
	resumePipeline: () => void;
}

export interface BarState {
	status: string;
	/** 状态的完整说明，悬停状态文字时显示；流水线失败时是原因与修复方法 */
	detail?: string;
	primary: PrimaryAction | null;
}

/** 按节目所处阶段给出一行状态与唯一主动作（DESIGN.md §3.1 表） */
export function deriveBar(f: BarFacts, a: BarActions): BarState {
	if (f.stage === "record") return { status: f.recording ? "正在录音" : "准备就绪", primary: null };
	if (f.stage === "publish") {
		// 已经在成片页时，导出按钮就在眼前，标题栏不再重复
		const primary = f.onAudioItem || f.voiceTracks === 0 ? null : { label: "导出成片", run: a.exportAudio };
		return { status: `成片 ${clock(f.outputDuration)}`, primary };
	}
	if (f.voiceTracks === 0) return { status: "还没有人声轨", primary: { label: "导入音频", run: a.importVoice, tone: "secondary" } };
	const p = f.pipeline;
	if (p?.state === "running") {
		const percent = p.progress === null ? "" : ` ${p.progress}%`;
		return { status: `流水线 ${p.index}/${p.total} · ${p.label}${percent}`, primary: { label: "取消", run: a.cancelPipeline, tone: "secondary" } };
	}
	if (p?.state === "failed") return { status: `「${p.label}」没跑通`, detail: p.message, primary: { label: "重试", run: a.retryPipeline, tone: "secondary" } };
	if (p?.state === "cancelled") return { status: `已在「${p.label}」停下`, primary: { label: "继续", run: a.resumePipeline, tone: "secondary" } };
	if (f.transcribing !== null) return { status: `转写 ${f.transcribing}%`, primary: { label: "取消", run: a.cancelTranscribe, tone: "secondary" } };
	if (!f.transcribed) return { status: `${f.voiceTracks} 条人声轨`, primary: { label: "转写文稿", run: a.transcribe } };
	if (f.pending > 0) return { status: `${f.pending} 条建议待审`, primary: { label: "开始审阅", run: a.review } };
	return {
		status: f.trimmed > 0.5 ? `已精简 ${clock(f.trimmed)}` : `${f.chars.toLocaleString()} 字`,
		primary: { label: "去发布", run: a.publish },
	};
}

const STAGES: Array<{ id: Stage; label: string; key: string }> = [
	{ id: "record", label: "录制", key: "⌘1" },
	{ id: "edit", label: "剪辑", key: "⌘2" },
	{ id: "publish", label: "发布", key: "⌘3" },
];

interface Props {
	name: string;
	stage: Stage;
	/** 录音进行中：禁止切台与改名 */
	locked: boolean;
	status: string;
	/** 悬停状态文字时的完整说明 */
	detail?: string;
	primary: PrimaryAction | null;
	canUndo: boolean;
	canRedo: boolean;
	onBack: () => void;
	onRename: (name: string) => void;
	onStage: (stage: Stage) => void;
	onUndo: () => void;
	onRedo: () => void;
}

export function WorkbenchBar({ name, stage, locked, status, detail, primary, canUndo, canRedo, onBack, onRename, onStage, onUndo, onRedo }: Props) {
	return (
		<header className={`workbench-bar ${locked ? "locked" : ""}`} data-tauri-drag-region>
			<div className="wb-left" data-tauri-drag-region>
				<button type="button" className="ghost icon-btn wb-back" disabled={locked} onClick={onBack} title="返回节目库">
					<IconChevronLeft size={15} /> 节目库
				</button>
				<span className="wb-sep" aria-hidden="true" />
				<input
					className="title-input"
					value={name}
					aria-label="节目名称"
					disabled={locked}
					onChange={(event) => onRename(event.target.value)}
				/>
				{stage === "edit" && (
					<>
						<button type="button" className="ghost icon" disabled={!canUndo} onClick={onUndo} title="撤销 (⌘Z)" aria-label="撤销">
							<IconUndo size={14} />
						</button>
						<button type="button" className="ghost icon" disabled={!canRedo} onClick={onRedo} title="重做 (⇧⌘Z)" aria-label="重做">
							<IconRedo size={14} />
						</button>
					</>
				)}
			</div>

			<div className="wb-stages segmented" role="tablist" aria-label="工作台">
				{STAGES.map((item) => (
					<button
						key={item.id}
						type="button"
						role="tab"
						aria-selected={stage === item.id}
						className={stage === item.id ? "active" : ""}
						disabled={locked && stage !== item.id}
						onClick={() => onStage(item.id)}
						title={`${item.label}台 (${item.key})`}
					>
						{item.label}
					</button>
				))}
			</div>

			<div className="wb-right" data-tauri-drag-region>
				<span className="wb-status" title={detail} data-tauri-drag-region>
					{status}
				</span>
				{primary && (
					<button
						type="button"
						className={primary.tone === "rec" ? "record-button" : primary.tone === "secondary" ? "secondary" : "primary"}
						disabled={primary.disabled}
						onClick={primary.run}
					>
						{primary.tone === "rec" && <span className="dot" />}
						{primary.label}
					</button>
				)}
			</div>
		</header>
	);
}
