/**
 * [INPUT]: 依赖 lib/api 的 api、errorText、Show、ShowLibrary、CoverStyle；依赖 SettingsControls 的 Block、TextField、ListField、OptionRow；依赖 PosterStudio 的 THEMES
 * [OUTPUT]: 导出 SettingsShow 分区组件
 * [POS]: 设置页「播客」分区：编辑当前这档节目（Show）的节目名、主播、封面风格、口播模板、术语表，声音标识先占位。
 *        Show 存在 <根目录>/shows/<id>/show.json，不属于后端 Settings，所以自持状态、不接收 SectionProps。
 *        界面词：「播客」= 一档节目（Show），「节目」= 一期（Project），与 DESIGN.md 术语表一致
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type CoverStyle, errorText, type Show, type ShowLibrary } from "../lib/api";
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
	const latest = useRef<Show | null>(null);

	useEffect(() => {
		api
			.listShows()
			.then(setLibrary)
			.catch((failure) => onError(errorText(failure)));
	}, [onError]);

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

			<Block title="声音标识" desc="片头、铺底、转场、片尾四件一套。内置曲库与原创配乐上线后在这里选择。">
				{SOUND_SLOTS.map((slot) => (
					<OptionRow
						key={slot.key}
						on={Boolean(show.soundIdentity[slot.key])}
						disabled
						title={slot.label}
						meta={slot.desc}
						trailing={<span className="muted">{show.soundIdentity[slot.key] ?? "未设置"}</span>}
					/>
				))}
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
