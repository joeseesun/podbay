import type { Project, Span, Take, Timeline, Track, VoiceClip } from "./api";

export function outputToSession(timeline: Timeline, output: number): number {
	const segments = timeline.segments;
	let lo = 0;
	let hi = segments.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		const segment = segments[mid];
		if (segment.outputStart + (segment.sessionEnd - segment.sessionStart) <= output) lo = mid + 1;
		else hi = mid;
	}
	const segment = segments[lo];
	if (segment) return segment.sessionStart + Math.max(0, output - segment.outputStart);
	const last = segments[segments.length - 1];
	if (!last) return output;
	return last.sessionEnd + (output - (last.outputStart + last.sessionEnd - last.sessionStart));
}

export function sessionToOutput(timeline: Timeline, session: number): number {
	const segments = timeline.segments;
	let lo = 0;
	let hi = segments.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (segments[mid].sessionEnd <= session) lo = mid + 1;
		else hi = mid;
	}
	const segment = segments[lo];
	if (!segment) {
		if (segments.length === 0) return session;
		return timeline.voiceDuration;
	}
	if (session >= segment.sessionStart) return segment.outputStart + (session - segment.sessionStart);
	return segment.outputStart;
}

export function isRemoved(timeline: Timeline, session: number): boolean {
	return timeline.removed.some((span) => session >= span.start && session < span.end);
}

/** The session stretches that play during output seconds [from, to). */
export function outputRangeToSession(timeline: Timeline, from: number, to: number): Span[] {
	const pieces: Span[] = [];
	for (const segment of timeline.segments) {
		const length = segment.sessionEnd - segment.sessionStart;
		const a = Math.max(from, segment.outputStart);
		const b = Math.min(to, segment.outputStart + length);
		if (b > a) {
			pieces.push({
				start: segment.sessionStart + (a - segment.outputStart),
				end: segment.sessionStart + (b - segment.outputStart),
			});
		}
	}
	if (timeline.segments.length === 0 && to > from) pieces.push({ start: from, end: to });
	return pieces;
}

export interface MergedWord {
	/** 所在行（说话人） */
	track: number;
	/** 字所属的录音；[take, index] 是字的身份 */
	take: number;
	index: number;
	start: number;
	end: number;
}

/** 人声行（不论有没有内容） */
/** 有录音片段的行（任何一行都能放录音，也能放音乐） */
export function isVoice(track: Track): boolean {
	return track.voiceClips.length > 0;
}

export interface Placement {
	track: Track;
	trackIndex: number;
	clip: VoiceClip;
	take: Take;
	takeIndex: number;
}

/** 所有人声片段与它们的录音文件，按行、行内顺序。找不到文件的片段跳过 */
export function placements(project: Project): Placement[] {
	const byId = new Map(project.takes.map((take, index) => [take.id, index]));
	const out: Placement[] = [];
	project.tracks.forEach((track, trackIndex) => {
		for (const clip of track.voiceClips) {
			const takeIndex = byId.get(clip.take);
			if (takeIndex === undefined) continue;
			out.push({ track, trackIndex, clip, take: project.takes[takeIndex], takeIndex });
		}
	});
	return out;
}

export function trackSpeed(track: Pick<Track, "speed"> | undefined | null): number {
	const raw = track?.speed;
	if (typeof raw !== "number" || !Number.isFinite(raw)) return 1;
	const clamped = Math.max(0.5, Math.min(2, raw));
	const rounded = Math.round(clamped * 100) / 100;
	return Math.abs(rounded - 1) < 0.005 ? 1 : rounded;
}

/** 文件内时间 → 录音时间的平移量（仅 1x 下有效，变速片段用 clip.start + (source - sourceIn) / speed） */
export function clipShift(clip: VoiceClip): number {
	return clip.start - clip.sourceIn;
}

export function clipLength(clip: Pick<VoiceClip, "sourceIn" | "sourceOut">, speed = 1): number {
	return Math.max(0, clip.sourceOut - clip.sourceIn) / Math.max(0.25, speed);
}

export function clipEnd(clip: VoiceClip, speed = 1): number {
	return clip.start + clipLength(clip, speed);
}

export function musicClipEnd(clip: { start: number; sourceIn: number; sourceOut: number }, speed = 1): number {
	return clip.start + Math.max(0, clip.sourceOut - clip.sourceIn) / Math.max(0.25, speed);
}

