/**
 * [INPUT]: 依赖 lib/api 的 Clip/Project/Span/Timeline/Track/VoiceClip；依赖 lib/timeline 的 clipEnd、clipLength、mergeSpans、musicClipEnd、outputToSession、sessionToOutput、trackSpeed；依赖 lib/voiceClips 的 splitClip、trimClip
 * [OUTPUT]: 导出 SelectedClip、TimelineGap、MUTE_DB、dbToGain、isClipMuted、clipVisualGain、clipKey、hasSelected、toggleSelected、pruneSelection、selectAllClips、selectTrackClips、selectAfter、splitAtPlayhead、splitRange、trimClips、deleteClips、findGapAt、closeGap、toggleMuteClips、setClipsGain、moveClips、setTrackSpeed、setAllVoiceTracksSpeed、collectEditPoints、jumpEditPoint
 * [POS]: 多轨剪辑台的核心纯函数层：统一处理跨轨多选、整轨选中与非破坏性倍速、静音/音量计算、情境/全轨拆分、选区两头切出、多片段波纹删除与自动补位（多轨同步防错位 + 点击空档合拢）、批量裁剪/静音/同步移动与剪辑点跳转，所有修改动作自动跳过 locked 轨道
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import type { Clip, Project, Span, Timeline, Track, VoiceClip } from "./api";
import { clipEnd, clipLength, mergeSpans, musicClipEnd, outputToSession, sessionToOutput, trackSpeed } from "./timeline";
import { moveClip, splitClip, type TrimSide, trimClip } from "./voiceClips";

export const MUTE_DB = -60;

export interface SelectedClip {
	kind: "voice" | "music";
	trackId: string;
	clipId: string;
}

export interface TimelineGap {
	trackId: string;
	kind: "voice" | "music";
	start: number;
	end: number;
}

export function dbToGain(db: number): number {
	return db <= MUTE_DB ? 0 : 10 ** (db / 20);
}

export function isClipMuted(clip: { gainDb: number; muted?: boolean }): boolean {
	return Boolean(clip.muted) || clip.gainDb <= MUTE_DB;
}

/** 计算时间线波形的视觉缩放倍率：静音时返回 0（压成中线），正常范围夹在 0..2.5 */
export function clipVisualGain(track: Track, clip: { gainDb: number; muted?: boolean }): number {
	if (track.muted || track.gainDb <= MUTE_DB || isClipMuted(clip)) return 0;
	return Math.min(2.5, dbToGain(clip.gainDb) * dbToGain(track.gainDb));
}

export function clipKey(item: SelectedClip): string {
	return `${item.kind}:${item.trackId}:${item.clipId}`;
}

export function hasSelected(list: SelectedClip[], item: SelectedClip): boolean {
	return list.some((entry) => entry.kind === item.kind && entry.trackId === item.trackId && entry.clipId === item.clipId);
}

export function toggleSelected(list: SelectedClip[], item: SelectedClip): SelectedClip[] {
	return hasSelected(list, item)
		? list.filter((entry) => !(entry.kind === item.kind && entry.trackId === item.trackId && entry.clipId === item.clipId))
		: [...list, item];
}

/** 撤销、删片段或锁轨后清理失效的选中项 */
export function pruneSelection(project: Project, list: SelectedClip[]): SelectedClip[] {
	const trackById = new Map(project.tracks.map((track) => [track.id, track]));
	return list.filter((item) => {
		const track = trackById.get(item.trackId);
		if (!track || track.locked) return false;
		return item.kind === "voice"
			? track.voiceClips.some((clip) => clip.id === item.clipId)
			: track.clips.some((clip) => clip.id === item.clipId);
	});
}

export function selectAllClips(project: Project): SelectedClip[] {
	const out: SelectedClip[] = [];
	for (const track of project.tracks) {
		if (track.locked) continue;
		for (const clip of track.voiceClips) out.push({ kind: "voice", trackId: track.id, clipId: clip.id });
		for (const clip of track.clips) out.push({ kind: "music", trackId: track.id, clipId: clip.id });
	}
	return out;
}

