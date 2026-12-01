// The guest runtime: Slidev's dev server inside an unkernel VM (Alpine
// aarch64 user space on a Linux kernel compiled to wasm), in a Web Worker
// with several CPUs.
//
// Disks: the distro (/dev/wda, alpine.erofs) and the Slidev runtime image
// (/dev/wdb, slidev.erofs: /node, /lib, /app with @slidev/cli), both over
// HTTP, read-only. The image is mounted at /opt/slidev, and /work is an
// overlay (lower /opt/slidev/app, upper in the guest's RAM-backed root)
// where slides.md lives: Slidev's watcher sees each writeSlides().
//
// The preview: Slidev runs with --base /vm/<vmId>/<port>/, the very path the
// page's service worker (public/vm-sw.js) answers by relaying to this page,
// which calls vm.fetch() (preview.ts); WebSockets (Vite's HMR) go through
// the shim public/vm-ws.js and vm.connect() (preview-ws.ts). With the base
// matching the URL, Slidev's history router, its assets and the HMR socket
// all live under the prefix and need no rewriting.
//
// Slidev runs in a session of its own (setsid), logging to /tmp/slidev.log,
// which `tail -f` streams to onLog: it does not hang on a vsock session, so
// it survives a snapshot. Once the preview has loaded once (Vite has
// transformed every module), the VM is saved to IndexedDB (snapcache.ts);
// the next start() restores that instead of booting, which turns minutes
// into seconds. A first visit, with no saved guest, restores the prebuilt
// one from the manifest instead (prebuilt.ts), and saves that one the same
// way once its preview has loaded. A restore that fails falls back to a
// fresh boot.
import { checkSupport, createKernel, decodeSnapshot, encodeSnapshot, webCpuBlocker, type BootProgress, type CreateKernelOptions, type KernelSnapshot, type Subprocess, type WorkerKernel } from "unkernel";
import type { GuestPhase, GuestStatus, GuestTerminal, ProjectFiles, SlidevGuest } from "./types.ts";
import { createGuestFiles } from "./files.ts";
import { ENTRY, projectPath, restartsSlidev, within } from "../project/paths.ts";
import { toBytes } from "../project/hash.ts";
import { newVmId, servePreview, type PreviewServer } from "./preview.ts";
import * as diskcache from "./diskcache.ts";
import * as snapcache from "./snapcache.ts";
import { hold, type Release } from "./locks.ts";
import { serviceWorker, swSupported } from "./sw.ts";
import { defaultImages, fits, loadManifest, manifestKey, matchSnapshot, type Manifest, type SnapshotEntry } from "./manifest.ts";
import { DEFAULT_CPUS, DEFAULT_MEMORY_MIB, DEFAULT_PORT, downloadPrebuilt, failedHere, markFailed, PrebuiltNetworkError, takeEarly, type Prebuilt } from "./prebuilt.ts";

export type * from "./types.ts";
export { manifestKey };

export interface SlidevGuestOptions {
	/** The Alpine distro image (default "/images/alpine.erofs", relative to the page). */
	distroUrl?: string;
	/** The Slidev runtime image (default "/images/slidev.erofs"). */
	imageUrl?: string;
	/** Guest memory in MiB (default 2048; smaller sizes are tried if it cannot be allocated). */
	memoryMiB?: number;
	/** Guest CPUs (default 4 where the page can run several, as the prebuilt guest has: a restore needs its exact count). */
	cpus?: number;
	/** Slidev's port in the guest (default 3030). */
	port?: number;
	/** Fetch the whole runtime image up front in one request (HTTP-cacheable) instead of lazily by range. Default true. */
	prefetchImage?: boolean;
	/**
	 * Save the warm VM in IndexedDB once the preview has loaded, and restore it
	 * on the next start(). Default true. "fresh": ignore and drop a saved one.
	 */
	cache?: boolean | "fresh";
	/** Without a saved guest, restore the manifest's prebuilt one (prebuilt.ts) if it fits. Default true; never with `cache` false or "fresh". */
	prebuilt?: boolean;
	/** Extra flags for Slidev's Node (before the script: V8 flags too), for experiments. */
	nodeOptions?: string;
}

const WORK = "/work";
const LOG = "/tmp/slidev.log";
const EXIT_MARK = "[slidev exited: ";
/**
 * What Slidev logs when it restarts its server in place: a headmatter field
 * it restarts on (theme, fonts, mdc...), or a setup or config file.
 */
const RESTART_LINE = /restarting on config change|changed, restarting|added, restarting/;
/** After a restore's sync changed the headmatter (or a setup file), how long Slidev has to say it restarts. */
const RESTART_NOTICE_MS = 10_000;
/** Bump when the commands, mounts or flags of a fresh boot change: older saves are ignored. */
// 2: PR #6's restore path (manifest-keyed disks, full digest).
// 3: Slidev starts with the project synced in and its standard folders made (files.ts).
const SNAP_FORMAT = 3;
const PATH = "/opt/slidev/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

/** A guest restored from the prebuilt snapshot. */
interface PrebuiltRun { entry: SnapshotEntry; seeded: Promise<string> }

/** A saved guest could not be used: boot fresh. */
class RestoreFailed extends Error {}
/** The disk bytes the guest got are not the images' (manifest.json): boot again, past the HTTP cache. */
class ImageCorrupt extends Error {}

/** A disk image as the kernel gets it (resolveDisks()). */
interface Disk {
	name: string;
	/** What the kernel reads: the network URL, or the disk cache's. */
	url: string;
	size: number;
	/** The ETag (or Last-Modified) the kernel will see: part of its disk identity. */
	validator: string;
	/** What the saved guest is keyed on: the SHA-256 when the manifest has it. */
	id: string;
	/** What to check in the guest (md5), or null: unknown, or checked already (cached). */
	want: { size: number; md5: string } | null;
	/** The manifest's SHA-256 when it describes these bytes. */
	sha: string | null;
	/** Read from the disk cache: its SHA-256 was checked when it was stored. */
	cached: boolean;
}

