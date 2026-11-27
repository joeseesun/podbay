/**
 * [INPUT]: 依赖 lxgw-wenkai-webfont 与 @fontsource 的本地字体包
 * [OUTPUT]: 无导出，副作用式注册 @font-face
 * [POS]: 字体的唯一来源（DESIGN.md §8）。界面用系统字体；文楷、宋体只服务文稿、提词与海报；JetBrains Mono 只服务时间码。全部随应用打包，断网不跳字
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import "lxgw-wenkai-webfont/lxgwwenkai-regular.css";
import "@fontsource/noto-serif-sc/500.css";
import "@fontsource/noto-serif-sc/600.css";
import "@fontsource/noto-sans-sc/600.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/jetbrains-mono/600.css";
