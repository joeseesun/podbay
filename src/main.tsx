/**
 * [INPUT]: 依赖 App、fonts、lib/stores 的事件桥、lib/theme 的外观初始化、lib/commands 的原生菜单；DEV 浏览器环境按需加载 lib/devMock
 * [OUTPUT]: 无导出，挂载 React 根节点
 * [POS]: 前端启动入口。先套用外观避免闪屏，再接通后端事件，最后渲染
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { startEventBridges } from "./lib/stores";
import { installAppMenu } from "./lib/commands";
import { initTheme } from "./lib/theme";
import "./fonts";
import "./styles.css";

async function boot() {
	if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) {
		const { installDevMock } = await import("./lib/devMock");
		installDevMock();
	}
	initTheme();
	startEventBridges();
	void installAppMenu();
	const root = document.getElementById("root");
	if (root) {
		createRoot(root).render(
			<StrictMode>
				<App />
			</StrictMode>,
		);
	}
}

void boot();