/** 录音文件整体放在录音时间轴的哪里（第一个片段的平移量）；没放上时间线返回 null */
export function takeShift(project: Project, takeId: string): number | null {
	const placed = placements(project).find((item) => item.take.id === takeId);
	return placed ? clipShift(placed.clip) : null;
}

/** 录音所在的行 */
export function takeTrack(project: Project, takeId: string): Track | undefined {
	return project.tracks.find((track) => track.voiceClips.some((clip) => clip.take === takeId));
}

/** 合并字 → 它在录音里的那个字 */
export function wordOf(project: Project, word: { take: number; index: number }) {
	return project.takes[word.take].words[word.index];
}

/** 与后端 timeline::merged_words 一致：片段只截取 [sourceIn, sourceOut) 内的字并按轨道倍速换算到时间轴 */
export function mergedWords(project: Project): MergedWord[] {
	const out: MergedWord[] = [];
	for (const { clip, take, takeIndex, track, trackIndex } of placements(project)) {
		const speed = trackSpeed(track);
		take.words.forEach((word, index) => {
			if (word.start < clip.sourceIn || word.start >= clip.sourceOut) return;
			out.push({
				track: trackIndex,
				take: takeIndex,
				index,
				start: clip.start + (word.start - clip.sourceIn) / speed,
				end: clip.start + (Math.min(Math.max(word.start, word.end), clip.sourceOut) - clip.sourceIn) / speed,
			});
		});
	}
	out.sort((a, b) => a.start - b.start || a.track - b.track);
	return out;
}

export function mergeSpans(spans: Span[]): Span[] {
	const sorted = spans.filter((span) => span.end > span.start).sort((a, b) => a.start - b.start);
	const out: Span[] = [];
	for (const span of sorted) {
		const last = out[out.length - 1];
		if (last && span.start <= last.end + 1e-6) last.end = Math.max(last.end, span.end);
		else out.push({ ...span });
	}
	return out;
}

export function subtractSpan(spans: Span[], cut: Span): Span[] {
	const out: Span[] = [];
	for (const span of spans) {
		if (span.end <= cut.start || span.start >= cut.end) {
			out.push(span);
			continue;
		}
		if (span.start < cut.start) out.push({ start: span.start, end: cut.start });
		if (span.end > cut.end) out.push({ start: cut.end, end: span.end });
	}
	return out;
}

/** Undo every cut inside a session range: manual cuts are trimmed away and
 * deleted words come back. */
export function restoreRange(project: Project, range: Span): Project {
	return {
		...project,
		manualCuts: subtractSpan(project.manualCuts, range),
		takes: project.takes.map((take) => {
			const shift = takeShift(project, take.id);
			if (shift === null) return take;
			let changed = false;
			const words = take.words.map((word) => {
				const start = shift + word.start;
				const end = shift + word.end;
				if (word.deleted && end > range.start && start < range.end) {
					changed = true;
					return { ...word, deleted: false };
				}
				return word;
			});
			return changed ? { ...take, words } : take;
		}),
	};
}

export function cutRanges(project: Project, ranges: Span[]): Project {
	return { ...project, manualCuts: mergeSpans([...project.manualCuts, ...ranges]) };
}

/** keys 为 [录音序号, 字序号] */
export function setWordsDeleted(project: Project, keys: Array<[number, number]>, deleted: boolean): Project {
	const byTake = new Map<number, Set<number>>();
	for (const [take, index] of keys) {
		let set = byTake.get(take);
		if (!set) {
			set = new Set();
			byTake.set(take, set);
		}
		set.add(index);
	}
	return {
		...project,
		takes: project.takes.map((take, takeIndex) => {
			const set = byTake.get(takeIndex);
			if (!set) return take;
			return {
				...take,
				words: take.words.map((word, index) => (set.has(index) ? { ...word, deleted } : word)),
			};
		}),
	};
}

export function contentEnd(project: Project, timeline: Timeline): number {
	let end = timeline.outputDuration;
	for (const track of project.tracks) {
		const speed = trackSpeed(track);
		for (const clip of track.voiceClips) end = Math.max(end, clipEnd(clip, speed));
		for (const clip of track.clips) end = Math.max(end, musicClipEnd(clip, speed));
	}
	return end;
}
