# site/
> L2 | Parent: /GEMINI.md

泊声 Podbay 官方网站（https://podbay.qiaomu.ai/）源码与静态构建产物目录，部署至 `myvps` Nginx 静态站点 `/www/wwwroot/podbay.qiaomu.ai/`，同步开源至 `joeseesun/podbay-site`。

Member list
build.mjs: 生成双语 HTML、llms.txt 和 PWA 文件。下载组件使用已验证 DMG 的版本、大小和 SHA-256。
layout.mjs: 向 build.mjs 提供共享版式、资源哈希、统计配置和双语 Agent 安装卡片。
styles.css: 宣纸主题官网样式表（参考 SubCast 秩序），含响应式布局、原生弹窗与「交给 Agent」卡片样式
site.js: 渐进增强脚本（打赏/关注 `<dialog>` 弹窗、Clipboard API 一键复制与 Service Worker 注册）
README.md: 官网仓库构建与部署说明
og.png: 1200×630 Open Graph 与 Twitter 分享卡片图
llms.txt: 面向 AI Coding Agent 的机器可读安装与文档索引
manifest.webmanifest: PWA 应用清单（图标、主题色与启动路径）
sw.js: 轻量版本化 Service Worker（离线回退与静态资源缓存）

[PROTOCOL]: Update this header on change, then check AGENTS.md
