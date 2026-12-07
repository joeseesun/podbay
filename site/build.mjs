#!/usr/bin/env node
/**
 * [INPUT]: 使用 layout.mjs 的共享版式和资源哈希；读取当前签名安装包的固定元数据
 * [OUTPUT]: 生成中英双语全部静态页面（/、/features/、/download/、/faq/、/en/*、/404.html）以及 /llms.txt、/robots.txt、/sitemap.xml、/manifest.webmanifest、/sw.js
 * [POS]: 泊声 Podbay 官网（https://podbay.qiaomu.ai/）零依赖静态站点生成器，统一双语下载页和 Agent 安装文档的发布信息
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import fs from "node:fs";
import path from "node:path";
import {
  CSS_V, ICONS, JS_V, ORIGIN, REPO_URL, ROOT, SITE_REPO_URL, renderAgentBlock, renderLayout,
} from "./layout.mjs";

const DMG_DIRECT_URL = `${ORIGIN}/download/latest/Podbay-mac-apple-silicon.dmg`;
const DMG_GH_URL = `${REPO_URL}/releases/latest/download/Podbay-mac-apple-silicon.dmg`;
const RELEASE_VER = "0.4.0";
const DMG_SIZE_LABEL = "110.4 MB";
const DMG_SHA256 = "df632fa513e57e0691db949619832569a38b9d037ca40416082079741cc80842";
const TODAY = new Date().toISOString().slice(0, 10);

/* ============================== 中文页面 ============================== */

