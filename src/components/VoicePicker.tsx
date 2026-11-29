/**
 * [INPUT]: 依赖 react；依赖 lib/api 的 dialogPreview；依赖 lib/dialog 的 DIALOG_VOICES；依赖 lib/notify；依赖 Icons
 * [OUTPUT]: 导出 VoicePicker：AI 对谈的声音选择（卡片 + 试听）
 * [POS]: 录制台 AI 对谈舞台与设置「AI 对谈」共用。音色直接列成卡片（名字 + 一句特点 + ▶），默认露前 4 个，
 *        其余收在「更多声音」里；选中的那个即使在后面也露出来。试听一次只放一个，第一次要等豆包生成（约 2 秒），之后秒开
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect, useRef, useState } from "react";
import { api, errorText } from "../lib/api";
import { DIALOG_VOICES } from "../lib/dialog";
import { notify } from "../lib/notify";
import { IconChevronDown, IconPause, IconPlay } from "./Icons";

const FIRST = 4;

interface Props {
	value: string;
	onChange: (voice: string) => void;
}

export function VoicePicker({ value, onChange }: Props) {
	const [more, setMore] = useState(false);
	const [playing, setPlaying] = useState<string | null>(null);
	const [loading, setLoading] = useState<string | null>(null);
	const audio = useRef<HTMLAudioElement | null>(null);

	useEffect(() => () => audio.current?.pause(), []);

	const stop = () => {
		audio.current?.pause();
		audio.current = null;
		setPlaying(null);
	};

	const preview = async (id: string) => {
		if (playing === id) return stop();
		stop();
		setLoading(id);
		try {
			const player = new Audio(await api.dialogPreview(id));
			audio.current = player;
			player.onended = () => setPlaying((current) => (current === id ? null : current));
			await player.play();
			setPlaying(id);
		} catch (failure) {
			notify(errorText(failure), { kind: "error" });
		} finally {
			setLoading(null);
		}
	};

	const chosenAt = DIALOG_VOICES.findIndex((voice) => voice.id === value);
	const shown = more ? DIALOG_VOICES : DIALOG_VOICES.filter((_, index) => index < FIRST || index === chosenAt);
	const hidden = DIALOG_VOICES.length - shown.length;

	return (
		<div className="voice-picker">
			<div className="voice-grid" role="radiogroup" aria-label="声音">
				{shown.map((voice) => {
					const on = voice.id === value;
					return (
						<div key={voice.id} className={`voice-card ${on ? "on" : ""}`}>
							<button type="button" role="radio" aria-checked={on} className="voice-pick" onClick={() => onChange(voice.id)}>
								<span className="voice-name">{voice.name}</span>
								<span className="voice-note">{voice.note}</span>
							</button>
							<button
								type="button"
								className={`voice-play ${playing === voice.id ? "playing" : ""}`}
								aria-label={playing === voice.id ? `停止试听 ${voice.name}` : `试听 ${voice.name}`}
								title={loading === voice.id ? "正在生成试听…" : "试听"}
								disabled={loading !== null && loading !== voice.id}
								onClick={() => void preview(voice.id)}
							>
								{loading === voice.id ? <span className="voice-spin" /> : playing === voice.id ? <IconPause size={12} /> : <IconPlay size={12} />}
							</button>
						</div>
					);
				})}
			</div>
			{(hidden > 0 || more) && (
				<button type="button" className="ghost small icon-btn voice-more" aria-expanded={more} onClick={() => setMore(!more)}>
					{more ? "收起" : `更多声音（${hidden}）`}
					<IconChevronDown size={12} className={more ? "flip" : undefined} />
				</button>
			)}
		</div>
	);
}
