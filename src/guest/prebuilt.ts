// The prebuilt warm guest: a snapshot image/snapshot.mjs takes at build time
// of the VM a first visit would boot and warm itself (minutes), listed in
// manifest.json's `snapshots` (one per app base). A page without a saved
// guest of its own (snapcache.ts) downloads it and restores it instead.
//
// The download starts as early as the page can know it will be used
// (src/early.ts, before the app mounts and the guest's chunk loads): the manifest and the
// saved guest's meta first, then the snapshot in a worker
// (prebuilt-worker.ts: decoded as it arrives, then checked), and the
// preview pack into the preview's cache (previewpack.ts). boot() takes
// that download over (takeEarly()), or starts one itself.
//
// One tab runs a vmId: the download holds the lock kw-vm-<vmId> from before
// it starts, which the guest keeps while it runs; a second tab finds it
// taken and boots fresh. A snapshot that failed its checks or did not
// restore is not tried again in this browser (localStorage): the page then
// boots fresh, as without one.
import type { PrebuiltJob, PrebuiltReply } from "./prebuilt-worker.ts";
import { defaultImages, expectedDiskIds, fits, loadManifest, type GuestFit, type Manifest, type SnapshotEntry } from "./manifest.ts";
import { hold, type Release } from "./locks.ts";
import { seedPreviewCache } from "./previewpack.ts";
import * as snapcache from "./snapcache.ts";

/** What a fresh page runs by default (src/guest/index.ts): the early download matches on these. */
export const DEFAULT_PORT = 3030;
export const DEFAULT_MEMORY_MIB = 2048;
/** Guest CPUs where the page can run several: as many as the prebuilt guest has, whatever the host's cores. */
export const DEFAULT_CPUS = 4;

/** localStorage: the SHA-256 of a prebuilt snapshot that failed here. */
const FAILED = "unslidev:prebuilt-failed";

export interface PrebuiltTimings { download: number; check: number }

export interface Prebuilt {
	readonly entry: SnapshotEntry;
	/** When the download started (performance.now(): ms since the page's navigation). */
	readonly startedAt: number;
	/** The decoded snapshot, its size, SHA-256 and digest checked. Rejects on any failure (`network`: the fetch's). */
	readonly data: Promise<{ bytes: Uint8Array<ArrayBuffer>; ms: PrebuiltTimings }>;
	/** The kernel, downloaded and compiled beside the snapshot (else createKernel() does it after: ~300 ms); null if that failed. */
	readonly kernel: Promise<{ module: WebAssembly.Module; ms: number } | null>;
	/** The preview pack in the preview's cache: what happened, for the log (never rejects). */
	readonly seeded: Promise<string>;
	/** Compressed bytes so far, and the total. */
	onProgress(cb: (loaded: number, total: number) => void): void;
	/** The lock kw-vm-<vmId>: the guest that restores it holds it while it runs. */
	readonly lock: Release;
	/** Stop downloading and let go of the lock (for a guest that will not use it). */
	cancel(): void;
}

/** An error of the download itself (offline, a 404): not the snapshot's fault. */
export class PrebuiltNetworkError extends Error {}

export function failedHere(e: SnapshotEntry): boolean {
	try { return localStorage.getItem(FAILED) === e.sha256; } catch { return false; }
}

/** Remember that this snapshot does not work here: later visits boot fresh without downloading it. */
export function markFailed(e: SnapshotEntry) {
	try { localStorage.setItem(FAILED, e.sha256); } catch { /* tried again next time */ }
}

/** The manifest's prebuilt guest for `want` (its format: the entry's own, when `format` is null). */
export function findSnapshot(m: Manifest, want: Omit<GuestFit, "format"> & { format: number | null }): SnapshotEntry | null {
	return m.snapshots.find((s) => fits(s, { ...want, format: want.format ?? s.format })) ?? null;
}

