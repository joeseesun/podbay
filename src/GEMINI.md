# src/
> L2 | Parent: /GEMINI.md

设计依据：/DESIGN.md。一个窗口三个台：录制台 → 剪辑台 → 发布台。朱红（--rec）只代表「正在录」。
界面词：「节目」= 一期（代码 Project），「播客」= 一档节目（代码 Show）。

Member list
App.tsx: 顶层状态容器，按需懒加载 Editor 与 SettingsView；设置页作为覆盖层叠在上方，不卸载工作台；挂载全局单实例 TooltipLayer 与 TaskToasts；注册「设置」命令
main.tsx: 启动入口，依次加载 DEV mock（仅浏览器）、屏蔽非输入区默认 WebView 右键菜单、外观、事件桥、原生菜单，再渲染
fonts.ts: 本地打包字体的唯一来源（文楷、思源宋体/黑体、JetBrains Mono），断网不跳字
styles.css: 样式入口，按 tokens / modals / home / workbench / publish / workspace / edit-panels / timeline / studio / settings / settings-appearance 引入
styles/tokens.css: 设计令牌。浅色「宣纸」默认，data-theme="dark" 切碳黑（也可加在任意容器上局部强制深色）；data-accent 切强调色（墨色默认）；--rec 朱红只给录音与爆音；高对比度 .segmented 选中强调态；末尾「细节打磨」段：焦点环、选中色、等宽数字、卡片抬起、界面文字不可误选、减少动态（出处见 DESIGN.md 8.x）
styles/modals.css: 弹窗骨架、预设行、右下角吐司（任务进度与 notify 结果）、快捷键速查与声纹画预览弹窗
styles/home.css: 节目名输入框与节目库：200px 侧栏（播客切换 + 悬停管理菜单 + 阶段筛选）、新建四卡、继续卡片、48×34 声纹画缩略图与 52px 节目列表行；最近删除列表
styles/workbench.css: 工作台标题栏（返回与节目名间轻分隔、居中三台切换、状态文字、唯一主动作）
styles/publish.css: 发布台专属布局：左侧 216px 发布清单与默认收起的一键发布包抽屉、单集摘要、成片与字幕规格卡片、Show Notes 排版与封面双栏工作室
styles/video-studio.css: 分享视频双栏工作室专属样式（比例切换条、绝对定界自适应预览画布、播控条、安全区开关与底部固定导出的 3 步检查器）
styles/workspace.css: 剪辑台：文稿 680px 版心、墨迹跟随高亮与滑动底色块（.ink-pill）、唯一空状态卡片、选区浮条与顶部切换检查器（308px，无竖轨）
styles/edit-panels.css: 审阅队列卡片（琥珀虚下划线标出待剪字）、左侧目录与全片概览条
styles/timeline.css: 分隔条、波形画布、音轨头、播控条、电平表，以及录制台骨架、录音态大号计时器与提词器墨迹样式
styles/studio.css: 录制台的电平表（含通用 .meter）、试音体检卡、波形舞台、提纲卡片（含添加话题与原地编辑）与音效栏
styles/settings.css: 全屏设置页（168px 图标导航 + 720px 内容列）与分区控件（含播客分区的封面色块、音效列表、AI 服务列表与 ServiceEditor）
styles/settings-appearance.css: 外观分区的主题缩略卡与强调色色块
lib/api.ts: 全量 Tauri IPC 类型定义（含 EnhanceOptions/EnhanceReport/VoiceTimbre/MonitorMode、BuiltinMusicTrack、流水线记录 PipelineRecord、Show/ShowLibrary/CoverStyle、VoiceprintFeatures、回溯/削波降增益/安全写入/拍手对齐）与异步调用封装；RecordRequest 供 startRecording 与 startDialog 共用，DialogSettings/DialogEvent
lib/chapters.ts: AI Show Notes 时间轴解析器（extractChaptersFromNotes），把生成的文本时间戳转为结构化节目章节
lib/chapters.test.ts: AI 章节提取单测（mm:ss、h:mm:ss、Markdown 前缀与时间戳去重）
lib/stores.ts: 轻量 Store 原语与后端 playback / task / pipeline 事件桥
lib/ai.ts: AI 设置的判定层：服务目录缓存 useAiCatalog、llmReady/asrReady、默认模型候选 llmChoices（服务商 + 每个本机助手）
lib/defaults.ts: 「默认处理」前端唯一读取点：Settings 载入/保存时记一份；新建音轨、录制台自动整理开关、快速录音、自动降噪都从这里读；DEFAULT_ENHANCE 定义在这里（tracks.ts 转出，避免循环引用）；出厂默认保留原声（不自动美化、新行用原声），与后端 ProcessingDefaults 一致
lib/sources.ts: 录制台音源纯函数：autoSources（有几支麦配几条，按 probe 跳过静音设备、合并相同声道）、withNewDevices（新插的麦）、addSourceTo / splitStereo（双声道拆左右）、channelLabel、MirrorWatch（两条声音一样的检测）
lib/sources.test.ts: 音源纯函数单测
lib/dialog.ts: 和 AI 对谈的前端读模型：12 个试通的豆包全双工音色、applyDialogEvent 把 dialog-event 折成一行一句的对话记录及备课提纲/导演提词状态、useDialogFeed（开录前就订阅，reset 清空上一场）
lib/dialog.test.ts: 对话记录折叠与状态单测
lib/inputs.ts: 每位说话人用哪支麦的唯一记录处：按音轨名存本机 localStorage（设备名只在这台电脑有意义），跨节目沿用；录制台开录时每路写回，剪辑台补录前按行名取；pickInput 在设备拔掉时退回主麦、再退回系统默认麦并说出来
lib/inputs.test.ts: 按名字记麦、只改一行、旧版主麦兼容与 pickInput 退回规则单测
lib/defaults.test.ts: 新音轨取默认处理、旧设置回落默认值的单测
lib/sounds.ts: 音效格子的唯一来源：padKey（第 1–9 格配数字键 1–9，第 10 格配 0）与 useSoundPads（从后端读 10 格名字与来源）；录制台音效栏与设置「音效」分区共用
lib/markdown.tsx: 极简 Markdown 渲染（标题、列表、引用、粗斜体、行内代码），直接产出 React 元素不拼 HTML；用在稿子预览、提纲卡片与 AI 生成结果
lib/monitor.ts: 试听模式的唯一来源（选定模式 + 按住 A 临时原声），经 set_monitor 通知后端；换节目时复位为成片
lib/pipeline.ts: 一键成片流水线的前端读模型：把后端 PipelineRecord 折成标题栏要的「第几步 · 哪一步 · 进度」或「停在哪一步」
lib/pipeline.test.ts: 流水线事实推导单测（运行中、两步之间、失败、取消）
lib/notify.ts: 全局唯一的操作结果与错误吐司通道，取代底部 banner
lib/commands.ts: 命令表与 useCommand 注册；构建 macOS 原生菜单（设置、新建、导入、双声道导入、三台、时间线、目录、检查器、外观、快捷键）
lib/theme.ts: 外观状态（模式浅色/深色/跟随系统 × 强调色），同步 DOM、原生标题栏与 Canvas 取色 cssVar
lib/devMock.ts: 仅 DEV 浏览器环境的 Tauri 后端替身，提供三种阶段的样例节目（含一份声音实测结果）、两档播客、录制台模拟与确定性声纹画特征；不进生产包
lib/inkFollow.ts: 墨迹跟随高亮状态机：二分查找、区间前沿、跳过已剪字与倍速外推（与 DOM 解耦）
lib/inkFollow.test.ts: 墨迹跟随高亮状态机单测与 1 小时（18,000 词 / 216,000 帧）性能压测
lib/voiceprint.ts: 出版级背景纹理绘制指令生成（流光丝绸 / 弥散光影 / 长虹玻璃 / 印刷纸纹，确定性 mulberry32 与封面主题配色自适应）、霞鹜文楷封面合成与并发缓存
lib/voiceprint.test.ts: 四套背景纹理确定性单测、主题色板覆盖与霞鹜文楷按实字加载校验
lib/posterThemes.ts: 封面静态配置与纯排版/色彩工具（8 套色板、9 套现代版式元数据、和谐纹理色板派生、自动反色对比度、中文避头点折行与自适应字号）
lib/poster.ts: 播客封面与宣发海报 Canvas 渲染引擎（9 套现代版式 × 8 套高对比色板 + 自定义背景/强调/文字色 × 纯色/随配色背景纹理/本地图片上传底图与柔化遮罩 × 思源黑体/思源宋体/霞鹜文楷），对外暴露背景与胶囊原语供 videoRender 复用
lib/videoCaptions.ts: 分享视频逐字字幕纯函数层：成片时间轴字词映射、中英文混排断句与防孤立行平衡、实时词级定位
lib/videoCaptions.test.ts: 分享视频字幕过剪辑区间映射、换人分段与逐字高亮索引单测
lib/videoRender.ts: 分享视频双模态 Canvas 渲染引擎（4 种画幅 × 3 套版式：杂志封面卡/大字金句卡/极简长视频；预烘底图含比例/版式标记防止跨比例切换白屏、提供 Turbo 纯底图 renderTurboBaseRgba 与字幕小贴图 renderCaptionSpriteRgba 导出接口）
lib/videoLayout.test.ts: 分享视频 4 种画幅 × 3 套版式布局坐标合法性、Turbo 字幕关键帧合批与跨比例资产隔离防崩单测
lib/poster.test.ts: 封面中文避头点折行、自适应字号、9 版式/8 色板契约与自定义配色对比度单测
lib/useProject.ts: 带结构共享（复用未变更 Take 引用以大幅降内存）的 120 步撤销/重做与 120ms 连续操作防抖合并的乐观提交项目状态 Hook
lib/useClipEdits.ts: 选中音乐片段的信息、在播放头分割、裁到播放头（Q/W，音乐不收拢时间）与删除；导出 newId
lib/voiceClips.ts: 人声片段纯函数（按录音时间找段、拆分、裁到播放头 trimClip（= 拆分再删一边，独占的时间随 removeClip 收拢）、改属性、挪到同行或别的行、拖动吸附、删除并在无人声时收拢、「第 n / m 段」）
lib/useVoiceClipEdits.ts: 选中人声片段的信息、在播放头拆分、裁到播放头（Q/W）、删除这一段
lib/voiceRows.ts: 一行人声的处理状态纯函数（用到哪些录音、最近的实测结果、是否待补处理），声音卡片与自动补处理共用
lib/useAutoEnhance.ts: 剪辑台层的自动补处理：处理过的行接着录了新段或改了处方，稍等片刻补处理；不依赖检查器显示什么；默认处理开着自动降噪时，从没处理过、用处理后声音的行也自动处理
lib/useAutoTrackSpeed.ts: 剪辑台层的非破坏性整轨倍速缓存控制器：监听非 1.0x 音轨变化，350 ms 防抖后台渲染变速 WAV 并热刷新播放器
lib/useQuickRecord.ts: 剪辑台里随时录音：用这一行记下的麦（lib/inputs）从播放头录进一行，录音中 setGain 实时调录音音量，录完换上节目、选中新段、按需转写；录完是否转写由默认处理的自动整理开关决定
lib/nativeMenu.ts: 弹系统原生菜单的唯一入口（不被容器裁切），传入按钮矩形时按条目数估高、放得下就向上弹；浏览器开发环境返回 false 由调用方退回 DOM 菜单
lib/tracks.ts: DEFAULT_ENHANCE 与 blankTrack（新建「音轨 N」，不分人声音乐），新建音轨的唯一出处；新行的处方、原声/处理后与闪避取默认处理（DEFAULT_ENHANCE 实际定义在 defaults.ts）
lib/fixtures.ts: 测试与 devMock 共用的节目样板（一行一段录音），与后端 src-tauri/src/fixtures.rs 同形
lib/timeline.ts: 剪辑前后时间轴双向映射、人声片段落位（placements、takeShift、wordOf）、词级删除/恢复（字身份为 [录音序号, 字序号]）与范围剪辑纯函数
lib/timelineClips.ts: 多轨多选剪辑纯函数层：统一 SelectedClip/TimelineGap、MUTE_DB(-60 dB 真静音) 与波形缩放倍率 clipVisualGain、跨轨多选与向右全选、整轨全选 selectTrackClips 与非破坏性整轨倍速 setTrackSpeed/setAllVoiceTracksSpeed、情境/全轨拆分 splitAtPlayhead、选区两头切出 splitRange、波纹自动补位 deleteClips/trimClips（多轨同步防错位）、点击空档合拢 findGapAt/closeGap、批量静音/设音量/同步拖动与剪辑点跳转
lib/timelineClips.test.ts: 多轨多选、波纹删除与自动补位、点击空档合拢、真静音、整轨全选与倍速缩放/拆分、选区切出与锁轨保护单测
lib/retakes.ts: 口误重录自动识别器（前缀复述匹配 + 句末停顿回退，跳过已删口头指令词）与一键清理纯函数
lib/retakes.test.ts: 口误重录识别（含口头指令标记）与批量清理单测
lib/review.ts: 审阅队列数据层：把口水词标注与口误重录统一成待审建议；接受即剪、拒绝即去标注，都进撤销历史
lib/review.test.ts: 建议队列、接受、拒绝、按类批量单测
lib/format.ts: 时间码、可编辑起止时刻 formatEditableClock/parseEditableClock、口语化日期 friendlyDate、深夜问候 isLateNight/studioGreeting、dB 换算与人声轨配色（首轨蓝色，避开朱红）
lib/format.test.ts: friendlyDate 与 studioGreeting（23 点后深夜问候）单测
lib/peaks.ts: 波形峰值二进制 IPC 缓存与异步重绘订阅
components/Home.tsx: 节目库：侧栏切换与管理播客（右键与悬停 ⋯ 原生菜单：新建一期、播客设置、原地重命名、复制设置、访达显示、删除；「新播客」只在侧栏问名字）与阶段筛选，列表只含当前播客的节目；新建四卡、继续上次、48×34 声纹画作品墙缩略图（弹窗切画风）、删除进「最近删除」并可撤销；节目列表（悬停出重命名/删除/更多，右键支持跨播客移动）与深夜问候；环境问题只在异常时提示；点播客或新建播客会离开「最近删除」，最近删除里不显示搜索与排序；侧栏只放播客，「最近删除」挪到全部节目标题行右边、按播客分（清空只删本播客的），去掉阶段筛选
components/VoiceprintModal.tsx: 背景纹理缩略图缓存渲染组件 VoiceprintThumb 与 1600px PNG 预览导出弹窗 VoiceprintModal
components/Editor.tsx: 工作台外壳：持有节目、当前台与全部选中状态（审阅、整轨 wholeTrackId、统一多选片段 selectedClips、人声行），按「审阅 → 整轨 → 多选片段 → 音乐片段 → 人声片段 → 行 → 本期」推导检查器内容；编排录制台、剪辑台（有音轨就展开底时间线）、发布台与概览条；接上 useAutoEnhance、useAutoTrackSpeed 与 useQuickRecord；Esc 一次退一层；推导标题栏状态并注册菜单命令
components/Icons.tsx: 零依赖线性 SVG 图标集（含对话气泡 IconChat、向左/向右裁 IconTrimLeft/IconTrimRight、缩放 IconZoomIn/IconZoomOut、波纹补位 IconRipple、锁轨 IconLock/IconUnlock、磁吸 IconMagnet、目录列表 IconList、静音 IconVolume/IconVolumeOff）
components/MusicLibrary.tsx: 内置 Capwise 20 首商用曲库面板：按场景筛选、原地试听、自动加片头/铺底/收尾并开启说话压低背景音乐；录音停止后自动启动流水线
components/useEditorShortcuts.ts: 工作台全局快捷键钩子（播放、←/→ 0.1s/1s/5s 微调、↑/↓ 跳切点、剪切、标记、倍速、面板开合、切台、按住 A 临时听原声、S 情境/全轨/选区切出、⇧S 强制全轨切、Q/W 裁剪含 ⇧ 波纹、E 静音、⌘A/⌘⇧→ 全选与向右全选、⌫/⇧⌫ 删除或波纹补位与合拢空档、Esc 取消选中），监听只绑定一次
components/WorkbenchBar.tsx: 工作台标题栏与 deriveBar（右侧常态留白，仅在录音、转写或一键成片流水线进行中/停住时显示状态与控制）
components/usePipeline.ts: 剪辑台与流水线的唯一接线：拉记录、精简完成吐司、首次「较确定」修改时问一次，提供开始/取消/重试/继续
components/WorkbenchBar.test.ts: deriveBar 各阶段状态与主动作单测
components/RecordStudio.tsx: 录制台（默认「接着录」，可指定录进哪一行）：准备态纯净全宽舞台 + 底栏麦克风胶囊与直出音量滑块（按需弹出音频/试音/多麦/补录面板）、渐进回溯开关；录制态顶栏带实时音量滑块，点击开始立刻开录且保持当前主题；进来时按 autoSources 有几支麦配几条音轨（无线麦接收器按发射器拆左右，上次组合在设备都在时恢复），准备时每 3 秒查新插的麦；底部 RecordTracks 音轨区代替原来的波形细条；第四个舞台「AI 对谈」（DialogStage）开录走 api.startDialog，对谈中空格 = 让 AI 接话、不能暂停
components/RecordTracks.tsx: 录制台底部音轨区：左边音轨头（色点、名字、哪支麦哪个声道、电平），右边每条音轨滚动的实时波形、刻度与录音头；准备时也在走
components/PublishStage.tsx: 发布台：左侧 216px 单集摘要、4 项发布物料（音频成片 / 封面与海报 / 分享视频 / Show Notes）与默认收起的「一键导出发布包」抽屉；统一托管封面草稿、AI 封面文案/高光切片缓存与导出配置
components/PosterStudio.tsx: 播客封面与社媒海报双栏工作室（左侧 1:1 / 3:4 / 16:9 展台与 55px 手机小图实测，右侧 AI 封面文案候选切换/换一批、9 版式 SVG 缩略卡 / 8 套色板 + 自定义取色器 / 字体 / 纯色·背景纹理·上传图片底图与柔化遮罩滑块 / 文案检查器），封面草稿托管于 PublishStage，调用 lib/poster 渲染并导出高清 PNG
components/VideoStudio.tsx: 分享视频双栏工作室（左侧全高自适应 9:16/3:4/16:9/1:1 画布含跨比例校验防白屏、安全区开关与独立播控条；右侧 1. 选片段 / 2. 选样式 / 3. 极速/画质模式与音频封装 + 底部固定导出 MP4 主按钮）
components/SettingsShow.tsx: 播客分区：编辑当前播客（Show）的播客名、期号前缀、简介定位、主播、默认封面视觉（8 套预览卡 + 9 种版式）、固定 Show Notes 尾注、口播模板、术语表与「声音标识」四件套；自持 Show，不进 Settings
components/TranscriptView.tsx: 文本驱动剪辑视图，支持 rAF 墨迹跟随高亮（渐进填充 + 滑动底色块 + 跃迁）、隐藏已删字、搜索高亮、章节内联徽章与拖拽选词；「修改」按选区编辑：几个字一个输入框，长段落换成多行框，新文字落在首字、其余清空；paragraphs 把夹在同一人话中间的短插话（≤3 字词、≤1.5 秒）并进段落，用对方颜色加括号内联；删掉的字不决定分段（归到前一个保留字的说话人，停顿只量保留字之间），外放录进又被剔除的 AI 声音不会把用户的话切成一字一段
components/TranscriptView.test.ts: 分段单测：短插话不另起一段、真正换人仍分段
components/TranscriptToolbar.tsx: 文稿视图工具条（章节目录开关、字数统计、显示删改/纯享终稿、Aa 所见即所得排版弹层、查找、加标记），仅在有文稿时出现
components/TranscriptSearch.tsx: 文稿查找替换钩子 useTranscriptSearch 与搜索条
components/EditEmptyState.tsx: 剪辑台唯一空状态：无声音时引导录制、导入或双声道导入，未转写时给出音轨数、时长、引擎与「转写文稿」
components/SelectionPill.tsx: 选中字词后的操作浮条（剪掉、试听、改字、金句）
components/EditorTimeline.tsx: 底部可拖拽高度时间线面板：剪辑工具条（拆分/全轨切/切出 (S)、向左裁 (Q)、向右裁 (W)、静音 (E)、删除/合拢空档 (⌫)、拖动吸附与自动补位开关、＋ 插入音频；录音从音轨头 ● 开始，录音中这里只显示计时与停止）、纯图标缩放控制簇（缩小/滑杆/放大/适合窗口）、选区动作（含切出）与画布联动；片段属性在右侧检查器
components/TransportBar.tsx: 底部播控条：时间线开关（showTimelineToggle 可控，仅剪辑台显示）、播控簇、弹出直选倍速菜单与立体声电平
components/TimelineCanvas.tsx: Canvas 多轨波形引擎：每一行同时画录音片段与音乐片段（波形按片段与音轨音量、淡入淡出实时缩放，静音压平）；支持空白矩形框选、⌘/⇧ 跨轨多选、点两段间空白高亮空档供一键合拢、标尺/⌥ 时间范围选区、多片段同步拖动与吸附引导线、两端裁剪吸附、播放头锚定缩放、锁轨保护、点击片段不乱移播放头（双击定位）
components/InputPopover.tsx: 「这一行补录用哪支麦」弹层：设备、声道、录音音量，改了写回 lib/inputs；录音中只能调音量并实时生效；固定定位贴在音轨头右边
components/DialogStage.tsx: 录制台第四个舞台「AI 对谈」：准备态只有三样——这期主题、风格 chip、声音（VoicePicker），一行提示与备课中状态行；录音态滚动显示一问一答、状态（正在备课 / AI 在说 / 在听你说 / 重连中）、克制的导演耳麦提词条、可折叠采访提纲抽屉与「让 AI 接话」；主麦是蓝牙（AirPods 当麦）时琥珀色提醒通话音质
components/VoicePicker.tsx: AI 对谈的声音卡片（名字 + 特点 + ▶ 试听），默认露 4 个、其余在「更多声音」；试听走 api.dialogPreview（第一次生成后缓存）。舞台与设置共用
components/TrackHeaders.tsx: 音轨控制头（+ 新建音轨不分人声音乐、色点、命名、● 从播放头录进这一行（右键 ● 打开 InputPopover 选补录用的麦）、静音、锁定、音量（-60 dB 为静音）、状态）；⋯ 向上弹、右键原地弹系统原生菜单；点行空白处选中这一行
components/ClipInspector.tsx: 音乐片段检查器（标题带静音、拆分、删除；基础：音量 -60 dB 真静音、淡入、淡出滑块 + 数值框；所在音轨：说话时压低）
components/VoiceClipInspector.tsx: 人声片段检查器（标题带静音、拆分、删除；基础：音量 -60 dB 真静音、淡入、淡出；声音：跟随整行/处理后/原声），与 ClipInspector 同一套字段
components/MultiClipInspector.tsx: 多选片段检查器（≥ 2 段时出现：统一批量静音、拆分、删除、调节音量，单轨时支持一键切入整轨控制）
components/TrackInspector.tsx: 整轨检查器：整轨倍速预设与滑块、全人声轨同步倍速、自然人声/强力去背景隔离与美化、整轨音量/静音/闪避一屏直达
components/Panels.tsx: MusicSection（检查器「本期」页的背景配乐：音乐轨音量与闪避、内置曲库）与 ExportPanel（发布台），并转出 NotesPanel
components/VoicePanel.tsx: 检查器里声音相关的三块：VoiceCard（顶部生效开关、自然人声/强力去背景两档模式与白话说明、无损原声重算提示、进度条、误听原声提示条、高级设置折叠区）、VoiceCompare（处理后/原声/去掉的杂音同响度试听，收进高级设置）、VoiceRowsSummary（本期各说话人一行摘要，点进去）
components/NotesPanel.tsx: 发布台多风格 Show Notes 生成、编辑、可点击时间戳预览与一键同步 AI 时间轴为节目章节
components/InspectorFields.tsx: 检查器字段原语：标题（带图标动作）、分区（可折叠）、滑块 + 数值框（支持 minLabel 如「静音」）、分段单选、开关、折叠区；左标签 56px，双击复位
components/Inspector.tsx: 剪辑台右侧唯一的检查器：按任务切「剪辑 / 声音 / 音乐」标签，各标签只消费与自己相关的选中上下文（互不遮挡音乐或剪辑主视图，再点已激活标签可回到全局视图），顶部显示相关面包屑与 ×
components/ReviewPanel.tsx: ReviewQueue（审阅时的当前建议卡片与 J/K/Enter/X/Space/O 键盘流、完成）与 TrimSummary（本期精简概览：三个数字、逐条审阅入口、按类全部剪掉、AI 精修、长停顿规则）
components/OutlinePane.tsx: 剪辑台左侧 220px 目录：章节大纲（当前章节用底色）、金句与待修折叠组、复制章节时间轴；⌘⇧\ 收起
components/OverviewStrip.tsx: 播控条上方 28px 全片概览：整期波形、已剪压暗、章节刻度、播放头；单击或拖动定位
components/LiveWaveformStage.tsx: 实时多轨滚动波形画布，去掉冗余参数条，按画布所在局部主题取色；compact 细条挂在提词/提纲舞台底部，录音时不切走稿子也能看到波形；lanes 形态供 RecordTracks：细刻度尺 + 每条音轨一道
components/OutlineStage.tsx: 访谈提纲卡片舞台：准备态左栏「添加话题 / AI 补充」，卡片点一下原地改标题与要点、可删除，失焦经 serializeTopics 写回 Markdown；录音态只读，开启进度计数、话题计时与切话题自动打章节标记
components/AiComposeDialog.tsx: 「AI 写稿 / AI 写提纲」弹窗：快捷提示（照 SubCast 问答）填进要求框 → ai_compose 生成 → Markdown 预览 → 插到末尾或替换全部
components/OutlineStage.test.ts: 访谈提纲 Markdown 解析、serializeTopics 往返与准备态/录音态切题单测
components/Prompter.tsx: 跟读/匀速/手动提词器渲染核心（沿用 §8.1 墨色跟随高亮语言）；# 标题行加粗、记号淡化但留在 DOM，跟读偏移不变
components/Prompter.test.ts: 提词器分句单测
components/StudioMeter.tsx: 广电级黄金区电平表（按真实 dB 百分比对齐刻度、5 秒无声告警）与去套框 4 秒试音体检回放卡
components/StudioSourcesPane.tsx: 录制台准备态音源面板：设备、单轨静音、-24~+18 dB 录音音量、多轨试音选择、折叠「录制选项」（录完自动整理、接着录 / 从播放头录）；双声道设备按「左声道 · 发射器 1」命名，可一键拆成左右两条，两条电平一直一样时提示接收器在单声道模式
components/SoundboardBar.tsx: 录制台「音效」栏：10 格，快捷键 1–9、0（收起时仍可用），「管理」跳设置「音效」分区
components/RecoveryModal.tsx: 崩溃防丢档自动恢复弹窗
components/SettingsView.tsx: 全屏设置页（参照 SubCast）：左侧图标导航与就绪点，持有 Settings 并即改即存；旧分区名可深链；播客分区保存后经 onShowSaved 通知节目库；含「AI 对谈」与「命令行」分区
components/SettingsCli.tsx: 设置「命令行」分区：启停本机 Unix 套接字服务、无密码一键安装/卸载 ~/.local/bin/podbay 软链、PATH 配置提示与常用命令速查
components/SettingsControls.tsx: 设置页控件原语（Block、TextField（rows 时多行）、ListField、Check、EngineCard、OptionRow（radio=false 时只是一行状态 + 动作）、Disclosure、Saved）
components/SettingsSounds.tsx: 设置「音效」分区：10 格逐个改名、试听、换成自己的音频、恢复内置；数据存在数据目录 soundboard/，所有播客通用
components/SettingsAppearance.tsx: 外观分区：主题卡（SVG 迷你工作台，固定色值表达那个主题，跟随系统沿对角线分浅深）与强调色
components/SettingsAsr.tsx: 转写分区：本机 / 云端引擎卡；本机模型单选列表（Qwen3-ASR 与 Whisper，标出复用来源，可下载）；云端服务单选，选中项展开 ServiceEditor；识别偏好
components/SettingsDialog.tsx: 设置「AI 对谈」分区：AI 名字与音色、主持风格（预设可改提示词、可新建删除）、备课与后台导演开关（prep / director）、可选单独的豆包 Key；dialogSettings 补齐旧设置缺的字段
components/SettingsAi.tsx: AI 分区（照 Capwise）：默认模型、云端服务商（已添加逐个展开编辑，按分组添加）、本机 AI 助手（自动连接、选模型、设为默认、断开、获取并连接）
components/ServiceEditor.tsx: 一个云端服务的编辑面板（AI 与转写共用）：API Key 与获取链接、地址、模型（常用 + 获取模型列表可搜索）、测试、移除
components/TrashView.tsx: 节目库「最近删除」主区：恢复、彻底删除（先确认）、清空；保留 30 天；只列当前播客的、顶部「‹ 全部节目」返回
components/SettingsGeneral.tsx: 默认处理（录完之后的自动动作、新音轨的声音、配乐压低、口水词）与存储/运行环境（保存位置、FFmpeg 托管体检、一键安装更新与手动路径选择）
components/SettingsAbout.tsx: 关于分区（参照 SubCast）：版本与隐私声明、项目开源地址与乔木主页链接、软件内提 Bug/建议表单（自动附无密钥环境诊断）、关注公众号与打赏赞赏双二维码卡（点击放大）
components/ShortcutsModal.tsx: 全局键盘快捷键速查弹窗
components/TaskToasts.tsx: 右下角统一反馈层：进行中的任务合成一张活动卡，完成与取消自动收起，失败单独成卡；notify 只留最新一条（可带撤销），错误全部保留；流水线步骤只在失败时出吐司
ui/TooltipLayer.tsx: 全局事件委托自定义 Tooltip 浮层（零包裹 DOM 节点），自动接管 data-tip 与原生 title 属性，按主题渲染且自动避让视口边缘

[PROTOCOL]: Update this header on change, then check GEMINI.md