/** 一次选中某条未锁定音轨上的全部人声与音乐片段 */
export function selectTrackClips(project: Project, trackId: string): SelectedClip[] {
	const track = project.tracks.find((item) => item.id === trackId);
	if (!track || track.locked) return [];
	return [
		...track.voiceClips.map((clip): SelectedClip => ({ kind: "voice", trackId: track.id, clipId: clip.id })),
		...track.clips.map((clip): SelectedClip => ({ kind: "music", trackId: track.id, clipId: clip.id })),
	];
}

/** 选中播放头及之后的所有未锁定片段（用于向右腾出空档） */
export function selectAfter(project: Project, timeline: Timeline, outputTime: number): SelectedClip[] {
	const sessionTime = outputToSession(timeline, outputTime);
	const out: SelectedClip[] = [];
	for (const track of project.tracks) {
		if (track.locked) continue;
		const speed = trackSpeed(track);
		for (const clip of track.voiceClips) {
			if (clipEnd(clip, speed) > sessionTime + 1e-4) out.push({ kind: "voice", trackId: track.id, clipId: clip.id });
		}
		for (const clip of track.clips) {
			if (musicClipEnd(clip, speed) > outputTime + 1e-4) out.push({ kind: "music", trackId: track.id, clipId: clip.id });
		}
	}
	return out;
}

function splitMusicClip(clip: Clip, playTime: number, speed: number, newId: () => string): [Clip, Clip] | null {
	const end = musicClipEnd(clip, speed);
	if (playTime <= clip.start + 0.15 || playTime >= end - 0.15) return null;
	const splitSource = clip.sourceIn + (playTime - clip.start) * speed;
	const left: Clip = { ...clip, sourceOut: splitSource, fadeOut: Math.min(clip.fadeOut, 0.2) };
	const right: Clip = { ...clip, id: newId(), start: playTime, sourceIn: splitSource, fadeIn: Math.min(clip.fadeIn, 0.2) };
	return [left, right];
}

function splitInProject(
	project: Project,
	sessionTime: number,
	outputTime: number,
	targets: Set<string> | null,
	newId: () => string,
): { project: Project; rightItems: SelectedClip[]; count: number } {
	let count = 0;
	const rightItems: SelectedClip[] = [];
	const tracks = project.tracks.map((track) => {
		if (track.locked) return track;
		let changed = false;
		let nextVoice = track.voiceClips;
		const voiceOut: VoiceClip[] = [];
		for (const clip of nextVoice) {
			const key = `voice:${track.id}:${clip.id}`;
			if (targets && !targets.has(key)) {
				voiceOut.push(clip);
				continue;
			}
			const split = splitClip({ ...track, voiceClips: [clip] }, clip.id, sessionTime, newId);
			if (split) {
				voiceOut.push(...split.track.voiceClips);
				rightItems.push({ kind: "voice", trackId: track.id, clipId: split.right.id });
				count++;
				changed = true;
			} else {
				voiceOut.push(clip);
			}
		}

		const musicOut: Clip[] = [];
		const speed = trackSpeed(track);
		for (const clip of track.clips) {
			const key = `music:${track.id}:${clip.id}`;
			if (targets && !targets.has(key)) {
				musicOut.push(clip);
				continue;
			}
			const split = splitMusicClip(clip, outputTime, speed, newId);
			if (split) {
				musicOut.push(split[0], split[1]);
				rightItems.push({ kind: "music", trackId: track.id, clipId: split[1].id });
				count++;
				changed = true;
			} else {
				musicOut.push(clip);
			}
		}
		if (!changed) return track;
		return { ...track, voiceClips: voiceOut, clips: musicOut };
	});
	return { project: count > 0 ? { ...project, tracks } : project, rightItems, count };
}

/**
 * 情境 / 全轨拆分：
 * - `!forceAll && selected.length > 0`：仅切选中的未锁定片段，成功后自动选中切出的右半段；
 * - `forceAll || selected.length === 0`：一刀切开播放头下所有未锁定轨道的片段，保持现有选中。
 */