const zhHomeBody = `
<section class="hero">
  <div class="container">
    <div class="hero-text">
      <h1>录完，就能发</h1>
      <p class="lead">面向中文创作者的原生 macOS 播客制作工作台：多麦录制、<mark>删字即剪声</mark>、内置 AI 神经降噪、9 套现代封面与一键发布包。</p>
      <div class="chips">
        <a class="chip" href="#move-record">${ICONS.mic}<span>录制台</span></a>
        <a class="chip" href="#move-edit">${ICONS.scissors}<span>删字剪声</span></a>
        <a class="chip" href="#move-voice">${ICONS.spark}<span>声音医生</span></a>
        <a class="chip" href="#move-cover">${ICONS.image}<span>封面与纹理</span></a>
        <a class="chip" href="#move-publish">${ICONS.package}<span>一键发布包</span></a>
        <a class="chip" href="#move-cli">${ICONS.terminal}<span>podbay CLI</span></a>
      </div>
      <div class="actions">
        <a class="btn" href="${DMG_DIRECT_URL}" data-dmg-link>${ICONS.download}<span>下载 macOS 版（Apple 芯片）</span></a>
        <a class="btn btn--secondary" href="/download/"><span>全部下载与校验</span></a>
      </div>
      <p class="hero-meta">v${RELEASE_VER} · ${DMG_SIZE_LABEL} · 免费开源（GNU AGPL-3.0）· 支持 macOS 12+（M1–M4）</p>
    </div>
    <figure class="window">
      <div class="window-bar" aria-hidden="true"><i></i><i></i><i></i></div>
      <img src="/img/hero-edit.jpg" alt="泊声 Podbay 剪辑台：左侧文稿跟随墨迹高亮，底部多轨波形与右侧声音检查器" width="1600" height="1006" fetchpriority="high">
      <figcaption>一个窗口、三个台（录制 → 剪辑 → 发布）：像改文章一样精剪播客音频</figcaption>
    </figure>
  </div>
</section>

<section class="blocks" id="moves" aria-labelledby="moves-t">
  <div class="container">
    <h2 class="section-title" id="moves-t">一个窗口，走完播客全流程</h2>

    <article class="block" id="move-record">
      <div class="block-text">
        <span class="mark-icon">${ICONS.mic}</span>
        <h3>开麦就录，不用折腾音轨</h3>
        <p>插上几支麦就自动配几条人声轨，无线麦接收器一键拆左右声道；内置 4 秒试音体检、提词器跟读墨迹高亮、访谈提纲切题自动打章节，以及 10 格数字键音效板。</p>
      </div>
      <div class="visual"><img src="/img/stage-record.jpg" alt="泊声录制台：麦克风直控、实时滚动波形、提纲卡片与音效板" width="1400" height="880" loading="lazy"></div>
    </article>

    <article class="block" id="move-edit">
      <div class="block-text">
        <span class="mark-icon">${ICONS.scissors}</span>
        <h3>像改文档一样，把口水词与重录剪干净</h3>
        <p>内置本机 Whisper（Metal 加速）与 Qwen3-ASR，也可接云端转写。选中文字直接删除，对应波形自动交叉淡化收拢；审阅队列自动标出语气词、长停顿与口误重录，键盘流几分钟过完全片。</p>
      </div>
      <div class="visual"><img src="/img/hero-edit.jpg" alt="泊声文稿驱动剪辑台与底部多轨时间线" width="1600" height="1006" loading="lazy"></div>
    </article>

    <article class="block" id="move-cover">
      <div class="block-text">
        <span class="mark-icon">${ICONS.image}</span>
        <h3>9 套杂志级封面 + 4 套随配色背景纹理</h3>
        <p>彻底告别廉价声波条模板：内置报刊网格、留白中轴、瑞士网格、杂志特刊、画廊画框等 9 套克制版式，支持 8 套预设与自由取色、上传摄影底图，以及流光丝绸 / 弥散光影 / 长虹玻璃 / 印刷纸纹 4 套出版级背景纹理，并实时提供 55px 手机小图实测。</p>
      </div>
      <div class="visual"><img src="/img/stage-publish-cover.jpg" alt="泊声封面工作室：9 套现代版式、自定义取色、背景纹理与 55px 小图实测" width="1400" height="880" loading="lazy"></div>
    </article>

    <article class="block" id="move-publish">
      <div class="block-text">
        <span class="mark-icon">${ICONS.package}</span>
        <h3>ID3 封面自动内嵌，一键打包发平台</h3>
        <p>AI 按小宇宙 / 深度长文 / 社媒风格生成 Show Notes 并把时间轴一键同步为章节；导出 MP3 / M4A / FLAC 时自动用 FFmpeg 写入 1:1 封面与元信息，勾选一键发布包，音频、封面、文稿、字幕一次齐备。</p>
      </div>
      <div class="visual"><img src="/img/stage-publish-export.jpg" alt="泊声发布台：一键发布包清单与成片字幕导出面板" width="1400" height="880" loading="lazy"></div>
    </article>

    <article class="block" id="move-shows">
      <div class="block-text">
        <span class="mark-icon">${ICONS.folder}</span>
        <h3>多档播客独立管理，每档自带品牌资产</h3>
        <p>侧栏右键直接管理多档节目：重命名、复制播客设置、跨播客移动单集、30 天最近删除找回；每档播客独立记住默认封面视觉、期号前缀、术语表与固定 Show Notes 尾注。</p>
      </div>
      <div class="visual"><img src="/img/stage-home.jpg" alt="泊声节目库首页：多档播客侧栏管理、新建卡片与背景纹理缩略图" width="1400" height="880" loading="lazy"></div>
    </article>

    <article class="block" id="move-cli">
      <div class="block-text">
        <span class="mark-icon">${ICONS.terminal}</span>
        <h3>内置 podbay 命令行，交给终端与 AI Agent 跑全流程</h3>
        <p>参考 Rockshot 的瘦客户端架构，<code>podbay</code> 内嵌在应用包中并在首次启动自动无密码软链至 <code>~/.local/bin/podbay</code>。终端输出可读文本、管道与 Agent 调用默认输出结构化 JSON 与稳定退出码，一条流水线完成新建、导入对齐、录音、转写、声音医生、AI Show Notes 与母带导出。</p>
      </div>
      <div class="visual"><pre class="code-block" style="margin:0;height:100%;display:flex;align-items:center"># 新建节目 → 导入双人多轨（自动拍手对齐）→ 一键成片 → 导出母带与字幕
podbay project create "EP.42 AI 工作流复盘"
podbay import latest ./host.wav ./guest.wav
podbay pipeline start latest --auto-likely
podbay ai notes latest --style xiaoyuzhou -o ./notes.md
podbay export audio latest -o ./ep42.mp3 --lufs -16
podbay export transcript latest --format srt -o ./ep42.srt</pre></div>
    </article>
  </div>
</section>

<section class="more more--tinted" id="move-voice" aria-labelledby="voice-t">
  <div class="container">
    <h2 class="section-title section-title--lead" id="voice-t">开箱即用的声音医生</h2>
    <p class="section-lead">不用买几千元的插件包，也不用背参数名：纯 Rust 音频引擎把神经降噪、响度与限幅都编进了应用里。</p>
    <ul class="cards cards--four">
      <li class="card"><span class="mark-icon">${ICONS.spark}</span><h3>DeepFilterNet3 神经降噪</h3><p>8 MB 神经网络模型内置进二进制，离线抹平空调声、风扇声与房间回响。</p></li>
      <li class="card"><span class="mark-icon">${ICONS.sliders}</span><h3>同响度三模式对比</h3><p>一键在「处理后 / 原声 / 去掉的杂音」间同响度切换，降噪有没有伤人声一听便知。</p></li>
      <li class="card"><span class="mark-icon">${ICONS.music}</span><h3>20 首配乐与说话闪避</h3><p>内置商用曲库一键加片头、铺底与收尾，人声一开口配乐自动平滑压低。</p></li>
      <li class="card"><span class="mark-icon">${ICONS.wrench}</span><h3>FFmpeg 托管体检</h3><p>自动复用本机或 SubCast 已装的 FFmpeg，缺失或过旧可在设置里一键下载安装。</p></li>
    </ul>
    <p class="more-link"><a class="btn btn--secondary" href="/features/">查看全部功能细节</a></p>
  </div>
</section>

<section class="principles" aria-label="设计原则">
  <div class="container">
    <div class="principles-panel">
      <ul>
        <li><h3>本机优先，录音不出电脑</h3><p>多轨录音、DeepFilterNet3 降噪、本地 Whisper / Qwen3-ASR 转写与封面渲染全在本机完成，无遥测追踪。</p></li>
        <li><h3>自选 AI，按需付费</h3><p>不配任何 API Key 也能完整录音、剪辑、降噪、做封面和导出；配置自己的模型 Key 才启用 AI 精修与 Show Notes。</p></li>
        <li><h3>开源，GNU AGPL-3.0</h3><p>客户端与官网代码全部公开在 GitHub，内置开源中文字体（霞鹜文楷 / 思源黑体 / 思源宋体），欢迎提 Issue 与 PR。</p></li>
      </ul>
      <p class="principles-note">当前泊声聚焦 macOS 原生体验（CoreAudio + Metal 加速）；应用内「设置 → 关于」提供无密钥环境诊断表单，遇到问题可一键预填 GitHub Issue。</p>
    </div>
  </div>
</section>

<section class="get" id="get" aria-labelledby="get-t" data-downloads>
  <div class="container">
    <h2 class="section-title" id="get-t">现在就装上泊声</h2>
    <div class="install-grid">
      <div class="install-card install-card--accent">
        <h3>macOS · Apple 芯片<span class="edition-badge">推荐</span></h3>
        <p>适用于 M1 / M2 / M3 / M4（macOS 12.0+）。双击打开 <code>.dmg</code>，把「泊声」拖进「应用程序」即可使用，已内置 8 MB DeepFilterNet3 降噪模型与本地开源中文字体。</p>
        <div class="edition-meta">
          <span data-latest data-label="版本 v">版本 v${RELEASE_VER} · ${TODAY}</span>
          <span data-dmg-size>${DMG_SIZE_LABEL}</span>
          <span>Developer ID 签名</span>
        </div>
        <div class="edition-sha" data-dmg-sha title="${DMG_SHA256}">SHA-256: ${DMG_SHA256.slice(0, 16)}…</div>
        <div class="actions actions--start">
          <a class="btn" href="${DMG_DIRECT_URL}" data-dmg-link>${ICONS.download}<span>直连下载 DMG</span></a>
          <a class="btn btn--secondary" href="${DMG_GH_URL}" rel="noopener">${ICONS.github}<span>GitHub 镜像</span></a>
        </div>
        <p class="install-tip">安装包已通过 Apple 公证。打开 DMG 后，将泊声拖入「应用程序」，再双击启动。</p>
      </div>
      <div class="install-card">
        <h3>Intel Mac 或开发者源码构建</h3>
        <p>使用 Intel Mac 或希望二次开发？需要 Rust（Edition 2024）、Bun 与 Xcode Command Line Tools，4 条命令即可在本机打包最新 <code>泊声.app</code>。</p>
        <pre class="code-block" id="cmd-build">git clone https://github.com/joeseesun/podbay.git
cd podbay && bun install
bun run tauri build --bundles app
ditto target/release/bundle/macos/泊声.app /Applications/泊声.app</pre>
        <div class="actions actions--start">
          <button type="button" class="btn btn--secondary btn--sm" data-copy="cmd-build" data-label-idle="复制构建命令" data-label-done="已复制">复制构建命令</button>
          <a class="btn btn--ghost btn--sm" href="/download/">查看完整下载与校验</a>
        </div>
      </div>
    </div>
    ${renderAgentBlock("zh")}
  </div>
</section>

<section class="faq-home" aria-labelledby="faq-t">
  <div class="container faq-narrow">
    <h2 class="section-title" id="faq-t">常见问题</h2>
    <div class="qa-list">
      <details class="qa"><summary><h3>泊声 Podbay 收费吗？</h3></summary><p>完全免费、以 GNU AGPL-3.0 开源。录音、本地降噪、本地转写、文稿剪辑、封面制作与音频导出零额外费用；只有你主动填写自己的云端大模型 API Key 并使用 AI 写稿 / Show Notes 时，才由你所选的模型服务商计费。</p></details>
      <details class="qa"><summary><h3>没有装 FFmpeg 也能用吗？</h3></summary><p>可以正常启动与录音剪辑。需要导出 MP3/M4A 嵌入封面时，泊声会自动探测系统 PATH、Homebrew 或 SubCast 已安装的 FFmpeg；如果本机缺失或版本偏旧，在「设置 → 通用 → FFmpeg」点一下即可一键托管安装。</p></details>
      <details class="qa"><summary><h3>录音和文稿会上传到服务器吗？</h3></summary><p>不会。所有录音文件、项目工程与本地模型都保存在你的 Mac 本地数据目录，泊声不设账号体系也不上传原始音频。仅当你主动开启云端转写或 AI 功能时，对应片段才会直接发往你配置的接口。</p></details>
      <details class="qa"><summary><h3>为什么目前先支持 macOS？</h3></summary><p>泊声深度依赖 macOS 原生标题栏、CoreAudio 多设备录音以及 Whisper Metal GPU 加速，以保证极低的录音延迟和原生手感。Windows / Linux 适配欢迎社区共建。</p></details>
    </div>
    <p class="more-link"><a class="btn btn--secondary" href="/faq/">查看全部问题</a></p>
  </div>
</section>
`;

