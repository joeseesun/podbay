/**
 * [INPUT]: 依赖 @tauri-apps/api/mocks 的 mockIPC 与 mockWindows；依赖 lib/api 的数据类型
 * [OUTPUT]: 导出 installDevMock，在纯浏览器开发环境模拟 Tauri 后端
 * [POS]: lib 的开发期替身。main.tsx 仅在 DEV 且无 Tauri 宿主时动态加载它，生产包不含此文件。
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type { AppInfo, ModelInfo, Project, ProjectSummary, ProjectView, Settings, Word } from "./api";

/* ============================== 样例数据 ============================== */

const now = Date.now();
const iso = (daysAgo: number) => new Date(now - daysAgo * 86_400_000).toISOString();

const info: AppInfo = {
	version: "0.1.0",
	ffmpeg: "/opt/homebrew/bin/ffmpeg",
	dataDir: "~/Library/Application Support/ai.qiaomu.podcast",
	projectsDir: "~/Documents/乔木播客",
};

let settings: Settings = {
	projectsDir: null,
	asrEngine: "whisper",
	whisperModel: null,
	language: "zh",
	verbatim: true,
	hints: ["乔木", "DeepSeek", "Claude"],
	fillers: ["嗯", "呃", "啊", "那个", "就是"],
	doubao: { apiKey: "", appId: "", accessToken: "", resourceId: "" },
	llm: { baseUrl: "https://api.deepseek.com/v1", apiKey: "sk-demo", model: "deepseek-chat" },
	hfMirror: true,
};

const models: ModelInfo[] = [
	{ id: "large-v3-turbo-q5", name: "Large v3 Turbo（量化）", sizeMb: 574, note: "推荐：中文准确率高，Apple 芯片上 1 小时约 4 分钟", path: "/models/turbo.bin", downloadable: true },
	{ id: "small-q5", name: "Small（量化）", sizeMb: 190, note: "体积小、速度快，适合跟读提词", path: null, downloadable: true },
	{ id: "base-q5", name: "Base（量化）", sizeMb: 60, note: "最快，提词器跟读延迟最低", path: null, downloadable: true },
	{ id: "large-v3", name: "Large v3", sizeMb: 3100, note: "最准但最慢，适合离线精转", path: null, downloadable: true },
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
}));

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
		tracks: summary.duration === 0 ? [] : [
			{ id: "t1", name: "乔木", kind: "voice", color: null, gainDb: 0, pan: 0, muted: false, solo: false, asset: "a1.wav", enhancedAsset: null, useEnhanced: false, offset: 0, duration: 60, words: voice, language: "zh", clips: [], duck: false, duckDb: -12 },
			{ id: "t2", name: "嘉宾", kind: "voice", color: null, gainDb: 0, pan: 0, muted: false, solo: false, asset: "a2.wav", enhancedAsset: null, useEnhanced: false, offset: 0, duration: 60, words: [], language: "zh", clips: [], duck: false, duckDb: -12 },
		],
		manualCuts: [],
		pauseRule: { enabled: false, longerThan: 1.2, keep: 0.5 },
		masterGainDb: 0,
		showNotes: null,
		script: "",
		markers: [{ id: "m1", time: 4, label: "开场", kind: "chapter" }],
	};
	return { project: data, timeline: { sessionDuration: 60, removed: [], segments: [{ sessionStart: 0, sessionEnd: 60, outputStart: 0 }], voiceDuration: 60, outputDuration: 60 } };
}

function peaks(): ArrayBuffer {
	const out = new Float32Array(1200);
	for (let i = 0; i < out.length; i++) out[i] = Math.abs(Math.sin(i / 9) * Math.sin(i / 53)) * (0.4 + 0.6 * Math.random());
	return out.buffer;
}

/* ============================== IPC 路由 ============================== */

const routes: Record<string, (args: Record<string, unknown>) => unknown> = {
	app_info: () => info,
	get_settings: () => settings,
	save_settings: (args) => {
		settings = args.settings as Settings;
		return settings;
	},
	list_projects: () => projects,
	open_project: (args) => project(String(args.id)),
	create_project: () => project("p0"),
	update_project: (args) => project((args.project as Project).id).timeline,
	asset_peaks: () => peaks(),
	list_models: () => models,
	list_input_devices: () => [{ name: "MacBook Pro 麦克风", channels: 1, sampleRate: 48000, isDefault: true, isBluetooth: false, isVirtual: false }],
	list_soundboard_pads: () => [],
	playback_status: () => ({ time: 0, playing: false, duration: 60, speed: 1, levelL: 0, levelR: 0 }),
	pending_recovery: () => null,
	test_llm: () => "pong",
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
