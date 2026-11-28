# 泊声 Podbay 官网源码 · podbay.qiaomu.ai

[泊声 Podbay](https://podbay.qiaomu.ai/) 的官方介绍网站源码，采用零依赖静态生成（`build.mjs`）+ 纯 CSS 宣纸视觉系统（参考 [声渡 SubCast](https://subcast.qiaomu.ai/) 排版秩序），提供中英双语页面、SEO/GEO 元数据、PWA 离线支持、`/llms.txt` 与「交给 Agent」引导卡片。

- 线上站点：https://podbay.qiaomu.ai/
- 桌面客户端仓库：https://github.com/joeseesun/podbay
- 开源协议：GNU AGPL-3.0

## 本地构建与预览

```bash
# 重新生成全部静态 HTML、llms.txt、sitemap.xml、sw.js 与资源内容哈希
node build.mjs
# 或使用 bun
bun build.mjs

# 本地静态预览
python3 -m http.server 8080
```

## 目录说明

- `build.mjs` — 零依赖静态站点生成器（中英双语首页、功能页、获取页、FAQ、404、`/llms.txt`、`sitemap.xml`、`manifest.webmanifest`、`sw.js`）
- `layout.mjs` — 双语页面共享版式、静态资源哈希与 Agent 安装卡片
- `styles.css` — 宣纸浅色主题样式表与响应式断点
- `site.js` — 渐进增强脚本（`<dialog>` 赞赏/关注弹窗、一键复制提示词、Service Worker 注册）
- `img/` / `brand/` / `icons/` / `og.png` — 应用真实截图、品牌图标、PWA 图标与 Open Graph 分享卡片

## 下载包更新

先验证 DMG 的 Apple 公证票据，再用该文件的字节数和 SHA-256 更新下载元数据。先上传 GitHub Release 镜像和官网 DMG，再更新 `/download/latest.json`。官网 DMG 与清单存放在 `/www/wwwroot/podbay-releases/`，由 Nginx 映射到下载 URL。更新 `build.mjs` 的静态回退元数据后，重新构建并发布双语页面和 `/llms.txt`。

## 开源与维护

由 **向阳乔木（Joe）** 维护 · [乔木推荐](https://tuijian.qiaomu.ai/) · [X @vista8](https://x.com/vista8) · [GitHub @joeseesun](https://github.com/joeseesun/)
