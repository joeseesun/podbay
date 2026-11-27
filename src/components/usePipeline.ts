/**
 * [INPUT]: 依赖 lib/api 的流水线 IPC；依赖 lib/stores 的 pipelines、tasks 存储与 onTask；依赖 lib/pipeline 的 pipelineFacts；
 *          依赖 @tauri-apps/plugin-dialog 的 ask
 * [OUTPUT]: 导出 usePipeline 钩子：当前节目的流水线事实与开始、取消、重试、继续四个动作（重试与继续都走 resume）
 * [POS]: 剪辑台与一键成片流水线之间的唯一接线。Editor 只调用它，不直接碰流水线 IPC。
 *        打开节目时拉一次记录（之后靠 "pipeline" 事件更新）；精简步骤跑完给一条结果吐司；
 *        第一次出现「较确定」修改时问一次要不要自动处理，答案记进设置，以后不再问
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { ask } from "@tauri-apps/plugin-dialog";
import { useEffect, useRef } from "react";
import { api, type Settings } from "../lib/api";
import { type PipelineFacts, pipelineFacts } from "../lib/pipeline";
import { onTask, pipelines, setPipeline, tasks, useStore } from "../lib/stores";

interface Options {
	projectId: string;
	settings: Settings | null;
	onSettings: (settings: Settings) => void;
	say: (text: string) => void;
	fail: (error: unknown) => void;
}

export interface PipelineHandle {
	facts: PipelineFacts | null;
	start: () => void;
	cancel: () => void;
	retry: () => void;
	resume: () => void;
}

export function usePipeline({ projectId, settings, onSettings, say, fail }: Options): PipelineHandle {
	const record = useStore(pipelines)[projectId];
	const task = useStore(tasks).find((item) => item.projectId === projectId && item.kind === "pipeline" && item.status === "running");
	const facts = pipelineFacts(record, task ? task.progress : null);

	useEffect(() => {
		api
			.pipelineStatus(projectId)
			.then((loaded) => loaded && setPipeline(projectId, loaded))
			.catch(() => undefined);
	}, [projectId]);

	useEffect(
		() =>
			onTask((event) => {
				if (event.projectId !== projectId || event.kind !== "pipeline" || event.status !== "done") return;
				const result = (event.result ?? {}) as { step?: string; message?: string };
				if (result.step === "trim" && result.message) say(`一键整理完成：${result.message}`);
			}),
		[projectId, say],
	);

	const asked = useRef(false);
	useEffect(() => {
		if (!record?.askLikely || record.active || asked.current) return;
		// 设置还没拉到，或用户早已决定过：不问
		if (settings?.pipeline?.autoLikely !== null) return;
		asked.current = true;
		void ask("口吃重复、说一半重说这类「较确定」的修改，以后要自动处理吗？\n自动处理过的地方会在审阅队列里标出，随时可以复核。", {
			title: "较确定的修改",
			kind: "info",
			okLabel: "自动处理",
			cancelLabel: "放进审阅队列",
		})
			.then((auto) => api.pipelineDecideLikely(projectId, auto))
			.then(() => api.getSettings())
			.then(onSettings)
			.catch(fail);
	}, [fail, onSettings, projectId, record, settings]);

	return {
		facts,
		start: () => void api.pipelineStart(projectId).catch(fail),
		cancel: () => void api.pipelineCancel(projectId).catch(fail),
		// 失败或取消的步骤本来就是「下一步」，继续即重试；不用 rerun，免得强制重转已有的文稿
		retry: () => void api.pipelineResume(projectId).catch(fail),
		resume: () => void api.pipelineResume(projectId).catch(fail),
	};
}
