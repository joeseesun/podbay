/**
 * [INPUT]: 依赖 @tauri-apps/api/mocks 的 mockIPC 与 mockWindows；依赖 lib/api 的数据类型与 lib/voiceprint 的 mulberry32
 * [OUTPUT]: 导出 installDevMock，在纯浏览器开发环境模拟 Tauri 后端（含确定性声纹画特征）
 * [POS]: lib 的开发期替身。main.tsx 仅在 DEV 且无 Tauri 宿主时动态加载它，生产包不含此文件。
 *        样例含两档播客（默认节目 + 第二档），用于核对节目库的播客切换与「播客」设置分区；
 *        样例节目的第一位说话人带一份已处理的声音实测结果，用于预览声音面板
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type { AiCatalog, AppInfo, TrashedProject, BuiltinMusicTrack, ModelInfo, Project, ProjectSummary, ProjectView, Settings, Show, ShowLibrary, VoiceprintFeatures, Word } from "./api";
import { take, voiceTrack } from "./fixtures";
import { FALLBACK_DEFAULTS } from "./defaults";
import { DEFAULT_ENHANCE } from "./tracks";
import { mulberry32 } from "./voiceprint";

const BUILTIN_MUSIC_MOCK: BuiltinMusicTrack[] = [
	{ id: "friendly-welcome", title: "暖场欢迎 · Friendly Welcome", mood: "intro", moodLabel: "片头开场", description: "明亮亲切，适合作为全期开场铺垫", file: "friendly-welcome.mp3" },
	{ id: "building-momentum", title: "渐入佳境 · Building Momentum", mood: "intro", moodLabel: "片头开场", description: "层层推进，适合干货分享或开场破冰", file: "building-momentum.mp3" },
	{ id: "exploration-theme", title: "探索启程 · Exploration Theme", mood: "intro", moodLabel: "片头开场", description: "带一点好奇与故事感，适合人物/行业对谈", file: "exploration-theme.mp3" },
	{ id: "instrumental-bed", title: "轻量铺底 · Instrumental Bed", mood: "bed", moodLabel: "温和铺底", description: "几乎不抢人声频段，垫在口播下最稳妥", file: "instrumental-bed.mp3" },
	{ id: "focus-flow", title: "专注心流 · Focus Flow", mood: "bed", moodLabel: "温和铺底", description: "干净克制，适合长段独白与知识讲解", file: "focus-flow.mp3" },
	{ id: "lofi-study-calm-peaceful-chill-hop-fassounds", title: "静心阅读 · Study", mood: "bed", moodLabel: "温和铺底", description: "松弛平和，读书/笔记/复盘类节目百搭", file: "lofi-study-calm-peaceful-chill-hop-fassounds.mp3" },
	{ id: "lofi-smooth-pulsebox", title: "柔滑律动 · Smooth", mood: "bed", moodLabel: "温和铺底", description: "顺滑温柔的低频律动，适合聊天过渡", file: "lofi-smooth-pulsebox.mp3" },
	{ id: "good-night-lofi-cozy-chill-fassounds", title: "晚安微醺 · Good Night", mood: "lofi", moodLabel: "深夜 Lo-fi", description: "暖灯夜话质感，适合睡前与情感话题", file: "good-night-lofi-cozy-chill-fassounds.mp3" },
	{ id: "raindrops-lofi-sleep-bluelike", title: "雨夜轻眠 · Raindrops", mood: "lofi", moodLabel: "深夜 Lo-fi", description: "细腻舒缓，适合慢节奏思考与夜聊", file: "raindrops-lofi-sleep-bluelike.mp3" },
	{ id: "cassette-retrositive", title: "复古磁带 · Cassette", mood: "lofi", moodLabel: "深夜 Lo-fi", description: "温暖怀旧质感，适合书影音与文化闲谈", file: "cassette-retrositive.mp3" },
	{ id: "lofi-cinematic-pulsebox", title: "电影氛围 · Cinematic", mood: "lofi", moodLabel: "深夜 Lo-fi", description: "略带画面感，适合叙事转折与观点总结", file: "lofi-cinematic-pulsebox.mp3" },
	{ id: "ambient-trap-empty-streets-dreamstate-openmindaudio", title: "空街漫步 · Empty Streets", mood: "lofi", moodLabel: "深夜 Lo-fi", description: "清冷城市夜色氛围，存在感鲜明", file: "ambient-trap-empty-streets-dreamstate-openmindaudio.mp3" },
	{ id: "consistent-groove", title: "轻快节拍 · Consistent Groove", mood: "upbeat", moodLabel: "节奏活力", description: "稳健轻快，适合产品/科技/创业类话题", file: "consistent-groove.mp3" },
	{ id: "coffee-house-bump", title: "咖啡馆节奏 · Coffee House", mood: "upbeat", moodLabel: "节奏活力", description: "轻松随性，像在咖啡馆里的周末对谈", file: "coffee-house-bump.mp3" },
	{ id: "sunday-mood-lofi-cafe-upbeat-bluelike", title: "周日午后 · Sunday Mood", mood: "upbeat", moodLabel: "节奏活力", description: "明朗暖洋洋，适合生活方式与旅行记录", file: "sunday-mood-lofi-cafe-upbeat-bluelike.mp3" },
	{ id: "lofi-beats-mirostar", title: "轻拍节律 · Lofi Beats", mood: "upbeat", moodLabel: "节奏活力", description: "鼓点清爽，适合高密度信息串场", file: "lofi-beats-mirostar.mp3" },
	{ id: "lofi-hip-hop-leberch", title: "街头嘻哈 · Hip Hop", mood: "upbeat", moodLabel: "节奏活力", description: "更有弹性与年轻感，适合快问快答或片头", file: "lofi-hip-hop-leberch.mp3" },
	{ id: "electron", title: "电子脉冲 · Electron", mood: "upbeat", moodLabel: "节奏活力", description: "鲜明电子合成器底色，适合前沿科技主题", file: "electron.mp3" },
	{ id: "instrumental-fade-out", title: "柔和收尾 · Fade Out", mood: "outro", moodLabel: "钢琴收尾", description: "自然下沉收束，适合片尾感谢与结尾口播", file: "instrumental-fade-out.mp3" },
	{ id: "beyond-piano-edit", title: "钢琴余韵 · Beyond Piano", mood: "outro", moodLabel: "钢琴收尾", description: "干净独奏钢琴，给深聊留下安静余韵", file: "beyond-piano-edit.mp3" },
];

function mockWavBuffer(): ArrayBuffer {
	const sr = 22050;
	const n = 11025;
	const buf = new ArrayBuffer(44 + n * 2);
	const v = new DataView(buf);
	const str = (off: number, s: string) => {
		for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
	};
	str(0, "RIFF");
	v.setUint32(4, 36 + n * 2, true);
	str(8, "WAVEfmt ");
	v.setUint32(16, 16, true);
	v.setUint16(20, 1, true);
	v.setUint16(22, 1, true);
	v.setUint32(24, sr, true);
	v.setUint32(28, sr * 2, true);
	v.setUint16(32, 2, true);
	v.setUint16(34, 16, true);
	str(36, "data");
	v.setUint32(40, n * 2, true);
	for (let i = 0; i < n; i++) {
		const env = Math.sin((Math.PI * i) / n);
		v.setInt16(44 + i * 2, Math.round(Math.sin((2 * Math.PI * 330 * i) / sr) * env * 4000), true);
	}
	return buf;
}

/* ============================== 样例数据 ============================== */

