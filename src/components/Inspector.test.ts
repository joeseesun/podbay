import { describe, expect, it } from "vitest";
import type { Clip, Track, VoiceClip } from "../lib/api";
import { relevant, tabFor } from "./Inspector";

const track = (voice: number, music: number) =>
	({ id: "t", name: "行", voiceClips: Array.from({ length: voice }, () => ({}) as VoiceClip), clips: Array.from({ length: music }, () => ({}) as Clip) }) as unknown as Track;

describe("tabFor", () => {
	it("routes each selection to its task tab", () => {
		expect(tabFor({ kind: "review" }, false)).toBe("edit");
		expect(tabFor({ kind: "multiClips", clips: [], voiceCount: 2, musicCount: 0 }, false)).toBe("edit");
		expect(tabFor({ kind: "music", track: track(0, 1), clip: {} as Clip }, false)).toBe("music");
		expect(tabFor({ kind: "voiceClip", track: track(1, 0), clip: {} as VoiceClip, take: {} as never }, false)).toBe("edit");
		expect(tabFor({ kind: "row", track: track(2, 0) }, false)).toBe("sound");
		expect(tabFor({ kind: "row", track: track(0, 3) }, false)).toBe("music");
	});

	it("text selection wins, and nothing selected keeps the current tab", () => {
		expect(tabFor({ kind: "row", track: track(1, 0) }, true)).toBe("edit");
		expect(tabFor({ kind: "episode" }, false)).toBeNull();
	});
});

describe("relevant", () => {
	it("keeps row selection scoped to sound so edit and music stay accessible", () => {
		const voiceRow = { kind: "row" as const, track: track(2, 0) };
		expect(relevant(voiceRow, "sound")).toBe(true);
		expect(relevant(voiceRow, "edit")).toBe(false);
		expect(relevant(voiceRow, "music")).toBe(false);

		const musicRow = { kind: "row" as const, track: track(0, 2) };
		expect(relevant(musicRow, "music")).toBe(false);
		expect(relevant(musicRow, "edit")).toBe(false);
	});

	it("scopes clip and multi-clip contexts to their owning tabs", () => {
		const voiceClip = { kind: "voiceClip" as const, track: track(1, 0), clip: {} as VoiceClip, take: {} as never };
		expect(relevant(voiceClip, "edit")).toBe(true);
		expect(relevant(voiceClip, "sound")).toBe(true);
		expect(relevant(voiceClip, "music")).toBe(false);

		const multi = { kind: "multiClips" as const, clips: [], voiceCount: 2, musicCount: 0 };
		expect(relevant(multi, "edit")).toBe(true);
		expect(relevant(multi, "sound")).toBe(false);
		expect(relevant(multi, "music")).toBe(false);

		const musicClip = { kind: "music" as const, track: track(0, 1), clip: {} as Clip };
		expect(relevant(musicClip, "music")).toBe(true);
		expect(relevant(musicClip, "edit")).toBe(false);
		expect(relevant(musicClip, "sound")).toBe(false);
	});
});