export function splitAtPlayhead(
	project: Project,
	timeline: Timeline,
	outputTime: number,
	selected: SelectedClip[],
	forceAll: boolean,
	newId: () => string,
): { project: Project; nextSelected: SelectedClip[]; count: number } {
	const sessionTime = outputToSession(timeline, outputTime);
	const useSelection = !forceAll && selected.length > 0;
	const targets = useSelection ? new Set(selected.map(clipKey)) : null;
	const res = splitInProject(project, sessionTime, outputTime, targets, newId);
	if (res.count === 0) return { project, nextSelected: selected, count: 0 };
	return {
		project: res.project,
		nextSelected: useSelection ? res.rightItems : selected,
		count: res.count,
	};
}

/** 对时间选区两头各切一刀，并自动选中中间截出的全部未锁定片段 */
export function splitRange(
	project: Project,
	timeline: Timeline,
	viewSpan: Span,
	mode: "original" | "edited",
	newId: () => string,
): { project: Project; nextSelected: SelectedClip[]; count: number } {
	const from = Math.min(viewSpan.start, viewSpan.end);
	const to = Math.max(viewSpan.start, viewSpan.end);
	const sessionStart = mode === "original" ? from : outputToSession(timeline, from);
	const sessionEnd = mode === "original" ? to : outputToSession(timeline, to);
	const outputStart = mode === "edited" ? from : sessionToOutput(timeline, from);
	const outputEnd = mode === "edited" ? to : sessionToOutput(timeline, to);

	const first = splitInProject(project, sessionStart, outputStart, null, newId);
	const second = splitInProject(first.project, sessionEnd, outputEnd, null, newId);
	const nextProject = second.project;

	const nextSelected: SelectedClip[] = [];
	for (const track of nextProject.tracks) {
		if (track.locked) continue;
		const speed = trackSpeed(track);
		for (const clip of track.voiceClips) {
			const mid = (clip.start + clipEnd(clip, speed)) / 2;
			if (mid >= sessionStart - 1e-4 && mid <= sessionEnd + 1e-4) {
				nextSelected.push({ kind: "voice", trackId: track.id, clipId: clip.id });
			}
		}
		for (const clip of track.clips) {
			const end = musicClipEnd(clip, speed);
			const mid = (clip.start + end) / 2;
			if (mid >= outputStart - 1e-4 && mid <= outputEnd + 1e-4) {
				nextSelected.push({ kind: "music", trackId: track.id, clipId: clip.id });
			}
		}
	}
	return { project: nextProject, nextSelected, count: first.count + second.count };
}

