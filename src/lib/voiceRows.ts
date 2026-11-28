/**
 * [INPUT]: 依赖 lib/api 的 Project、Track、Take、EnhanceReport、EnhanceOptions 类型
 * [OUTPUT]: 导出 rowTakes、rowState、sameOptions 与 RowState 类型
 * [POS]: 一行人声（一位说话人）的处理状态纯函数。声音卡片显示它，useAutoEnhance 据它决定要不要补处理，两处口径一致
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { EnhanceOptions, EnhanceReport, Project, Take, Track } from "./api";

export const sameOptions = (a: EnhanceOptions, b: EnhanceOptions) => JSON.stringify(a) === JSON.stringify(b);

/** 这一行用到的录音文件（去重，按出现顺序） */
export function rowTakes(project: Project, track: Track): Take[] {
	const ids = [...new Set(track.voiceClips.map((clip) => clip.take))];
	return ids.map((id) => project.takes.find((take) => take.id === id)).filter((take): take is Take => Boolean(take));
}

export interface RowState {
	takes: Take[];
	/** 这一行最近一段录音的实测结果，卡片上的结论取它 */
	report: EnhanceReport | null;
	processedCount: number;
	/** 处理过、但又接着录了新段或改了处方：需要补处理 */
	stale: boolean;
	/** 一段都没处理过 */
	untouched: boolean;
}

export function rowState(project: Project, track: Track): RowState {
	const takes = rowTakes(project, track);
	const reports = takes.map((take) => take.enhanceReport).filter((item): item is EnhanceReport => Boolean(item));
	const processedCount = takes.filter((take) => take.enhancedAsset).length;
	const stale =
		processedCount > 0 && (processedCount < takes.length || reports.some((item) => !sameOptions(item.options, track.enhance)));
	return {
		takes,
		report: reports[reports.length - 1] ?? null,
		processedCount,
		stale,
		untouched: takes.length > 0 && processedCount === 0,
	};
}
