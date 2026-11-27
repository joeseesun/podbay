/**
 * [INPUT]: 依赖 @tauri-apps/api/menu 构建 macOS 原生菜单；依赖 lib/theme 的 setAppearance
 * [OUTPUT]: 导出 CommandId 类型、COMMANDS 命令表、useCommand 注册钩子、runCommand 与 installAppMenu
 * [POS]: 动作的唯一登记处（DESIGN.md §3.3）。原生菜单与快捷键速查都读 COMMANDS；
 *        具体执行函数由当时挂载的组件用 useCommand 注册，卸载即注销，菜单永远调用「当前」实现
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect, useRef } from "react";
import { setAppearance } from "./theme";

/* ============================== 命令表 ============================== */

export type CommandId =
	| "settings"
	| "newProject"
	| "import"
	| "importSplit"
	| "stage.record"
	| "stage.edit"
	| "stage.publish"
	| "timeline"
	| "inspector"
	| "outline"
	| "find"
	| "marker"
	| "shortcuts";

interface CommandSpec {
	title: string;
	/** Tauri 加速键写法；同时用于速查表展示 */
	accelerator?: string;
	menu: "app" | "file" | "edit" | "view" | "help";
}

export const COMMANDS: Record<CommandId, CommandSpec> = {
	settings: { title: "设置…", accelerator: "CmdOrCtrl+,", menu: "app" },
	newProject: { title: "新建节目", accelerator: "CmdOrCtrl+N", menu: "file" },
	import: { title: "导入音频…", accelerator: "CmdOrCtrl+I", menu: "file" },
	importSplit: { title: "导入双声道录音（拆成两轨）…", menu: "file" },
	find: { title: "在文稿中查找", accelerator: "CmdOrCtrl+F", menu: "edit" },
	marker: { title: "在播放头加章节标记", menu: "edit" },
	"stage.record": { title: "录制台", accelerator: "CmdOrCtrl+1", menu: "view" },
	"stage.edit": { title: "剪辑台", accelerator: "CmdOrCtrl+2", menu: "view" },
	"stage.publish": { title: "发布台", accelerator: "CmdOrCtrl+3", menu: "view" },
	timeline: { title: "显示/隐藏时间线", accelerator: "CmdOrCtrl+J", menu: "view" },
	inspector: { title: "显示/隐藏检查器", accelerator: "CmdOrCtrl+\\", menu: "view" },
	outline: { title: "显示/隐藏目录", accelerator: "CmdOrCtrl+Shift+\\", menu: "view" },
	shortcuts: { title: "键盘快捷键", accelerator: "CmdOrCtrl+/", menu: "help" },
};

/* ============================== 注册与执行 ============================== */

const handlers = new Map<CommandId, () => void>();

export function runCommand(id: CommandId): boolean {
	const handler = handlers.get(id);
	handler?.();
	return Boolean(handler);
}

/** 组件挂载期间接管某个命令；总是调用最新闭包 */
export function useCommand(id: CommandId, run: (() => void) | null) {
	const latest = useRef(run);
	latest.current = run;
	const active = run !== null;
	useEffect(() => {
		if (!active) return;
		const handler = () => latest.current?.();
		handlers.set(id, handler);
		return () => {
			if (handlers.get(id) === handler) handlers.delete(id);
		};
	}, [id, active]);
}

/* ============================== 原生菜单 ============================== */

export async function installAppMenu() {
	try {
		const { Menu, MenuItem, PredefinedMenuItem, Submenu } = await import("@tauri-apps/api/menu");
		const item = (id: CommandId) =>
			MenuItem.new({ id, text: COMMANDS[id].title, accelerator: COMMANDS[id].accelerator, action: () => runCommand(id) });
		const sep = () => PredefinedMenuItem.new({ item: "Separator" });

		const app = await Submenu.new({
			text: "乔木播客助手",
			items: [
				await PredefinedMenuItem.new({ item: { About: null }, text: "关于乔木播客助手" }),
				await sep(),
				await item("settings"),
				await sep(),
				await PredefinedMenuItem.new({ item: "Hide", text: "隐藏" }),
				await PredefinedMenuItem.new({ item: "HideOthers", text: "隐藏其他" }),
				await sep(),
				await PredefinedMenuItem.new({ item: "Quit", text: "退出乔木播客助手" }),
			],
		});
		const file = await Submenu.new({
			text: "文件",
			items: [await item("newProject"), await item("import"), await item("importSplit"), await sep(), await PredefinedMenuItem.new({ item: "CloseWindow", text: "关闭窗口" })],
		});
		const edit = await Submenu.new({
			text: "编辑",
			items: [
				await PredefinedMenuItem.new({ item: "Undo", text: "撤销" }),
				await PredefinedMenuItem.new({ item: "Redo", text: "重做" }),
				await sep(),
				await PredefinedMenuItem.new({ item: "Cut", text: "剪切" }),
				await PredefinedMenuItem.new({ item: "Copy", text: "拷贝" }),
				await PredefinedMenuItem.new({ item: "Paste", text: "粘贴" }),
				await PredefinedMenuItem.new({ item: "SelectAll", text: "全选" }),
				await sep(),
				await item("find"),
				await item("marker"),
			],
		});
		const theme = (text: string, mode: "light" | "dark" | "system") =>
			MenuItem.new({ id: `theme.${mode}`, text, action: () => setAppearance({ mode }) });
		const view = await Submenu.new({
			text: "显示",
			items: [
				await item("stage.record"),
				await item("stage.edit"),
				await item("stage.publish"),
				await sep(),
				await item("timeline"),
				await item("outline"),
				await item("inspector"),
				await sep(),
				await Submenu.new({
					text: "外观",
					items: [await theme("浅色", "light"), await theme("深色", "dark"), await theme("跟随系统", "system")],
				}),
				await PredefinedMenuItem.new({ item: "Fullscreen", text: "进入全屏" }),
			],
		});
		const help = await Submenu.new({ text: "帮助", items: [await item("shortcuts")] });
		const menu = await Menu.new({ items: [app, file, edit, view, help] });
		await menu.setAsAppMenu();
	} catch (error) {
		// 浏览器 mock 环境没有原生菜单；真机里失败要留下线索
		if (!(window as { __DEV_MOCK__?: boolean }).__DEV_MOCK__) console.error("原生菜单构建失败", error);
	}
}