const zhFeaturesBody = `
<section class="page-head">
  <div class="container">
    <h1>三台联动，把播客做轻</h1>
    <p class="lead">从开麦试音、文稿精剪、声音医生到杂志级封面与一键发布包，所有动作留在同一个窗口里。</p>
  </div>
</section>

<section class="feature"><div class="container"><div class="feature-card">
  <div class="feature-text">
    <span class="mark-icon">${ICONS.mic}</span>
    <h2>录制台：多麦、提词器与访谈提纲</h2>
    <p class="lead">进场不调复杂跳线，打开就能进入表达状态。</p>
    <ul class="points">
      <li>自动探测接入麦克风并匹配音轨，无线麦双声道一键拆成两位说话人。</li>
      <li>4 秒试音体检，实时监测爆音与 5 秒静音告警，提前避开翻车录音。</li>
      <li>提词器支持跟读墨迹高亮；访谈提纲卡片切题时自动写入章节标记。</li>
      <li>10 格音效板绑定数字键 <kbd>1</kbd>–<kbd>9</kbd> / <kbd>0</kbd>，支持自定义替换本地音频。</li>
    </ul>
  </div>
  <figure class="shot"><img src="/img/stage-record.jpg" alt="泊声录制台界面" width="1400" height="880" loading="lazy"></figure>
</div></div></section>

<section class="feature"><div class="container"><div class="feature-card">
  <div class="feature-text">
    <span class="mark-icon">${ICONS.scissors}</span>
    <h2>剪辑台：删字剪声与声音医生</h2>
    <p class="lead">用改文章的速度做非破坏性精剪，随时可撤销、随时听原声。</p>
    <ul class="points">
      <li>词级时间轴对齐：删字即剪切，自动跨剪点平滑淡入淡出。</li>
      <li>审阅队列自动识别口水词、口误重录与长停顿，按 <kbd>J</kbd>/<kbd>K</kbd>/<kbd>Enter</kbd>/<kbd>X</kbd> 高速批阅。</li>
      <li>内置 DeepFilterNet3 与 RNNoise 降噪、统一响度（-16 LUFS）与真峰值限幅。</li>
      <li>按住 <kbd>A</kbd> 临时听原声，也支持同响度「处理后 / 原声 / 去掉的杂音」三路对比。</li>
    </ul>
  </div>
  <figure class="shot"><img src="/img/hero-edit.jpg" alt="泊声剪辑台与声音检查器" width="1600" height="1006" loading="lazy"></figure>
</div></div></section>

<section class="feature"><div class="container"><div class="feature-card">
  <div class="feature-text">
    <span class="mark-icon">${ICONS.image}</span>
    <h2>发布台：9 套现代封面与 4 套背景纹理</h2>
    <p class="lead">按精装书封与独立杂志标准打磨，告别老套声波模板。</p>
    <ul class="points">
      <li>9 套精选版式：报刊网格、留白中轴、现代色带、瑞士网格、杂志特刊、上下分栏、画廊画框、柔和光晕、全幅底图。</li>
      <li>8 套高对比预设色板 + 独立自定义背景/强调/文字色，自动适配高对比辅助色。</li>
      <li>4 套随配色生成的出版级背景纹理（流光丝绸 / 弥散光影 / 长虹玻璃 / 印刷纸纹），并支持全版式上传本地图片与柔化遮罩。</li>
      <li>本地打包霞鹜文楷、思源宋体、思源黑体与 JetBrains Mono，离线渲染高清 1:1 / 3:4 / 16:9 PNG。</li>
    </ul>
  </div>
  <figure class="shot"><img src="/img/stage-publish-cover.jpg" alt="泊声封面工作室" width="1400" height="880" loading="lazy"></figure>
</div></div></section>

<section class="feature"><div class="container"><div class="feature-card">
  <div class="feature-text">
    <span class="mark-icon">${ICONS.package}</span>
    <h2>成片导出、多档播客与 FFmpeg 托管</h2>
    <p class="lead">省掉最后半小时繁琐的打包与元数据整理。</p>
    <ul class="points">
      <li>导出 MP3 / M4A / FLAC 时自动通过 FFmpeg 写入 1:1 封面、节目名、单集标题与作者标签。</li>
      <li>一键发布包按勾选生成完整发布文件夹：成片音频 + 1:1 封面 + Show Notes + SRT 字幕 + 章节时间轴。</li>
      <li>多档播客独立管理，右键原生菜单支持原地重命名、复制播客设置、跨播客移动单集。</li>
      <li>6 级 FFmpeg 自动发现与版本检测，缺失时可在设置内一键下载托管版本。</li>
    </ul>
  </div>
  <figure class="shot"><img src="/img/stage-publish-export.jpg" alt="泊声一键发布包与导出面板" width="1400" height="880" loading="lazy"></figure>
</div></div></section>

<section class="feature"><div class="container"><div class="feature-card feature-card--text">
  <div class="feature-text">
    <span class="mark-icon">${ICONS.terminal}</span>
    <h2>podbay 命令行工具与 Agent 自动化</h2>
    <p class="lead">内嵌 1.5 MB 纯 Rust 客户端，通过同用户 0600 权限 Unix 域套接字直连泊声桌面端，未运行时自动后台静默拉起。</p>
    <ul class="points">
      <li>自动软链 <code>~/.local/bin/podbay</code>（免管理员密码），支持在「设置 › 命令行」一键装卸与启停服务。</li>
      <li>覆盖 <code>status</code> / <code>doctor</code> / <code>show</code> / <code>project</code> / <code>import</code> / <code>align</code> / <code>record</code> / <code>transcribe</code> / <code>enhance</code> / <code>pipeline</code> / <code>ai</code> / <code>export</code> / <code>models</code> 全流程命令。</li>
      <li>非 TTY 自动输出紧凑 JSON 与稳定退出码（0–7），附带官方 Agent 技能说明 <code>skills/podbay/SKILL.md</code> 与 <code>docs/CLI.md</code>。</li>
    </ul>
  </div>
</div></div></section>

<section class="feature"><div class="container"><div class="feature-card feature-card--text">
  <div class="feature-text">
    <h2>高频快捷键一览</h2>
    <table class="keys">
      <tbody>
        <tr><th><kbd>Space</kbd></th><td>播放 / 暂停</td></tr>
        <tr><th><kbd>A</kbd>（按住）</th><td>临时对比原始未处理人声</td></tr>
        <tr><th><kbd>S</kbd> / <kbd>Q</kbd> / <kbd>W</kbd></th><td>在播放头拆分片段 / 向左裁剪 / 向右裁剪</td></tr>
        <tr><th><kbd>1</kbd>–<kbd>9</kbd>, <kbd>0</kbd></th><td>录制台触发 10 格音效板</td></tr>
        <tr><th><kbd>⌘Z</kbd> / <kbd>⌘⇧Z</kbd></th><td>200 步非破坏性撤销与重做</td></tr>
        <tr><th><kbd>⌘,</kbd></th><td>打开设置（播客 / 转写 / AI / 音效 / 通用 / 关于）</td></tr>
      </tbody>
    </table>
  </div>
</div></div></section>

<section class="close"><div class="container close-inner">
  <h2 class="section-title">准备好录下一期了吗？</h2>
  <div class="actions">
    <a class="btn" href="/download/">获取泊声</a>
    <a class="btn btn--secondary" href="${REPO_URL}" rel="noopener">${ICONS.github}<span>查看源码</span></a>
  </div>
</div></section>
`;

