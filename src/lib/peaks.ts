import { api } from "./api";

const cache = new Map<string, Int8Array>();
const pending = new Map<string, Promise<Int8Array>>();
const listeners = new Set<() => void>();

export const PEAKS_PER_SECOND = 200;

export function peaksFor(projectId: string, asset: string): Int8Array | undefined {
	const key = `${projectId}/${asset}`;
	const hit = cache.get(key);
	if (hit) return hit;
	if (!pending.has(key)) {
		const request = api
			.assetPeaks(projectId, asset)
			.then((buffer) => {
				const peaks = new Int8Array(buffer);
				cache.set(key, peaks);
				pending.delete(key);
				for (const listener of listeners) listener();
				return peaks;
			})
			.catch((error) => {
				pending.delete(key);
				console.error("peaks", asset, error);
				return new Int8Array();
			});
		pending.set(key, request);
	}
	return undefined;
}

export function onPeaks(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