/** Download, decode and check `entry`'s snapshot (in a worker), and seed its preview pack. */
export function downloadPrebuilt(entry: SnapshotEntry, manifestUrl: string, lock: Release): Prebuilt {
	const startedAt = performance.now();
	const progress = new Set<(loaded: number, total: number) => void>();
	const worker = new Worker(new URL("./prebuilt-worker.ts", import.meta.url), { type: "module", name: "unslidev-prebuilt" });
	let settled = false;
	const data = new Promise<{ bytes: Uint8Array<ArrayBuffer>; ms: PrebuiltTimings }>((resolve, reject) => {
		worker.onmessage = (e: MessageEvent<PrebuiltReply>) => {
			const m = e.data;
			if (m.t === "progress") { for (const cb of progress) cb(m.loaded, entry.size); return; }
			settled = true;
			worker.terminate();
			if (m.t === "done") resolve({ bytes: new Uint8Array(m.data), ms: m.ms });
			else reject(m.network ? new PrebuiltNetworkError(m.message) : new Error(m.message));
		};
		worker.onerror = (e) => { settled = true; worker.terminate(); reject(new PrebuiltNetworkError(`its worker failed (${e.message || "no message"})`)); };
	});
	data.catch(() => {});
	const job: PrebuiltJob = { url: new URL(entry.file, manifestUrl).href, size: entry.size, sha256: entry.sha256, bytes: entry.bytes, digest: entry.digest };
	worker.postMessage(job);
	const prefix = `${entry.appBase}vm/${entry.vmId}/${entry.port}`;
	const pack = entry.preview ? { url: new URL(entry.preview.file, manifestUrl).href, size: entry.preview.size, sha256: entry.preview.sha256 } : null;
	const seeded = seedPreviewCache(prefix, pack).catch((e: unknown) => `the preview pack was not used (${(e as Error)?.message ?? e})`);
	// As createKernel() compiles it for a worker kernel (smp: more than one CPU).
	const kernel = import("unkernel").then(async (u) => {
		const t = performance.now();
		const module = await u.loadKernelModule(u.bundledKernelUrl, { what: "kernel", smp: entry.cpus > 1 });
		return { module, ms: Math.round(performance.now() - t) };
	}).catch(() => null);
	return {
		entry, startedAt, data, seeded, kernel, lock,
		onProgress: (cb) => { progress.add(cb); },
		cancel() {
			if (!settled) { settled = true; worker.terminate(); }
			lock();
		},
	};
}

interface Early {
	manifestUrl: string;
	manifest: Manifest | null;
	prebuilt: Prebuilt | null;
}
let early: Promise<Early | null> | null = null;

/**
 * Start the prebuilt guest's download now, for the guest the page will
 * start with its defaults (createSlidevGuest() with no options): only when
 * the manifest has one for this app, no saved guest will be restored
 * instead, and no other tab runs it. Called once, from src/early.ts.
 */
export function prefetchPrebuilt(): void {
	early ??= (async (): Promise<Early> => {
		const { distroUrl, imageUrl, manifestUrl } = defaultImages();
		const [manifest, meta] = await Promise.all([loadManifest(manifestUrl), snapcache.loadMeta()]);
		const none = { manifestUrl, manifest, prebuilt: null };
		const disks = manifest && expectedDiskIds(manifest, [distroUrl, imageUrl], manifestUrl);
		if (!manifest || !disks) return none;
		const want = { appBase: import.meta.env.BASE_URL, port: DEFAULT_PORT, memoryMiB: DEFAULT_MEMORY_MIB, cpus: DEFAULT_CPUS, disks };
		const entry = findSnapshot(manifest, { ...want, format: null });
		if (!entry || failedHere(entry)) return none;
		// boot() restores the saved guest instead (the same test as its own).
		if (meta && fits(meta, { ...want, format: entry.format })) return none;
		const lock = await hold(`kw-vm-${entry.vmId}`, { ifAvailable: true });
		if (!lock) return none;
		return { manifestUrl, manifest, prebuilt: downloadPrebuilt(entry, manifestUrl, lock) };
	})().catch(() => null);
}

/** What prefetchPrebuilt() started, once (null: nothing, or for another manifest; its download is then cancelled). */
export async function takeEarly(manifestUrl: string): Promise<Early | null> {
	const e = early;
	early = null;
	const r = await e;
	if (r && r.manifestUrl !== manifestUrl) { r.prebuilt?.cancel(); return null; }
	return r;
}
