/**
 * [INPUT]: 依赖 Panels 的 ExportPanel、NotesPanel；依赖 PosterStudio；依赖 lib/api 与 lib/format 的类型和时长格式化
 * [OUTPUT]: 导出 PublishStage 发布台组件与 PublishItem 类型
 * [POS]: 工作台第三台（DESIGN.md §6）。左栏发布清单，中间是当前产物的全尺寸工作区。
 *        产物组件沿用原检查器里的实现，只是从 364px 窄栏搬到宽版心
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { ReactNode } from "react";
import type { Project, Timeline } from "../lib/api";
import { duration } from "../lib/format";
import { IconDownload, IconFileText, IconImage } from "./Icons";
import { ExportPanel, NotesPanel } from "./Panels";
import { PosterStudio } from "./PosterStudio";

export type PublishItem = "audio" | "notes" | "poster";

interface Props {
	project: Project;
	timeline: Timeline;
	item: PublishItem;
	notesBusy: boolean;
	onItem: (item: PublishItem) => void;
	commit: (project: Project) => void;
	onSeek: (time: number) => void;
	onInfo: (text: string) => void;
	onError: (error: unknown) => void;
	onNotesError: (error: unknown) => void;
}

export function PublishStage({ project, timeline, item, notesBusy, onItem, commit, onSeek, onInfo, onError, onNotesError }: Props) {
	const items: Array<{ id: PublishItem; title: string; meta: string; done: boolean; icon: ReactNode }> = [
		{ id: "audio", title: "成片与字幕", meta: `${duration(timeline.outputDuration)} · 母带、SRT、章节`, done: false, icon: <IconDownload size={15} /> },
		{
			id: "notes",
			title: "Show Notes",
			meta: project.showNotes ? "已生成，可继续修改" : "从文稿生成节目文案",
			done: Boolean(project.showNotes),
			icon: <IconFileText size={15} />,
		},
		{ id: "poster", title: "封面与金句海报", meta: "1:1、3:4、16:9", done: false, icon: <IconImage size={15} /> },
	];
	const current = items.find((entry) => entry.id === item) ?? items[0];

	return (
		<div className="publish">
			<nav className="publish-list" aria-label="发布清单">
				<p className="publish-caption">发布清单</p>
				{items.map((entry) => (
					<button
						key={entry.id}
						type="button"
						className={`publish-item ${item === entry.id ? "on" : ""}`}
						aria-current={item === entry.id ? "page" : undefined}
						onClick={() => onItem(entry.id)}
					>
						<span className={`publish-state ${entry.done ? "done" : ""}`} aria-hidden />
						<span className="publish-copy">
							<strong>
								{entry.icon}
								{entry.title}
							</strong>
							<span>{entry.meta}</span>
						</span>
					</button>
				))}
			</nav>

			<section className="publish-main" aria-label={current.title}>
				<div className={`publish-sheet ${item === "poster" ? "wide" : ""}`}>
					<h2 className="publish-title">{current.title}</h2>
					{item === "audio" && <ExportPanel project={project} timeline={timeline} onError={onError} onInfo={onInfo} />}
					{item === "notes" && <NotesPanel project={project} timeline={timeline} commit={commit} onSeek={onSeek} onInfo={onInfo} onError={onNotesError} busy={notesBusy} />}
					{item === "poster" && <PosterStudio project={project} timeline={timeline} onInfo={onInfo} onError={onError} />}
				</div>
			</section>
		</div>
	);
}
