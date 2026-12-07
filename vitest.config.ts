/**
 * [INPUT]: 依赖 vitest/config 与 node:os 检测 CPU 核数
 * [OUTPUT]: 导出 Vitest 线程池配置：默认用 threads（比 forks 快且省内存），并将最大并发线程限制为半核（上限 4），避免跑测试抢占桌面响应
 * [POS]: 前端测试性能与防卡顿配置，与 vite.config.ts 分离，避免引入非生产构建依赖
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import os from "node:os";
import { defineConfig } from "vitest/config";

const halfCores = Math.max(2, Math.floor(os.cpus().length / 2));
const maxThreads = Math.min(4, halfCores);

export default defineConfig({
	test: {
		pool: "threads",
		poolOptions: {
			threads: {
				minThreads: 1,
				maxThreads,
			},
		},
	},
});
