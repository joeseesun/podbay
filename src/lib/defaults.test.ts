import { describe, expect, it } from "vitest";
import type { Project, Settings } from "./api";
import { FALLBACK_DEFAULTS, processingDefaults, rememberDefaults } from "./defaults";
import { blankTrack } from "./tracks";

const empty = { tracks: [] } as unknown as Project;

describe("默认处理", () => {
	it("new tracks copy the remembered defaults", () => {
		rememberDefaults({ defaults: { ...FALLBACK_DEFAULTS, useEnhanced: true, duckDb: -20, enhance: { ...FALLBACK_DEFAULTS.enhance, timbre: "warm" } } } as Settings);
		const track = blankTrack(empty, "t1");
		expect(track.useEnhanced).toBe(true);
		expect(track.duckDb).toBe(-20);
		expect(track.enhance.timbre).toBe("warm");
		rememberDefaults({ defaults: FALLBACK_DEFAULTS } as Settings);
		// 出厂默认保留原声：不自动美化、成片用原声
		expect(processingDefaults().useEnhanced).toBe(false);
		expect(processingDefaults().autoEnhance).toBe(false);
	});

	it("old settings without defaults keep the fallback", () => {
		rememberDefaults({} as Settings);
		expect(processingDefaults().autoTranscribe).toBe(true);
	});
});
