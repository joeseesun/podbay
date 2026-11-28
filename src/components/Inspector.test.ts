import { describe, expect, it } from "vitest";
import type { Clip, Track, VoiceClip } from "../lib/api";
import { tabFor } from "./Inspector";

const track = (voice: number, music: number) =>
	({ id: "t", name: "行", voiceClips: Array.from({ length: voice }, () => ({}) as VoiceClip), clips: Array.from({ length: music }, () => ({}) as Clip) }) as unknown as Track;

describe("tabFor", () => {
	it("routes each selection to its task tab", () => {
		expect(tabFor({ kind: "review" }, false)).toBe("edit");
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
