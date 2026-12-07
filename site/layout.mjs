/**
 * [INPUT]: 读取同目录的 CSS、JS 与站点链接配置。
 * [OUTPUT]: 导出共享页面版式、图标、Agent 安装卡片和静态资源哈希。
 * [POS]: build.mjs 通过此模块将双语正文装入同一站点框架。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.dirname(fileURLToPath(import.meta.url));
export const ORIGIN = "https://podbay.qiaomu.ai";
export const REPO_URL = "https://github.com/joeseesun/podbay";
export const SITE_REPO_URL = "https://github.com/joeseesun/podbay-site";

const UMAMI_ID = "f74ad8e9-80d5-5926-991d-14f02cd6f2cf";
const UMAMI_SRC = "https://umami.qiaomu.ai/script.js";

function fileHash(relPath) {
  const buf = fs.readFileSync(path.join(ROOT, relPath));
  return crypto.createHash("sha256").update(buf).digest("hex").slice(0, 8);
}

export const CSS_V = fileHash("styles.css");
export const JS_V = fileHash("site.js");
/* ============================== SVG 图标原语 ============================== */

export const ICONS = {
  heart: '<svg class="icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>',
  chat: '<svg class="icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/></svg>',
  github: '<svg class="icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4"/><path d="M9 18c-4.51 2-5-2-7-2"/></svg>',
  close: '<svg class="icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
  mic: '<svg class="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg>',
  scissors: '<svg class="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="6" r="3"/><path d="M8.12 8.12 12 12"/><path d="M20 4 8.12 15.88"/><circle cx="6" cy="18" r="3"/><path d="M14.8 14.8 20 20"/></svg>',
  spark: '<svg class="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12h2"/><path d="M6 8v8"/><path d="M10 5v14"/><path d="M14 9v6"/><path d="M18 7v10"/><path d="M22 12h-2"/></svg>',
  terminal: '<svg class="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 17 10 11 4 5"/><line x1="12" x2="20" y1="19" y2="19"/></svg>',
  image: '<svg class="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>',
  package: '<svg class="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7.5 4.27 9 5.15"/><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>',
  folder: '<svg class="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>',
  download: '<svg class="icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>',
  sliders: '<svg class="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" x2="4" y1="21" y2="14"/><line x1="4" x2="4" y1="10" y2="3"/><line x1="12" x2="12" y1="21" y2="12"/><line x1="12" x2="12" y1="8" y2="3"/><line x1="20" x2="20" y1="21" y2="16"/><line x1="20" x2="20" y1="12" y2="3"/><line x1="2" x2="6" y1="14" y2="14"/><line x1="10" x2="14" y1="8" y2="8"/><line x1="18" x2="22" y1="16" y2="16"/></svg>',
  music: '<svg class="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>',
  wrench: '<svg class="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76Z"/></svg>',
};

const AGENT_PROMPT_ZH = `请帮我在当前这台 macOS 电脑上下载并安装「泊声 Podbay」（官网：https://podbay.qiaomu.ai/ ，文档：https://podbay.qiaomu.ai/llms.txt ）。

请按以下边界执行：
1. 你可以直接完成的步骤：
   - 检查本机芯片架构：uname -m
   - 若为 arm64（Apple Silicon）：
     1) 下载最新安装包：curl -fL -o /tmp/Podbay-mac-apple-silicon.dmg https://podbay.qiaomu.ai/download/latest/Podbay-mac-apple-silicon.dmg
     2) 核对 SHA-256（对照 https://podbay.qiaomu.ai/download/latest.json）：shasum -a 256 /tmp/Podbay-mac-apple-silicon.dmg
     3) 用 Gatekeeper 校验 DMG：spctl --assess --type open --context context:primary-signature /tmp/Podbay-mac-apple-silicon.dmg
     4) 挂载并复制到应用程序：hdiutil attach /tmp/Podbay-mac-apple-silicon.dmg -nobrowse -readonly && ditto "/Volumes/泊声 Podbay/泊声.app" /Applications/泊声.app && hdiutil detach "/Volumes/泊声 Podbay" -quiet
     5) 校验开发者签名并打开：codesign --verify --deep --strict /Applications/泊声.app && open /Applications/泊声.app
   - 若为 x86_64（Intel Mac）：改为克隆 https://github.com/joeseesun/podbay.git 并用 bun install && bun run tauri build --bundles app 构建安装。
2. 禁止做的事：
   - 不要使用 sudo，不要关闭 macOS Gatekeeper 或运行 xattr 绕过安全检查。
   - 不要向我索要、写入或保存任何云端 API Key 或账号密码。
3. 完成后提醒我自己操作的步骤：
   - 在系统弹窗中授予麦克风访问权限；如需本地转写模型、托管 FFmpeg 或云端 AI，在应用内「设置」由我自己操作。`;