const MOCK_ENHANCE = DEFAULT_ENHANCE;

/** 第一位说话人带一份已处理的实测结果，便于无后端预览声音面板 */
const MOCK_REPORT = { engine: "deepfilternet3", floorBeforeDb: -41.6, floorAfterDb: -68.2, lufsOriginal: -27.4, lufsEnhanced: -16.1, originalTrimDb: 11.3, leveled: true, spreadBeforeDb: 12.8, repaired: true, options: MOCK_ENHANCE };

const now = Date.now();
const iso = (daysAgo: number) => new Date(now - daysAgo * 86_400_000).toISOString();

const mockFfmpegInfo = {
	path: "/opt/homebrew/bin/ffmpeg",
	version: "7.1.1",
	source: "Homebrew",
	status: "ok" as const,
	hint: null,
	canInstall: true,
	managed: false,
};

const info: AppInfo = {
	version: "0.1.0",
	ffmpeg: mockFfmpegInfo.path,
	ffmpegInfo: mockFfmpegInfo,
	dataDir: "~/Library/Application Support/ai.qiaomu.podcast",
	projectsDir: "~/Documents/乔木播客",
	osArch: "macos / aarch64",
};

let settings: Settings = {
	projectsDir: null,
	asrEngine: "local",
	whisperModel: null,
	language: "zh",
	verbatim: true,
	hints: ["乔木", "DeepSeek", "Claude"],
	fillers: ["嗯", "呃", "啊", "那个", "就是"],
	asrServices: { endpoints: {}, keys: {} },
	llmServices: {
		endpoints: { deepseek: { baseUrl: "https://api.deepseek.com/v1/chat/completions", model: "deepseek-chat" } },
		keys: { deepseek: "sk-demo" },
	},
	llmDefault: "deepseek",
	agents: [],
	agentsDisconnected: [],
	defaults: { ...FALLBACK_DEFAULTS },
	hfMirror: true,
	cliEnabled: true,
	dialog: {
		botName: "小泊",
		voice: "zh_female_vv_uranus_bigtts",
		style: "warm",
		styles: [
			{ id: "warm", name: "温和访谈", prompt: "温和、真诚、有好奇心。" },
			{ id: "sharp", name: "犀利追问", prompt: "直接、敏锐，抓住模糊处追问。" },
		],
		key: "",
		prep: true,
		director: true,
	},
};

