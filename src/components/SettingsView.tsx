/**
 * [INPUT]: 依赖 lib/api 的 api、errorText、AppInfo、ModelInfo、Settings；依赖各分区组件 SettingsShow / SettingsAppearance / SettingsAsr / SettingsAi / SettingsDialog / SettingsGeneral / SettingsSounds；依赖 SettingsControls 的 Saved
 * [OUTPUT]: 导出 SettingsView 组件、SettingsSection 与 SettingsLink 类型
 * [POS]: 全屏设置页（参照 SubCast：左侧图标导航 + 右侧 720px 内容列）。作为覆盖层叠在首页或剪辑台之上，不卸载下层，播放与撤销历史得以保留。
 *        持有后端 Settings 的唯一副本，所有分区通过 save(patch) 即改即存；「播客」分区自持节目（Show），保存后经 onShowSaved 通知节目库
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { rememberDefaults } from "../lib/defaults";
import { type ComponentType, useCallback, useEffect, useRef, useState } from "react";
import { type AppInfo, api, errorText, type ModelInfo, type Settings } from "../lib/api";
import { onTask } from "../lib/stores";
import { IconChat, IconChevronLeft, IconCpu, IconHardDrive, IconInfo, IconMic, IconMusic, IconPalette, IconScissors, IconTerminal, IconWaveform } from "./Icons";
import { asrReady, llmReady } from "../lib/ai";
import { SettingsAi } from "./SettingsAi";
import { SettingsAppearance } from "./SettingsAppearance";
import { SettingsAsr } from "./SettingsAsr";
import { SettingsCli } from "./SettingsCli";
import { SettingsDialog } from "./SettingsDialog";
import { Saved, type SectionProps } from "./SettingsControls";
import { SettingsAbout } from "./SettingsAbout";
import { SettingsEdit, SettingsStorage } from "./SettingsGeneral";
import { SettingsShow } from "./SettingsShow";
import { SettingsSounds } from "./SettingsSounds";

export type SettingsSection = "show" | "appearance" | "asr" | "ai" | "dialog" | "edit" | "sounds" | "cli" | "storage" | "about";
/** 旧版分区名仍可深链，落到新家 */
export type SettingsLink = SettingsSection | "models" | "llm";

const LEGACY: Record<SettingsLink, SettingsSection> = {
	show: "show",
	appearance: "appearance",
	asr: "asr",
	models: "asr",
	ai: "ai",
	llm: "ai",
	dialog: "dialog",
	edit: "edit",
	sounds: "sounds",
	cli: "cli",
	storage: "storage",
	about: "about",
};

const NAV: Array<{ id: SettingsSection; label: string; icon: ComponentType<{ size?: number }> }> = [
	{ id: "show", label: "播客", icon: IconMic },
	{ id: "appearance", label: "外观", icon: IconPalette },
	{ id: "asr", label: "转写", icon: IconWaveform },
	{ id: "ai", label: "AI", icon: IconCpu },
	{ id: "dialog", label: "AI 对谈", icon: IconChat },
	{ id: "edit", label: "默认处理", icon: IconScissors },
	{ id: "sounds", label: "音效", icon: IconMusic },
	{ id: "cli", label: "命令行", icon: IconTerminal },
	{ id: "storage", label: "存储", icon: IconHardDrive },
	{ id: "about", label: "关于", icon: IconInfo },
];

interface Props {
	info: AppInfo | null;
	initialSection?: SettingsLink;
	onSaved?: (settings: Settings) => void;
	/** 播客（Show）保存后触发，节目库据此刷新 */
	onShowSaved?: () => void;
	onClose: () => void;
}