const AGENT_PROMPT_EN = `Please download and install Podbay (泊声) on this macOS computer (site: https://podbay.qiaomu.ai/ , docs: https://podbay.qiaomu.ai/llms.txt ).

Follow these boundaries:
1. Steps you can run directly:
   - Check CPU architecture: uname -m
   - On arm64 (Apple Silicon):
     1) Download the latest DMG: curl -fL -o /tmp/Podbay-mac-apple-silicon.dmg https://podbay.qiaomu.ai/download/latest/Podbay-mac-apple-silicon.dmg
     2) Check SHA-256 against https://podbay.qiaomu.ai/download/latest.json: shasum -a 256 /tmp/Podbay-mac-apple-silicon.dmg
     3) Verify the DMG with Gatekeeper: spctl --assess --type open --context context:primary-signature /tmp/Podbay-mac-apple-silicon.dmg
     4) Mount and copy to Applications: hdiutil attach /tmp/Podbay-mac-apple-silicon.dmg -nobrowse -readonly && ditto "/Volumes/泊声 Podbay/泊声.app" /Applications/泊声.app && hdiutil detach "/Volumes/泊声 Podbay" -quiet
     5) Verify signature and launch: codesign --verify --deep --strict /Applications/泊声.app && open /Applications/泊声.app
   - On x86_64 (Intel Mac): clone https://github.com/joeseesun/podbay.git and run bun install && bun run tauri build --bundles app.
2. Strictly forbidden:
   - Never run sudo, never disable Gatekeeper, and never strip quarantine flags.
   - Never ask for, type, or store any cloud API keys or credentials.
3. Remind me to do the human-only steps afterward:
   - Grant Microphone permission, and configure local ASR models, managed FFmpeg, or optional cloud AI keys myself inside Settings.`;