const aiCatalog: AiCatalog = {
	llm: [
		{ id: "siliconflow", name: "硅基流动", group: "relay", protocol: "openai", baseUrl: "https://api.siliconflow.cn/v1/chat/completions", keyUrl: "https://cloud.siliconflow.cn/account/ak", models: ["deepseek-ai/deepseek-v4-flash"] },
		{ id: "openrouter", name: "OpenRouter", group: "relay", protocol: "openai", baseUrl: "https://openrouter.ai/api/v1/chat/completions", keyUrl: "https://openrouter.ai/settings/keys", models: [] },
		{ id: "deepseek", name: "DeepSeek", group: "provider", protocol: "openai", baseUrl: "https://api.deepseek.com/v1/chat/completions", keyUrl: "https://platform.deepseek.com/api_keys", models: ["deepseek-flash", "deepseek-v4-pro"] },
		{ id: "moonshot-cn", name: "Kimi", group: "provider", protocol: "openai", baseUrl: "https://api.moonshot.cn/v1/chat/completions", keyUrl: null, models: ["kimi-k3"] },
		{ id: "anthropic", name: "Anthropic", group: "provider", protocol: "anthropic", baseUrl: "https://api.anthropic.com/v1/messages", keyUrl: null, models: ["claude-sonnet-5-5"] },
		{ id: "ollama", name: "Ollama", group: "local", protocol: "ollama", baseUrl: "http://127.0.0.1:11434/api/chat", keyUrl: null, models: ["qwen3.5"] },
		{ id: "custom", name: "自定义（OpenAI 兼容）", group: "provider", protocol: "openai", baseUrl: "", keyUrl: null, models: [] },
	],
	asr: [
		{ id: "doubao", name: "豆包语音", note: "中文准、自带逐字时间，只需 API Key。", protocol: "doubao", baseUrl: "https://openspeech.bytedance.com/api/v3", models: ["auto", "volc.seedasr.auc", "volc.bigasr.auc_turbo", "volc.seedasr.sauc.duration", "volc.seedasr.sauc.concurrent"], modelLabels: ["自动（按 Key 开通的资源）", "录音文件识别 2.0", "极速版", "流式识别 2.0 · 小时版", "流式识别 2.0 · 并发版"], keyUrl: "https://console.volcengine.com/speech/new/setting/apikeys", llmKey: null, needsKey: true, wordTimes: true },
		{ id: "deepseek", name: "DeepSeek", note: "和大模型共用一个 Key。", protocol: "deepSeek", baseUrl: "https://api.deepseek.com/v1", models: ["deepseek-asr"], modelLabels: [], keyUrl: null, llmKey: "deepseek", needsKey: true, wordTimes: false },
		{ id: "siliconflow", name: "硅基流动", note: "可选 Qwen3-ASR、SenseVoice 等云端语音模型。", protocol: "openAiTranscriptions", baseUrl: "https://api.siliconflow.cn/v1", models: ["Qwen/Qwen3-ASR-1.7B"], modelLabels: [], keyUrl: null, llmKey: "siliconflow", needsKey: true, wordTimes: false },
		{ id: "groq", name: "Groq（Whisper）", note: "速度很快，返回句子时间。", protocol: "openAiTranscriptions", baseUrl: "https://api.groq.com/openai/v1", models: ["whisper-large-v3-turbo"], modelLabels: [], keyUrl: null, llmKey: "groq", needsKey: true, wordTimes: false },
	],
	agents: [
		{ id: "claude", name: "Claude Code", canPrepare: true },
		{ id: "codex", name: "Codex", canPrepare: true },
		{ id: "gemini", name: "Gemini CLI", canPrepare: false },
		{ id: "kimi", name: "Kimi CLI", canPrepare: false },
	],
};