const zhDownloadBody = `
<section class="page-head">
  <div class="container">
    <h1>下载泊声 Podbay</h1>
    <p class="lead">免费开源（GNU AGPL-3.0）。提供 macOS Apple 芯片直接安装包（<code>.dmg</code>）与开源源码构建方式。</p>
  </div>
</section>

<section class="get" style="padding-top:16px" data-downloads>
  <div class="container">
    <div class="install-grid">
      <div class="install-card install-card--accent">
        <h3>macOS · Apple 芯片（M1–M4）<span class="edition-badge">推荐</span></h3>
        <p>下载后双击挂载 <code>Podbay-mac-apple-silicon.dmg</code>，将 <code>泊声.app</code> 拖入「应用程序」文件夹即可使用。</p>
        <div class="edition-meta">
          <span data-latest data-label="版本 v">版本 v${RELEASE_VER} · ${TODAY}</span>
          <span data-dmg-size>${DMG_SIZE_LABEL}</span>
          <span>macOS 12.0+ · arm64</span>
        </div>
        <div class="edition-sha" data-dmg-sha title="${DMG_SHA256}">SHA-256: ${DMG_SHA256}</div>
        <div class="actions actions--start">
          <a class="btn" href="${DMG_DIRECT_URL}" data-dmg-link>${ICONS.download}<span>直连下载（国内推荐）</span></a>
          <a class="btn btn--secondary" href="${DMG_GH_URL}" rel="noopener">${ICONS.github}<span>GitHub Release 下载</span></a>
        </div>
        <p class="install-tip">安装包已通过 Apple 公证。打开 DMG 后，将泊声拖入「应用程序」，再双击启动。</p>
      </div>
      <div class="install-card">
        <h3>Intel Mac / 从源码自行构建</h3>
        <p>需要 macOS、Rust（Edition 2024）、Bun 与 Xcode Command Line Tools。未安装 FFmpeg 也可直接启动，进应用后在「设置 → 通用」一键托管安装。</p>
        <pre class="code-block" id="dl-build-cmd">git clone https://github.com/joeseesun/podbay.git
cd podbay
bun install
bun run tauri build --bundles app
ditto target/release/bundle/macos/泊声.app /Applications/泊声.app</pre>
        <div class="actions actions--start">
          <button type="button" class="btn btn--secondary btn--sm" data-copy="dl-build-cmd" data-label-idle="复制构建命令" data-label-done="已复制">复制构建命令</button>
          <a class="btn btn--ghost btn--sm" href="${REPO_URL}/releases" rel="noopener">查看历史版本</a>
        </div>
      </div>
    </div>
    ${renderAgentBlock("zh")}
  </div>
</section>
`;