/** 批量裁剪选中片段到播放头（Q 去掉前段 / W 去掉后段）；`ripple` 为 true 时被裁掉的部分自动向后合拢补位 */
export function trimClips(
	project: Project,
	timeline: Timeline,
	outputTime: number,
	selected: SelectedClip[],
	side: TrimSide,
	newId: () => string,
	ripple = false,
): { project: Project; nextSelected: SelectedClip[]; count: number; rippled: boolean; syncedAll: boolean } {
	if (selected.length === 0) return { project, nextSelected: [], count: 0, rippled: false, syncedAll: false };
	const sessionTime = outputToSession(timeline, outputTime);
	let current = project;
	let count = 0;
	const nextSelected: SelectedClip[] = [];
	const droppedVoice: Array<{ start: number; end: number; trackIds: Set<string> }> = [];
	const droppedMusic = new Map<string, Span[]>();

	for (const item of selected) {
		const track = current.tracks.find((t) => t.id === item.trackId);
		if (!track || track.locked) continue;
		if (item.kind === "voice") {
			if (!ripple) {
				const res = trimClip(current, item.trackId, item.clipId, sessionTime, side, newId);
				if (res) {
					current = res.project;
					nextSelected.push({ kind: "voice", trackId: res.keep.trackId, clipId: res.keep.clipId });
					count++;
				} else {
					nextSelected.push(item);
				}
			} else {
				const clip = track.voiceClips.find((c) => c.id === item.clipId);
				const split = clip && splitClip(track, item.clipId, sessionTime, newId);
				if (clip && split) {
					const oldEnd = clipEnd(clip, trackSpeed(track));
					const keepId = side === "left" ? split.right.id : clip.id;
					const keptClip = split.track.voiceClips.find((c) => c.id === keepId);
					if (keptClip) {
						current = {
							...current,
							tracks: current.tracks.map((t) =>
								t.id === track.id
									? {
											...t,
											voiceClips: t.voiceClips.flatMap((c) => (c.id === clip.id ? [keptClip] : [c])),
										}
									: t,
							),
						};
						droppedVoice.push({
							start: side === "left" ? clip.start : sessionTime,
							end: side === "left" ? sessionTime : oldEnd,
							trackIds: new Set([track.id]),
						});
						nextSelected.push({ kind: "voice", trackId: track.id, clipId: keptClip.id });
						count++;
					}
				} else {
					nextSelected.push(item);
				}
			}
		} else {
			const clip = track.clips.find((c) => c.id === item.clipId);
			if (!clip) continue;
			const speed = trackSpeed(track);
			const offset = outputTime - clip.start;
			const clipDur = (clip.sourceOut - clip.sourceIn) / speed;
			if (offset <= 0.15 || offset >= clipDur - 0.15) {
				nextSelected.push(item);
				continue;
			}
			const sourceOffset = offset * speed;
			const oldStart = clip.start;
			const oldEnd = musicClipEnd(clip, speed);
			const trimmed: Clip =
				side === "left"
					? { ...clip, start: outputTime, sourceIn: clip.sourceIn + sourceOffset, fadeIn: Math.min(clip.fadeIn, 0.2) }
					: { ...clip, sourceOut: clip.sourceIn + sourceOffset, fadeOut: Math.min(clip.fadeOut, 0.2) };
			current = {
				...current,
				tracks: current.tracks.map((t) =>
					t.id === track.id ? { ...t, clips: t.clips.map((c) => (c.id === clip.id ? trimmed : c)) } : t,
				),
			};
			if (ripple) {
				const list = droppedMusic.get(track.id) ?? [];
				list.push(side === "left" ? { start: oldStart, end: outputTime } : { start: outputTime, end: oldEnd });
				droppedMusic.set(track.id, list);
			}
			nextSelected.push(item);
			count++;
		}
	}

	if (!ripple || count === 0) {
		return { project: current, nextSelected, count, rippled: false, syncedAll: false };
	}

	let syncedAll = true;
	if (droppedVoice.length > 0) {
		const res = collapseVoiceSpans(current, droppedVoice);
		current = res.project;
		syncedAll = res.syncedAll;
	}
	if (droppedMusic.size > 0) {
		current = collapseMusicSpans(current, droppedMusic);
	}
	return { project: current, nextSelected, count, rippled: true, syncedAll };
}

function subtractSpans(base: Span, blockers: Span[]): Span[] {
	let pieces: Span[] = [base];
	for (const blocker of blockers) {
		pieces = pieces.flatMap((piece) => {
			if (piece.end <= blocker.start || piece.start >= blocker.end) return [piece];
			const out: Span[] = [];
			if (blocker.start - piece.start > 1e-4) out.push({ start: piece.start, end: blocker.start });
			if (piece.end - blocker.end > 1e-4) out.push({ start: blocker.end, end: piece.end });
			return out;
		});
	}
	return pieces;
}

function shiftSpanAfterCollapse(spans: Span[], gapStart: number, gapEnd: number): Span[] {
	const delta = gapEnd - gapStart;
	if (delta <= 1e-4) return spans;
	const shifted = spans.flatMap((span) =>
		subtractSpans(span, [{ start: gapStart, end: gapEnd }]).map((piece) =>
			piece.start >= gapEnd - 1e-4
				? { start: Math.max(0, piece.start - delta), end: Math.max(0, piece.end - delta) }
				: piece,
		),
	);
	return mergeSpans(shifted);
}

/**
 * 将需要合拢的人声时间空档从右往左依次向左收拢：
 * - 若空档内没有任何未锁定轨道还有声音，则所有未锁定轨同步左移（保持多人对话对齐），并顺带平移标记与 manualCuts；
 * - 若有其他未锁定人声轨在空档内正说话，为防对话串位，仅左移发起删除/合拢的那条轨。
 */
