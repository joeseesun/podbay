import type { Project, Span, Timeline, Track } from "./api";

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
	track: number;
	index: number;
	start: number;
	end: number;
}

export function isVoice(track: Track): boolean {
	return track.kind === "voice" && track.asset !== null;
}

export function mergedWords(project: Project): MergedWord[] {
	const out: MergedWord[] = [];
	project.tracks.forEach((track, trackIndex) => {
		if (!isVoice(track)) return;
		track.words.forEach((word, index) => {
			out.push({
				track: trackIndex,
				index,
				start: track.offset + word.start,
				end: track.offset + Math.max(word.start, word.end),
			});
		});
	});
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
		tracks: project.tracks.map((track) => {
			if (!isVoice(track)) return track;
			let changed = false;
			const words = track.words.map((word) => {
				const start = track.offset + word.start;
				const end = track.offset + word.end;
				if (word.deleted && end > range.start && start < range.end) {
					changed = true;
					return { ...word, deleted: false };
				}
				return word;
			});
			return changed ? { ...track, words } : track;
		}),
	};
}

export function cutRanges(project: Project, ranges: Span[]): Project {
	return { ...project, manualCuts: mergeSpans([...project.manualCuts, ...ranges]) };
}

export function setWordsDeleted(project: Project, keys: Array<[number, number]>, deleted: boolean): Project {
	const byTrack = new Map<number, Set<number>>();
	for (const [track, index] of keys) {
		let set = byTrack.get(track);
		if (!set) {
			set = new Set();
			byTrack.set(track, set);
		}
		set.add(index);
	}
	return {
		...project,
		tracks: project.tracks.map((track, trackIndex) => {
			const set = byTrack.get(trackIndex);
			if (!set) return track;
			return {
				...track,
				words: track.words.map((word, index) => (set.has(index) ? { ...word, deleted } : word)),
			};
		}),
	};
}

export function contentEnd(project: Project, timeline: Timeline): number {
	let end = timeline.outputDuration;
	for (const track of project.tracks) {
		for (const clip of track.clips) end = Math.max(end, clip.start + (clip.sourceOut - clip.sourceIn));
	}
	return end;
}