const trashed: TrashedProject[] = [];

let mockSpeed = 1;

const models: ModelInfo[] = [
	{ id: "qwen3-asr-0.6b", name: "Qwen3-ASR 0.6B（中文推荐）", engine: "qwen3", sizeMb: 960, note: "中文更准，自带标点，专有名词好；需要约 20 MB 识别程序，逐字时间借用 Base 模型", path: "/subcast/qwen3-asr-0.6b-q8_0.gguf", downloadable: true, source: "SubCast" },
	{ id: "large-v3-turbo", name: "Large v3 Turbo", engine: "whisper", sizeMb: 1620, note: "Whisper 里中文最准，Apple 芯片上速度可接受", path: null, downloadable: true, source: null },
	{ id: "medium", name: "Medium", engine: "whisper", sizeMb: 1530, note: "准确率较高", path: "/subcast/ggml-medium.bin", downloadable: true, source: "SubCast" },
	{ id: "base-q5_1", name: "Base（量化）", engine: "whisper", sizeMb: 60, note: "最快；也用于提词跟读和 Qwen3-ASR 的逐字定时", path: "/subcast/ggml-base-q5_1.bin", downloadable: true, source: "SubCast" },
	{ id: "/Library/Containers/com.example.whisper/ggml-large-v3.bin", name: "Whisper large-v3", engine: "whisper", sizeMb: 2950, note: "", path: "/Library/Containers/com.example.whisper/ggml-large-v3.bin", downloadable: false, source: "MacWhisper" },
];

const titles = ["AI 时代的个人品牌", "和独立开发者聊出海", "一人公司的工作流", "播客制作全流程拆解", "读书会：《设计心理学》", "周末闲聊 · 第 12 期"];
const projects: ProjectSummary[] = titles.map((name, index) => ({
	id: `p${index}`,
	name,
	createdAt: iso(index * 3 + 1),
	updatedAt: iso(index * 3),
	duration: [3420, 2810, 1980, 4230, 1500, 0][index],
	tracks: [2, 3, 1, 2, 1, 0][index],
	transcribed: index < 4,
	// 最后一期归第二档播客，其余在默认节目
	showId: index === titles.length - 1 ? "weekend" : "default",
}));

const blankShow = (id: string, name: string, daysAgo: number): Show => ({
	id,
	name,
	description: "",
	hosts: [],
	coverStyle: "paper",
	coverLayout: "editorial",
	episodePrefix: "EP.",
	footerCta: "",
	soundIdentity: { source: null, mood: null, seed: null, intro: null, bed: null, transition: null, outro: null },
	scripts: { opening: "", closing: "" },
	glossary: [],
	createdAt: iso(daysAgo),
	updatedAt: iso(daysAgo),
});

const showLibrary: ShowLibrary = {
	shows: [
		{
			...blankShow("default", "乔木播客", 30),
			description: "和一线创造者聊聊 AI 时代的产品、写作与独立工作流。",
			hosts: ["乔木"],
			footerCta: "听友群与合作联系：hello@qiaomu.ai\n欢迎在小宇宙、Apple Podcasts 订阅《乔木播客》。",
			scripts: { opening: "大家好，欢迎收听乔木播客。", closing: "" },
		},
		blankShow("weekend", "周末闲聊", 10),
	],
	currentId: "default",
};

const SCRIPT =
	"大家好，欢迎收听乔木播客。嗯，今天我们聊一个很多人关心的话题，就是在 AI 时代，普通人怎么建立自己的个人品牌。那个，我先讲讲我自己的经历。三年前我开始写公众号，最开始只有几十个读者。后来我发现，持续输出比一次爆款更重要。";