function collapseVoiceSpans(
	project: Project,
	spans: Array<{ start: number; end: number; trackIds: Set<string> }>,
): { project: Project; syncedAll: boolean } {
	const valid = spans
		.filter((s) => s.end - s.start > 1e-4)
		.map((s) => ({ start: s.start, end: s.end, trackIds: new Set(s.trackIds) }))
		.sort((a, b) => a.start - b.start);
	if (valid.length === 0) return { project, syncedAll: true };

	const merged: typeof valid = [];
	for (const item of valid) {
		const last = merged[merged.length - 1];
		if (last && item.start <= last.end + 1e-4) {
			last.end = Math.max(last.end, item.end);
			for (const id of item.trackIds) last.trackIds.add(id);
		} else {
			merged.push(item);
		}
	}

	let current = project;
	let syncedAll = true;
	const byStart = (a: VoiceClip, b: VoiceClip) => a.start - b.start;

	for (let i = merged.length - 1; i >= 0; i--) {
		const { start: a, end: b, trackIds } = merged[i];
		const delta = b - a;
		if (delta <= 1e-4) continue;

		const hasOverlap = current.tracks.some((track) => {
			if (track.locked) return false;
			const speed = trackSpeed(track);
			return track.voiceClips.some((clip) => clip.start < b - 1e-4 && clipEnd(clip, speed) > a + 1e-4);
		});

		if (!hasOverlap) {
			current = {
				...current,
				tracks: current.tracks.map((track) => {
					if (track.locked) return track;
					return {
						...track,
						voiceClips: track.voiceClips
							.map((clip) => (clip.start >= b - 1e-4 ? { ...clip, start: Math.max(0, clip.start - delta) } : clip))
							.sort(byStart),
					};
				}),
				manualCuts: shiftSpanAfterCollapse(current.manualCuts, a, b),
				markers: (current.markers ?? [])
					.filter((marker) => !(marker.time > a + 1e-4 && marker.time < b - 1e-4))
					.map((marker) => (marker.time >= b - 1e-4 ? { ...marker, time: Math.max(0, marker.time - delta) } : marker)),
			};
		} else {
			syncedAll = false;
			current = {
				...current,
				tracks: current.tracks.map((track) => {
					if (track.locked || !trackIds.has(track.id)) return track;
					return {
						...track,
						voiceClips: track.voiceClips
							.map((clip) => (clip.start >= b - 1e-4 ? { ...clip, start: Math.max(0, clip.start - delta) } : clip))
							.sort(byStart),
					};
				}),
			};
		}
	}
	return { project: current, syncedAll };
}

function collapseMusicSpans(project: Project, byTrack: Map<string, Span[]>): Project {
	if (byTrack.size === 0) return project;
	const byStart = (a: Clip, b: Clip) => a.start - b.start;
	return {
		...project,
		tracks: project.tracks.map((track) => {
			if (track.locked) return track;
			const raw = byTrack.get(track.id);
			if (!raw || raw.length === 0) return track;
			const spans = mergeSpans(raw);
			let clips = [...track.clips];
			for (let i = spans.length - 1; i >= 0; i--) {
				const { start: a, end: b } = spans[i];
				const delta = b - a;
				if (delta <= 1e-4) continue;
				clips = clips
					.map((clip) => (clip.start >= b - 1e-4 ? { ...clip, start: Math.max(0, clip.start - delta) } : clip))
					.sort(byStart);
			}
			return { ...track, clips };
		}),
	};
}

/**
 * 批量删除选中的未锁定片段：
 * - `ripple = false`（默认）：原地留空，仅将全部人声轨都空白的时段收拢进 `manualCuts`；
 * - `ripple = true`（自动补位 / 波纹删除）：直接把后续片段向左拉齐接上（多轨同步防错位，其他轨有声时仅补当前轨）。
 */
