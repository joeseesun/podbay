/**
 * [INPUT]: 依赖 @tauri-apps/api/menu（按需动态加载）
 * [OUTPUT]: 导出 MenuAction 类型与 popupNativeMenu
 * [POS]: 弹出系统原生菜单的唯一入口。原生菜单由系统绘制，不会被任何容器裁切（音轨头「⋯」被时间线底边挡住的根因）。
 *        浏览器开发环境没有原生菜单，返回 false，由调用方退回 DOM 菜单
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */

export interface MenuAction {
	label: string;
	run: () => void;
	/** 危险操作前加分隔线 */
	danger?: boolean;
}

/** 在鼠标位置弹出原生菜单；成功返回 true */
export async function popupNativeMenu(actions: MenuAction[]): Promise<boolean> {
	try {
		const { Menu, MenuItem, PredefinedMenuItem } = await import("@tauri-apps/api/menu");
		const items = [];
		for (const action of actions) {
			if (action.danger) items.push(await PredefinedMenuItem.new({ item: "Separator" }));
			items.push(await MenuItem.new({ text: action.label, action: action.run }));
		}
		const menu = await Menu.new({ items });
		await menu.popup();
		return true;
	} catch {
		return false;
	}
}
