/**
 * [INPUT]: 依赖 @tauri-apps/plugin-dialog、@tauri-apps/plugin-opener、@tauri-apps/api/menu（右键菜单）、lib/{api,format,commands,notify,voiceprint}、VoiceprintModal、SettingsAi/SettingsAsr 的就绪判定与 Icons
 * [OUTPUT]: 导出节目库组件 Home
 * [POS]: 无节目打开时的入口（DESIGN.md §7）。侧栏上段切换当前播客（Show）、下段按阶段筛选；主区自上而下是「新建」四卡、「继续」上次的节目、全部节目列表。
 *        列表只含当前播客的节目，新建的节目由后端归入当前播客。先取节目库再取列表：两条命令都会触发旧节目迁移，串行避免并发写同一文件。
 *        每期有声节目展示确定性声纹画缩略图（PRODUCT.md §8.2），支持画风切换与 1600px PNG 导出。节目阶段由摘要推导（空白 / 已录制 / 已转写），环境问题只在异常时出现一行
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { ask, open, save } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { type AppInfo, api, errorText, type ModelInfo, type ProjectSummary, type ProjectView, type Settings, type ShowLibrary, type VoiceprintFeatures } from "../lib/api";
import { useCommand } from "../lib/commands";
import { clock, friendlyDate } from "../lib/format";
import { notify } from "../lib/notify";
import { saveVoiceprintStyle, storedVoiceprintStyle, VOICEPRINT_STYLES, type VoiceprintStyle, voiceprintPng } from "../lib/voiceprint";
import { IconBookmark, IconFileText, IconFolder, IconMic, IconPlus, IconSearch, IconSettings, IconUpload, IconWaveform } from "./Icons";
import { llmReady } from "./SettingsAi";
import { asrReady } from "./SettingsAsr";
import type { SettingsLink } from "./SettingsView";
import { VoiceprintModal, VoiceprintThumb } from "./VoiceprintModal";
import type { Stage } from "./WorkbenchBar";

const AUDIO_EXTENSIONS = ["wav", "mp3", "m4a", "aac", "flac", "ogg", "opus", "aiff", "aif", "caf", "mp4", "mov", "webm", "mkv"];

type SortKey = "updated" | "name" | "duration";
type FilterKey = "all" | "recorded" | "transcribed";
type Phase = "empty" | "recorded" | "transcribed";

const PHASE_LABEL: Record<Phase, string> = { empty: "空白", recorded: "待转写", transcribed: "剪辑中" };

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
	const fail = useCallback((failure: unknown) => notify(errorText(failure), { kind: "error" }), []);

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
				const filename = `${safe}-声纹画-${vpStyle}.png`;
				if ((window as { __DEV_MOCK__?: boolean }).__DEV_MOCK__) {
					const link = document.createElement("a");
					link.href = dataUrl;
					link.download = filename;
					link.click();
					notify(`已导出声纹画 PNG（${filename}）`);
					return;
				}
				const path = await save({
					defaultPath: filename,
					filters: [{ name: "PNG 图片", extensions: ["png"] }],
				});
				if (!path) return;
				await api.savePosterPng(path, dataUrl);
				notify(`声纹画已导出到 ${path}`);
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

	/* ---------- 播客：切换与新建 ---------- */
	const currentId = library?.currentId ?? null;
	const projects = useMemo(
		() => (allProjects && currentId ? allProjects.filter((item) => item.showId === currentId) : allProjects),
		[allProjects, currentId],
	);
	const episodeCount = useMemo(() => {
		const count = new Map<string, number>();
		for (const item of allProjects ?? []) count.set(item.showId, (count.get(item.showId) ?? 0) + 1);
		return count;
	}, [allProjects]);

	const switchShow = async (id: string) => {
		if (id === currentId) return;
		try {
			setLibrary(await api.setCurrentShow(id));
		} catch (failure) {
			fail(failure);
		}
	};

	/** 新建后直接进「播客」设置页取名 */
	const createShow = async () => {
		try {
			await api.createShow("");
			await refresh();
			onSettings("show");
		} catch (failure) {
			fail(failure);
		}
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

	/* ---------- 行操作：原生右键菜单 ---------- */
	const remove = async (project: ProjectSummary) => {
		const confirmed = await ask(`「${project.name}」会移到废纸篓。`, { title: "删除这期节目？", kind: "warning", okLabel: "移到废纸篓" });
		if (!confirmed) return;
		try {
			await api.deleteProject(project.id);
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

	const contextMenu = async (event: React.MouseEvent, project: ProjectSummary) => {
		event.preventDefault();
		try {
			const { Menu, MenuItem, PredefinedMenuItem } = await import("@tauri-apps/api/menu");
			const items = [
				await MenuItem.new({ text: "打开", action: () => onOpen(project.id) }),
				...(project.duration > 0
					? [
							await MenuItem.new({ text: "声纹画预览与导出…", action: () => void openVoiceprint(project) }),
							await MenuItem.new({ text: "导出声纹画 PNG…", action: () => void quickExportVoiceprint(project) }),
						]
					: []),
				await MenuItem.new({ text: "在访达中显示", action: () => void reveal(project) }),
				await PredefinedMenuItem.new({ item: "Separator" }),
				await MenuItem.new({ text: "移到废纸篓…", action: () => void remove(project) }),
			];
			const menu = await Menu.new({ items });
			await menu.popup();
		} catch {
			// 浏览器开发环境没有原生菜单
		}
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
			? { text: "未找到 FFmpeg", section: "storage" }
			: settings && !asrReady(settings, models)
				? { text: "未配置转写", section: "asr" }
				: settings && !llmReady(settings)
					? { text: "未配置 AI", section: "ai" }
					: null;

	const FILTERS: Array<[FilterKey, string]> = [
		["all", "全部节目"],
		["recorded", "待转写"],
		["transcribed", "剪辑中"],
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
					{library?.shows.map((show) => (
						<button
							key={show.id}
							type="button"
							className={`sidebar-nav-item ${show.id === currentId ? "active" : ""}`}
							aria-current={show.id === currentId ? "true" : undefined}
							onClick={() => void switchShow(show.id)}
						>
							<IconMic size={13} />
							<span className="sidebar-label">{show.name}</span>
							<span className="sidebar-count">{episodeCount.get(show.id) ?? 0}</span>
						</button>
					))}
					<button type="button" className="sidebar-nav-item subtle" onClick={() => void createShow()}>
						<IconPlus size={13} />
						<span>新播客</span>
					</button>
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
					<h1 data-tauri-drag-region>{FILTERS.find(([id]) => id === filter)?.[1]}</h1>
					<div className="spacer" data-tauri-drag-region />
					<label className="search-field">
						<IconSearch size={13} />
						<input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索节目" aria-label="搜索节目" />
					</label>
					<select className="home-sort" value={sortBy} onChange={(event) => setSortBy(event.target.value as SortKey)} aria-label="排序方式">
						<option value="updated">最近编辑</option>
						<option value="name">按名称</option>
						<option value="duration">按时长</option>
					</select>
					<select
						className="home-sort"
						value={vpStyle}
						onChange={(event) => updateVpStyle(event.target.value as VoiceprintStyle)}
						aria-label="声纹画风"
						title="切换声纹画风格"
					>
						{VOICEPRINT_STYLES.map((item) => (
							<option key={item.id} value={item.id}>
								{item.label}
							</option>
						))}
					</select>
					{info && (
						<button type="button" className="ghost icon" onClick={() => void revealItemInDir(info.projectsDir)} title="在访达中打开节目目录" aria-label="打开节目目录">
							<IconFolder size={15} />
						</button>
					)}
				</header>

				<main className="home-content">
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
							<div className="continue-card">
								<button
									type="button"
									className="vp-thumb-btn continue-vp"
									onClick={() => void openVoiceprint(recent)}
									title="预览与导出声纹画"
									aria-label={`预览「${recent.name}」的声纹画`}
								>
									<VoiceprintThumb projectId={recent.id} updatedAt={recent.updatedAt} active style={vpStyle} width={88} height={56} />
								</button>
								<div className="continue-copy">
									<strong>{recent.name}</strong>
									<span>
										{PHASE_LABEL[phaseOf(recent)]} · {friendlyDate(recent.updatedAt)}
									</span>
								</div>
								<div className="spacer" />
								<span className="continue-time mono">{clock(recent.duration)}</span>
								<button type="button" className="primary" onClick={() => onOpen(recent.id)}>
									{recent.transcribed ? "继续剪辑" : "继续"}
								</button>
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
											onContextMenu={(event) => void contextMenu(event, project)}
										>
											<span className="episode-name" role="cell">
												{project.duration > 0 ? (
													<button
														type="button"
														className="vp-thumb-btn row-vp"
														title="预览与导出声纹画"
														aria-label={`预览「${project.name}」的声纹画`}
														onClick={(event) => {
															event.stopPropagation();
															void openVoiceprint(project);
														}}
													>
														<VoiceprintThumb projectId={project.id} updatedAt={project.updatedAt} active style={vpStyle} width={34} height={26} />
													</button>
												) : (
													<span className="vp-thumb-empty" aria-hidden="true" />
												)}
												<strong>{project.name}</strong>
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
										</div>
									);
								})}
							</div>
						)}
					</section>
				</main>
			</div>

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
