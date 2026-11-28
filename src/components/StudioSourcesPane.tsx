/**
 * [INPUT]: 依赖 lib/{api,format,stores}、StudioMeter、Icons
 * [OUTPUT]: 导出 StudioSourcesPane 录音室右侧音源/试音/补录/提词状态面板组件
 * [POS]: RecordStudio 的准备态侧边控制栏，集中管理设备热刷新、单轨静音与 -24~+18 dB 录音音量微调、去套框 4 秒自动设音量试音、折叠录制选项（录完自动整理、接着录 / 从播放头录）与远程连线指引
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { canSplit, channelLabel } from "../lib/sources";
import { useState } from "react";
import type { InputDevice, SoundcheckReport, SourceSpec, Timeline } from "../lib/api";
import { clock } from "../lib/format";
import { playback } from "../lib/stores";
import { IconRefresh, IconX } from "./Icons";
import type { RecordPosition } from "./RecordStudio";
import type { PrompterMode } from "./Prompter";
import { SoundcheckCard, StudioMeter } from "./StudioMeter";

export type FollowState =
	| { state: "off" }
	| { state: "loading"; model: string }
	| { state: "ready"; model: string }
	| { state: "error"; error: string };

interface Props {
	devices: InputDevice[];
	sources: SourceSpec[];
	levels: number[];
	clipCounts: number[];
	silentSeconds: number[];
	recordingNow: boolean;
	hasVoice: boolean;
	hasScript: boolean;
	timeline: Timeline;
	position: RecordPosition;
	playAlong: boolean;
	preroll: boolean;
	autoTranscribe: boolean;
	promptSource: number;
	mode: PrompterMode;
	editing: boolean;
	follow: FollowState;
	checkingSc: boolean;
	playingSc: boolean;
	scSource: number;
	scReport: SoundcheckReport | null;
	onRefreshDevices: () => void;
	onAddSource: () => void;
	onRemoveSource: (index: number) => void;
	/** 把一条「全部声道混合」拆成左右两条 */
	onSplitSource: (index: number) => void;
	/** 同一设备的两条音轨电平一直一样 */
	sameSignal: [number, number] | null;
	onUpdateSource: (index: number, patch: Partial<SourceSpec>) => void;
	onToggleMute: (index: number) => void;
	onGainChange: (index: number, gainDb: number) => void;
	onResetClips: (index: number) => void;
	onChoosePromptSource: (index: number) => void;
	onSelectSoundcheckSource: (index: number) => void;
	onRunSoundcheck: () => void;
	onPlaySoundcheck: () => void;
	onPosition: (pos: RecordPosition) => void;
	onPlayAlong: (v: boolean) => void;
	onPreroll: (v: boolean) => void;
	onAutoTranscribe: (v: boolean) => void;
	onSettings: () => void;
	onRetryFollow: () => void;
	onManualMode: () => void;
}