/**
 * Give a saved guest's disks the identity unkernel builds for them now
 * (HttpBase: "<url> <size> <validator>", as "base <that>" in the image's
 * identity and in the distro's stamp). Only for disks keyed on their SHA-256: the same bytes
 * under another URL or ETag (a deploy, the disk cache).
 */
function rebaseDisks(snap: KernelSnapshot, disks: Disk[]) {
	disks.forEach((d, i) => {
		const s = snap.disks[i];
		if (!s || !d.sha) return;
		// The image: identity "base <id>". The distro: its identity is its content, its stamp "base <id>".
		const based = [s.identity, s.stamp].find((v) => v?.startsWith("base "));
		const old = based?.slice(5);
		const now = `${d.url} ${d.size} ${d.validator}`;
		if (!old || old === now) return;
		const swap = (v: string) => v.split(old).join(now);
		s.name = swap(s.name);
		s.identity = swap(s.identity);
		if (s.stamp !== undefined) s.stamp = swap(s.stamp);
	});
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const mib = (n: number) => `${(n / 2 ** 20).toFixed(0)} MiB`;

/** slides.md's headmatter (its first frontmatter block), as text: what Slidev's config comes from. */
function headmatter(md: string): string {
	const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(md.replace(/^\uFEFF/, ""));
	return m ? m[1]! : "";
}

export function createSlidevGuest(opts: SlidevGuestOptions = {}): SlidevGuest {
	const port = opts.port ?? DEFAULT_PORT;
	let vmId = newVmId();
	const base = () => `${import.meta.env.BASE_URL}vm/${vmId}/${port}/`;
	const statusCbs = new Set<(s: GuestStatus) => void>();
	const logCbs = new Set<(t: string) => void>();
	let status: GuestStatus = { phase: "idle", message: "Not started", elapsedMs: 0 };
	let t0 = 0;
	let vm: WorkerKernel | null = null;
	let tail: Subprocess | null = null;
	let preview: PreviewServer | null = null;
	let starting: Promise<void> | null = null;
	let stopped = false;
	/** Set from the log stream when Slidev's wrapper reports its exit. */
	let slidevExit: string | null = null;
	/** How many times Slidev has logged a restart of its server (RESTART_LINE). */
	let restartMarks = 0;
	/** Set by verifyDisks() when the disk bytes are wrong: waitForServer() gives up at once. */
	let diskProblem: string | null = null;
	let cacheMode = opts.cache ?? true;
	/** Marks the running guest's images as used (diskcache.touch()) every hour. */
	let touchTimer: ReturnType<typeof setInterval> | undefined;
	/** The shared locks on this guest's images (diskcache.holdDisk()), by SHA-256: held until teardown(). */
	const diskLocks = new Map<string, Promise<Release>>();
	/** The lock "kw-vm-<vmId>" of the guest this page runs (or restores): held until teardown(). */
	let vmLock: Release | null = null;

	let mounted = false;
	/** The project as the page last gave it (start(), writes, removes, renames): what a boot syncs into /work. */
	let project = new Map<string, Uint8Array>();
	/** A terminal was opened: the guest's state is the user's now, so it is not saved as the warm VM. */
	let terminalUsed = false;
	let restarting: Promise<void> | null = null;
	/** A snapshot being taken: a terminal waits for it, so its shell is never in the warm VM. */
	let snapshotting: Promise<unknown> | null = null;
	/** The prebuilt guest failed in this start(): its retries boot fresh. */
	let prebuiltFailed = false;

	const set = (phase: GuestPhase, message: string, extra: Partial<GuestStatus> = {}) => {
		status = { phase, message, elapsedMs: t0 ? Math.round(performance.now() - t0) : 0, ...extra };
		for (const cb of statusCbs) { try { cb(status); } catch (e) { console.error(e); } }
	};
	const log = (text: string) => {
		for (const cb of logCbs) { try { cb(text); } catch (e) { console.error(e); } }
	};
	const hostLog = (msg: string) => log(`${msg}\n`);

	async function sh(cmd: string, input?: string | Uint8Array) {
		if (!vm) throw new Error("the guest is not running");
		return vm.exec("sh", ["-c", cmd], { user: "root", cwd: "/", input });
	}

	async function mustSh(what: string, cmd: string, input?: string | Uint8Array) {
		const r = await sh(cmd, input);
		if (r.exitCode !== 0) throw new Error(`${what} failed (exit ${r.exitCode ?? `signal ${r.signal}`}): ${(r.stderr || r.stdout).trim()}`);
		return r;
	}

	const files = createGuestFiles({
		exec: ((file: string, args: string[], o?: object) => {
			if (!vm) return Promise.reject(new Error("the guest is not running"));
			return vm.exec(file, args, o as never);
		}) as Parameters<typeof createGuestFiles>[0]["exec"],
		spawn: (file, args) => {
			if (!vm) return Promise.reject(new Error("the guest is not running"));
			return vm.spawn(file, args, { pty: false, user: "root", cwd: WORK });
		},
		state: () => (mounted && vm ? "up" : starting ? "waiting" : "off"),
		log: hostLog,
		onWritten: (p) => { if (restartsSlidev(p) && status.phase === "ready") void whileRestarting(waitAfterRestart); },
	});

	/** Stream /tmp/slidev.log to onLog (from its start, or only what comes from now: a restored guest). */
	async function followLog(kernel: WorkerKernel, fromStart: boolean) {
		const child = await kernel.spawn("tail", ["-n", fromStart ? "+1" : "0", "-f", LOG], { pty: false, user: "root" });
		tail = child;
		const pump = async (s: ReadableStream<Uint8Array>, scan: boolean) => {
			const dec = new TextDecoder();
			const reader = s.getReader();
			let partial = "";
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				const text = dec.decode(value, { stream: true });
				if (scan) {
					const at = text.indexOf(EXIT_MARK);
					if (at >= 0) {
						slidevExit = text.slice(at + EXIT_MARK.length).split("]")[0] ?? "?";
						if (!stopped && status.phase === "ready" && !restarting) set("error", "Slidev stopped", { error: `slidev exited (${slidevExit}); see the log` });
					}
					// Whole lines only: a chunk can end inside one.
					const lines = (partial + text).split("\n");
					partial = lines.pop()!.slice(-256);
					if (lines.some((l) => RESTART_LINE.test(l))) {
						restartMarks++;
						// A change Slidev restarts on (the headmatter's theme, say): the preview is down until it is back.
						if (!stopped && status.phase === "ready" && !restarting) void whileRestarting(waitAfterRestart);
					}
				}
				log(text);
			}
		};
		void pump(child.stdout, true).catch(() => {});
		void pump(child.stderr, false).catch(() => {});
	}

	/** Wait until Slidev answers its base. */
	async function waitForServer(kernel: WorkerKernel, limitMs: number, onSlow?: () => void) {
		const until = performance.now() + limitMs;
		let tries = 0;
		for (;;) {
			if (stopped) throw new Error("stopped");
			if (diskProblem) throw new ImageCorrupt(diskProblem);
			if (slidevExit) throw new Error(`Slidev exited before it was ready (${slidevExit}); see the log`);
			try {
				const res = await kernel.fetch(`http://localhost:${port}${base()}`, { signal: AbortSignal.timeout(15000) });
				await res.body?.cancel();
				if (res.ok) return;
			} catch { /* not listening yet */ }
			if (performance.now() > until) throw new Error(`Slidev did not answer within ${Math.round(limitMs / 1000)} s`);
			if (++tries === 3) onSlow?.();
			await sleep(tries < 20 ? 250 : 1000);
		}
	}

	/** Wait until the server Slidev is closing stops answering (at most `limitMs`): a restart closes it before the new one listens. */
	async function waitServerDown(kernel: WorkerKernel, limitMs: number) {
		const until = performance.now() + limitMs;
		while (performance.now() < until && !stopped) {
			try {
				const res = await kernel.fetch(`http://localhost:${port}${base()}`, { signal: AbortSignal.timeout(2000) });
				await res.body?.cancel();
				if (!res.ok) return;
			} catch {
				return;
			}
			await sleep(200);
		}
	}

	/**
	 * After a restore's sync: when the synced headmatter (or a setup or
	 * config file) differs from the saved guest's, Slidev restarts its server
	 * on it. Wait for that restart, if it comes, so Ready never points the
	 * preview at a server that is closing.
	 */
	async function settleAfterSync(kernel: WorkerKernel, marks: number, maybe: boolean) {
		if (!maybe) return;
		const until = performance.now() + RESTART_NOTICE_MS;
		while (restartMarks === marks && performance.now() < until && !stopped) await sleep(100);
		if (restartMarks === marks) return;
		hostLog("[guest] Slidev restarts on the synced deck's config: waiting for it");
		await waitServerDown(kernel, 10_000);
		await waitForServer(kernel, 3 * 60_000);
	}

	/**
	 * Where the kernel reads each image, and what it should hold. The
	 * manifest describes an image only if its URL, query included, is the
	 * manifest's own neighbour of that name (an explicit ?distro= or ?image=
	 * elsewhere, or with a query of its own, is not the image the manifest
	 * lists). An image the manifest describes, by SHA-256, and that the disk
	 * cache (diskcache.ts) serves comes from there, already checked; this
	 * guest holds its lock (diskcache.holdDisk()) from before the lookup until
	 * it stops, so no prune() drops it meanwhile. Otherwise from its network
	 * URL (with `bust` added: past the HTTP cache), probed for its size and
	 * validator, and checked in the guest (md5).
	 */
	async function resolveDisks(urls: string[], m: Manifest | null, manifestUrl: string, bust: (u: string) => string, useCache: boolean): Promise<Disk[]> {
		if (!m) hostLog("[guest] no images manifest: the disk bytes are not checked");
		return Promise.all(urls.map(async (asked): Promise<Disk> => {
			const req = new URL(asked);
			req.hash = "";
			const rel = manifestKey(req.href, m?.images ?? null, manifestUrl) ?? "";
			const name = rel || req.pathname.split("/").pop() || asked;
			const e = rel && m ? m.images[rel] : undefined;
			const sha = e?.sha256;
			const net = bust(req.href);
			if (sha && !diskLocks.has(sha)) diskLocks.set(sha, diskcache.holdDisk(sha));
			if (sha) await diskLocks.get(sha);
			const cached = useCache && e && sha ? await diskcache.cachedUrl(sha, name, net, e.size) : null;
			if (cached && e) return { name, url: cached, size: e.size, validator: `"${sha}"`, id: `${name}#sha256:${sha}`, want: null, sha: sha!, cached: true };
			let size: number, validator: string;
			try {
				// As unkernel's HttpBase.open() probes it (a ranged GET past the HTTP cache), so that both see
				// the same validator: a HEAD may get another ETag (a server that compresses, a CDN).
				const r = await fetch(net, { headers: { range: "bytes=0-0" }, cache: "no-cache" });
				await r.body?.cancel();
				if (!r.ok) throw new Error(`HTTP ${r.status}`);
				size = Number(/\/(\d+)\s*$/.exec(r.headers.get("content-range") ?? "")?.[1] ?? (r.status === 200 ? r.headers.get("content-length") : 0)) || 0;
				validator = r.headers.get("etag") ?? r.headers.get("last-modified") ?? "";
			} catch (err) {
				throw new Error(`The disk image ${req.pathname} is not reachable (${(err as Error)?.message ?? err})`);
			}
			let want = e ?? null;
			if (e && e.size !== size) { hostLog(`[guest] manifest.json says ${name} has ${e.size} bytes, the server ${size}: not checked (rebuild the manifest)`); want = null; }
			// Keyed on the content where the manifest knows it: a deploy (a new ETag) keeps the saved guest.
			const id = want && sha ? `${name}#sha256:${sha}` : `${req.pathname}${req.search}#${validator}#${size}`;
			return { name, url: net, size, validator, id, want, sha: want ? sha ?? null : null, cached: false };
		}));
	}

	/**
	 * Check the bytes the guest reads from /dev/wda and /dev/wdb against the
	 * manifest (md5sum in the guest, about 1.5 s; it also leaves the image in
	 * the guest's page cache). The problem, or null when they match.
	 */
	async function verifyDisks(k: WorkerKernel, want: Array<{ size: number; md5: string } | null>): Promise<string | null> {
		const devs = ["/dev/wda", "/dev/wdb"].filter((_, i) => want[i]);
		if (!devs.length) return null;
		try {
			const t = performance.now();
			const r = await k.exec("md5sum", devs, { user: "root" });
			const got = new Map(r.stdout.trim().split("\n").map((l) => { const [h, d] = l.trim().split(/\s+/); return [d, h] as const; }));
			const bad = ["/dev/wda", "/dev/wdb"].flatMap((d, i) => want[i] && got.get(d) !== want[i]!.md5 ? [`${d} is ${got.get(d) ?? "unreadable"}, not ${want[i]!.md5}`] : []);
			if (bad.length) return (diskProblem = `the disk images arrived damaged: ${bad.join("; ")}`);
			hostLog(`[guest] disk images verified (md5, ${Math.round(performance.now() - t)} ms)`);
			return null;
		} catch (e) {
			// Not evidence of damage (the guest may be stopping): say so, and go on.
			hostLog(`[guest] the disk images could not be checked (${(e as Error)?.message ?? e})`);
			return null;
		}
	}

	/** Start Slidev in a session of its own (stdin /dev/null, output to the log): nothing ties it to a vsock connection. */
	async function launchSlidev() {
		const args = ["node_modules/@slidev/cli/bin/slidev.mjs", "slides.md", "--port", String(port), "--bind", "127.0.0.1", "--base", base(), "--log", "info"];
		slidevExit = null;
		await mustSh("starting Slidev", [
			`cd ${WORK}`,
			// NODE_ENV is part of Vite's deps-cache hash, and NODE_COMPILE_CACHE is where the image keeps
			// Node's code cache: both as the build's warm-up run had them (image/warm.mjs).
			`export LD_LIBRARY_PATH=/opt/slidev/lib PATH=${PATH} NODE_ENV=development NO_COLOR=1 HOME=/root NODE_COMPILE_CACHE=${WORK}/.cache/node`,
			`setsid sh -c ${q(`node ${[...(opts.nodeOptions?.split(/\s+/).filter(Boolean) ?? []), ...args].map(q).join(" ")}; echo "${EXIT_MARK}$?]"`)} </dev/null >>${LOG} 2>&1 &`,
		].join("\n"));
	}

	/**
	 * Wait for the prebuilt guest's download (prebuilt.ts: decoded and
	 * checked in a worker), and restore it. Its lock is the guest's from here.
	 * Null when it cannot be used, for whatever reason: boot fresh.
	 */
	async function restorePrebuilt(pre: Prebuilt, disks: Disk[], kernelOpts: CreateKernelOptions): Promise<{ kernel: WorkerKernel; prebuilt: PrebuiltRun } | null> {
		const { entry } = pre;
		vmLock = pre.lock;
		let downloading = true;
		try {
			const tw = performance.now();
			const total = mib(entry.size);
			set("booting", `Downloading the warm guest (0 of ${total})`, { progress: 0 });
			pre.onProgress((loaded, size) => {
				if (downloading && !stopped) set("booting", `Downloading the warm guest (${(loaded / 2 ** 20).toFixed(0)} of ${total})`, { progress: loaded / size });
			});
			const [{ bytes, ms }, kernelModule] = await Promise.all([pre.data, pre.kernel]);
			downloading = false;
			if (stopped) throw new Error("stopped");
			const tr = performance.now();
			set("booting", `Restoring the warm guest (${mib(bytes.byteLength)})`);
			const snap = decodeSnapshot(bytes); // copies the memory out: `bytes` go once this returns
			rebaseDisks(snap, disks);
			let compiled = kernelModule ? `; the kernel compiled beside the download in ${kernelModule.ms} ms` : "";
			const onProgress = (p: BootProgress) => { if (p.stage === "compiled") compiled = `, of which the kernel's download and compile ${Math.round(p.ms)} ms`; };
			const kernel = await createKernel({
				...kernelOpts, ...(kernelModule ? { kernel: kernelModule.module } : {}), worker: true, restore: snap, transferRestore: true, onProgress,
			}) as WorkerKernel;
			hostLog(`[guest] restored the prebuilt guest (${mib(entry.size)} download, ${mib(bytes.byteLength)} snapshot): its download started ${Math.round(pre.startedAt)} ms ` +
				`into the page, download + decode ${ms.download} ms, check ${ms.check} ms; waited ${Math.round(tr - tw)} ms for it, restore ${Math.round(performance.now() - tr)} ms${compiled}`);
			return { kernel, prebuilt: { entry, seeded: pre.seeded } };
		} catch (e) {
			downloading = false;
			const msg = (e as Error)?.message ?? String(e);
			if (stopped) { pre.cancel(); vmLock = null; throw e; }
			hostLog(`[guest] could not use the prebuilt guest (${msg}): booting fresh`);
			// A refused restore or bad bytes would fail again: not downloaded again here. A network error might not.
			// (A RangeError: this browser had no memory for it, this time.)
			if (!(e instanceof PrebuiltNetworkError) && !(e instanceof RangeError)) markFailed(entry);
			pre.cancel();
			vmLock = null;
			return null;
		}
	}

	/** bust: a query added to the image URLs, so that nothing comes from the HTTP cache (after damaged bytes). */
	async function boot(bust = "") {
		slidevExit = null;
		diskProblem = null;

		// ---- checking ----
		set("checking", "Checking browser support");
		const support = await checkSupport();
		if (!support.ok) throw new Error(`This browser cannot run the guest: ${support.problems.join("; ")}`);
		if (!swSupported()) throw new Error("The preview needs service workers (a secure context: https or localhost).");
		if (!crossOriginIsolated) hostLog("[guest] the page is not cross-origin isolated: one CPU, slower");
		const cpuBlock = webCpuBlocker({ worker: true });
		// Not from hardwareConcurrency: a restore needs the snapshot's CPUs, and 4 on 2 cores costs little.
		const cpus = cpuBlock ? 1 : Math.max(1, opts.cpus ?? DEFAULT_CPUS);
		const memoryMiB = opts.memoryMiB ?? DEFAULT_MEMORY_MIB;
		if (cpuBlock) hostLog(`[guest] one CPU only: ${cpuBlock}`);
		const sw = serviceWorker(); // registers while the kernel boots
		sw.catch(() => {});

		const consoleText = new TextDecoder();
		const abs = (u: string) => new URL(u, location.href).href;
		const busted = (u: string) => bust ? `${u}${u.includes("?") ? "&" : "?"}v=${bust}` : u;
		// As asked: the manifest matches these, and busted() is added only for the fetch.
		const defaults = defaultImages();
		const distroUrl = opts.distroUrl ? abs(opts.distroUrl) : defaults.distroUrl;
		const imageUrl = opts.imageUrl ? abs(opts.imageUrl) : defaults.imageUrl;

		// The prebuilt guest: only where a saved one would be restored and saved too.
		const wantPrebuilt = opts.prebuilt !== false && cacheMode === true && !prebuiltFailed && !bust;
		if (cacheMode === "fresh") { await snapcache.drop(); cacheMode = true; }
		const appBase = import.meta.env.BASE_URL;
		const metaP = cacheMode ? snapcache.loadMeta() : Promise.resolve(null);
		const manifestUrl = new URL("manifest.json", imageUrl).href;
		// src/early.ts may have read the manifest and started the prebuilt guest's download already.
		// (Not kept as an object: `pre` is dropped once restored, and with it the snapshot's ~400 MiB.)
		const early = await takeEarly(manifestUrl);
		let pre: Prebuilt | null = early?.prebuilt ?? null;
		if (pre && !wantPrebuilt) { pre.cancel(); pre = null; }
		const manifest = early ? early.manifest : await loadManifest(manifestUrl);
		if (early) early.prebuilt = null;
		const diskUrls = [distroUrl, imageUrl];
		// After damaged bytes (bust), the network only.
		let disks = await resolveDisks(diskUrls, manifest, manifestUrl, busted, !bust);
		// Images that no deployment has used for a while (diskcache.ts): never this manifest's.
		void diskcache.prune(Object.values(manifest?.images ?? {}).flatMap((e) => e.sha256 ? [e.sha256] : []))
			.then((gone) => { if (gone.length) hostLog(`[guest] dropped ${gone.length} unused image${gone.length > 1 ? "s" : ""} from the browser's cache`); });
		if (disks.some((d) => d.cached)) hostLog(`[guest] disk images from the browser's cache: ${disks.filter((d) => d.cached).map((d) => d.name).join(", ")}`);
		// prefetch false: the prebuilt guest reads ~1 MiB of the image for its first slide, not all of it.
		const common = (ds: Disk[], prefetchImage = opts.prefetchImage !== false): CreateKernelOptions => {
			const img = ds[1]!;
			const prefetch = prefetchImage && img.size ? { prefetch: img.size } : {};
			return {
				cpus,
				distro: ds[0]!.url,
				disks: [{ kind: "http", url: img.url, readOnly: true, ...prefetch }],
				vsock: true,
				onOutput: (b) => log(consoleText.decode(b, { stream: true })),
				log: hostLog,
			};
		};
		const diskIds = disks.map((d) => d.id);

		// ---- booting: a saved guest, else a fresh one ----
		// Whether the saved guest fits is settled from its meta first: its data (hundreds of MiB) is read
		// only for a restore.
		const meta = await metaP;
		let kernel: WorkerKernel | null = null;
		let restored = false;
		const fit = { format: SNAP_FORMAT, appBase, cpus, memoryMiB, port, disks: diskIds };
		const usable = meta && fits(meta, fit);
		// The saved guest wins over the prebuilt one (it is this browser's, and local); else the manifest's for this page.
		const entry = wantPrebuilt && manifest ? matchSnapshot(manifest.snapshots, fit) : null;
		if (pre && (usable || pre.entry.sha256 !== entry?.sha256)) {
			if (!usable) hostLog("[guest] the prebuilt guest does not fit this page's settings or images: not used");
			pre.cancel();
			pre = null;
		}
		if (meta && !usable) {
			// Another deployment's (another base) is left alone unless this one saves over it.
			hostLog(meta.appBase !== appBase && meta.format === SNAP_FORMAT
				? `[guest] the saved guest belongs to the app at ${meta.appBase}: booting fresh`
				: "[guest] the saved guest is for other images or settings: booting fresh");
			if (meta.appBase === appBase || meta.format !== SNAP_FORMAT) await snapcache.drop();
		}
		// The saved guest's vmId lock, taken before its data is read and held while it runs: two tabs never restore it both.
		const claimed = usable ? await hold(`kw-vm-${meta.vmId}`, { ifAvailable: true }) : null;
		if (usable && !claimed) hostLog("[guest] the saved guest runs in another tab: booting fresh");
		else if (usable && claimed) {
			vmLock = claimed;
			try {
				const tr = performance.now();
				set("booting", `Restoring the saved guest (${mib(meta.bytes)})`);
				const snap = decodeSnapshot(await snapcache.loadData(meta)); // size and digest checked
				const tl = performance.now();
				rebaseDisks(snap, disks);
				// transferRestore: the snapshot's memory goes to the worker without a copy (it is used once).
				kernel = await createKernel({ ...common(disks), worker: true, restore: snap, transferRestore: true }) as WorkerKernel;
				vmId = meta.vmId;
				restored = true;
				hostLog(`[guest] restored the guest saved ${new Date(meta.savedAt).toLocaleString()} in ${Math.round(performance.now() - tr)} ms (read + check ${Math.round(tl - tr)} ms, restore ${Math.round(performance.now() - tl)} ms)`);
			} catch (e) {
				hostLog(`[guest] could not restore the saved guest (${(e as Error)?.message ?? e}): booting fresh`);
				await snapcache.drop();
				kernel = null;
				vmLock = null;
				claimed();
			}
		}
		// No saved guest: the prebuilt one, unless it failed here before or another tab runs it.
		let prebuilt: PrebuiltRun | null = null;
		if (!kernel && entry && !pre) {
			if (failedHere(entry)) hostLog("[guest] the prebuilt guest did not work in this browser before: booting fresh");
			else {
				const lock = await hold(`kw-vm-${entry.vmId}`, { ifAvailable: true });
				if (lock) pre = downloadPrebuilt(entry, manifestUrl, lock);
				else hostLog("[guest] the prebuilt guest runs in another tab: booting fresh");
			}
		}
		if (!kernel && pre) {
			const r = await restorePrebuilt(pre, disks, common(disks, false));
			pre = null;
			if (r) ({ kernel, prebuilt } = r);
			if (kernel) { vmId = entry!.vmId; restored = true; }
		}
		// A fresh guest: its new vmId's lock (nobody else has that vmId), held while it runs.
		if (!kernel) vmLock = await hold(`kw-vm-${vmId}`);
		// A fresh guest gets a new vmId: drop the preview responses cached for guests that no tab runs.
		if (!kernel) void diskcache.prunePreviewCache([vmId, ...(meta && meta.vmId !== vmId ? [meta.vmId] : [])]);
		if (!kernel) {
			set("booting", "Downloading the kernel", { progress: 0 });
			const onProgress = (p: BootProgress) => {
				if (p.stage === "download") set("booting", `Downloading the kernel (${(p.loaded / 2 ** 20).toFixed(1)} MiB)`, { progress: p.total ? p.loaded / p.total : undefined });
				else if (p.stage === "compiled") hostLog(`[guest] kernel compiled in ${Math.round(p.ms)} ms`);
				else if (p.stage === "memory") hostLog(`[guest] ${p.mib} MiB of memory${p.failures.length ? ` (${p.requestedMiB} MiB failed)` : ""}`);
				else if (p.stage === "start") set("booting", "Starting Linux");
			};
			const fresh = () => createKernel({ ...common(disks), worker: true as const, memoryMiB, memoryFallbackMiB: [1536, 1024], onProgress });
			try {
				kernel = await fresh();
			} catch (e) {
				// The worker that served the cached images may have changed since the probe (an update):
				// the network URLs then, once.
				if (stopped || !disks.some((d) => d.cached)) throw e;
				hostLog(`[guest] the kernel could not start on the browser's cached images (${(e as Error)?.message ?? e}): reading them from the network`);
				disks = await resolveDisks(diskUrls, manifest, manifestUrl, busted, false);
				kernel = await fresh();
			}
		}
		const want = disks.map((d) => d.want);
		if (stopped) { await kernel.stop().catch(() => {}); throw new Error("stopped"); }
		vm = kernel;
		const k = kernel;
		void k.exited.then((r) => {
			hostLog(`[guest] the kernel exited (${r.reason ?? r.code})`);
			if (vm === k) {
				vm = null;
				mounted = false;
				files.stopWatching();
				if (!stopped && status.phase !== "error") set("error", "The guest stopped", { error: `the kernel exited (${r.reason ?? r.code})` });
			}
		});
		const got = k.stats().cpus;
		hostLog(`[guest] ${restored ? "resumed" : "booted"} on ${got} CPU${got > 1 ? "s" : ""}, ${k.memoryMiB} MiB`);
		preview = servePreview(vmId, () => vm, hostLog);

		if (restored) {
			// ---- a saved guest: Slidev is up already; give it this deck ----
			set("starting", "Resuming Slidev");
			mounted = true;
			// The saved guest dropped its file cache: it reads the images again, so check them too. Not the
			// prebuilt guest's: reading all of slidev.erofs costs a first visit more than its first slide does,
			// and cacheDisks() checks each image's SHA-256 later.
			const check = prebuilt ? Promise.resolve(null) : verifyDisks(k, want);
			try {
				const ts = performance.now();
				await followLog(k, false);
				// The saved Slidev had another project: this one first, so the preview never shows that.
				const before = await files.readFile(ENTRY).then((b) => headmatter(new TextDecoder().decode(b)), () => null);
				const marks = restartMarks;
				const r = await syncStarted();
				const tsync = performance.now();
				const after = headmatter(new TextDecoder().decode(project.get(ENTRY) ?? new Uint8Array()));
				const restartFiles = [...r.written, ...r.removed].some((p) => restartsSlidev(p));
				await settleAfterSync(k, marks, before !== after || restartFiles);
				await waitForServer(k, 20_000);
				if (prebuilt) hostLog(`[guest] the prebuilt Slidev answers: project synced in ${Math.round(tsync - ts)} ms, then ${Math.round(performance.now() - tsync)} ms`);
			} catch (e) {
				const bad = await check;
				if (bad) throw new ImageCorrupt(bad);
				if (prebuilt && !stopped) { markFailed(prebuilt.entry); prebuiltFailed = true; }
				throw new RestoreFailed(`the restored Slidev does not answer (${(e as Error)?.message ?? e})`);
			}
			const bad = await check;
			if (bad) throw new ImageCorrupt(bad);
			// The preview pack (prebuilt.ts) should be in the preview's cache before the preview asks.
			if (prebuilt) {
				const seeded = await Promise.race([prebuilt.seeded, sleep(3000).then(() => "not yet seeded: the preview goes on without")]);
				hostLog(`[guest] prebuilt preview cache: ${seeded}`);
			}
		} else {
			// ---- mounting ----
			set("mounting", "Mounting the Slidev runtime");
			await mustSh("mounting the Slidev image", [
				"set -e",
				"mkdir -p /opt/slidev /tmp/ov/up /tmp/ov/wk /work",
				"mountpoint -q /opt/slidev || mount -t erofs -o ro /dev/wdb /opt/slidev",
				"mountpoint -q /work || mount -t overlay overlay -o lowerdir=/opt/slidev/app,upperdir=/tmp/ov/up,workdir=/tmp/ov/wk /work",
				"echo 1 > /proc/sys/kernel/print-fatal-signals || true", // a crash leaves its registers in dmesg
				`: > ${LOG}`,
			].join("\n"));
			mounted = true;
			await syncStarted();

			// ---- starting ----
			set("starting", "Starting Slidev (Node.js, then Vite)");
			await followLog(k, true);
			const check = verifyDisks(k, want); // beside Slidev's start, which it hardly slows
			for (let attempt = 1; ; attempt++) {
				await launchSlidev();
				try {
					await waitForServer(k, 15 * 60_000, () => set("starting", "Starting Slidev (Node.js loads Vite and Slidev: about a minute)"));
					break;
				} catch (e) {
					const bad = await check;
					if (bad) throw new ImageCorrupt(bad);
					const code = Number(slidevExit);
					if (!slidevExit || !(code > 128) || attempt >= 2 || stopped) throw e;
					// Killed by a signal (139: SIGSEGV) with intact images: say what the kernel saw, and try once more.
					const dmesg = await sh("dmesg | tail -n 40").then((r) => r.stdout, () => "");
					hostLog(`[guest] Slidev crashed (exit ${code}); the kernel's log:\n${dmesg.trimEnd()}\n[guest] starting Slidev again`);
					set("starting", "Slidev crashed; starting it again");
				}
			}
			const bad = await check;
			if (bad) throw new ImageCorrupt(bad);
		}
		await sw;
		set("ready", restored ? "Slidev is running (resumed)" : "Slidev is running");
		hostLog(`[guest] ready in ${status.elapsedMs} ms: ${base()}`);
		void files.startWatching();
		const saveMeta: snapcache.SnapMeta = { format: SNAP_FORMAT, disks: disks.map((d) => d.id), cpus, memoryMiB, appBase, vmId, port, savedAt: 0, bytes: 0, digest: "" };
		// The prebuilt guest is saved as a fresh one is: from this guest once its preview has loaded, not
		// the downloaded bytes, whose restore would pay this first load again (UnoCSS, the deck's modules).
		const saved = cacheMode && (!restored || prebuilt) ? saveWhenWarm(k, saveMeta) : Promise.resolve();
		// Then keep the images the kernel read from the network in the disk cache, for the next start.
		void saved.then(() => cacheDisks(k, disks));
		// While this guest runs, its cached images count as in use, so that no other deployment prunes them.
		const shas = disks.flatMap((d) => d.sha ? [d.sha] : []);
		clearInterval(touchTimer);
		touchTimer = setInterval(() => { if (vm === k) diskcache.touch(shas); else clearInterval(touchTimer); }, 3600_000);
	}

	/**
	 * Once the preview has loaded (requests served, then quiet) save the VM:
	 * its Vite then has every module transformed, which is most of the first
	 * load's cost. Gives up after 20 minutes.
	 */
	async function saveWhenWarm(k: WorkerKernel, meta: snapcache.SnapMeta) {
		const giveUp = performance.now() + 20 * 60_000;
		for (;;) {
			await sleep(1000);
			if (vm !== k || stopped || performance.now() > giveUp) return;
			const a = preview?.activity();
			if (!a || a.served < 40 || a.active > 0 || performance.now() - a.last < 4000 || restarting) continue;
			break;
		}
		if (terminalUsed) return hostLog("[guest] a terminal was opened: the warm guest is not saved");
		await files.flushed();
		if (terminalUsed) return hostLog("[guest] a terminal was opened: the warm guest is not saved");
		if (vm !== k || stopped) return;
		try {
			const ts = performance.now();
			const taking = k.snapshot({ dropCaches: true });
			snapshotting = taking.catch(() => {});
			const snap = await taking.finally(() => { snapshotting = null; });
			const tsnap = performance.now() - ts;
			const bytes = encodeSnapshot(snap) as Uint8Array<ArrayBuffer>;
			const digest = await snapcache.digest(bytes);
			const tenc = performance.now() - ts - tsnap;
			if (vm !== k || stopped || terminalUsed) return;
			await snapcache.save({ ...meta, savedAt: Date.now(), bytes: bytes.byteLength, digest }, bytes);
			hostLog(`[guest] saved the warm guest for the next start: ${mib(bytes.byteLength)} (snapshot ${Math.round(tsnap)} ms, encode + digest ${Math.round(tenc)} ms, store ${Math.round(performance.now() - ts - tsnap - tenc)} ms)`);
		} catch (e) {
			hostLog(`[guest] could not save the guest: ${(e as Error)?.message ?? e}`);
		}
	}

	/**
	 * Store the images read from the network in the disk cache (their SHA-256
	 * checked). Nothing is dropped here: diskcache.prune() runs at boot.
	 */
	async function cacheDisks(k: WorkerKernel, disks: Disk[]) {
		if (disks.some((d) => !d.sha)) return; // an image the manifest does not describe: leave the cache as it is
		for (const d of disks) {
			if (d.cached || vm !== k || stopped) continue;
			try {
				const t = performance.now();
				await diskcache.store(d.url, d.sha!, d.size);
				hostLog(`[guest] ${d.name} is in the browser's cache now, for the next start (${Math.round(performance.now() - t)} ms)`);
			} catch (e) {
				hostLog(`[guest] could not keep ${d.name} in the browser's cache (${(e as Error)?.message ?? e})`);
			}
		}
	}

	/** Let go of the guest's locks: its vmId, its images. */
	async function releaseLocks() {
		vmLock?.();
		vmLock = null;
		const held = [...diskLocks.values()];
		diskLocks.clear();
		for (const r of await Promise.all(held)) r();
	}

	async function teardown() {
		clearInterval(touchTimer);
		mounted = false;
		files.stopWatching();
		const k = vm;
		vm = null;
		tail = null;
		preview?.close();
		preview = null;
		if (k) await k.stop().catch(() => {});
		await releaseLocks();
	}

	/** Sync the project into /work as start() was given it (plus writes since), and pass the image's own files back as changes. */
	async function syncStarted() {
		const r = await files.syncProject(project);
		files.resume();
		if (r.kept.size) {
			for (const [p, b] of r.kept) project.set(p, b);
			files.announce([...r.kept].map(([path, bytes]) => ({ path, bytes })));
		}
		if (r.written.length || r.removed.length) hostLog(`[guest] project synced: ${r.written.length} written, ${r.removed.length} removed`);
		return r;
	}

	/** Mark the server as restarting while `fn` runs (one at a time). */
	function whileRestarting(fn: () => Promise<void>): Promise<void> {
		if (restarting) return restarting;
		const msg = status.message;
		set("ready", "Slidev is restarting", { restarting: true });
		restarting = fn()
			.then(() => { if (status.phase === "ready") set("ready", msg); })
			.catch((e: unknown) => { if (!stopped) set("error", "Slidev did not come back", { error: (e as Error)?.message ?? String(e) }); })
			.finally(() => { restarting = null; });
		return restarting;
	}

	/** Vite restarts its server in place after a config or setup/ change: wait for the old one to close, then for the new one to answer. */
	async function waitAfterRestart() {
		await sleep(300);
		if (vm) await waitServerDown(vm, 3000);
		if (vm) await waitForServer(vm, 3 * 60_000);
	}

	async function relaunch() {
		const k = vm;
		if (!k) throw new Error("the guest is not running");
		slidevExit = null;
		await sh("pkill -f '^node .*@slidev/cli/bin/slidev.mjs' || true");
		for (let i = 0; i < 100 && !slidevExit; i++) await sleep(100);
		await launchSlidev();
		await waitForServer(k, 5 * 60_000);
	}

	const guest: SlidevGuest = {
		get status() { return status; },
		onStatus(cb) { statusCbs.add(cb); return () => { statusCbs.delete(cb); }; },
		onLog(cb) { logCbs.add(cb); return () => { logCbs.delete(cb); }; },

		start(markdown, initial) {
			if (starting) return starting;
			project = new Map(initial ?? []);
			// The stored bytes as they are: decoding and encoding again would rewrite a deck that isn't UTF-8.
			if (!project.has(ENTRY)) project.set(ENTRY, toBytes(markdown));
			stopped = false;
			t0 = performance.now();
			const run = async () => {
				let bust = "";
				for (let attempt = 1; ; attempt++) {
					try {
						await boot(bust);
						return;
					} catch (e) {
						const again = !stopped && attempt < 3 && (e instanceof RestoreFailed || (e instanceof ImageCorrupt && !bust));
						if (!again) throw e;
						hostLog(`[guest] ${(e as Error).message}: booting fresh${e instanceof ImageCorrupt ? ", past the HTTP cache" : ""}`);
						await teardown();
						await snapcache.drop();
						if (e instanceof ImageCorrupt) bust = Date.now().toString(36);
						vmId = newVmId();
					}
				}
			};
			starting = run().catch(async (e: unknown) => {
				// No guest came of it: its locks go now (a guest that runs keeps them until stop()).
				if (!vm) await releaseLocks();
				const msg = (e as Error)?.message ?? String(e);
				if (!stopped) set("error", msg, { error: msg });
				starting = null;
				throw e;
			});
			return starting;
		},

		writeSlides(markdown) {
			return guest.writeFile(ENTRY, markdown);
		},

		previewUrl(path = "/") {
			return `${base()}${path.startsWith("/") ? path.slice(1) : path}`;
		},

		async exec(cmd) {
			if (!vm) throw new Error("the guest is not running");
			const r = await vm.exec("sh", ["-c", cmd], { user: "root", cwd: mounted ? WORK : "/" });
			return { stdout: r.stdout, stderr: r.stderr, exitCode: r.exitCode ?? 128 + (r.signal ?? 0) };
		},

		listFiles: () => files.listFiles(),
		readFile: (p) => files.readFile(p),
		writeFile(path, data) {
			const p = projectPath(path);
			const bytes = toBytes(data);
			project.set(p, bytes);
			return files.writeFile(p, bytes);
		},
		async remove(path, opts) {
			const p = projectPath(path);
			for (const k of [...project.keys()]) if (within(k, p)) project.delete(k);
			// Writes waiting for /work would bring the file back.
			files.dropPending(p);
			if (mounted) await files.remove(p, opts);
		},
		async rename(from, to) {
			const a = projectPath(from), b = projectPath(to);
			for (const [k, v] of [...project]) if (within(k, a)) { project.delete(k); project.set(b + k.slice(a.length), v); }
			if (mounted) await files.rename(a, b);
			else files.movePending(a, b);
		},
		async mkdir(path) {
			if (mounted) await files.mkdir(path);
		},
		async syncProject(next: ProjectFiles) {
			project = new Map(next);
			if (!mounted) {
				files.dropPending();
				return { written: [], removed: [], kept: new Map() };
			}
			return files.syncProject(project);
		},
		onFileChange(cb) {
			return files.onFileChange((changes) => {
				for (const c of changes) {
					if (c.bytes) project.set(c.path, c.bytes);
					else project.delete(c.path);
				}
				cb(changes);
			});
		},
		pollFiles: () => files.pollFiles(),

		async openTerminal({ cols, rows }): Promise<GuestTerminal> {
			if (!vm || !mounted) throw new Error("the guest is not running");
			terminalUsed = true;
			await snapshotting;
			if (!vm || !mounted) throw new Error("the guest is not running");
			const pty = await vm.spawn("sh", ["-l"], {
				user: "root", cwd: WORK, cols, rows, detachable: true,
				env: { PATH, LD_LIBRARY_PATH: "/opt/slidev/lib", HOME: "/root", PS1: "\\w # " },
			});
			return {
				output: pty.output,
				write: (d) => pty.write(d),
				resize: (c, r) => pty.resize(c, r),
				close: () => pty.close(),
				ended: pty.ended,
			};
		},

		restartSlidev() {
			if (status.phase !== "ready") return Promise.reject(new Error("Slidev is not running"));
			return whileRestarting(relaunch);
		},

		async stop() {
			stopped = true;
			files.abort(new Error("the guest stopped"));
			starting = null;
			await teardown();
			set("idle", "Stopped");
		},
	};
	return guest;
}