export function SettingsView({ info, initialSection = "appearance", onSaved, onShowSaved, onClose }: Props) {
	const [section, setSection] = useState<SettingsSection>(LEGACY[initialSection]);
	const [settings, setSettings] = useState<Settings | null>(null);
	const [models, setModels] = useState<ModelInfo[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [saved, setSaved] = useState(false);
	const latest = useRef<Settings | null>(null);
	const savedTimer = useRef<number>(0);
	const body = useRef<HTMLDivElement>(null);

	useEffect(() => {
		setSection(LEGACY[initialSection]);
	}, [initialSection]);
	// 新版 Chromium 的 scrollTo 返回 Promise，必须用花括号，不能当清理函数返回
	useEffect(() => {
		body.current?.scrollTo({ top: 0 });
	}, [section]);

	/* ---------- 载入：设置 + 模型（模型只用于导航就绪点） ---------- */
	useEffect(() => {
		api
			.getSettings()
			.then((loaded) => {
				latest.current = loaded;
				setSettings(loaded);
				rememberDefaults(loaded);
			})
			.catch((failure) => setError(errorText(failure)));
		const refresh = () => api.listModels().then(setModels).catch(() => undefined);
		refresh();
		return onTask((task) => {
			if (task.kind === "model" && task.status !== "running") refresh();
		});
	}, []);

	/* ---------- Esc 关闭；输入框内的 Esc 只让它失焦 ---------- */
	useEffect(() => {
		const keydown = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			const target = event.target as HTMLElement;
			if (target.matches("input, textarea, select")) {
				target.blur();
				return;
			}
			onClose();
		};
		window.addEventListener("keydown", keydown);
		return () => window.removeEventListener("keydown", keydown);
	}, [onClose]);

	/* ---------- 顶栏「已保存」闪现 1.6 秒 ---------- */
	const flashSaved = useCallback(() => {
		setSaved(true);
		window.clearTimeout(savedTimer.current);
		savedTimer.current = window.setTimeout(() => setSaved(false), 1600);
	}, []);

	const showSaved = useCallback(() => {
		flashSaved();
		onShowSaved?.();
	}, [flashSaved, onShowSaved]);

	/* ---------- 即改即存：基于 ref 合并，连续操作不会互相覆盖 ---------- */
	const save = useCallback(
		async (patch: Partial<Settings>) => {
			if (!latest.current) return;
			const next = { ...latest.current, ...patch };
			latest.current = next;
			setSettings(next);
			try {
				const result = await api.saveSettings(next);
				latest.current = result;
				setSettings(result);
				rememberDefaults(result);
				setError(null);
				onSaved?.(result);
				flashSaved();
			} catch (failure) {
				setError(errorText(failure));
			}
		},
		[onSaved, flashSaved],
	);

	const ffmpegOk = info?.ffmpegInfo ? info.ffmpegInfo.status === "ok" : Boolean(info?.ffmpeg);
	const ready: Partial<Record<SettingsSection, boolean>> = settings
		? { asr: asrReady(settings, models), ai: llmReady(settings), storage: ffmpegOk }
		: {};
	const props: SectionProps | null = settings ? { settings, info, save } : null;

	return (
		<div className="settings-page" role="dialog" aria-modal="true" aria-labelledby="settings-title">
			<header className="settings-top" data-tauri-drag-region>
				<button type="button" className="ghost small settings-back" onClick={onClose} title="返回 (Esc)">
					<IconChevronLeft size={14} /> 返回
				</button>
				<span className="spacer" data-tauri-drag-region />
				<Saved show={saved} />
			</header>

			<div className="settings-scroll" ref={body}>
				<div className="settings-layout">
					<nav className="settings-nav" aria-label="设置分类">
						<h1 id="settings-title" className="settings-title">
							设置
						</h1>
						{NAV.map(({ id, label, icon: Icon }) => (
							<button
								key={id}
								type="button"
								className={section === id ? "on" : ""}
								aria-current={section === id ? "page" : undefined}
								onClick={() => setSection(id)}
							>
								<Icon size={15} />
								<span>{label}</span>
								{ready[id] !== undefined && (
									<span className={`nav-dot ${ready[id] ? "ok" : "warn"}`} title={ready[id] ? "已就绪" : "需要配置"} />
								)}
							</button>
						))}
					</nav>

					<main className="settings-body" key={section}>
						{error && <p className="s-callout error">{error}</p>}
						{section === "show" && <SettingsShow onSaved={showSaved} onError={setError} />}
						{section === "appearance" && <SettingsAppearance />}
						{section === "about" && <SettingsAbout info={info} settings={settings} />}
						{section === "sounds" && <SettingsSounds />}
						{props ? (
							<>
								{section === "asr" && <SettingsAsr {...props} />}
								{section === "ai" && <SettingsAi {...props} />}
								{section === "dialog" && <SettingsDialog {...props} />}
								{section === "edit" && <SettingsEdit {...props} />}
								{section === "cli" && <SettingsCli {...props} />}
								{section === "storage" && <SettingsStorage {...props} />}
							</>
						) : (
							section !== "show" && section !== "appearance" && section !== "about" && section !== "sounds" && !error && <p className="muted">加载中…</p>
						)}
					</main>
				</div>
			</div>
		</div>
	);
}
