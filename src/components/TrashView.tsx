/**
 * [INPUT]: 依赖 @tauri-apps/plugin-dialog 的 ask（彻底删除前确认）；依赖 lib/api 的回收站命令与 TrashedProject；依赖 lib/format 与 lib/notify；依赖 Icons
 * [OUTPUT]: 导出 TrashView 组件
 * [POS]: 节目库的「最近删除」主区，按播客分：只列当前播客删掉的节目（Home 过滤好传进来），每行可恢复或彻底删除；
 *        顶部「‹ 全部节目」回列表，「清空」只彻底删除这里列出的，不动别的播客；
 *        彻底删除与清空都先确认，因为文件真的会删掉。删除后 30 天自动清理（trash.rs）
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { ask } from "@tauri-apps/plugin-dialog";
import { api, errorText, type TrashedProject } from "../lib/api";
import { clock, friendlyDate } from "../lib/format";
import { notify } from "../lib/notify";
import { IconChevronLeft, IconRefresh, IconTrash } from "./Icons";

const KEEP_DAYS = 30;

function daysLeft(deletedAt: string): number {
	const passed = (Date.now() - new Date(deletedAt).getTime()) / 86_400_000;
	return Math.max(0, Math.ceil(KEEP_DAYS - passed));
}

interface Props {
	/** 这档播客删掉的节目 */
	items: TrashedProject[] | null;
	onChanged: () => void;
	/** 回到这档播客的节目列表 */
	onBack: () => void;
}

export function TrashView({ items, onChanged, onBack }: Props) {
	const run = async (work: () => Promise<void>, done?: string) => {
		try {
			await work();
			if (done) notify(done);
		} catch (failure) {
			notify(errorText(failure), { kind: "error" });
		}
		onChanged();
	};

	const purge = async (item: TrashedProject) => {
		const confirmed = await ask(`「${item.name}」的录音和文稿会被彻底删除，无法恢复。`, { title: "彻底删除这期节目？", kind: "warning", okLabel: "彻底删除" });
		if (confirmed) await run(() => api.purgeProject(item.id), "已彻底删除");
	};

	const emptyAll = async () => {
		if (!items?.length) return;
		const confirmed = await ask(`最近删除里的 ${items.length} 期节目会被彻底删除，无法恢复。`, { title: "清空最近删除？", kind: "warning", okLabel: "全部彻底删除" });
		// 只删这里列出的（这档播客的），别的播客删掉的节目不动
		const list = items;
		if (confirmed)
			await run(async () => {
				for (const item of list) await api.purgeProject(item.id);
			}, "最近删除已清空");
	};

	return (
		<section className="home-block grow">
			<div className="trash-head">
				<button type="button" className="ghost small icon-btn" onClick={onBack}>
					<IconChevronLeft size={13} /> 全部节目
				</button>
				<p className="muted small-text">保留 {KEEP_DAYS} 天后自动清理</p>
				<span className="spacer" />
				{items && items.length > 0 && (
					<button type="button" className="ghost small danger" onClick={() => void emptyAll()}>
						清空
					</button>
				)}
			</div>
			{items === null ? (
				<p className="muted home-note">正在载入…</p>
			) : items.length === 0 ? (
				<div className="trash-empty">
					<IconTrash size={22} />
					<p className="muted">最近删除是空的</p>
				</div>
			) : (
				<div className="episode-table" role="table" aria-label="最近删除">
					<div className="episode-row head trash-row" role="row">
						<span role="columnheader">名称</span>
						<span role="columnheader">时长</span>
						<span role="columnheader">删除于</span>
						<span role="columnheader" aria-label="操作" />
					</div>
					{items.map((item) => (
						<div key={item.id} role="row" className="episode-row trash-row">
							<span className="episode-name" role="cell">
								<strong>{item.name}</strong>
							</span>
							<span role="cell" className="mono-num">
								{item.duration > 0 ? clock(item.duration) : "—"}
							</span>
							<span role="cell" className="muted">
								{friendlyDate(item.deletedAt)} · 剩 {daysLeft(item.deletedAt)} 天
							</span>
							<span role="cell" className="trash-actions">
								<button type="button" className="ghost small icon-btn" onClick={() => void run(() => api.restoreProject(item.id), `已恢复「${item.name}」`)}>
									<IconRefresh size={13} /> 恢复
								</button>
								<button type="button" className="ghost small danger" onClick={() => void purge(item)}>
									彻底删除
								</button>
							</span>
						</div>
					))}
				</div>
			)}
		</section>
	);
}
