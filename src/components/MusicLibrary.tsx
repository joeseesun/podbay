/**
 * [INPUT]: 依赖 lib/{api,format,stores} 与 Icons；调用后端 listBuiltinMusic / builtinMusicAudio / addBuiltinMusic
 * [OUTPUT]: 导出 MusicLibrary 内置商用配乐浏览器组件（支持场景筛选、原地试听与一键加入节目）
 * [POS]: 嵌入剪辑台检查器「声音」面板，集中提供 Capwise 内置 20 首配乐与本地导入入口，彻底解决找音乐与加音乐繁琐的问题
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { api, type BuiltinMusicTrack, errorText } from "../lib/api";
import { playback } from "../lib/stores";
import { IconMusic, IconPause, IconPlay, IconPlus } from "./Icons";

const MOOD_FILTERS = [
	{ id: "all", label: "全部" },
	{ id: "intro", label: "片头开场" },
	{ id: "bed", label: "温和铺底" },
	{ id: "lofi", label: "深夜 Lo-fi" },
	{ id: "upbeat", label: "节奏活力" },
	{ id: "outro", label: "钢琴收尾" },
] as const;

let cachedCatalog: BuiltinMusicTrack[] | null = null;

export function MusicLibrary({
	projectId,
	onImportLocal,
	onAdded,
	onError,
}: {
	projectId: string;
	onImportLocal: () => void;
	onAdded: (track: BuiltinMusicTrack) => void;
	onError: (error: unknown) => void;
}) {
	const [tracks, setTracks] = useState<BuiltinMusicTrack[]>(cachedCatalog ?? []);
	const [mood, setMood] = useState<string>("all");
	const [expanded, setExpanded] = useState(false);
	const [playingId, setPlayingId] = useState<string | null>(null);
	const [loadingId, setLoadingId] = useState<string | null>(null);
	const [addingId, setAddingId] = useState<string | null>(null);

	const audioRef = useRef<HTMLAudioElement | null>(null);
	const urlCacheRef = useRef<Map<string, string>>(new Map());

	useEffect(() => {
		if (cachedCatalog) return;
		let alive = true;
		api
			.listBuiltinMusic()
			.then((list) => {
				cachedCatalog = list;
				if (alive) setTracks(list);
			})
			.catch((err) => {
				if (alive) onError(err);
			});
		return () => {
			alive = false;
		};
	}, [onError]);

	useEffect(() => {
		const urls = urlCacheRef.current;
		return () => {
			if (audioRef.current) {
				audioRef.current.pause();
				audioRef.current.src = "";
				audioRef.current = null;
			}
			for (const url of urls.values()) URL.revokeObjectURL(url);
			urls.clear();
		};
	}, []);

	const filtered = useMemo(() => (mood === "all" ? tracks : tracks.filter((t) => t.mood === mood)), [mood, tracks]);
	const visible = expanded ? filtered : filtered.slice(0, 5);

	const stopPreview = () => {
		if (audioRef.current) audioRef.current.pause();
		setPlayingId(null);
	};

	const togglePreview = async (track: BuiltinMusicTrack) => {
		if (playingId === track.id) {
			stopPreview();
			return;
		}
		if (playback.get().playing) void api.pause().catch(() => undefined);
		setLoadingId(track.id);
		try {
			let url = urlCacheRef.current.get(track.id);
			if (!url) {
				const buf = await api.builtinMusicAudio(track.id);
				const blob = new Blob([buf], { type: "audio/mpeg" });
				url = URL.createObjectURL(blob);
				urlCacheRef.current.set(track.id, url);
			}
			if (!audioRef.current) {
				audioRef.current = new Audio();
				audioRef.current.volume = 0.55;
				audioRef.current.addEventListener("ended", () => setPlayingId(null));
			}
			const audio = audioRef.current;
			audio.pause();
			audio.src = url;
			await audio.play();
			setPlayingId(track.id);
		} catch (failure) {
			setPlayingId(null);
			onError(errorText(failure));
		} finally {
			setLoadingId((cur) => (cur === track.id ? null : cur));
		}
	};

	const addTrack = async (track: BuiltinMusicTrack) => {
		if (addingId) return;
		setAddingId(track.id);
		try {
			const role = track.mood === "intro" ? "intro" : track.mood === "outro" ? "outro" : "playhead";
			await api.addBuiltinMusic({
				projectId,
				id: track.id,
				at: role === "playhead" ? playback.get().time : 0,
				role,
				trackId: null,
			});
			onAdded(track);
		} catch (failure) {
			onError(failure);
		} finally {
			setAddingId(null);
		}
	};

	return (
		<div className="music-library">
			<div className="music-lib-head">
				<span>内置精选曲库（{tracks.length} 首可商用）</span>
				<button type="button" className="link small-text" onClick={onImportLocal}>
					+ 导入本地音乐
				</button>
			</div>

			<div className="preset-row music-moods" role="tablist" aria-label="配乐场景筛选">
				{MOOD_FILTERS.map((item) => (
					<button
						key={item.id}
						type="button"
						role="tab"
						aria-selected={mood === item.id}
						className={`chip ${mood === item.id ? "active" : ""}`}
						onClick={() => {
							setMood(item.id);
							setExpanded(false);
						}}
					>
						{item.label}
					</button>
				))}
			</div>

			<ul className="music-lib-list">
				{visible.map((track) => {
					const isPlaying = playingId === track.id;
					const isLoading = loadingId === track.id;
					const isAdding = addingId === track.id;
					return (
						<li key={track.id} className={`music-lib-item ${isPlaying ? "playing" : ""}`}>
							<button
								type="button"
								className={`music-play-btn ${isPlaying ? "on" : ""}`}
								aria-label={isPlaying ? `暂停试听 ${track.title}` : `试听 ${track.title}`}
								disabled={isLoading}
								onClick={() => void togglePreview(track)}
								title={isPlaying ? "停止试听" : "点击试听"}
							>
								{isPlaying ? <IconPause size={11} /> : <IconPlay size={11} />}
							</button>
							<div className="music-lib-meta">
								<div className="music-lib-title">{track.title}</div>
								<div className="muted small-text music-lib-desc">{track.description}</div>
							</div>
							<button
								type="button"
								className="secondary small music-add-btn"
								disabled={Boolean(addingId)}
								onClick={() => void addTrack(track)}
								title={
									track.mood === "intro"
										? "放到节目开头并自动开启人声闪避"
										: track.mood === "outro"
											? "放到节目结尾并自动开启人声闪避"
											: "放到当前播放位置并自动开启人声闪避"
								}
							>
								<IconPlus size={11} />
								{isAdding ? "加入中" : "加入"}
							</button>
						</li>
					);
				})}
				{tracks.length === 0 && (
					<li className="music-lib-empty muted small-text">
						<IconMusic size={13} /> 正在加载内置曲库…
					</li>
				)}
			</ul>

			{filtered.length > 5 && (
				<button type="button" className="ghost small music-more-btn" onClick={() => setExpanded((v) => !v)}>
					{expanded ? "收起曲目" : `展开全部 ${filtered.length} 首`}
				</button>
			)}
		</div>
	);
}