export function deleteClips(
	project: Project,
	selected: SelectedClip[],
	ripple = false,
): { project: Project; count: number; rippled: boolean; syncedAll: boolean } {
	if (selected.length === 0) return { project, count: 0, rippled: false, syncedAll: false };
	const targets = new Set(selected.map(clipKey));
	const deletedVoiceSpans: Array<{ start: number; end: number; trackIds: Set<string> }> = [];
	const deletedMusicByTrack = new Map<string, Span[]>();
	let count = 0;

	const tracks = project.tracks.map((track) => {
		if (track.locked) return track;
		const speed = trackSpeed(track);
		const voiceClips = track.voiceClips.filter((clip) => {
			if (targets.has(`voice:${track.id}:${clip.id}`)) {
				deletedVoiceSpans.push({ start: clip.start, end: clipEnd(clip, speed), trackIds: new Set([track.id]) });
				count++;
				return false;
			}
			return true;
		});
		const clips = track.clips.filter((clip) => {
			if (targets.has(`music:${track.id}:${clip.id}`)) {
				const list = deletedMusicByTrack.get(track.id) ?? [];
				list.push({ start: clip.start, end: musicClipEnd(clip, speed) });
				deletedMusicByTrack.set(track.id, list);
				count++;
				return false;
			}
			return true;
		});
		return { ...track, voiceClips, clips };
	});

	if (count === 0) return { project, count: 0, rippled: false, syncedAll: false };

	if (ripple) {
		let next: Project = { ...project, tracks };
		let syncedAll = true;
		if (deletedVoiceSpans.length > 0) {
			const res = collapseVoiceSpans(next, deletedVoiceSpans);
			next = res.project;
			syncedAll = res.syncedAll;
		}
		if (deletedMusicByTrack.size > 0) {
			next = collapseMusicSpans(next, deletedMusicByTrack);
		}
		return { project: next, count, rippled: true, syncedAll };
	}

	const remainingVoiceSpans: Span[] = [];
	for (const track of tracks) {
		const speed = trackSpeed(track);
		for (const clip of track.voiceClips) {
			remainingVoiceSpans.push({ start: clip.start, end: clipEnd(clip, speed) });
		}
	}
	const uncovered = deletedVoiceSpans.flatMap(({ start, end }) => subtractSpans({ start, end }, remainingVoiceSpans));
	const manualCuts = uncovered.length > 0 ? mergeSpans([...project.manualCuts, ...uncovered]) : project.manualCuts;
	return { project: { ...project, tracks, manualCuts }, count, rippled: false, syncedAll: false };
}

/** 查找轨道上点击时间点所落的两段之间空档（不查已锁轨；末段之后的无尽空白不返回） */
export function findGapAt(project: Project, trackId: string, time: number): TimelineGap | null {
	const track = project.tracks.find((t) => t.id === trackId);
	if (!track || track.locked || time < 0) return null;
	const speed = trackSpeed(track);
	const kind: "voice" | "music" | null = track.voiceClips.length > 0 ? "voice" : track.clips.length > 0 ? "music" : null;
	if (!kind) return null;
	const intervals = (
		kind === "voice"
			? track.voiceClips.map((c) => ({ start: c.start, end: clipEnd(c, speed) }))
			: track.clips.map((c) => ({ start: c.start, end: musicClipEnd(c, speed) }))
	).sort((a, b) => a.start - b.start);

	if (intervals.some((iv) => time >= iv.start - 1e-4 && time <= iv.end + 1e-4)) return null;
	let prevEnd = 0;
	let nextStart: number | undefined;
	for (const iv of intervals) {
		if (iv.end <= time + 1e-4) prevEnd = Math.max(prevEnd, iv.end);
		else if (iv.start >= time - 1e-4) {
			nextStart = iv.start;
			break;
		}
	}
	if (nextStart === undefined || nextStart - prevEnd < 0.05) return null;
	return { trackId, kind, start: prevEnd, end: nextStart };
}

/** 一键合拢指定空档：将该空档之后的片段向左拉齐接上 */
export function closeGap(
	project: Project,
	gap: TimelineGap,
): { project: Project; closed: boolean; syncedAll: boolean } {
	const track = project.tracks.find((t) => t.id === gap.trackId);
	if (!track || track.locked || gap.end - gap.start <= 0.02) {
		return { project, closed: false, syncedAll: false };
	}
	if (gap.kind === "voice") {
		const res = collapseVoiceSpans(project, [{ start: gap.start, end: gap.end, trackIds: new Set([gap.trackId]) }]);
		return { project: res.project, closed: true, syncedAll: res.syncedAll };
	}
	const next = collapseMusicSpans(project, new Map([[gap.trackId, [{ start: gap.start, end: gap.end }]]]));
	return { project: next, closed: true, syncedAll: false };
}