const zhFaqBody = `
<section class="page-head">
  <div class="container">
    <h1>常见问题</h1>
    <p class="lead">关于开源协议、隐私边界、降噪与转写、FFmpeg 托管和系统支持的常见解答。</p>
  </div>
</section>
<section class="faq-home" style="padding-top:16px">
  <div class="container faq-narrow">
    <div class="qa-list">
      <details class="qa" open><summary><h3>泊声收费吗？可以商用吗？</h3></summary><p>软件本身完全免费开源，采用 GNU AGPL-3.0 协议。你可以免费用它制作个人或商业播客节目；如果你修改并分发软件源码或提供网络服务，需遵守 AGPL-3.0 对应开源条款。</p></details>
      <details class="qa"><summary><h3>本机转写支持哪些模型？需要联网吗？</h3></summary><p>支持本机 Whisper（Apple Silicon 开启 Metal 加速）与 Qwen3-ASR，模型下载到本机后可完全离线转写；如果电脑上装过声渡 SubCast 等软件，泊声还会自动检测并复用已有模型，省去重复下载。</p></details>
      <details class="qa"><summary><h3>DeepFilterNet3 降噪需要单独装 Python 或模型吗？</h3></summary><p>不需要。泊声用纯 Rust 的 <code>tract</code> 引擎直接推理，并将 8 MB 的 DeepFilterNet3 模型编译进应用二进制中，装好就能离线使用。</p></details>
      <details class="qa"><summary><h3>没有 FFmpeg 会影响哪些功能？怎么装最省心？</h3></summary><p>录音、剪辑、降噪和 WAV 导出都不依赖 FFmpeg；导出 MP3 / M4A / FLAC 并自动内嵌 1:1 封面与 ID3 元数据时需要 FFmpeg。在应用内打开「设置 → 通用 → FFmpeg」，点一下即可自动下载并校验托管版 FFmpeg，也支持直接复用 Homebrew 或 SubCast 里的 FFmpeg。</p></details>
      <details class="qa"><summary><h3>封面导出支持哪些比例和字体？断网会变系统默认字体吗？</h3></summary><p>支持 1:1 播客封面（1600×1600）、3:4 社媒海报（1200×1600）与 16:9 视频封面（1920×1080）。应用已本地打包霞鹜文楷、思源宋体、思源黑体与 JetBrains Mono，完全离线也能精准渲染，不会回退成系统字体。</p></details>
      <details class="qa"><summary><h3>遇到 Bug 或想要新功能怎么反馈？</h3></summary><p>打开应用内「设置 → 关于 → 问题反馈与建议」，写下问题后点击「生成诊断报告并打开 GitHub Issue」，会自动附带不含任何 API Key 的版本、架构与 FFmpeg 诊断信息，也可以直接前往 <a href="${REPO_URL}/issues" rel="noopener">GitHub Issues</a>。</p></details>
    </div>
  </div>
</section>
`;

/* ============================== English Pages ============================== */