function esc(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function renderLayout({ lang, route, altRoute, title, description, activeNav, body }) {
  const isEn = lang === "en";
  const canonical = `${ORIGIN}${route}`;
  const zhHref = isEn ? `${ORIGIN}${altRoute}` : canonical;
  const enHref = isEn ? canonical : `${ORIGIN}${altRoute}`;
  const brandName = isEn ? "Podbay" : "泊声 Podbay";
  const navBase = isEn ? "/en" : "";

  const jsonLdApp = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "泊声 Podbay",
    alternateName: "Podbay",
    description,
    applicationCategory: "MultimediaApplication",
    operatingSystem: "macOS",
    url: `${ORIGIN}/`,
    downloadUrl: `${ORIGIN}/download/`,
    license: "https://www.gnu.org/licenses/agpl-3.0.html",
    codeRepository: REPO_URL,
    inLanguage: isEn ? "en" : "zh-CN",
    isAccessibleForFree: true,
    offers: { "@type": "Offer", price: 0, priceCurrency: "USD" },
    author: {
      "@type": "Person",
      name: "向阳乔木",
      url: "https://qiaomu.ai",
      sameAs: ["https://github.com/joeseesun/", "https://x.com/vista8"],
    },
  });

  const jsonLdCrumb = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [{ "@type": "ListItem", position: 1, name: brandName, item: canonical }],
  });

  const navItems = [
    { key: "features", href: `${navBase}/features/`, label: isEn ? "Features" : "功能" },
    { key: "download", href: `${navBase}/download/`, label: isEn ? "Download" : "下载" },
    { key: "faq", href: `${navBase}/faq/`, label: isEn ? "FAQ" : "常见问题" },
  ];

  return `<!doctype html>
<html lang="${isEn ? "en" : "zh-CN"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${canonical}">
<link rel="alternate" hreflang="zh-CN" href="${zhHref}">
<link rel="alternate" hreflang="en" href="${enHref}">
<link rel="alternate" hreflang="x-default" href="${zhHref}">
<meta name="theme-color" content="#f6f4ef">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(brandName)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${canonical}">
<meta property="og:locale" content="${isEn ? "en_US" : "zh_CN"}">
<meta property="og:image" content="${ORIGIN}/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(brandName)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:site" content="@vista8">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${ORIGIN}/og.png">
<link rel="icon" href="/icons/icon-32.png" sizes="32x32" type="image/png">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="stylesheet" href="/styles.css?v=${CSS_V}">
<script type="application/ld+json">${jsonLdApp}</script>
<script type="application/ld+json">${jsonLdCrumb}</script>
<script defer src="${UMAMI_SRC}" data-website-id="${UMAMI_ID}" data-domains="podbay.qiaomu.ai"></script>
</head>
<body>
<a class="skip" href="#main">${isEn ? "Skip to content" : "跳到正文"}</a>
<header class="site-nav">
  <div class="container nav-inner">
    <a class="brand" href="${navBase || "/"}"><img src="/brand/mark.png" width="32" height="32" alt=""><span>${esc(brandName)}</span></a>
    <nav class="nav-links" aria-label="${isEn ? "Primary" : "主导航"}">
      ${navItems.map((item) => `<a href="${item.href}"${activeNav === item.key ? ' aria-current="page"' : ""}>${item.label}</a>`).join("")}
      <a href="${REPO_URL}" rel="noopener">GitHub</a>
    </nav>
    <div class="nav-tools">
      <button type="button" class="icon-btn" data-open="dlg-reward" aria-label="打赏" title="${isEn ? "Support" : "打赏支持"}">${ICONS.heart}</button>
      <button type="button" class="icon-btn" data-open="dlg-follow" aria-label="关注" title="${isEn ? "Follow" : "关注向阳乔木"}">${ICONS.chat}</button>
      <a class="lang-switch" href="${altRoute}" hreflang="${isEn ? "zh-CN" : "en"}" lang="${isEn ? "zh-CN" : "en"}">${isEn ? "中文" : "English"}</a>
      <a class="btn btn--sm" href="${navBase}/download/">${ICONS.download}<span>${isEn ? "Download" : "下载泊声"}</span></a>
    </div>
  </div>
</header>
<main id="main">
${body}
</main>
<footer class="site-foot">
  <div class="container">
    <div class="foot-top">
      <div class="foot-mast">
        <img src="/brand/mark.png" width="48" height="48" alt="">
        <div>
          <p class="foot-name">${esc(brandName)}</p>
          <p class="foot-tag">${isEn ? "Record, edit by text, denoise, design covers, and ship." : "录音、删字剪声、降噪与封面，一窗收尾。"}</p>
        </div>
      </div>
      <div class="foot-cols">
        <div class="foot-col">
          <h2 class="foot-title">${isEn ? "Product" : "产品"}</h2>
          <ul>
            <li><a href="${navBase}/features/">${isEn ? "Features" : "功能详解"}</a></li>
            <li><a href="${navBase}/download/">${isEn ? "Install & Build" : "获取与构建"}</a></li>
            <li><a href="${navBase}/faq/">${isEn ? "FAQ" : "常见问题"}</a></li>
            <li><a href="/llms.txt">llms.txt</a></li>
          </ul>
        </div>
        <div class="foot-col">
          <h2 class="foot-title">${isEn ? "Open Source" : "开源"}</h2>
          <ul>
            <li><a href="${REPO_URL}" rel="noopener">${isEn ? "App Source (GitHub)" : "客户端源码（GitHub）"}</a></li>
            <li><a href="${SITE_REPO_URL}" rel="noopener">${isEn ? "Website Source" : "官网源码（GitHub）"}</a></li>
            <li><a href="${REPO_URL}/issues" rel="noopener">${isEn ? "Report Issues" : "反馈问题"}</a></li>
            <li><a href="https://subcast.qiaomu.ai/" rel="noopener">${isEn ? "SubCast (Sister App)" : "声渡 SubCast（听播客）"}</a></li>
          </ul>
        </div>
        <div class="foot-col">
          <h2 class="foot-title">${isEn ? "By Qiaomu" : "向阳乔木"}</h2>
          <ul>
            <li><a href="https://tuijian.qiaomu.ai/" rel="noopener">乔木推荐</a></li>
            <li><a href="https://blog.qiaomu.ai" rel="noopener">${isEn ? "Blog" : "博客"}</a></li>
            <li><a href="https://qiaomu.ai" rel="noopener">${isEn ? "Website" : "个人主页"}</a></li>
            <li><a href="https://x.com/vista8" rel="noopener">X @vista8</a></li>
            <li><a href="https://github.com/joeseesun/" rel="noopener">GitHub @joeseesun</a></li>
          </ul>
        </div>
      </div>
    </div>
    <div class="foot-base">
      <p>${isEn ? "Podbay is open source under AGPL-3.0, crafted and maintained by Qiaomu (向阳乔木)." : "泊声 Podbay 以 GNU AGPL-3.0 协议开源，由向阳乔木维护。"}</p>
      <div class="foot-icons">
        <button type="button" class="icon-btn" data-open="dlg-reward" aria-label="打赏" title="${isEn ? "Support" : "打赏支持"}">${ICONS.heart}</button>
        <button type="button" class="icon-btn" data-open="dlg-follow" aria-label="关注" title="${isEn ? "Follow" : "关注向阳乔木"}">${ICONS.chat}</button>
        <a class="icon-btn" href="https://github.com/joeseesun/" rel="noopener" aria-label="GitHub" title="GitHub @joeseesun">${ICONS.github}</a>
      </div>
    </div>
  </div>
</footer>
<dialog class="modal" id="dlg-reward" aria-labelledby="dlg-reward-t">
  <form method="dialog" class="modal-bar"><h2 id="dlg-reward-t">${isEn ? "Support Podbay" : "打赏支持"}</h2><button class="icon-btn" aria-label="${isEn ? "Close" : "关闭"}" title="${isEn ? "Close" : "关闭"}">${ICONS.close}</button></form>
  <div class="modal-body">
    <img src="/img/reward-qr.png" alt="${isEn ? "Support QR code" : "向阳乔木赞赏码"}" width="240" height="240" loading="lazy">
    <p>${isEn ? "Podbay is free and open source. If it saves you editing hours, buy Qiaomu a coffee." : "泊声免费开源。如果它帮你省下了剪辑与做封面的时间，欢迎请作者喝杯咖啡。"}</p>
  </div>
</dialog>
<dialog class="modal" id="dlg-follow" aria-labelledby="dlg-follow-t">
  <form method="dialog" class="modal-bar"><h2 id="dlg-follow-t">${isEn ? "Follow Qiaomu" : "关注向阳乔木"}</h2><button class="icon-btn" aria-label="${isEn ? "Close" : "关闭"}" title="${isEn ? "Close" : "关闭"}">${ICONS.close}</button></form>
  <div class="modal-body">
    <img src="/img/wechat-qr.jpg" alt="${isEn ? "WeChat Public Account QR" : "向阳乔木推荐看公众号二维码"}" width="240" height="240" loading="lazy">
    <p>${isEn ? "WeChat Official Account: 向阳乔木推荐看 — AI workflows, desktop tools, and open-source updates." : "公众号「向阳乔木推荐看」：分享 AI 工作流、桌面创作工具与开源项目更新。"}</p>
    <div class="modal-links">
      <a href="https://x.com/vista8" rel="noopener">X @vista8</a>
      <a href="https://github.com/joeseesun/" rel="noopener">GitHub @joeseesun</a>
      <a href="https://tuijian.qiaomu.ai/" rel="noopener">乔木推荐</a>
    </div>
  </div>
</dialog>
<script src="/site.js?v=${JS_V}" defer></script>
</body>
</html>`;
}

export function renderAgentBlock(lang) {
  const isEn = lang === "en";
  return `<div class="agent-card" id="agent">
  <div class="agent-head">
    <div class="agent-copy">
      <h3>${isEn ? "Hand off to your Agent" : "交给 Agent"}</h3>
      <p>${isEn ? "Copy this prompt into Claude Code, Codex, or Antigravity to download and install Podbay. Microphone permissions and optional API keys stay strictly in your hands." : "把下面这段提示词直接粘贴给 Claude Code、Codex 或 Antigravity，让它下载并安装泊声；麦克风授权与可选 API Key 仍完全由你本人操作。"}</p>
    </div>
    <div class="agent-actions">
      <a class="agent-llms" href="/llms.txt">/llms.txt</a>
      <button type="button" class="btn btn--ghost btn--sm" data-copy="agent-prompt" data-label-idle="${isEn ? "Copy" : "复制"}" data-label-done="${isEn ? "Copied" : "已复制"}">${isEn ? "Copy" : "复制"}</button>
    </div>
  </div>
  <pre class="agent-pre" id="agent-prompt">${esc(isEn ? AGENT_PROMPT_EN : AGENT_PROMPT_ZH)}</pre>
</div>`;
}