export function toggleMuteClips(project: Project, selected: SelectedClip[]): { project: Project; muted: boolean } {
	const targets = new Set(selected.map(clipKey));
	const matched: Array<{ gainDb: number; muted?: boolean }> = [];
	for (const track of project.tracks) {
		if (track.locked) continue;
		for (const clip of track.voiceClips) {
			if (targets.has(`voice:${track.id}:${clip.id}`)) matched.push(clip);
		}
		for (const clip of track.clips) {
			if (targets.has(`music:${track.id}:${clip.id}`)) matched.push(clip);
		}
	}
	if (matched.length === 0) return { project, muted: false };
	const nextMuted = !matched.every(isClipMuted);
	const tracks = project.tracks.map((track) => {
		if (track.locked) return track;
		return {
			...track,
			voiceClips: track.voiceClips.map((clip) =>
				targets.has(`voice:${track.id}:${clip.id}`)
					? { ...clip, muted: nextMuted, gainDb: !nextMuted && clip.gainDb <= MUTE_DB ? 0 : clip.gainDb }
					: clip,
			),
			clips: track.clips.map((clip) =>
				targets.has(`music:${track.id}:${clip.id}`)
					? { ...clip, muted: nextMuted, gainDb: !nextMuted && clip.gainDb <= MUTE_DB ? 0 : clip.gainDb }
					: clip,
			),
		};
	});
	return { project: { ...project, tracks }, muted: nextMuted };
}

export function setClipsGain(project: Project, selected: SelectedClip[], gainDb: number): Project {
	const targets = new Set(selected.map(clipKey));
	const muted = gainDb <= MUTE_DB;
	return {
		...project,
		tracks: project.tracks.map((track) => {
			if (track.locked) return track;
			return {
				...track,
				voiceClips: track.voiceClips.map((clip) =>
					targets.has(`voice:${track.id}:${clip.id}`) ? { ...clip, gainDb, muted } : clip,
				),
				clips: track.clips.map((clip) =>
					targets.has(`music:${track.id}:${clip.id}`) ? { ...clip, gainDb, muted } : clip,
				),
			};
		}),
	};
}

/** 同步移动一个或多个片段（保留彼此之间的相对时间差）；单段支持跨未锁定轨拖动 */
export function moveClips(
	project: Project,
	selected: SelectedClip[],
	deltaSession: number,
	deltaOutput: number,
	targetTrackIdForSingle?: string,
): Project {
	if (selected.length === 0) return project;
	if (selected.length === 1 && targetTrackIdForSingle) {
		const only = selected[0];
		const fromTrack = project.tracks.find((t) => t.id === only.trackId);
		const toTrack = project.tracks.find((t) => t.id === targetTrackIdForSingle);
		if (!fromTrack || fromTrack.locked || !toTrack || toTrack.locked) return project;
		if (only.kind === "voice") {
			const clip = fromTrack.voiceClips.find((c) => c.id === only.clipId);
			if (!clip) return project;
			return moveClip(project, only.trackId, targetTrackIdForSingle, only.clipId, clip.start + deltaSession);
		}
		const clip = fromTrack.clips.find((c) => c.id === only.clipId);
		if (!clip) return project;
		const moved: Clip = { ...clip, start: Math.max(0, clip.start + deltaOutput) };
		const byStart = (a: Clip, b: Clip) => a.start - b.start;
		return {
			...project,
			tracks: project.tracks.map((track) => {
				if (track.id === only.trackId && track.id === targetTrackIdForSingle) {
					return { ...track, clips: track.clips.map((c) => (c.id === only.clipId ? moved : c)).sort(byStart) };
				}
				if (track.id === only.trackId) return { ...track, clips: track.clips.filter((c) => c.id !== only.clipId) };
				if (track.id === targetTrackIdForSingle) return { ...track, clips: [...track.clips, moved].sort(byStart) };
				return track;
			}),
		};
	}

	const targets = new Set(selected.map(clipKey));
	// 群体平移统一钳制偏移量，避免撞到 0 点后彼此错位
	let minVoiceDelta = deltaSession;
	let minMusicDelta = deltaOutput;
	for (const track of project.tracks) {
		if (track.locked) continue;
		for (const clip of track.voiceClips) {
			if (targets.has(`voice:${track.id}:${clip.id}`)) minVoiceDelta = Math.max(minVoiceDelta, -clip.start);
		}
		for (const clip of track.clips) {
			if (targets.has(`music:${track.id}:${clip.id}`)) minMusicDelta = Math.max(minMusicDelta, -clip.start);
		}
	}
	return {
		...project,
		tracks: project.tracks.map((track) => {
			if (track.locked) return track;
			return {
				...track,
				voiceClips: track.voiceClips
					.map((clip) => (targets.has(`voice:${track.id}:${clip.id}`) ? { ...clip, start: Math.max(0, clip.start + minVoiceDelta) } : clip))
					.sort((a, b) => a.start - b.start),
				clips: track.clips
					.map((clip) => (targets.has(`music:${track.id}:${clip.id}`) ? { ...clip, start: Math.max(0, clip.start + minMusicDelta) } : clip))
					.sort((a, b) => a.start - b.start),
			};
		}),
	};
}

