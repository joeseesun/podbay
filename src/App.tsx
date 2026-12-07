/**
 * [INPUT]: 依赖 Editor、Home、SettingsView、TaskToasts 及 lib/api
 * [OUTPUT]: 导出应用根组件 App，负责节目切换、设置页深链与设置版本同步（设置或播客保存都递增版本，节目库据此刷新）
 * [POS]: 前端顶层状态容器，协调 Home 与 Editor 的切换及后台播放生命周期；设置页叠在上层，不卸载 Editor
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { Home } from "./components/Home";
import type { SettingsLink } from "./components/SettingsView";
import type { Stage } from "./components/WorkbenchBar";
import { TaskToasts } from "./components/TaskToasts";
import { TooltipLayer } from "./ui/TooltipLayer";
import { type AppInfo, api, errorText, type ProjectView } from "./lib/api";
import { useCommand } from "./lib/commands";
import { notify } from "./lib/notify";
import { onTask } from "./lib/stores";

const Editor = lazy(() => import("./components/Editor").then((m) => ({ default: m.Editor })));
const SettingsView = lazy(() => import("./components/SettingsView").then((m) => ({ default: m.SettingsView })));

export default function App() {
	const [view, setView] = useState<ProjectView | null>(null);
	const [initialStage, setInitialStage] = useState<Stage | undefined>(undefined);
	const [settingsSection, setSettingsSection] = useState<SettingsLink | null>(null);
	const [settingsVersion, setSettingsVersion] = useState(0);
	const [info, setInfo] = useState<AppInfo | null>(null);

	const refreshInfo = useCallback(() => {
		api.appInfo().then(setInfo).catch((failure) => notify(errorText(failure), { kind: "error" }));
	}, []);

	useEffect(() => {
		refreshInfo();
	}, [refreshInfo, settingsVersion]);

	useEffect(
		() =>
			onTask((task) => {
				if (task.kind !== "ffmpeg") return;
				if (task.status === "done") {
					refreshInfo();
					notify("FFmpeg 已安装并验证通过，可立即导入与导出音频。");
				} else if (task.status === "error") {
					notify(task.error ?? "FFmpeg 安装失败", { kind: "error" });
				}
			}),
		[refreshInfo],
	);

	const open = useCallback(async (id: string) => {
		try {
			setInitialStage(undefined);
			setView(await api.openProject(id));
		} catch (failure) {
			notify(errorText(failure), { kind: "error" });
		}
	}, []);

	const openCreated = useCallback((created: ProjectView, stage?: Stage) => {
		setInitialStage(stage);
		setView(created);
	}, []);

	const handleBack = useCallback(() => {
		if (view) {
			void api.pause().catch(() => undefined);
			void api.closeProject(view.project.id).catch(() => undefined);
		}
		setInitialStage(undefined);
		setView(null);
	}, [view]);

	const openSettings = useCallback((section: SettingsLink = "appearance") => {
		setSettingsSection(section);
	}, []);
	useCommand("settings", () => openSettings("appearance"));

	return (
		<div className="app">
			{view ? (
				<Suspense fallback={null}>
					<Editor
						key={view.project.id}
						initial={view}
						initialStage={initialStage}
						settingsVersion={settingsVersion}
						onBack={handleBack}
						onSettings={openSettings}
					/>
				</Suspense>
			) : (
				<Home
					info={info}
					settingsVersion={settingsVersion}
					onOpen={open}
					onCreated={openCreated}
					onSettings={openSettings}
				/>
			)}
			{settingsSection && (
				<Suspense fallback={null}>
					<SettingsView
						info={info}
						initialSection={settingsSection}
						onSaved={() => setSettingsVersion((v) => v + 1)}
						onShowSaved={() => setSettingsVersion((v) => v + 1)}
						onClose={() => setSettingsSection(null)}
					/>
				</Suspense>
			)}
			<TaskToasts />
			<TooltipLayer />
		</div>
	);
}
