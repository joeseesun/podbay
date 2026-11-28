/**
 * [INPUT]: 依赖 react；依赖 lib/api 的 listInputDevices 与类型；依赖 lib/inputs 的 savedInput/saveInput/pickInput；依赖 lib/sources 的 channelLabel；依赖 lib/notify
 * [OUTPUT]: 导出 InputPopover：「这一行补录用哪支麦」弹层
 * [POS]: TrackHeaders 的伴随弹层，从 ⋯ 菜单「补录用的麦…」或右键 ● 打开，贴在音轨头右边。
 *        选设备、声道、录音音量，改了立刻写回这一行（lib/inputs），下次补录这一行直接沿用。
 *        录音中设备和声道锁住，只有音量能调，经 onLiveGain 实时生效。
 *        固定定位：时间线面板会裁切绝对定位的子元素；放不下就往上挪
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect, useRef, useState } from "react";
import { api, type InputDevice, type SourceSpec } from "../lib/api";
import { pickInput, saveInput, savedInput } from "../lib/inputs";
import { notify } from "../lib/notify";
import { channelLabel } from "../lib/sources";

interface Props {
	/** 这一行的名字（就是说话人） */
	rowName: string;
	/** 录音中正在用的麦；不在录这一行为 null */
	live: SourceSpec | null;
	/** 贴在哪个矩形右边（音轨头那一行） */
	anchor: DOMRect;
	onClose: () => void;
	onLiveGain: (gainDb: number) => void;
}

export function InputPopover({ rowName: name, live, anchor, onClose, onLiveGain }: Props) {
	const [devices, setDevices] = useState<InputDevice[]>([]);
	const [source, setSource] = useState<SourceSpec | null>(null);
	const [missing, setMissing] = useState<string | null>(null);
	const [top, setTop] = useState(anchor.top);
	const ref = useRef<HTMLDivElement>(null);

	// 打开时现查设备：新插的麦、拔掉的麦都以这一刻为准
	useEffect(() => {
		let alive = true;
		api
			.listInputDevices()
			.then((list) => {
				if (!alive) return;
				setDevices(list);
				const picked = pickInput(list, savedInput(name), name);
				setSource(live ?? picked?.source ?? null);
				setMissing(live ? null : (picked?.missing ?? null));
			})
			.catch((error) => notify(String(error), { kind: "error" }));
		return () => {
			alive = false;
		};
	}, [name]); // eslint-disable-line react-hooks/exhaustive-deps

	// 内容到齐后量高度：底下放不下就往上挪
	useEffect(() => {
		const height = ref.current?.offsetHeight ?? 0;
		setTop(Math.max(8, Math.min(anchor.top, window.innerHeight - height - 8)));
	}, [anchor, source, devices]);

	useEffect(() => {
		const onDown = (event: MouseEvent) => {
			if (ref.current && !ref.current.contains(event.target as Node)) onClose();
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			event.stopPropagation();
			onClose();
		};
		window.addEventListener("mousedown", onDown);
		window.addEventListener("keydown", onKey, true);
		return () => {
			window.removeEventListener("mousedown", onDown);
			window.removeEventListener("keydown", onKey, true);
		};
	}, [onClose]);

	const update = (patch: Partial<SourceSpec>) => {
		if (!source) return;
		const next = { ...source, ...patch };
		setSource(next);
		setMissing(null);
		saveInput(name, next);
		if (live && patch.gainDb !== undefined) onLiveGain(patch.gainDb);
	};

	const device = devices.find((item) => item.name === source?.device);
	const recording = live !== null;

	return (
		<div
			ref={ref}
			className="menu menu-floating tl-input-pop"
			role="dialog"
			aria-label={`「${name}」补录用的麦`}
			style={{ left: Math.min(anchor.right + 6, window.innerWidth - 288), top }}
		>
			<div className="tx-pop-label">「{name}」补录用的麦</div>
			{!source ? (
				<div className="muted small-text">{devices.length === 0 ? "没有找到麦克风" : "正在查设备…"}</div>
			) : (
				<>
					<select
						value={source.device}
						disabled={recording}
						aria-label="输入设备"
						onChange={(event) => update({ device: event.target.value, channel: null, gainDb: 0 })}
					>
						{devices.map((item) => (
							<option key={item.name} value={item.name}>
								{item.name}
								{item.isDefault ? "（系统默认）" : ""}
							</option>
						))}
					</select>
					{device && device.channels > 1 && (
						<select
							value={source.channel ?? ""}
							disabled={recording}
							aria-label="声道"
							onChange={(event) => update({ channel: event.target.value === "" ? null : Number(event.target.value) })}
						>
							<option value="">全部声道混合（一个人）</option>
							{[...Array(device.channels).keys()].map((channel) => (
								<option key={channel} value={channel}>
									{channelLabel(device, channel)}
								</option>
							))}
						</select>
					)}
					<label className="th-row th-slider" title="拖动调节录音音量，双击归零">
						<span>录音音量</span>
						<input
							type="range"
							min={-24}
							max={18}
							step={1}
							value={source.gainDb}
							onChange={(event) => update({ gainDb: Number(event.target.value) })}
							onDoubleClick={() => update({ gainDb: 0 })}
						/>
						<span className="value">
							{source.gainDb > 0 ? "+" : ""}
							{source.gainDb} dB
						</span>
					</label>
					{missing && <div className="device-hint warn">上次用的「{missing}」没连着，先用「{source.device}」。</div>}
					<div className="muted small-text">
						{recording ? "录音中只能调音量，换麦请先停。" : "只改这一行，下次补录照用。录制台开录时会用那边的设置覆盖。"}
					</div>
				</>
			)}
		</div>
	);
}