function normalizeTrackSpeed(raw: number): number {
	if (!Number.isFinite(raw)) return 1;
	const clamped = Math.max(0.5, Math.min(2, raw));
	const rounded = Math.round(clamped * 100) / 100;
	return Math.abs(rounded - 1) < 0.005 ? 1 : rounded;
}

/** 调整整条未锁定音轨的播放/导出倍速（非破坏性）：按倍率等比缩放片段起止，保持连续片段零间隙，切回 1x 完全可逆 */
export function setTrackSpeed(project: Project, trackId: string, speed: number): Project {
	const next = normalizeTrackSpeed(speed);
	return {
		...project,
		tracks: project.tracks.map((track) => {
			if (track.id !== trackId || track.locked) return track;
			const prev = trackSpeed(track);
			if (Math.abs(prev - next) < 1e-4) return track;
			const ratio = prev / next;
			return {
				...track,
				speed: next,
				voiceClips: track.voiceClips.map((clip) => {
					const len = clipLength(clip, next);
					return {
						...clip,
						start: Math.max(0, clip.start * ratio),
						fadeIn: Math.min(clip.fadeIn, len / 2),
						fadeOut: Math.min(clip.fadeOut, len / 2),
					};
				}),
				clips: track.clips.map((clip) => {
					const len = Math.max(0, clip.sourceOut - clip.sourceIn) / next;
					return {
						...clip,
						start: Math.max(0, clip.start * ratio),
						fadeIn: Math.min(clip.fadeIn, len / 2),
						fadeOut: Math.min(clip.fadeOut, len / 2),
					};
				}),
			};
		}),
	};
}

/** 将同一倍速同步应用到全部含人声且未锁定的轨道（保持多人对话同步） */
export function setAllVoiceTracksSpeed(project: Project, speed: number): Project {
	let current = project;
	for (const track of project.tracks) {
		if (!track.locked && track.voiceClips.length > 0) {
			current = setTrackSpeed(current, track.id, speed);
		}
	}
	return current;
}

/** 汇集 0、片段起止、标记与结尾的成片时间，供 ↑ / ↓ 跳转切点 */
export function collectEditPoints(project: Project, timeline: Timeline): number[] {
	const raw = [0, timeline.outputDuration];
	for (const track of project.tracks) {
		const speed = trackSpeed(track);
		for (const clip of track.voiceClips) {
			raw.push(sessionToOutput(timeline, clip.start), sessionToOutput(timeline, clipEnd(clip, speed)));
		}
		for (const clip of track.clips) {
			raw.push(clip.start, musicClipEnd(clip, speed));
		}
	}
	for (const marker of project.markers ?? []) {
		raw.push(sessionToOutput(timeline, marker.time));
	}
	raw.sort((a, b) => a - b);
	const out: number[] = [];
	for (const point of raw) {
		if (point >= 0 && (out.length === 0 || point - out[out.length - 1] > 0.02)) out.push(point);
	}
	return out;
}

export function jumpEditPoint(points: number[], currentOutput: number, dir: -1 | 1): number {
	const eps = 0.05;
	if (dir > 0) return points.find((point) => point > currentOutput + eps) ?? currentOutput;
	for (let i = points.length - 1; i >= 0; i--) {
		if (points[i] < currentOutput - eps) return points[i];
	}
	return points[0] ?? 0;
}