const enHomeBody = `
<section class="hero">
  <div class="container">
    <div class="hero-text">
      <h1>Record, edit by text, and ship.</h1>
      <p class="lead">A native macOS podcast production studio: multi-mic recording, <mark>text-based non-destructive editing</mark>, built-in neural denoising, 9 editorial cover styles, and one-click release bundles.</p>
      <div class="chips">
        <a class="chip" href="#move-record">${ICONS.mic}<span>Record</span></a>
        <a class="chip" href="#move-edit">${ICONS.scissors}<span>Text Edit</span></a>
        <a class="chip" href="#move-voice">${ICONS.spark}<span>Voice Doctor</span></a>
        <a class="chip" href="#move-cover">${ICONS.image}<span>Covers</span></a>
        <a class="chip" href="#move-publish">${ICONS.package}<span>Publish Bundle</span></a>
        <a class="chip" href="#move-cli">${ICONS.terminal}<span>podbay CLI</span></a>
      </div>
      <div class="actions">
        <a class="btn" href="${DMG_DIRECT_URL}" data-dmg-link>${ICONS.download}<span>Download for macOS (Apple Silicon)</span></a>
        <a class="btn btn--secondary" href="/en/download/"><span>All downloads &amp; SHA-256</span></a>
      </div>
      <p class="hero-meta">v${RELEASE_VER} · ${DMG_SIZE_LABEL} · Free &amp; open source (GNU AGPL-3.0) · macOS 12+</p>
    </div>
    <figure class="window">
      <div class="window-bar" aria-hidden="true"><i></i><i></i><i></i></div>
      <img src="/img/hero-edit.jpg" alt="Podbay edit workspace with transcript ink-follow, multi-track timeline, and voice inspector" width="1600" height="1006" fetchpriority="high">
      <figcaption>One window, three stages (Record → Edit → Publish): edit podcast audio like editing a document.</figcaption>
    </figure>
  </div>
</section>

<section class="blocks" id="moves" aria-labelledby="moves-t">
  <div class="container">
    <h2 class="section-title" id="moves-t">Everything from mic check to publish</h2>
    <article class="block" id="move-record">
      <div class="block-text">
        <span class="mark-icon">${ICONS.mic}</span>
        <h3>Plug in mics and hit record</h3>
        <p>Automatically pairs tracks to connected microphones, splits dual-channel wireless receivers, runs a 4-second mic check, and brings a live teleprompter, interview outline chapters, and a 10-pad soundboard.</p>
      </div>
      <div class="visual"><img src="/img/stage-record.jpg" alt="Podbay Record Studio" width="1400" height="880" loading="lazy"></div>
    </article>
    <article class="block" id="move-edit">
      <div class="block-text">
        <span class="mark-icon">${ICONS.scissors}</span>
        <h3>Delete words to cut audio</h3>
        <p>Transcribe locally with Whisper (Metal) or Qwen3-ASR. Deleting text trims the audio with smooth crossfades, while a review queue flags filler words, retakes, and long pauses for rapid keyboard triage.</p>
      </div>
      <div class="visual"><img src="/img/hero-edit.jpg" alt="Podbay text-based editing workspace" width="1600" height="1006" loading="lazy"></div>
    </article>
    <article class="block" id="move-cover">
      <div class="block-text">
        <span class="mark-icon">${ICONS.image}</span>
        <h3>9 editorial cover layouts &amp; 4 adaptive textures</h3>
        <p>Skip generic equalizer clichés. Pick from 9 clean magazine-grade layouts, 8 palettes plus custom color pickers, custom photo uploads, and 4 palette-adaptive textures (Silk Wave, Mesh Aura, Reeded Glass, Fine Paper) with a live 55px mobile thumbnail check.</p>
      </div>
      <div class="visual"><img src="/img/stage-publish-cover.jpg" alt="Podbay Cover Studio" width="1400" height="880" loading="lazy"></div>
    </article>
    <article class="block" id="move-publish">
      <div class="block-text">
        <span class="mark-icon">${ICONS.package}</span>
        <h3>Embedded ID3 artwork &amp; one-click release bundle</h3>
        <p>Generate structured Show Notes, sync timestamps to chapters, automatically embed 1:1 cover artwork and ID3 metadata into MP3/M4A/FLAC via FFmpeg, and export a complete release folder in one click.</p>
      </div>
      <div class="visual"><img src="/img/stage-publish-export.jpg" alt="Podbay Publish Bundle export panel" width="1400" height="880" loading="lazy"></div>
    </article>
    <article class="block" id="move-cli">
      <div class="block-text">
        <span class="mark-icon">${ICONS.terminal}</span>
        <h3>Built-in podbay CLI for terminals &amp; AI Agents</h3>
        <p>Shipped inside <code>泊声.app/Contents/Helpers/podbay</code> and auto-linked to <code>~/.local/bin/podbay</code> without sudo. Auto-outputs compact JSON when piped, launches Podbay silently in the background over a same-user Unix socket, and drives recording, import, pipeline, AI notes, and exports end to end.</p>
      </div>
      <div class="visual"><pre class="code-block" style="margin:0;height:100%;display:flex;align-items:center">podbay project create "EP.42 Workflow Review"
podbay import latest ./host.wav ./guest.wav
podbay pipeline start latest --auto-likely
podbay ai notes latest --style xiaoyuzhou -o ./notes.md
podbay export audio latest -o ./ep42.mp3 --lufs -16</pre></div>
    </article>
  </div>
</section>

<section class="more more--tinted" id="move-voice" aria-labelledby="voice-t">
  <div class="container">
    <h2 class="section-title section-title--lead" id="voice-t">Built-in Voice Doctor</h2>
    <p class="section-lead">Pure-Rust DSP and embedded neural denoising with zero external plugins required.</p>
    <ul class="cards cards--four">
      <li class="card"><span class="mark-icon">${ICONS.spark}</span><h3>DeepFilterNet3</h3><p>8 MB neural model compiled right into the binary to remove room hum and fan noise offline.</p></li>
      <li class="card"><span class="mark-icon">${ICONS.sliders}</span><h3>Loudness-matched A/B</h3><p>Compare Processed, Original, and Removed Noise at matched loudness before committing.</p></li>
      <li class="card"><span class="mark-icon">${ICONS.music}</span><h3>20 Tracks &amp; Auto-Duck</h3><p>Bundled intro/bed/outro tracks that duck smoothly whenever a speaker talks.</p></li>
      <li class="card"><span class="mark-icon">${ICONS.wrench}</span><h3>Managed FFmpeg</h3><p>Detects system or SubCast FFmpeg automatically, or installs a managed build in one click.</p></li>
    </ul>
  </div>
</section>

<section class="get" id="get" aria-labelledby="get-t" data-downloads>
  <div class="container">
    <h2 class="section-title" id="get-t">Download &amp; install on macOS</h2>
    <div class="install-grid">
      <div class="install-card install-card--accent">
        <h3>macOS · Apple Silicon (M1–M4)<span class="edition-badge">Recommended</span></h3>
        <p>Open <code>Podbay-mac-apple-silicon.dmg</code> and drag <code>泊声.app</code> into Applications. Includes embedded DeepFilterNet3 denoising and bundled open-source CJK fonts.</p>
        <div class="edition-meta">
          <span data-latest data-label="v">v${RELEASE_VER} · ${TODAY}</span>
          <span data-dmg-size>${DMG_SIZE_LABEL}</span>
          <span>Developer ID signed</span>
        </div>
        <div class="edition-sha" data-dmg-sha title="${DMG_SHA256}">SHA-256: ${DMG_SHA256.slice(0, 16)}…</div>
        <div class="actions actions--start">
          <a class="btn" href="${DMG_DIRECT_URL}" data-dmg-link>${ICONS.download}<span>Download DMG</span></a>
          <a class="btn btn--secondary" href="${DMG_GH_URL}" rel="noopener">${ICONS.github}<span>GitHub Mirror</span></a>
        </div>
        <p class="install-tip">Apple-notarized. Open the DMG, drag Podbay into Applications, then double-click to launch.</p>
      </div>
      <div class="install-card">
        <h3>Intel Mac or build from source</h3>
        <p>Requires macOS, Rust (Edition 2024), Bun, and Xcode Command Line Tools.</p>
        <pre class="code-block" id="cmd-build-en">git clone https://github.com/joeseesun/podbay.git
cd podbay && bun install
bun run tauri build --bundles app
ditto target/release/bundle/macos/泊声.app /Applications/泊声.app</pre>
        <div class="actions actions--start">
          <button type="button" class="btn btn--secondary btn--sm" data-copy="cmd-build-en" data-label-idle="Copy commands" data-label-done="Copied">Copy commands</button>
          <a class="btn btn--ghost btn--sm" href="/en/download/">Download details</a>
        </div>
      </div>
    </div>
    ${renderAgentBlock("en")}
  </div>
</section>
`;

const enFeaturesBody = `
<section class="page-head">
  <div class="container">
    <h1>Three stages, one calm window</h1>
    <p class="lead">Record, edit by transcript, clean up voice, design editorial covers, and bundle every release file without switching apps.</p>
  </div>
</section>
<section class="feature"><div class="container"><div class="feature-card">
  <div class="feature-text">
    <span class="mark-icon">${ICONS.mic}</span>
    <h2>Record Studio</h2>
    <p class="lead">Multi-mic auto-routing, 4-second soundcheck, teleprompter, interview outline chapters, and 10 soundboard pads.</p>
  </div>
  <figure class="shot"><img src="/img/stage-record.jpg" alt="Record Studio" width="1400" height="880" loading="lazy"></figure>
</div></div></section>
<section class="feature"><div class="container"><div class="feature-card">
  <div class="feature-text">
    <span class="mark-icon">${ICONS.scissors}</span>
    <h2>Edit Workspace &amp; Voice Doctor</h2>
    <p class="lead">Non-destructive text editing, filler/retake review queue, DeepFilterNet3 + RNNoise denoising, -16 LUFS normalization, and true-peak limiting.</p>
  </div>
  <figure class="shot"><img src="/img/hero-edit.jpg" alt="Edit Workspace" width="1600" height="1006" loading="lazy"></figure>
</div></div></section>
<section class="feature"><div class="container"><div class="feature-card">
  <div class="feature-text">
    <span class="mark-icon">${ICONS.image}</span>
    <h2>Cover Studio &amp; Publish Bundle</h2>
    <p class="lead">9 modern layouts, 8 palettes + custom pickers, 4 adaptive background textures, local photo uploads, ID3 artwork embedding, and one-click bundle export.</p>
  </div>
  <figure class="shot"><img src="/img/stage-publish-cover.jpg" alt="Cover Studio" width="1400" height="880" loading="lazy"></figure>
</div></div></section>
`;

