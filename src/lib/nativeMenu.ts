/**
 * [INPUT]: 依赖 @tauri-apps/api/menu（按需动态加载）
 * [OUTPUT]: 导出 MenuAction 类型与 popupNativeMenu（可指定在按钮上方弹出）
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

/** 原生菜单一项约 22 点高，分隔线约 11 点，上下留白约 10 点：用来估算往上弹时的起点 */
function estimatedHeight(actions: MenuAction[]): number {
	return actions.length * 22 + actions.filter((action) => action.danger).length * 11 + 10;
}

/**
 * 弹出原生菜单；成功返回 true。
 * 给了 above（按钮的位置）就往上弹：菜单底边贴着按钮顶边；放不下（离窗口顶部太近）时退回鼠标位置
 */
export async function popupNativeMenu(actions: MenuAction[], above?: DOMRect): Promise<boolean> {
	try {
		const { Menu, MenuItem, PredefinedMenuItem } = await import("@tauri-apps/api/menu");
		const { LogicalPosition } = await import("@tauri-apps/api/dpi");
		const items = [];
		for (const action of actions) {
			if (action.danger) items.push(await PredefinedMenuItem.new({ item: "Separator" }));
			items.push(await MenuItem.new({ text: action.label, action: action.run }));
		}
		const menu = await Menu.new({ items });
		const top = above ? above.top - estimatedHeight(actions) - 4 : -1;
		await menu.popup(above && top > 8 ? new LogicalPosition(above.left, top) : undefined);
		return true;
	} catch {
		return false;
	}
}
