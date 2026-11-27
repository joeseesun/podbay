/**
 * [INPUT]: 依赖 lib/api 的 api、errorText、BuiltinMusicTrack、Show、ShowLibrary、CoverStyle；依赖 SettingsControls 与 Icons；依赖 PosterStudio 的 THEMES
 * [OUTPUT]: 导出 SettingsShow 分区组件
 * [POS]: 设置页「播客」分区：编辑当前这档节目（Show）的节目名、主播、封面风格、口播模板、术语表与「声音标识」（支持从内置 20 首曲库选片头/铺底/转场/片尾并原地试听）
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type BuiltinMusicTrack, type CoverStyle, errorText, type Show, type ShowLibrary } from "../lib/api";
import { IconPause, IconPlay } from "./Icons";
import { THEMES } from "./PosterStudio";
import { Block, ListField, OptionRow, TextField } from "./SettingsControls";

const SOUND_SLOTS: Array<{ key: "intro" | "bed" | "transition" | "outro"; label: string; desc: string }> = [
	{ key: "intro", label: "片头", desc: "音乐起，人声在落点进入" },
	{ key: "bed", label: "铺底", desc: "压到 −18 dB 垫在开场白下" },
	{ key: "transition", label: "转场", desc: "章节之间的过门" },
	{ key: "outro", label: "片尾", desc: "结束语后淡出" },
];

interface Props {
	/** 保存成功后通知外层：亮「已保存」，并让节目库刷新播客名 */
	onSaved: (show: Show) => void;
	onError: (message: string | null) => void;
}