function words(text: string, offset: number): Word[] {
	const fillers = new Set(["嗯", "那个", "就是"]);
	const tokens = text.match(/那个|就是|[一-龥]|[A-Za-z]+|[，。、]/g) ?? [];
	return tokens.map((token, index) => ({
		text: token,
		start: offset + index * 0.24,
		end: offset + index * 0.24 + 0.22,
		deleted: false,
		filler: fillers.has(token) ? token : null,
	}));
}

function mockClip(id: string, takeId: string, start: number, length: number) {
	return { id, take: takeId, start, sourceIn: 0, sourceOut: length, gainDb: 0, fadeIn: 0, fadeOut: 0, source: "auto" as const };
}

function project(id: string): ProjectView {
	const summary = projects.find((item) => item.id === id) ?? projects[0];
	// 样例节目按摘要呈现三种阶段：空白（无音轨）、已录未转写、已转写
	const voice = summary.transcribed ? words(SCRIPT, 0.5) : [];
	const data: Project = {
		version: 1,
		id: summary.id,
		name: summary.name,
		createdAt: summary.createdAt,
		updatedAt: summary.updatedAt,
		// 乔木录了两次（接着录，同一行两段）；嘉宾一段
		takes:
			summary.duration === 0
				? []
				: [
						{ ...take("k1", voice, 34), asset: "a1.wav", enhancedAsset: "a1.wav", repairedAsset: "a1.wav", enhanceReport: MOCK_REPORT },
						{ ...take("k2", [], 26), asset: "a2.wav" },
						{ ...take("k3", [], 60), name: "嘉宾", asset: "a3.wav" },
					],
		tracks:
			summary.duration === 0
				? []
				: [
						voiceTrack("t1", "乔木", [mockClip("c1", "k1", 0, 34), mockClip("c2", "k2", 34, 26)]),
						voiceTrack("t2", "嘉宾", [mockClip("c3", "k3", 0, 60)]),
					],
		manualCuts: [],
		pauseRule: { enabled: false, longerThan: 1.2, keep: 0.5 },
		masterGainDb: 0,
		showNotes: summary.transcribed
			? "## 节目简介\n聊聊个人品牌与持续输出的工作流。\n## 时间轴\n00:00 开场白\n00:18 建立个人品牌的关键\n00:42 总结与听众互动"
			: null,
		script: "",
		markers: [{ id: "m1", time: 4, label: "开场", kind: "chapter" }],
		showId: summary.showId,
	};
	return { project: data, timeline: { sessionDuration: 60, removed: [], segments: [{ sessionStart: 0, sessionEnd: 60, outputStart: 0 }], voiceDuration: 60, outputDuration: 60 } };
}

function peaks(): ArrayBuffer {
	const out = new Float32Array(1200);
	for (let i = 0; i < out.length; i++) out[i] = Math.abs(Math.sin(i / 9) * Math.sin(i / 53)) * (0.4 + 0.6 * Math.random());
	return out.buffer;
}

function mockVoiceprint(id: string): VoiceprintFeatures | null {
	const summary = projects.find((item) => item.id === id);
	if (!summary || summary.duration <= 0) return null;
	let seed = 2166136261;
	for (let i = 0; i < id.length; i++) {
		seed ^= id.charCodeAt(i);
		seed = Math.imul(seed, 16777619);
	}
	const rand = mulberry32(seed ^ Math.round(summary.duration));
	const speakers = Math.max(1, Math.min(3, summary.tracks));
	const energy: number[] = [];
	const turns: number[] = [];
	let current = 0;
	let switches = 0;
	for (let i = 0; i < 96; i++) {
		const wave = 0.25 + 0.5 * Math.abs(Math.sin(i * 0.22 + rand() * 0.4)) + rand() * 0.25;
		const silent = rand() < 0.08;
		const level = silent ? 0.03 : Math.min(1, Math.round(wave * 1000) / 1000);
		energy.push(level);
		if (silent) {
			turns.push(255);
			continue;
		}
		if (speakers > 1 && rand() < 0.22) {
			current = (current + 1 + Math.floor(rand() * (speakers - 1))) % speakers;
			switches++;
		}
		turns.push(current);
	}
	const rawPitch = Array.from({ length: 24 }, (_, i) => {
		const center = 7 + (seed % 7);
		const dist = (i - center) / 3.8;
		return Math.exp(-dist * dist) * (0.6 + rand() * 0.7);
	});
	const pitchSum = rawPitch.reduce((a, b) => a + b, 0) || 1;
	const pitch = rawPitch.map((v) => Math.round((v / pitchSum) * 1000) / 1000);
	return { duration: summary.duration, energy, turns, pitch, speakers, switches };
}

