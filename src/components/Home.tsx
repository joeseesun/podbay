/**
 * [INPUT]: 依赖 @tauri-apps/plugin-dialog、@tauri-apps/plugin-opener、lib/{api,format,commands,notify,nativeMenu,voiceprint}、VoiceprintModal、lib/ai 的就绪判定与 Icons；依赖 ui/ 的 Select
 * [OUTPUT]: 导出节目库组件 Home
 * [POS]: 无节目打开时的入口（DESIGN.md §7）。侧栏上段切换/右键管理播客（新建一期、播客设置、原地重命名、复制设置、访达显示、删除）、下段按阶段筛选；
 *        主区自上而下是「新建」四卡、「继续」上次的节目、全部节目列表（右键支持跨播客移动）。
 *        列表只含当前播客的节目，新建的节目由后端归入当前播客。先取节目库再取列表：两条命令都会触发旧节目迁移，串行避免并发写同一文件。
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { ask, open, save } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { type AppInfo, api, errorText, type ModelInfo, type ProjectSummary, type ProjectView, type Settings, type Show, type ShowLibrary, type TrashedProject, type VoiceprintFeatures } from "../lib/api";
import { asrReady, llmReady } from "../lib/ai";
import { useCommand } from "../lib/commands";
import { clock, friendlyDate, isLateNight } from "../lib/format";
import { type MenuAction, popupNativeMenu } from "../lib/nativeMenu";
import { notify } from "../lib/notify";
import { saveVoiceprintStyle, storedVoiceprintStyle, type VoiceprintStyle, voiceprintPng } from "../lib/voiceprint";
import { IconBookmark, IconFileText, IconFolder, IconMic, IconMore, IconPencil, IconPlus, IconSearch, IconSettings, IconTrash, IconUpload, IconWaveform } from "./Icons";
import type { SettingsLink } from "./SettingsView";
import { TrashView } from "./TrashView";
import { VoiceprintModal, VoiceprintThumb } from "./VoiceprintModal";
import type { Stage } from "./WorkbenchBar";
import { Select } from "../ui/Select";

const AUDIO_EXTENSIONS = ["wav", "mp3", "m4a", "aac", "flac", "ogg", "opus", "aiff", "aif", "caf", "mp4", "mov", "webm", "mkv"];

type SortKey = "updated" | "name" | "duration";
type FilterKey = "all" | "recorded" | "transcribed" | "trash";
type Phase = "empty" | "recorded" | "transcribed";

/** 阶段只按事实说：录了没有、转写了没有 */
const PHASE_LABEL: Record<Phase, string> = { empty: "未录音", recorded: "已录音 · 未转写", transcribed: "已转写" };

function phaseOf(project: ProjectSummary): Phase {
	if (project.transcribed) return "transcribed";
	return project.duration > 0 ? "recorded" : "empty";
}

const TEMPLATES: Array<{ id: string; label: string; desc: string; title: string; script: string; icon: ReactNode }> = [
	{
		id: "solo",
		label: "单口 · 提词",
		desc: "写好稿子，AI 跟读提词",
		title: "单口分享",
		icon: <IconFileText size={16} />,
		script:
			"大家好，欢迎来到本期节目。\n\n今天想和你聊一个最近我特别有感触的话题。\n\n首先说说为什么这件事值得关注……\n\n最后给你留一个小问题，欢迎在评论区告诉我你的想法。我们下期见！",
	},
	{
		id: "interview",
		label: "访谈 · 提纲",
		desc: "按话题卡片推进，自动打章节",
		title: "嘉宾对谈",
		icon: <IconBookmark size={16} />,
		script:
			"# 开场与嘉宾破冰\n- 一句话介绍本期核心议题\n- 请嘉宾分享近期最投入的一件事\n\n# 经历与关键转折\n- 当初为什么做出这个选择？\n- 踩过最痛的一个坑是什么？\n\n# 方法论与行动建议\n- 给听众的 3 条可落地建议\n\n# 快问快答与收尾\n- 最近推荐的一本书或工具",
	},
	{ id: "free", label: "自由对谈", desc: "无稿，多轨波形随时打点", title: "自由漫谈", icon: <IconWaveform size={16} />, script: "" },
];