export function StudioSourcesPane(props: Props) {
	const [showRemoteGuide, setShowRemoteGuide] = useState(false);
	const [optionsOpen, setOptionsOpen] = useState(props.hasVoice);
	const {
		devices,
		sources,
		levels,
		clipCounts,
		silentSeconds,
		recordingNow,
		hasVoice,
		hasScript,
		timeline,
		position,
		playAlong,
		preroll,
		autoTranscribe,
		promptSource,
		mode,
		editing,
		follow,
	} = props;

	const deviceOf = (name: string) => devices.find((d) => d.name === name);
	const hasVirtual = devices.some((d) => d.isVirtual);

	return (
		<aside className="studio-side">
			<div className="row">
				<h3>音源与电平</h3>
				<div className="spacer" />
				{!recordingNow && (
					<button
						type="button"
						className="ghost small icon-btn"
						onClick={props.onRefreshDevices}
						title="重新扫描已连接的麦克风与声卡"
					>
						<IconRefresh size={12} /> 刷新设备
					</button>
				)}
			</div>

			<ul className="sources">
				{sources.map((source, index) => {
					const device = deviceOf(source.device);
					return (
						<li key={`${index}-${source.device}`}>
							<div className="row-nowrap">
								<input
									className="source-name"
									value={source.name}
									disabled={recordingNow}
									aria-label="音轨名称"
									onChange={(event) => props.onUpdateSource(index, { name: event.target.value })}
								/>
								<button
									type="button"
									className={`toggle ${source.muted ? "on mute" : ""}`}
									onClick={() => props.onToggleMute(index)}
									title={source.muted ? "取消静音" : "临时闭麦（咳嗽/喝水）"}
								>
									M
								</button>
								{!recordingNow && sources.length > 1 && (
									<button
										type="button"
										className="ghost icon"
										aria-label="移除音源"
										onClick={() => props.onRemoveSource(index)}
									>
										<IconX size={13} />
									</button>
								)}
							</div>
							<select
								value={source.device}
								disabled={recordingNow}
								aria-label="输入设备"
								onChange={(event) => props.onUpdateSource(index, { device: event.target.value, channel: null })}
							>
								{devices.map((item) => (
									<option key={item.name} value={item.name}>
										{item.name}（{item.channels}ch · {Math.round(item.sampleRate / 1000)}kHz
										{item.isVirtual ? " · 虚拟/内录" : item.isBluetooth ? " · 蓝牙" : ""}）
									</option>
								))}
							</select>
							{device?.isBluetooth && (
								<div className="device-hint warn">蓝牙麦克风带宽较低（16 kHz），建议改用有线/USB 麦克风以获得广播级音质。</div>
							)}
							{device?.isVirtual && (
								<div className="device-hint ok">已识别为虚拟/内录声卡，适合独立录制微信/腾讯会议远程嘉宾声轨。</div>
							)}
							{device && device.channels > 1 && (
								<select
									value={source.channel ?? ""}
									disabled={recordingNow}
									aria-label="声道"
									onChange={(event) =>
										props.onUpdateSource(index, { channel: event.target.value === "" ? null : Number(event.target.value) })
									}
								>
									<option value="">全部声道混合（一个人）</option>
									{[...Array(device.channels).keys()].map((channel) => (
										<option key={channel} value={channel}>
											{channelLabel(device, channel)}
										</option>
									))}
								</select>
							)}
							{!recordingNow && canSplit(sources, index, devices) && (
								<button type="button" className="device-hint split-hint" onClick={() => props.onSplitSource(index)}>
									两个发射器？拆成左右两条音轨（发射器 1、2 各一条）
								</button>
							)}
							{props.sameSignal?.[0] === index && (
								<div className="device-hint warn">
									这两条音轨的声音几乎一样：接收器可能在「单声道」模式。请在接收器设置里把声道切到「立体声」，发射器 1 进左声道、2 进右声道。
								</div>
							)}
							<label className="th-row th-slider" title="拖动调节麦克风录音音量，双击滑块一键归零">
								<span>录音音量</span>
								<input
									type="range"
									min={-24}
									max={18}
									step={1}
									value={source.gainDb}
									onChange={(event) => props.onGainChange(index, Number(event.target.value))}
									onDoubleClick={() => props.onGainChange(index, 0)}
								/>
								<span className="value">
									{source.gainDb > 0 ? "+" : ""}
									{source.gainDb} dB
								</span>
							</label>
							<StudioMeter
								level={levels[index] ?? 0}
								clips={clipCounts[index] ?? 0}
								silentSeconds={silentSeconds[index] ?? 0}
								recording={recordingNow}
								muted={source.muted}
								onResetClips={() => props.onResetClips(index)}
							/>
							{hasScript && sources.length > 1 && (
								<label className="inline small-text">
									<input
										type="radio"
										name="prompt-source"
										checked={promptSource === index}
										onChange={() => props.onChoosePromptSource(index)}
									/>
									提词器跟读听这一轨
								</label>
							)}
						</li>
					);
				})}
			</ul>

			{!recordingNow && (
				<>
					<div className="row">
						<button type="button" className="link" onClick={props.onAddSource} disabled={devices.length === 0}>
							+ 添加音源（多麦 / 嘉宾）
						</button>
						<button
							type="button"
							className="link muted"
							onClick={() => setShowRemoteGuide((v) => !v)}
							style={{ marginLeft: "auto" }}
						>
							{showRemoteGuide ? "收起指引" : "远程连线分轨?"}
						</button>
					</div>
					{showRemoteGuide && (
						<div className="remote-guide small-text">
							<strong>录制远程嘉宾（微信/腾讯会议/Zoom）分轨方案：</strong>
							<ol>
								<li>
									{hasVirtual ? "✓ 已检测到虚拟声卡！" : "安装免费虚拟声卡 BlackHole 2ch（brew install blackhole-2ch）或 Loopback。"}
								</li>
								<li>将通话软件的输出设为「多输出设备（耳机 + BlackHole）」，确保你戴耳机防串音。</li>
								<li>点上方「+ 添加音源」，第一轨选你的麦克风，第二轨选 BlackHole，即可完美实现本地 + 嘉宾双轨独立录音！</li>
							</ol>
						</div>
					)}
					<SoundcheckCard
						checking={props.checkingSc}
						playing={props.playingSc}
						disabled={sources.length === 0}
						sources={sources.map((s) => s.name)}
						sourceIndex={props.scSource}
						report={props.scReport}
						onSelectSource={props.onSelectSoundcheckSource}
						onCheck={props.onRunSoundcheck}
						onPlay={props.onPlaySoundcheck}
					/>
				</>
			)}

			{!recordingNow && (
				<div className="studio-options">
					<button
						type="button"
						className="ghost small studio-options-toggle"
						aria-expanded={optionsOpen}
						onClick={() => setOptionsOpen((v) => !v)}
					>
						<span>{optionsOpen ? "▾" : "▸"} 录制选项</span>
						<span className="muted small-text">{autoTranscribe ? "自动整理" : "手动转写"}</span>
					</button>
					{optionsOpen && (
						<div className="studio-options-body">
							<label className="inline small-text">
								<input
									type="checkbox"
									checked={autoTranscribe}
									onChange={(event) => props.onAutoTranscribe(event.target.checked)}
								/>
								录完自动整理（转写与精简）
							</label>
							{hasVoice && (
								<>
									<label className="inline small-text">
										<input type="radio" checked={position === "append"} onChange={() => props.onPosition("append")} />
										接着录（接在已有内容后面，同一个人排在同一行）
									</label>
									<label className="inline small-text">
										<input type="radio" checked={position === "playhead"} onChange={() => props.onPosition("playhead")} />
										从播放头（{clock(playback.get().time)}）开始录
									</label>
									<label className="inline small-text">
										<input type="checkbox" checked={playAlong} onChange={(event) => props.onPlayAlong(event.target.checked)} />
										录音时播放已有音轨（请戴耳机）
									</label>
									{position === "playhead" && playback.get().time > 0.3 && (
										<label className="inline small-text">
											<input type="checkbox" checked={preroll} onChange={(event) => props.onPreroll(event.target.checked)} />
											开启 3 秒前置预听（Pre-roll 接语气）
										</label>
									)}
									{timeline.removed.length > 0 && playAlong && (
										<p className="muted small-text">提示：播放头后若已有剪辑，新录音与已有音轨对齐会有偏差。</p>
									)}
								</>
							)}
						</div>
					)}
				</div>
			)}

			{hasScript && (
				<div className="follow-status">
					<h3>提词跟读状态</h3>
					{mode !== "follow" ? (
						<p className="muted small-text">
							{mode === "steady" ? "匀速滚动：开录后按设定语速平稳推进。" : "手动模式：点字跳转或 ↑↓ 切句。"}
						</p>
					) : editing ? (
						<p className="muted small-text">退出编辑后自动激活语音跟读。</p>
					) : follow.state === "ready" ? (
						<p className="small-text">
							<span className="badge ok">跟读就绪</span> 试读一句，高亮会随声音推进。
						</p>
					) : follow.state === "loading" ? (
						<p className="muted small-text">正在加载本地快速识别模型…</p>
					) : follow.state === "error" ? (
						<div className="banner warning small-text">
							<span>{follow.error}</span>
							<div className="row">
								<button type="button" className="link" onClick={props.onSettings}>
									下载模型
								</button>
								<button type="button" className="link" onClick={props.onRetryFollow}>
									重试
								</button>
								<button type="button" className="link" onClick={props.onManualMode}>
									改用手动
								</button>
							</div>
						</div>
					) : null}
				</div>
			)}
		</aside>
	);
}