/* ============================== IPC 路由 ============================== */

const routes: Record<string, (args: Record<string, unknown>) => unknown> = {
	app_info: () => info,
	ffmpeg_status: () => mockFfmpegInfo,
	install_ffmpeg: () => "mock-install-ffmpeg",
	get_settings: () => settings,
	save_settings: (args) => {
		// 与后端一致：助手连接只由助手命令写
		settings = { ...(args.settings as Settings), agents: settings.agents, agentsDisconnected: settings.agentsDisconnected };
		return settings;
	},
	list_projects: () => [...projects],
	delete_project: (args) => {
		const index = projects.findIndex((p) => p.id === args.id);
		if (index >= 0) trashed.unshift({ ...projects.splice(index, 1)[0], deletedAt: new Date().toISOString() });
	},
	list_trash: () => [...trashed],
	restore_project: (args) => {
		const index = trashed.findIndex((p) => p.id === args.id);
		if (index >= 0) {
			const { deletedAt: _, ...project } = trashed.splice(index, 1)[0];
			projects.unshift(project);
		}
	},
	purge_project: (args) => {
		const index = trashed.findIndex((p) => p.id === args.id);
		if (index >= 0) trashed.splice(index, 1);
	},
	empty_trash: () => {
		trashed.length = 0;
	},
	list_shows: () => showLibrary,
	ai_compose: (args) =>
		args.kind === "outline"
			? "# 开场：为什么聊这个\n- 一句话抛出问题\n- 嘉宾自我介绍\n\n# 核心：**三个关键判断**\n- 判断一\n- 判断二"
			: "# 开场\n\n大家好，欢迎收听本期节目。今天想和你聊一个**很小但很重要**的问题。\n\n- 第一点\n- 第二点",
	save_show: (args) => {
		const show = { ...(args.show as Show), updatedAt: new Date().toISOString() };
		showLibrary.shows = showLibrary.shows.map((item) => (item.id === show.id ? show : item));
		return show;
	},
	create_show: (args) => {
		const show = blankShow(`s${showLibrary.shows.length}`, String(args.name || "新播客"), 0);
		showLibrary.shows.push(show);
		showLibrary.currentId = show.id;
		return show;
	},
	rename_show: (args) => {
		const target = showLibrary.shows.find((item) => item.id === args.id);
		if (!target) throw new Error("找不到播客");
		target.name = String(args.name || target.name).trim() || target.name;
		target.updatedAt = new Date().toISOString();
		return target;
	},
	duplicate_show: (args) => {
		const target = showLibrary.shows.find((item) => item.id === args.id);
		if (!target) throw new Error("找不到播客");
		const copy: Show = { ...target, id: `s${Date.now()}`, name: `${target.name} 副本`, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
		showLibrary.shows.push(copy);
		showLibrary.currentId = copy.id;
		return { ...showLibrary, shows: [...showLibrary.shows] };
	},
	delete_show: (args) => {
		const id = String(args.id);
		if (id === "default" || showLibrary.shows.length <= 1) throw new Error("默认节目或最后一档播客不能删除");
		if (args.trashEpisodes) {
			for (let i = projects.length - 1; i >= 0; i--) {
				if (projects[i].showId === id) trashed.unshift({ ...projects.splice(i, 1)[0], deletedAt: new Date().toISOString() });
			}
		} else {
			for (const p of projects) if (p.showId === id) p.showId = "default";
		}
		showLibrary.shows = showLibrary.shows.filter((s) => s.id !== id);
		if (showLibrary.currentId === id) showLibrary.currentId = showLibrary.shows[0]?.id ?? "default";
		return { ...showLibrary, shows: [...showLibrary.shows] };
	},
	show_dir: (args) => `~/Documents/乔木播客/shows/${String(args.id)}`,
	set_current_show: (args) => {
		showLibrary.currentId = String(args.id);
		return showLibrary;
	},
	move_project_to_show: (args) => {
		const item = projects.find((entry) => entry.id === args.projectId);
		if (item) item.showId = String(args.showId);
	},
	open_project: (args) => project(String(args.id)),
	create_project: () => project("p0"),
	update_project: (args) => project((args.project as Project).id).timeline,
	patch_project: (args) => project(String(args.id)).timeline,
	asset_peaks: () => peaks(),
	voiceprint: (args) => mockVoiceprint(String(args.projectId)),
	save_poster_png: (args) => String(args.path ?? "voiceprint.png"),
	export_audio: () => "mock-export-audio",
	export_publish_bundle: () => "mock-export-bundle",
	list_models: () => models,
	rescan_models: () => models,
	list_builtin_music: () => BUILTIN_MUSIC_MOCK,
	builtin_music_audio: () => mockWavBuffer(),
	add_builtin_music: () => "mock-add-music",
	enhance_track: () => "mock-enhance",
	set_monitor: () => undefined,
	rename_project: (args) => {
		const item = projects.find((entry) => entry.id === args.id);
		if (item) item.name = String(args.name);
	},
	list_input_devices: () => [
		{ name: "MacBook Pro 麦克风", channels: 1, sampleRate: 48000, isDefault: true, isBluetooth: false, isVirtual: false },
		{ name: "DJI MIC 3", channels: 2, sampleRate: 48000, isDefault: false, isBluetooth: false, isVirtual: false },
	],
	list_soundboard_pads: () =>
		[
			["intro", "开场和弦"],
			["transition", "转场拨弦"],
			["chime", "重点叮咚"],
			["applause", "掌声鼓励"],
			["sting", "轻快提示"],
			["woodblock", "木鱼敲点"],
			["rimshot", "包袱鼓点"],
			["whoosh", "嗖一下"],
			["bell", "叮铃铃"],
			["drumroll", "小鼓滚奏"],
		].map(([id, name]) => ({ id, name, builtinName: name, custom: false })),
	set_soundboard_name: () => undefined,
	preview_soundboard: () => undefined,
	probe_input_channels: () => [],
	start_recording: () => 0,
	start_dialog: () => 0,
	dialog_commit: () => null,
	dialog_preview: () => "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAwF0AAIC7AAACABAAZGF0YQAAAAA=",
	stop_recording: (args) => (args.discard ? null : project("p0")),
	set_record_source: () => null,
	pause_recording: () => null,
	run_soundcheck: (args) => ({
		sourceName: String(args.sourceName ?? "主持人"),
		duration: 4,
		noiseFloorDb: -58,
		speechRmsDb: -26,
		peakDb: -12,
		clipCount: 0,
		verdict: "too_quiet",
		advice: "已自动把增益从 +0 dB 调到 +6 dB。直接开录即可。",
		appliedGainDb: 6,
	}),
	play_soundcheck: () => null,
	align_by_clap: (args) => ({
		summary: { results: [], alignedCount: 0, referenceShifted: 0 },
		view: project(String(args.projectId ?? "p0")),
	}),
	set_playback_speed: (args) => {
		mockSpeed = Number(args.speed ?? 1);
		return mockSpeed;
	},
	prepare_track_speed: () => "mock-speed",
	ai_cover_copy: () => "mock-cover-copy",
	video_envelope: (args) => {
		const dur = Math.max(1, Number(args.endSec ?? 30) - Number(args.startSec ?? 0));
		const fps = Math.max(1, Number(args.fps ?? 30));
		const count = Math.max(1, Math.round(dur * fps));
		return Array.from({ length: count }, (_, i) => 0.12 + 0.82 * Math.abs(Math.sin(i * 0.23) * Math.cos(i * 0.09)));
	},
	video_export_static: (args) => String((args.request as { path?: string } | undefined)?.path ?? "~/Desktop/demo.mp4"),
	video_export_start: (args) => {
		const req = args.request as { startSec: number; endSec: number; fps: number };
		const dur = Math.max(1, (req.endSec ?? 30) - (req.startSec ?? 0));
		const fps = Math.max(1, req.fps ?? 30);
		const totalFrames = Math.round(dur * fps);
		return {
			jobId: "mock-video-job",
			totalFrames,
			duration: dur,
			envelope: Array.from({ length: totalFrames }, (_, i) => 0.15 + 0.8 * Math.abs(Math.sin(i * 0.2))),
			encoder: "h264_videotoolbox",
		};
	},
	video_export_push: () => null,
	video_export_finish: () => "~/Desktop/mock-share.mp4",
	video_export_cancel: () => null,
	video_turbo_start: (args) => {
		const req = args.request as { startSec: number; endSec: number; fps: number };
		const dur = Math.max(1, (req.endSec ?? 30) - (req.startSec ?? 0));
		const fps = Math.max(1, req.fps ?? 30);
		const totalFrames = Math.round(dur * fps);
		return {
			jobId: "mock-turbo-job",
			totalFrames,
			duration: dur,
			envelope: Array.from({ length: totalFrames }, (_, i) => 0.15 + 0.8 * Math.abs(Math.sin(i * 0.2))),
		};
	},
	video_turbo_set_base: () => null,
	video_turbo_add_sprite: () => null,
	video_turbo_run: () => "~/Desktop/mock-turbo.mp4",
	video_turbo_cancel: () => null,
	playback_status: () => ({ time: 0, playing: false, duration: 60, speed: mockSpeed, levelL: 0, levelR: 0 }),
	pending_recovery: () => null,
	test_llm: () => "连接成功",
	test_asr: () => "可用 · 录音文件识别 2.0 · 820 毫秒",
	ai_catalog: () => aiCatalog,
	discover_models: () => [
		{ id: "deepseek-chat", name: null },
		{ id: "deepseek-reasoner", name: null },
		{ id: "deepseek-v4-pro", name: "DeepSeek V4 Pro" },
	],
	detect_agents: () => [
		{ id: "claude", name: "Claude Code", command: "/opt/homebrew/bin/claude-agent-acp", args: [], models: [], model: "" },
		{ id: "codex", name: "Codex", command: "/opt/homebrew/bin/codex-acp", args: [], models: [], model: "" },
	],
	connect_agent: (args) => {
		const id = String(args.id);
		const name = id === "claude" ? "Claude Code" : "Codex";
		const models = id === "claude" ? [{ id: "sonnet", name: "Sonnet" }, { id: "opus", name: "Opus" }] : [{ id: "gpt-5.6", name: "GPT-5.6" }];
		settings = { ...settings, agents: [...settings.agents.filter((a) => a.id !== id), { id, name, command: "", args: [], models, model: models[0].id }] };
		return settings;
	},
	auto_connect_agents: () => {
		if (!settings.agents.some((a) => a.id === "claude")) routes.connect_agent({ id: "claude" });
		return settings;
	},
	set_agent_model: (args) => {
		settings = { ...settings, agents: settings.agents.map((a) => (a.id === args.id ? { ...a, model: String(args.model) } : a)) };
		return settings;
	},
	prepare_agent: (args) => routes.connect_agent(args),
	disconnect_agent: (args) => {
		settings = { ...settings, agents: settings.agents.filter((a) => a.id !== args.id) };
		return settings;
	},
	cli_status: () => ({
		commandName: "podbay",
		linkPath: "~/.local/bin/podbay",
		binaryPath: "/Applications/泊声.app/Contents/Helpers/podbay",
		socketPath: "~/Library/Application Support/ai.qiaomu.podcast/cli/podbay.sock",
		inPath: true,
		isDebug: false,
		state: { kind: "installed" },
		cliEnabled: settings.cliEnabled ?? true,
		serverRunning: settings.cliEnabled ?? true,
		pathExportLine: 'export PATH="$HOME/.local/bin:$PATH"',
	}),
	cli_install: () => routes.cli_status({}),
	cli_uninstall: () => ({
		...((routes.cli_status({}) as Record<string, unknown>) ?? {}),
		state: { kind: "notInstalled" },
	}),
};

export function installDevMock() {
	(window as { __DEV_MOCK__?: boolean }).__DEV_MOCK__ = true;
	mockWindows("main");
	mockIPC(
		(cmd, payload) => {
			const route = routes[cmd];
			if (route) return route((payload ?? {}) as Record<string, unknown>);
			return null;
		},
		{ shouldMockEvents: true },
	);
}