const enDownloadBody = `
<section class="page-head">
  <div class="container">
    <h1>Download Podbay</h1>
    <p class="lead">Free and open source under GNU AGPL-3.0. Direct macOS Apple Silicon DMG installer plus full source-build instructions.</p>
  </div>
</section>
<section class="get" style="padding-top:16px" data-downloads>
  <div class="container">
    <div class="install-grid">
      <div class="install-card install-card--accent">
        <h3>macOS · Apple Silicon (M1–M4)<span class="edition-badge">Recommended</span></h3>
        <p>Mount <code>Podbay-mac-apple-silicon.dmg</code> and drag <code>泊声.app</code> into Applications.</p>
        <div class="edition-meta">
          <span data-latest data-label="v">v${RELEASE_VER} · ${TODAY}</span>
          <span data-dmg-size>${DMG_SIZE_LABEL}</span>
          <span>macOS 12.0+ · arm64</span>
        </div>
        <div class="edition-sha" data-dmg-sha title="${DMG_SHA256}">SHA-256: ${DMG_SHA256}</div>
        <div class="actions actions--start">
          <a class="btn" href="${DMG_DIRECT_URL}" data-dmg-link>${ICONS.download}<span>Download DMG</span></a>
          <a class="btn btn--secondary" href="${DMG_GH_URL}" rel="noopener">${ICONS.github}<span>GitHub Release</span></a>
        </div>
        <p class="install-tip">Apple-notarized. Open the DMG, drag Podbay into Applications, then double-click to launch.</p>
      </div>
      <div class="install-card">
        <h3>Intel Mac / Build from source</h3>
        <pre class="code-block" id="dl-build-en">git clone https://github.com/joeseesun/podbay.git
cd podbay && bun install
bun run tauri build --bundles app
ditto target/release/bundle/macos/泊声.app /Applications/泊声.app</pre>
        <div class="actions actions--start">
          <button type="button" class="btn btn--secondary btn--sm" data-copy="dl-build-en" data-label-idle="Copy" data-label-done="Copied">Copy</button>
          <a class="btn btn--ghost btn--sm" href="${REPO_URL}/releases" rel="noopener">All releases</a>
        </div>
      </div>
    </div>
    ${renderAgentBlock("en")}
  </div>
</section>
`;

const enFaqBody = `
<section class="page-head">
  <div class="container">
    <h1>FAQ</h1>
    <p class="lead">Licensing, local-first privacy, built-in denoising, FFmpeg management, and macOS support.</p>
  </div>
</section>
<section class="faq-home" style="padding-top:16px">
  <div class="container faq-narrow">
    <div class="qa-list">
      <details class="qa" open><summary><h3>Is Podbay free and open source?</h3></summary><p>Yes. Podbay is licensed under GNU AGPL-3.0. Recording, denoising, local transcription, editing, cover design, and exporting cost nothing. Optional cloud AI features use your own API keys.</p></details>
      <details class="qa"><summary><h3>Does audio stay on my Mac?</h3></summary><p>Yes. Recordings, projects, DeepFilterNet3 denoising, and local Whisper/Qwen3-ASR transcription stay on your machine with zero built-in telemetry.</p></details>
      <details class="qa"><summary><h3>What if FFmpeg is not installed?</h3></summary><p>Podbay auto-detects system, Homebrew, or SubCast FFmpeg binaries, and provides a one-click managed installer inside Settings → General.</p></details>
    </div>
  </div>
</section>
`;

/* ============================== 写出静态文件 ============================== */