export function SettingsShow({ onSaved, onError }: Props) {
	const [library, setLibrary] = useState<ShowLibrary | null>(null);
	const [builtinMusic, setBuiltinMusic] = useState<BuiltinMusicTrack[]>([]);
	const [previewingId, setPreviewingId] = useState<string | null>(null);
	const latest = useRef<Show | null>(null);
	const audioRef = useRef<HTMLAudioElement | null>(null);
	const urlsRef = useRef<Map<string, string>>(new Map());

	useEffect(() => {
		api
			.listShows()
			.then(setLibrary)
			.catch((failure) => onError(errorText(failure)));
		api
			.listBuiltinMusic()
			.then(setBuiltinMusic)
			.catch(() => undefined);
	}, [onError]);

	useEffect(() => {
		const urls = urlsRef.current;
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

	const show = library?.shows.find((item) => item.id === library.currentId) ?? null;
	useEffect(() => {
		latest.current = show;
	}, [show]);

	/* ---------- 即改即存：基于 ref 合并，与 SettingsView.save 同一做法 ---------- */
	const save = useCallback(
		async (patch: Partial<Show>) => {
			if (!latest.current) return;
			const next = { ...latest.current, ...patch };
			latest.current = next;
			setLibrary((lib) => lib && { ...lib, shows: lib.shows.map((item) => (item.id === next.id ? next : item)) });
			try {
				const stored = await api.saveShow(next);
				latest.current = stored;
				setLibrary((lib) => lib && { ...lib, shows: lib.shows.map((item) => (item.id === stored.id ? stored : item)) });
				onError(null);
				onSaved(stored);
			} catch (failure) {
				onError(errorText(failure));
			}
		},
		[onSaved, onError],
	);

	const pick = async (id: string) => {
		try {
			setLibrary(await api.setCurrentShow(id));
		} catch (failure) {
			onError(errorText(failure));
		}
	};

	const togglePreview = async (id: string) => {
		if (!id) return;
		if (previewingId === id) {
			audioRef.current?.pause();
			setPreviewingId(null);
			return;
		}
		try {
			let url = urlsRef.current.get(id);
			if (!url) {
				const buf = await api.builtinMusicAudio(id);
				url = URL.createObjectURL(new Blob([buf], { type: "audio/mpeg" }));
				urlsRef.current.set(id, url);
			}
			if (!audioRef.current) {
				audioRef.current = new Audio();
				audioRef.current.volume = 0.55;
				audioRef.current.addEventListener("ended", () => setPreviewingId(null));
			}
			audioRef.current.pause();
			audioRef.current.src = url;
			await audioRef.current.play();
			setPreviewingId(id);
		} catch (failure) {
			onError(errorText(failure));
		}
	};

	if (!library || !show) return <p className="muted">加载中…</p>;

	return (
		<>
			{library.shows.length > 1 && (
				<Block title="正在设置" desc="新建的节目归入当前播客。在节目库侧栏也能切换。">
					{library.shows.map((item) => (
						<OptionRow key={item.id} on={item.id === show.id} title={item.name} onPick={() => void pick(item.id)} />
					))}
				</Block>
			)}

			<Block title="播客" desc="每期都一样的信息放在这里，设置一次，每期自动套用。">
				<TextField label="播客名" value={show.name} placeholder="例如：乔木播客" onCommit={(name) => name && void save({ name })} />
				<ListField
					label="主播"
					value={show.hosts}
					joiner="、"
					rows={2}
					hint="按出场顺序，用顿号、逗号或换行分隔。"
					onCommit={(hosts) => void save({ hosts })}
				/>
			</Block>

			<Block title="封面风格" desc="发布台的封面与金句海报默认使用这套配色。">
				{(Object.keys(THEMES) as CoverStyle[]).map((id) => (
					<OptionRow
						key={id}
						on={show.coverStyle === id}
						title={THEMES[id].label}
						onPick={() => void save({ coverStyle: id })}
						trailing={<span className="cover-swatch" style={{ background: `linear-gradient(135deg, ${THEMES[id].bg1}, ${THEMES[id].bg2})`, color: THEMES[id].accent }} aria-hidden />}
					/>
				))}
			</Block>

			<Block title="口播模板" desc="每期固定的开场白与结束语。录一次，之后每期自动接上。">
				<TextField
					label="开场白"
					rows={3}
					value={show.scripts.opening}
					placeholder="大家好，欢迎收听……"
					onCommit={(opening) => void save({ scripts: { ...show.scripts, opening } })}
				/>
				<TextField
					label="结束语"
					rows={3}
					value={show.scripts.closing}
					placeholder="感谢收听，我们下期见。"
					onCommit={(closing) => void save({ scripts: { ...show.scripts, closing } })}
				/>
			</Block>

			<Block title="声音标识" desc="从内置 20 首可商用曲库为这档播客选定片头、铺底、转场和片尾。">
				{SOUND_SLOTS.map((slot) => {
					const selectedId = show.soundIdentity[slot.key] ?? "";
					const isPlaying = Boolean(selectedId) && previewingId === selectedId;
					return (
						<OptionRow
							key={slot.key}
							on={Boolean(selectedId)}
							title={slot.label}
							meta={slot.desc}
							trailing={
								<div className="sound-slot-picker">
									<select
										aria-label={`${slot.label} 曲目`}
										value={selectedId}
										onChange={(event) => {
											const value = event.target.value || null;
											const nextIdentity = {
												...show.soundIdentity,
												source: value ? ("library" as const) : show.soundIdentity.source,
												[slot.key]: value,
											};
											void save({ soundIdentity: nextIdentity });
										}}
									>
										<option value="">未设置</option>
										{builtinMusic.map((item) => (
											<option key={item.id} value={item.id}>
												{item.moodLabel} · {item.title}
											</option>
										))}
									</select>
									{selectedId && (
										<button
											type="button"
											className="ghost icon"
											aria-label={isPlaying ? `暂停试听 ${slot.label}` : `试听 ${slot.label}`}
											onClick={() => void togglePreview(selectedId)}
										>
											{isPlaying ? <IconPause size={12} /> : <IconPlay size={12} />}
										</button>
									)}
								</div>
							}
						/>
					);
				})}
			</Block>

			<Block title="术语表" desc="嘉宾名、产品名、行业词，记下正确写法。">
				<ListField
					label="词条"
					value={show.glossary.map((item) => item.term)}
					rows={3}
					hint="一行一个。"
					onCommit={(terms) =>
						void save({
							// 保留已有词条记下的常错写法
							glossary: terms.map((term) => show.glossary.find((item) => item.term === term) ?? { term, misheard: [] }),
						})
					}
				/>
			</Block>
		</>
	);
}