interface Props {
	info: AppInfo | null;
	settingsVersion: number;
	onOpen: (id: string) => void;
	onCreated: (view: ProjectView, stage?: Stage) => void;
	onSettings: (section?: SettingsLink) => void;
}

function fileStem(path: string): string {
	const name = path.split(/[\\/]/).pop() ?? "";
	return name.replace(/\.[^.]+$/, "");
}

export function Home({ info, settingsVersion, onOpen, onCreated, onSettings }: Props) {
	const [allProjects, setAllProjects] = useState<ProjectSummary[] | null>(null);
	const [library, setLibrary] = useState<ShowLibrary | null>(null);
	const [settings, setSettings] = useState<Settings | null>(null);
	const [models, setModels] = useState<ModelInfo[]>([]);
	const [filter, setFilter] = useState<FilterKey>("all");
	const [query, setQuery] = useState("");
	const [sortBy, setSortBy] = useState<SortKey>("updated");
	const [vpStyle, setVpStyle] = useState<VoiceprintStyle>(() => storedVoiceprintStyle());
	const [vpPreview, setVpPreview] = useState<{ project: ProjectSummary; features: VoiceprintFeatures } | null>(null);
	const [busy, setBusy] = useState(false);
	/** 浏览器开发预览下的 DOM 兜底菜单（Tauri 原生环境直接弹系统菜单） */
	const [fallbackMenu, setFallbackMenu] = useState<{ x: number; y: number; actions: MenuAction[] } | null>(null);
	const fail = useCallback((failure: unknown) => notify(errorText(failure), { kind: "error" }), []);

	useEffect(() => {
		if (!fallbackMenu) return;
		const close = () => setFallbackMenu(null);
		window.addEventListener("pointerdown", close);
		window.addEventListener("keydown", close);
		return () => {
			window.removeEventListener("pointerdown", close);
			window.removeEventListener("keydown", close);
		};
	}, [fallbackMenu]);

	const openMenu = useCallback(async (event: React.MouseEvent, actions: MenuAction[]) => {
		event.preventDefault();
		event.stopPropagation();
		const usedNative = await popupNativeMenu(actions);
		if (!usedNative) {
			const x = Math.min(event.clientX, window.innerWidth - 228);
			const y = Math.min(event.clientY, window.innerHeight - actions.length * 34 - 20);
			setFallbackMenu({ x: Math.max(8, x), y: Math.max(8, y), actions });
		}
	}, []);

	const updateVpStyle = useCallback((next: VoiceprintStyle) => {
		setVpStyle(next);
		saveVoiceprintStyle(next);
	}, []);

	const openVoiceprint = useCallback(
		async (project: ProjectSummary) => {
			if (project.duration <= 0) return;
			try {
				const features = await api.voiceprint(project.id);
				if (!features) {
					notify("这期节目还没有可绘制的声音特征。");
					return;
				}
				setVpPreview({ project, features });
			} catch (failure) {
				fail(failure);
			}
		},
		[fail],
	);

	const quickExportVoiceprint = useCallback(
		async (project: ProjectSummary) => {
			if (project.duration <= 0) return;
			try {
				const features = await api.voiceprint(project.id);
				if (!features) {
					notify("这期节目还没有可导出的声音特征。");
					return;
				}
				const dataUrl = voiceprintPng(features, vpStyle, 1600);
				const safe = (project.name || "podcast").replace(/[\\/:*?"<>|]/g, "_");
				const filename = `${safe}-背景纹理-${vpStyle}.png`;
				if ((window as { __DEV_MOCK__?: boolean }).__DEV_MOCK__) {
					const link = document.createElement("a");
					link.href = dataUrl;
					link.download = filename;
					link.click();
					notify(`已导出背景纹理 PNG（${filename}）`);
					return;
				}
				const path = await save({
					defaultPath: filename,
					filters: [{ name: "PNG 图片", extensions: ["png"] }],
				});
				if (!path) return;
				await api.savePosterPng(path, dataUrl);
				notify(`背景纹理已导出到 ${path}`);
			} catch (failure) {
				fail(failure);
			}
		},
		[fail, vpStyle],
	);

	const refresh = useCallback(async () => {
		try {
			setLibrary(await api.listShows());
			setAllProjects(await api.listProjects());
		} catch (failure) {
			fail(failure);
		}
	}, [fail]);

	// settingsVersion 也覆盖播客改名，回到节目库时名字是新的
	useEffect(() => {
		void refresh();
	}, [refresh, settingsVersion]);

	/* ---------- 播客：切换、新建、原地重命名、复制、删除 ---------- */
	const currentId = library?.currentId ?? null;
	const currentShow = useMemo(() => library?.shows.find((s) => s.id === currentId) ?? null, [library, currentId]);
	const projects = useMemo(
		() => (allProjects && currentId ? allProjects.filter((item) => item.showId === currentId) : allProjects),
		[allProjects, currentId],
	);
	const episodeCount = useMemo(() => {
		const count = new Map<string, number>();
		for (const item of allProjects ?? []) count.set(item.showId, (count.get(item.showId) ?? 0) + 1);
		return count;
	}, [allProjects]);

	/** 点播客、新建播客都回到这档播客的节目列表：在「最近删除」里也要切回来（最近删除不分播客） */
	const leaveTrash = () => setFilter((current) => (current === "trash" ? "all" : current));

	const switchShow = async (id: string) => {
		leaveTrash();
		if (id === currentId) return;
		try {
			setLibrary(await api.setCurrentShow(id));
		} catch (failure) {
			fail(failure);
		}
	};

	/* ---------- 新播客：侧栏里只问一个名字，其余信息以后在「播客」设置里补 ---------- */
	const [naming, setNaming] = useState<string | null>(null);
	const createShow = async (raw: string) => {
		const name = raw.trim();
		setNaming(null);
		if (!name) return;
		try {
			await api.createShow(name);
			leaveTrash();
			await refresh();
		} catch (failure) {
			fail(failure);
		}
	};

	/** 侧栏播客原地重命名：回车或失焦保存，Esc 取消 */
	const [renamingShow, setRenamingShow] = useState<{ id: string; name: string } | null>(null);
	const startShowRename = (show: Show) => setRenamingShow({ id: show.id, name: show.name });
	const finishShowRename = async (commit: boolean) => {
		const target = renamingShow;
		setRenamingShow(null);
		if (!commit || !target) return;
		const trimmed = target.name.trim();
		const original = library?.shows.find((s) => s.id === target.id)?.name;
		if (!trimmed || trimmed === original) return;
		try {
			await api.renameShow(target.id, trimmed);
			await refresh();
		} catch (failure) {
			fail(failure);
		}
	};

	const openShowSettings = async (show: Show) => {
		try {
			if (show.id !== currentId) setLibrary(await api.setCurrentShow(show.id));
			onSettings("show");
		} catch (failure) {
			fail(failure);
		}
	};

	const duplicateShow = async (show: Show) => {
		try {
			setLibrary(await api.duplicateShow(show.id));
			notify(`已复制播客设置：「${show.name} 副本」`);
		} catch (failure) {
			fail(failure);
		}
	};

	const revealShowDir = async (show: Show) => {
		try {
			await revealItemInDir(await api.showDir(show.id));
		} catch (failure) {
			fail(failure);
		}
	};

	const deleteShow = async (show: Show) => {
		const count = episodeCount.get(show.id) ?? 0;
		const message =
			count > 0
				? `播客「${show.name}」下还有 ${count} 期节目。删除播客后，这些节目会安全移入「默认节目」，不会丢失音频。确定删除吗？`
				: `确定删除播客「${show.name}」？此操作只删除这档播客的设置。`;
		const ok = (window as { __DEV_MOCK__?: boolean }).__DEV_MOCK__
			? window.confirm(message)
			: await ask(message, {
					title: "删除播客",
					kind: "warning",
					okLabel: count > 0 ? "移入默认节目并删除" : "删除播客",
					cancelLabel: "取消",
				});
		if (!ok) return;
		try {
			await api.deleteShow(show.id, false);
			await refresh();
			notify(count > 0 ? `已删除「${show.name}」，${count} 期节目已移入默认节目` : `已删除播客「${show.name}」`);
		} catch (failure) {
			fail(failure);
		}
	};

	const createEpisodeInShow = async (show: Show) => {
		setBusy(true);
		try {
			if (show.id !== currentId) setLibrary(await api.setCurrentShow(show.id));
			const view = await api.createProject("");
			onCreated(view, "record");
		} catch (failure) {
			fail(failure);
		} finally {
			setBusy(false);
		}
	};

	const showContextMenu = (event: React.MouseEvent, show: Show) => {
		const canDelete = show.id !== "default" && (library?.shows.length ?? 0) > 1;
		const actions: MenuAction[] = [
			{ label: "新建一期节目", run: () => void createEpisodeInShow(show) },
			{ label: "播客设置…", run: () => void openShowSettings(show) },
			{ label: "重命名", run: () => startShowRename(show) },
			{ label: "复制播客设置", run: () => void duplicateShow(show) },
			{ label: "在访达中显示", run: () => void revealShowDir(show) },
			...(canDelete ? [{ label: "删除播客…", danger: true, run: () => void deleteShow(show) }] : []),
		];
		void openMenu(event, actions);
	};

	useEffect(() => {
		api.getSettings().then(setSettings).catch(() => undefined);
		api.listModels().then(setModels).catch(() => undefined);
	}, [settingsVersion]);

	/* ---------- 新建与导入 ---------- */
	const create = async (startRecording: boolean, template?: (typeof TEMPLATES)[number]) => {
		setBusy(true);
		try {
			const view = await api.createProject(template ? template.title : "");
			if (template?.script) {
				const updated = { ...view.project, script: template.script };
				const timeline = await api.updateProject(updated);
				onCreated({ project: updated, timeline }, startRecording ? "record" : undefined);
			} else {
				onCreated(view, startRecording ? "record" : undefined);
			}
		} catch (failure) {
			fail(failure);
		} finally {
			setBusy(false);
		}
	};

	const quickImport = async () => {
		const picked = await open({ multiple: true, filters: [{ name: "音频或视频", extensions: AUDIO_EXTENSIONS }] });
		if (!picked) return;
		const paths = Array.isArray(picked) ? picked : [picked];
		if (paths.length === 0) return;
		setBusy(true);
		try {
			const view = await api.createProject(fileStem(paths[0]) || "导入节目");
			void api.importAudio({ projectId: view.project.id, paths, kind: "voice", at: 0 });
			// 音频还在后台导入，节目此刻没有音轨；显式进剪辑台，免得被推到录制台
			onCreated(view, "edit");
		} catch (failure) {
			fail(failure);
		} finally {
			setBusy(false);
		}
	};

	useCommand("newProject", busy ? null : () => void create(false));
	useCommand("import", busy ? null : () => void quickImport());

	/* ---------- 行操作：原生右键菜单与跨播客移动 ---------- */
	const [trash, setTrash] = useState<TrashedProject[] | null>(null);
	const refreshTrash = useCallback(() => {
		api
			.listTrash()
			.then(setTrash)
			.catch(() => setTrash([]));
	}, []);
	useEffect(refreshTrash, []);

	const remove = async (project: ProjectSummary) => {
		try {
			await api.deleteProject(project.id);
			void refresh();
			refreshTrash();
			notify(`已移到最近删除：「${project.name}」`, {
				action: {
					label: "撤销",
					run: () =>
						void api
							.restoreProject(project.id)
							.then(() => {
								void refresh();
								refreshTrash();
							})
							.catch(fail),
				},
			});
		} catch (failure) {
			fail(failure);
		}
	};

	const moveEpisodeToShow = async (project: ProjectSummary, target: Show) => {
		try {
			await api.moveProjectToShow(project.id, target.id);
			await refresh();
			notify(`已将「${project.name}」移到「${target.name}」`);
		} catch (failure) {
			fail(failure);
		}
	};

	/** 行内改名：回车或失焦保存，Esc 放弃 */
	const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
	const startRename = (project: ProjectSummary) => setRenaming({ id: project.id, name: project.name });
	const finishRename = async (saveChange: boolean) => {
		const current = renaming;
		setRenaming(null);
		if (!saveChange || !current || !current.name.trim()) return;
		try {
			await api.renameProject(current.id, current.name.trim());
			void refresh();
		} catch (failure) {
			fail(failure);
		}
	};

	const reveal = async (project: ProjectSummary) => {
		try {
			await revealItemInDir(await api.projectDir(project.id));
		} catch (failure) {
			fail(failure);
		}
	};

	const contextMenu = (event: React.MouseEvent, project: ProjectSummary) => {
		const otherShows = (library?.shows ?? []).filter((s) => s.id !== project.showId);
		const actions: MenuAction[] = [
			{ label: "打开", run: () => onOpen(project.id) },
			{ label: "重命名", run: () => startRename(project) },
			...(project.duration > 0
				? [
						{ label: "背景纹理预览与导出…", run: () => void openVoiceprint(project) },
						{ label: "导出背景纹理 PNG…", run: () => void quickExportVoiceprint(project) },
					]
				: []),
			...otherShows.map((target) => ({
				label: `移到「${target.name}」`,
				run: () => void moveEpisodeToShow(project, target),
			})),
			{ label: "在访达中显示", run: () => void reveal(project) },
			{ label: "删除", danger: true, run: () => void remove(project) },
		];
		void openMenu(event, actions);
	};

	/* ---------- 派生数据 ---------- */
	const counts = useMemo(() => {
		const list = projects ?? [];
		return {
			all: list.length,
			recorded: list.filter((p) => phaseOf(p) === "recorded").length,
			transcribed: list.filter((p) => phaseOf(p) === "transcribed").length,
		};
	}, [projects]);

	const recent = useMemo(() => {
		const list = [...(projects ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
		return list.find((p) => p.duration > 0) ?? null;
	}, [projects]);

	const filtered = useMemo(() => {
		if (!projects) return null;
		const needle = query.trim().toLowerCase();
		const list = projects.filter((item) => {
			if (filter !== "all" && phaseOf(item) !== filter) return false;
			return !needle || item.name.toLowerCase().includes(needle);
		});
		if (sortBy === "name") list.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
		else if (sortBy === "duration") list.sort((a, b) => b.duration - a.duration);
		else list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
		return list;
	}, [filter, projects, query, sortBy]);

	/* 环境：全部正常时不显示 */
	const issue: { text: string; section: SettingsLink } | null = !info
		? null
		: !info.ffmpeg
			? { text: "未找到 FFmpeg · 点此安装", section: "storage" }
			: info.ffmpegInfo?.status === "outdated"
				? { text: "FFmpeg 版本偏旧 · 建议更新", section: "storage" }
				: settings && !asrReady(settings, models)
					? { text: "未配置转写", section: "asr" }
					: settings && !llmReady(settings)
						? { text: "未配置 AI", section: "ai" }
						: null;

	const FILTERS: Array<[Exclude<FilterKey, "trash">, string]> = [
		["all", "全部节目"],
		["recorded", "未转写"],
		["transcribed", "已转写"],
	];
	const showSections = filter === "all" && !query.trim();

	return (
		<div className="home-shell">
			<aside className="home-sidebar">
				<div className="sidebar-drag" data-tauri-drag-region />
				<div className="sidebar-brand" data-tauri-drag-region>
					<img src="/icon.png" alt="" width={20} height={20} className="sidebar-logo" />
					<span>泊声</span>
				</div>
				<nav className="sidebar-section" aria-label="播客">
					<h2 className="sidebar-caption">播客</h2>
					{library?.shows.map((show) =>
						renamingShow?.id === show.id ? (
							<input
								key={show.id}
								// biome-ignore lint/a11y/noAutofocus: 触发重命名后立即输入
								autoFocus
								className="sidebar-new-show"
								value={renamingShow.name}
								aria-label="修改播客名称"
								onChange={(event) => setRenamingShow({ id: show.id, name: event.target.value })}
								onBlur={() => void finishShowRename(true)}
								onKeyDown={(event) => {
									if (event.key === "Enter") {
										event.preventDefault();
										void finishShowRename(true);
									}
									if (event.key === "Escape") {
										event.preventDefault();
										void finishShowRename(false);
									}
								}}
							/>
						) : (
							<div
								key={show.id}
								className={`sidebar-show-row ${show.id === currentId && filter !== "trash" ? "active" : ""}`}
								onContextMenu={(event) => showContextMenu(event, show)}
							>
								<button
									type="button"
									className={`sidebar-nav-item ${show.id === currentId && filter !== "trash" ? "active" : ""}`}
									aria-current={show.id === currentId && filter !== "trash" ? "true" : undefined}
									onClick={() => void switchShow(show.id)}
									onDoubleClick={() => startShowRename(show)}
								>
									<IconMic size={13} />
									<span className="sidebar-label">{show.name}</span>
									<span className="sidebar-count">{episodeCount.get(show.id) ?? 0}</span>
								</button>
								<button
									type="button"
									className="sidebar-show-more"
									title={`管理「${show.name}」`}
									aria-label={`管理「${show.name}」`}
									onClick={(event) => showContextMenu(event, show)}
								>
									<IconMore size={13} />
								</button>
							</div>
						),
					)}
					{naming === null ? (
						<button type="button" className="sidebar-nav-item subtle" onClick={() => setNaming("")}>
							<IconPlus size={13} />
							<span>新播客</span>
						</button>
					) : (
						<input
							// biome-ignore lint/a11y/noAutofocus: 点「新播客」后直接打字取名
							autoFocus
							className="sidebar-new-show"
							value={naming}
							placeholder="给播客起个名字，回车"
							aria-label="新播客的名字"
							onChange={(event) => setNaming(event.target.value)}
							onBlur={(event) => void createShow(event.currentTarget.value)}
							onKeyDown={(event) => {
								if (event.key === "Enter") event.currentTarget.blur();
								if (event.key === "Escape") {
									// 失焦时读输入框里的字：先清空再失焦，Esc 就不会建出播客
									event.currentTarget.value = "";
									event.currentTarget.blur();
								}
							}}
						/>
					)}
				</nav>
				<nav className="sidebar-section" aria-label="节目筛选">
					<h2 className="sidebar-caption">节目</h2>
					{FILTERS.map(([id, label]) => (
						<button
							key={id}
							type="button"
							className={`sidebar-nav-item ${filter === id ? "active" : ""}`}
							aria-current={filter === id ? "page" : undefined}
							onClick={() => setFilter(id)}
						>
							<span>{label}</span>
							<span className="sidebar-count">{counts[id]}</span>
						</button>
					))}
					<button
						type="button"
						className={`sidebar-nav-item subtle ${filter === "trash" ? "active" : ""}`}
						aria-current={filter === "trash" ? "page" : undefined}
						onClick={() => {
							setFilter("trash");
							refreshTrash();
						}}
					>
						<IconTrash size={13} />
						<span>最近删除</span>
						{trash && trash.length > 0 && <span className="sidebar-count">{trash.length}</span>}
					</button>
				</nav>
				<div className="sidebar-footer">
					{issue && (
						<button type="button" className="sidebar-issue" onClick={() => onSettings(issue.section)}>
							<span className="status-dot warn" /> {issue.text}
						</button>
					)}
					<button type="button" className="sidebar-nav-item" onClick={() => onSettings("show")}>
						<IconMic size={14} />
						<span>播客设置</span>
					</button>
					<button type="button" className="sidebar-nav-item" onClick={() => onSettings("appearance")}>
						<IconSettings size={14} />
						<span>设置</span>
						<kbd className="sidebar-kbd">⌘,</kbd>
					</button>
				</div>
			</aside>

			<div className="home-main">
				<header className="home-header" data-tauri-drag-region>
					<h1 data-tauri-drag-region>
						{filter === "trash"
							? "最近删除"
							: currentShow && filter === "all"
								? currentShow.name
								: FILTERS.find(([id]) => id === filter)?.[1]}
					</h1>
					{/* 深夜的一句问候放在节目库，不打扰录制台 */}
					{isLateNight(new Date()) && <span className="home-greeting muted small-text">夜深了，慢慢说</span>}
					<div className="spacer" data-tauri-drag-region />
					{/* 搜索与排序只管节目列表；最近删除里不显示，免得输了没反应 */}
					{filter !== "trash" && (
						<>
							<label className="search-field">
								<IconSearch size={13} />
								<input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索节目" aria-label="搜索节目" />
							</label>
							<Select
								className="home-sort"
								value={sortBy}
								aria-label="排序方式"
								onChange={(sort) => setSortBy(sort as SortKey)}
								options={[
									{ value: "updated", label: "最近编辑" },
									{ value: "name", label: "按名称" },
									{ value: "duration", label: "按时长" },
								]}
							/>
						</>
					)}
					{info && (
						<button type="button" className="ghost icon" onClick={() => void revealItemInDir(info.projectsDir)} title="在访达中打开节目目录" aria-label="打开节目目录">
							<IconFolder size={15} />
						</button>
					)}
				</header>

				<main className="home-content">
					{filter === "trash" ? (
						<TrashView
							items={trash}
							onChanged={() => {
								void refresh();
								refreshTrash();
							}}
						/>
					) : (
						<>
							{showSections && (
								<section className="home-block">
									<h2 className="home-caption">新建</h2>
									<div className="new-grid">
										{TEMPLATES.map((tpl) => (
											<button key={tpl.id} type="button" className="new-card" disabled={busy} onClick={() => void create(true, tpl)}>
												<span className="new-icon">{tpl.icon}</span>
												<strong>{tpl.label}</strong>
												<span>{tpl.desc}</span>
											</button>
										))}
										<button type="button" className="new-card" disabled={busy} onClick={() => void quickImport()}>
											<span className="new-icon">
												<IconUpload size={16} />
											</span>
											<strong>导入音频</strong>
											<span>已有录音或视频，直接剪</span>
										</button>
									</div>
								</section>
							)}

							{showSections && recent && (
								<section className="home-block">
									<h2 className="home-caption">继续</h2>
									<div
										className="continue-card clickable"
										role="button"
										tabIndex={0}
										onClick={() => onOpen(recent.id)}
										onKeyDown={(event) => {
											if (event.key === "Enter" || event.key === " ") {
												event.preventDefault();
												onOpen(recent.id);
											}
										}}
										onContextMenu={(event) => contextMenu(event, recent)}
									>
										<span className="continue-vp" aria-hidden="true">
											<VoiceprintThumb projectId={recent.id} updatedAt={recent.updatedAt} active style={vpStyle} width={88} height={56} />
										</span>
										<div className="continue-copy">
											<strong>{recent.name}</strong>
											<span>
												{PHASE_LABEL[phaseOf(recent)]} · {friendlyDate(recent.updatedAt)}
											</span>
										</div>
										<div className="spacer" />
										<span className="continue-time mono">{clock(recent.duration)}</span>
										<span className="primary continue-go">{recent.transcribed ? "继续剪辑" : "继续"}</span>
									</div>
								</section>
							)}

							<section className="home-block grow">
								{showSections && <h2 className="home-caption">全部节目</h2>}
								{filtered === null ? (
									<p className="muted home-note">正在载入节目库…</p>
								) : filtered.length === 0 ? (
									<p className="muted home-note">
										{query.trim() ? `没有名字包含「${query.trim()}」的节目。` : filter === "all" ? "还没有节目。从上面的「新建」开始第一期。" : "这一类下暂时没有节目。"}
									</p>
								) : (
									<div className="episode-table" role="table" aria-label="节目列表">
										<div className="episode-row head" role="row">
											<span role="columnheader">名称</span>
											<span role="columnheader">阶段</span>
											<span role="columnheader">时长</span>
											<span role="columnheader">修改时间</span>
											<span role="columnheader" aria-label="操作" />
										</div>
										{filtered.map((project) => {
											const phase = phaseOf(project);
											return (
												<div
													key={project.id}
													role="row"
													tabIndex={0}
													className="episode-row"
													onClick={() => onOpen(project.id)}
													onKeyDown={(event) => {
														if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
															event.preventDefault();
															onOpen(project.id);
														}
													}}
													onContextMenu={(event) => contextMenu(event, project)}
												>
													<span className="episode-name" role="cell">
														{project.duration > 0 ? (
															<span className="row-vp" aria-hidden="true">
																<VoiceprintThumb projectId={project.id} updatedAt={project.updatedAt} active style={vpStyle} width={48} height={34} />
															</span>
														) : (
															<span className="vp-thumb-empty" aria-hidden="true" />
														)}
														{renaming?.id === project.id ? (
															<input
																className="episode-rename"
																value={renaming.name}
																autoFocus
																aria-label="节目名"
																onClick={(event) => event.stopPropagation()}
																onChange={(event) => setRenaming({ id: project.id, name: event.target.value })}
																onBlur={() => void finishRename(true)}
																onKeyDown={(event) => {
																	event.stopPropagation();
																	if (event.key === "Enter") void finishRename(true);
																	if (event.key === "Escape") void finishRename(false);
																}}
															/>
														) : (
															<strong>{project.name}</strong>
														)}
													</span>
													<span role="cell">
														<span className={`phase-tag ${phase}`}>{PHASE_LABEL[phase]}</span>
													</span>
													<span role="cell" className="mono-num">
														{project.duration > 0 ? clock(project.duration) : "—"}
													</span>
													<span role="cell" className="muted">
														{friendlyDate(project.updatedAt)}
													</span>
													{/* 悬停才出现：改名、删除、更多；点按钮不进入节目 */}
													<span role="cell" className="episode-actions" onClick={(event) => event.stopPropagation()}>
														<button type="button" className="ghost icon" title="重命名" aria-label={`重命名「${project.name}」`} onClick={() => startRename(project)}>
															<IconPencil size={14} />
														</button>
														<button type="button" className="ghost icon" title="删除（可在最近删除里恢复）" aria-label={`删除「${project.name}」`} onClick={() => void remove(project)}>
															<IconTrash size={14} />
														</button>
														<button type="button" className="ghost icon" title="更多" aria-label="更多操作" onClick={(event) => contextMenu(event, project)}>
															<IconMore size={14} />
														</button>
													</span>
												</div>
											);
										})}
									</div>
								)}
							</section>
						</>
					)}
				</main>
			</div>

			{fallbackMenu && (
				<div
					className="menu menu-floating"
					style={{ left: fallbackMenu.x, top: fallbackMenu.y }}
					role="menu"
					onPointerDown={(event) => event.stopPropagation()}
				>
					{fallbackMenu.actions.map((action, index) => (
						<div key={`${action.label}-${index}`}>
							{action.danger && <div className="menu-sep" />}
							<button
								type="button"
								role="menuitem"
								className={action.danger ? "danger" : undefined}
								onClick={() => {
									setFallbackMenu(null);
									action.run();
								}}
							>
								{action.label}
							</button>
						</div>
					))}
				</div>
			)}

			{vpPreview && (
				<VoiceprintModal
					project={vpPreview.project}
					features={vpPreview.features}
					style={vpStyle}
					onStyleChange={updateVpStyle}
					onClose={() => setVpPreview(null)}
				/>
			)}
		</div>
	);
}