function write(relPath, content) {
  const full = path.join(ROOT, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
}

const PAGES = [
  {
    file: "index.html",
    lang: "zh",
    route: "/",
    altRoute: "/en/",
    activeNav: "",
    title: "泊声 Podbay：全流程原生 macOS 播客制作工作台",
    description:
      "泊声 Podbay 是开源的原生 macOS 播客制作工作台：多麦录制、删字即剪声、内置 DeepFilterNet3 神经降噪、9 套现代封面与 4 套出版级背景纹理、ID3 封面内嵌与一键发布包，GNU AGPL-3.0 免费开源。",
    body: zhHomeBody,
  },
  {
    file: "features/index.html",
    lang: "zh",
    route: "/features/",
    altRoute: "/en/features/",
    activeNav: "features",
    title: "功能详解 · 泊声 Podbay",
    description: "了解泊声 Podbay 录制台、文稿剪辑台、声音医生、9 套现代封面与一键发布包的全部细节。",
    body: zhFeaturesBody,
  },
  {
    file: "download/index.html",
    lang: "zh",
    route: "/download/",
    altRoute: "/en/download/",
    activeNav: "download",
    title: "获取与构建 · 泊声 Podbay",
    description: "在 macOS 上构建安装泊声 Podbay，或复制提示词交给 AI Agent 一键配置。",
    body: zhDownloadBody,
  },
  {
    file: "faq/index.html",
    lang: "zh",
    route: "/faq/",
    altRoute: "/en/faq/",
    activeNav: "faq",
    title: "常见问题 · 泊声 Podbay",
    description: "关于泊声 Podbay 的费用、本地隐私、DeepFilterNet3 降噪、FFmpeg 托管与封面字体的常见问题。",
    body: zhFaqBody,
  },
  {
    file: "en/index.html",
    lang: "en",
    route: "/en/",
    altRoute: "/",
    activeNav: "",
    title: "Podbay (泊声) — Native macOS Podcast Production Studio",
    description:
      "Open-source native macOS podcast studio built with Tauri 2 and Rust: multi-mic recording, text-based editing, built-in DeepFilterNet3 denoising, 9 cover styles, and one-click publish bundles.",
    body: enHomeBody,
  },
  {
    file: "en/features/index.html",
    lang: "en",
    route: "/en/features/",
    altRoute: "/features/",
    activeNav: "features",
    title: "Features · Podbay",
    description: "Explore Podbay's Record Studio, Edit Workspace, Voice Doctor, Cover Studio, and Publish Bundle.",
    body: enFeaturesBody,
  },
  {
    file: "en/download/index.html",
    lang: "en",
    route: "/en/download/",
    altRoute: "/download/",
    activeNav: "download",
    title: "Install · Podbay",
    description: "Build and install Podbay from source on macOS, or hand off setup to your coding agent.",
    body: enDownloadBody,
  },
  {
    file: "en/faq/index.html",
    lang: "en",
    route: "/en/faq/",
    altRoute: "/faq/",
    activeNav: "faq",
    title: "FAQ · Podbay",
    description: "Frequently asked questions about Podbay licensing, privacy, denoising, and FFmpeg management.",
    body: enFaqBody,
  },
];

for (const page of PAGES) {
  write(page.file, renderLayout(page));
}

write(
  "404.html",
  renderLayout({
    lang: "zh",
    route: "/404.html",
    altRoute: "/en/",
    activeNav: "",
    title: "页面未找到 · 泊声 Podbay",
    description: "你访问的页面不存在，返回泊声 Podbay 官网首页。",
    body: `<section class="page-head"><div class="container"><h1>404 · 页面未找到</h1><p class="lead">链接可能已移动，请返回泊声首页继续浏览。</p><div class="actions"><a class="btn" href="/">返回首页</a><a class="btn btn--secondary" href="${REPO_URL}" rel="noopener">前往 GitHub</a></div></div></section>`,
  }),
);

write(
  "llms.txt",
  `# 泊声 Podbay

> Native macOS podcast production studio built with Tauri 2, Rust, and React 19: multi-mic recording, text-based non-destructive audio editing, built-in DeepFilterNet3 & RNNoise denoising, 9 curated cover layouts with 4 adaptive editorial background textures, ID3 cover embedding, and one-click publish bundles. Free and open source under GNU AGPL-3.0.

## Requirements
- Operating system: macOS 12.0+ (prebuilt DMG for Apple Silicon arm64; source build supported on Intel x86_64)
- Optional: FFmpeg (auto-discovered from system/Homebrew/SubCast or installed via Settings -> General -> FFmpeg)

## Install (an agent can do this)
1. Check host architecture: \`uname -m\`
2. On Apple Silicon (arm64), download the fixed latest DMG: \`curl -fL -o /tmp/Podbay-mac-apple-silicon.dmg ${DMG_DIRECT_URL}\` (GitHub mirror: \`${DMG_GH_URL}\`)
3. Verify SHA-256 against the release manifest (${ORIGIN}/download/latest.json): \`shasum -a 256 /tmp/Podbay-mac-apple-silicon.dmg\`
4. Verify the Apple-notarized DMG with Gatekeeper: \`spctl --assess --type open --context context:primary-signature /tmp/Podbay-mac-apple-silicon.dmg\`
5. Mount and copy to Applications without sudo: \`hdiutil attach /tmp/Podbay-mac-apple-silicon.dmg -nobrowse -readonly && ditto "/Volumes/泊声 Podbay/泊声.app" /Applications/泊声.app && hdiutil detach "/Volumes/泊声 Podbay" -quiet\`
6. Verify code signature and launch: \`codesign --verify --deep --strict /Applications/泊声.app && open /Applications/泊声.app\`
7. On Intel (x86_64), clone \`${REPO_URL}.git\` and run \`bun install && bun run tauri build --bundles app\`.

## Steps the person does themselves
- Grant macOS Microphone access when Podbay launches for the first time.
- Choose and download local Whisper or Qwen3-ASR models (or managed FFmpeg) inside Settings.
- Enter optional cloud LLM / ASR API keys directly inside Settings -> AI / ASR (never ask for or store keys in files or chat).

## Docs
- [Homepage](${ORIGIN}/): Chinese product overview and live screenshots
- [English Homepage](${ORIGIN}/en/): English product overview
- [Features](${ORIGIN}/features/): Record Studio, Edit Workspace, Voice Doctor, Cover Studio, and Publish Bundle
- [Download](${ORIGIN}/download/): Direct macOS DMG download, SHA-256 manifest, and agent handoff prompt
- [Release Manifest](${ORIGIN}/download/latest.json): Machine-readable latest version, file size, and SHA-256
- [CLI Documentation](${REPO_URL}/blob/main/docs/CLI.md): Complete \`podbay\` command line reference & exit codes
- [Agent Skill](${REPO_URL}/blob/main/skills/podbay/SKILL.md): Ready-to-use agent instructions for driving Podbay via \`podbay\` CLI
- [FAQ](${ORIGIN}/faq/): Licensing, privacy, local denoising, and FFmpeg management
- [App Repository](${REPO_URL}): Full source code (GNU AGPL-3.0)
- [Website Repository](${SITE_REPO_URL}): Static website source code

## Optional
- [Qiaomu Directory](https://tuijian.qiaomu.ai/): Curated tools and websites by Qiaomu
- [SubCast](https://subcast.qiaomu.ai/): Companion open-source app for listening to podcasts with bilingual subtitles
`,
);

write(
  "robots.txt",
  `User-agent: *
Allow: /

Sitemap: ${ORIGIN}/sitemap.xml
`,
);

const sitemapUrls = PAGES.map(
  (p) => `  <url><loc>${ORIGIN}${p.route}</loc><lastmod>${TODAY}</lastmod></url>`,
).join("\n");
write(
  "sitemap.xml",
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapUrls}
</urlset>
`,
);

write(
  "manifest.webmanifest",
  JSON.stringify(
    {
      name: "泊声 Podbay",
      short_name: "泊声",
      description: "全流程原生 macOS 播客制作工作台：录音、删字剪声、降噪与封面一窗收尾。",
      start_url: "/",
      display: "standalone",
      background_color: "#f6f4ef",
      theme_color: "#f6f4ef",
      icons: [
        { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any maskable" },
        { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
      ],
    },
    null,
    2,
  ) + "\n",
);

write(
  "sw.js",
  `const CACHE = 'podbay-site-${CSS_V}-${JS_V}-${DMG_SHA256.slice(0, 8)}';
const PRECACHE = ['/', '/features/', '/download/', '/faq/', '/styles.css?v=${CSS_V}', '/site.js?v=${JS_V}', '/brand/mark.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== location.origin) return;
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(event.request, copy));
        return res;
      }).catch(() => caches.match(event.request).then((r) => r || caches.match('/')))
    );
    return;
  }
  event.respondWith(caches.match(event.request).then((hit) => hit || fetch(event.request)));
});
`,
);

console.log(`Built ${PAGES.length} pages + 404 + llms.txt + SEO/PWA files (styles.css?v=${CSS_V}, site.js?v=${JS_V})`);
