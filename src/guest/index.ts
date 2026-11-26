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
// into seconds. A restore that fails falls back to a fresh boot.
import { checkSupport, createKernel, decodeSnapshot, encodeSnapshot, webCpuBlocker, type BootProgress, type CreateKernelOptions, type Subprocess, type WorkerKernel } from "unkernel";
import type { GuestPhase, GuestStatus, SlidevGuest } from "./types.ts";
import { newVmId, servePreview, type PreviewServer } from "./preview.ts";
import * as snapcache from "./snapcache.ts";
import { serviceWorker, swSupported } from "./sw.ts";

export type * from "./types.ts";

export interface SlidevGuestOptions {
	/** The Alpine distro image (default "/images/alpine.erofs", relative to the page). */
	distroUrl?: string;
	/** The Slidev runtime image (default "/images/slidev.erofs"). */
	imageUrl?: string;
	/** Guest memory in MiB (default 2048; smaller sizes are tried if it cannot be allocated). */
	memoryMiB?: number;
	/** Guest CPUs (default: up to 4, from navigator.hardwareConcurrency). */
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
}

const WORK = "/work";
const SLIDES = `${WORK}/slides.md`;
const LOG = "/tmp/slidev.log";
const EXIT_MARK = "[slidev exited: ";
/** Bump when the commands, mounts or flags of a fresh boot change: older saves are ignored. */
const SNAP_FORMAT = 1;
const PATH = "/opt/slidev/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

/** A saved guest could not be used: boot fresh. */
class RestoreFailed extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const mib = (n: number) => `${(n / 2 ** 20).toFixed(0)} MiB`;

export function createSlidevGuest(opts: SlidevGuestOptions = {}): SlidevGuest {
	const port = opts.port ?? 3030;
	let vmId = newVmId();
	const base = () => `/vm/${vmId}/${port}/`;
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
	let cacheMode = opts.cache ?? true;

	// writeSlides(): the newest markdown wins; writes run one at a time, and a
	// burst of calls while one is in flight ends in a single write of the last.
	let latest = "";
	let version = 0;
	let written = 0;
	let mounted = false;
	let writer: Promise<void> | null = null;
	const waiters: Array<{ v: number; resolve: () => void; reject: (e: unknown) => void }> = [];

	const set = (phase: GuestPhase, message: string, extra: Partial<GuestStatus> = {}) => {
		status = { phase, message, elapsedMs: t0 ? Math.round(performance.now() - t0) : 0, ...extra };
		for (const cb of statusCbs) { try { cb(status); } catch (e) { console.error(e); } }
	};
	const log = (text: string) => {
		for (const cb of logCbs) { try { cb(text); } catch (e) { console.error(e); } }
	};
	const hostLog = (msg: string) => log(`${msg}\n`);

	async function sh(cmd: string, input?: string) {
		if (!vm) throw new Error("the guest is not running");
		return vm.exec("sh", ["-c", cmd], { user: "root", cwd: "/", input });
	}

	async function mustSh(what: string, cmd: string, input?: string) {
		const r = await sh(cmd, input);
		if (r.exitCode !== 0) throw new Error(`${what} failed (exit ${r.exitCode ?? `signal ${r.signal}`}): ${(r.stderr || r.stdout).trim()}`);
		return r;
	}

	function settle(upTo: number, err?: unknown) {
		for (let i = waiters.length - 1; i >= 0; i--) {
			const w = waiters[i]!;
			if (w.v > upTo) continue;
			waiters.splice(i, 1);
			if (err !== undefined) w.reject(err);
			else w.resolve();
		}
	}

	async function writeLoop() {
		while (mounted && vm && written < version) {
			const v = version, md = latest;
			try {
				// Write beside it, then rename over it: Slidev's watcher never reads a half-written file.
				await mustSh("writing slides.md", `cat > ${WORK}/.slides.md.tmp && mv -f ${WORK}/.slides.md.tmp ${SLIDES}`, md);
				written = v;
				settle(v);
			} catch (e) {
				written = v; // this version is lost; later ones still go
				settle(v, e);
			}
		}
	}

	/** Resolves once everything given to writeSlides() so far is in the guest. */
	function flushed(): Promise<void> {
		if (written >= version) return Promise.resolve();
		return new Promise((resolve, reject) => waiters.push({ v: version, resolve, reject }));
	}

	function kick() {
		if (writer || !mounted) return;
		writer = writeLoop().finally(() => { writer = null; if (mounted && written < version) kick(); });
	}

	/** Stream /tmp/slidev.log to onLog (from its start, or only what comes from now: a restored guest). */
	async function followLog(kernel: WorkerKernel, fromStart: boolean) {
		const child = await kernel.spawn("tail", ["-n", fromStart ? "+1" : "0", "-f", LOG], { pty: false, user: "root" });
		tail = child;
		const pump = async (s: ReadableStream<Uint8Array>, scan: boolean) => {
			const dec = new TextDecoder();
			const reader = s.getReader();
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				const text = dec.decode(value, { stream: true });
				if (scan) {
					const at = text.indexOf(EXIT_MARK);
					if (at >= 0) {
						slidevExit = text.slice(at + EXIT_MARK.length).split("]")[0] ?? "?";
						if (!stopped && status.phase === "ready") set("error", "Slidev stopped", { error: `slidev exited (${slidevExit}); see the log` });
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

	/** Where each image is now (URL, ETag, size): a saved guest is only good for the same images. */
	async function probeDisks(urls: string[]) {
		return Promise.all(urls.map(async (url) => {
			try {
				const h = await fetch(url, { method: "HEAD", cache: "no-cache" });
				return { url, size: Number(h.headers.get("content-length")) || 0, id: `${url}#${h.headers.get("etag") ?? h.headers.get("last-modified") ?? ""}#${h.headers.get("content-length") ?? ""}` };
			} catch {
				return { url, size: 0, id: `${url}#?` };
			}
		}));
	}

	async function boot(markdown: string) {
		latest = markdown;
		version++;
		slidevExit = null;

		// ---- checking ----
		set("checking", "Checking browser support");
		const support = await checkSupport();
		if (!support.ok) throw new Error(`This browser cannot run the guest: ${support.problems.join("; ")}`);
		if (!swSupported()) throw new Error("The preview needs service workers (a secure context: https or localhost).");
		if (!crossOriginIsolated) hostLog("[guest] the page is not cross-origin isolated: one CPU, slower");
		const cpuBlock = webCpuBlocker({ worker: true });
		const cores = navigator.hardwareConcurrency || 2;
		const cpus = cpuBlock ? 1 : Math.max(1, opts.cpus ?? Math.min(4, cores));
		const memoryMiB = opts.memoryMiB ?? 2048;
		if (cpuBlock) hostLog(`[guest] one CPU only: ${cpuBlock}`);
		const sw = serviceWorker(); // registers while the kernel boots
		sw.catch(() => {});

		const consoleText = new TextDecoder();
		const abs = (u: string) => new URL(u, location.href).href;
		const distroUrl = abs(opts.distroUrl ?? "/images/alpine.erofs");
		const imageUrl = abs(opts.imageUrl ?? "/images/slidev.erofs");
		const [distroDisk, imageDisk] = await probeDisks([distroUrl, imageUrl]);
		const prefetch = opts.prefetchImage !== false && imageDisk!.size ? { prefetch: imageDisk!.size } : {};
		const common: CreateKernelOptions = {
			cpus,
			distro: distroUrl,
			disks: [{ kind: "http", url: imageUrl, readOnly: true, ...prefetch }],
			vsock: true,
			onOutput: (b) => log(consoleText.decode(b, { stream: true })),
			log: hostLog,
		};
		const diskIds = [distroDisk!.id, imageDisk!.id];

		// ---- booting: a saved guest, else a fresh one ----
		let kernel: WorkerKernel | null = null;
		let restored = false;
		if (cacheMode === "fresh") { await snapcache.drop(); cacheMode = true; }
		const meta = cacheMode ? await snapcache.loadMeta() : null;
		const usable = meta && meta.format === SNAP_FORMAT && meta.cpus === cpus && meta.memoryMiB === memoryMiB && meta.port === port &&
			meta.disks.join("\n") === diskIds.join("\n");
		if (meta && !usable) { hostLog("[guest] the saved guest is for other images or settings: booting fresh"); await snapcache.drop(); }
		if (usable && !(await lockFree(meta.vmId))) hostLog("[guest] the saved guest runs in another tab: booting fresh");
		else if (usable) {
			try {
				set("booting", `Restoring the saved guest (${mib(meta.bytes)})`);
				const tr = performance.now();
				const data = await snapcache.loadData();
				if (!data) throw new Error("it is gone");
				const snap = decodeSnapshot(data);
				// transferRestore: the snapshot's memory goes to the worker without a copy (it is used once).
				kernel = await createKernel({ ...common, worker: true, restore: snap, transferRestore: true }) as WorkerKernel;
				vmId = meta.vmId;
				restored = true;
				hostLog(`[guest] restored the guest saved ${new Date(meta.savedAt).toLocaleString()} in ${Math.round(performance.now() - tr)} ms`);
			} catch (e) {
				hostLog(`[guest] could not restore the saved guest (${(e as Error)?.message ?? e}): booting fresh`);
				await snapcache.drop();
				kernel = null;
			}
		}
		if (!kernel) {
			set("booting", "Downloading the kernel", { progress: 0 });
			const onProgress = (p: BootProgress) => {
				if (p.stage === "download") set("booting", `Downloading the kernel (${(p.loaded / 2 ** 20).toFixed(1)} MiB)`, { progress: p.total ? p.loaded / p.total : undefined });
				else if (p.stage === "compiled") hostLog(`[guest] kernel compiled in ${Math.round(p.ms)} ms`);
				else if (p.stage === "memory") hostLog(`[guest] ${p.mib} MiB of memory${p.failures.length ? ` (${p.requestedMiB} MiB failed)` : ""}`);
				else if (p.stage === "start") set("booting", "Starting Linux");
			};
			kernel = await createKernel({ ...common, worker: true as const, memoryMiB, memoryFallbackMiB: [1536, 1024], onProgress });
		}
		if (stopped) { await kernel.stop().catch(() => {}); throw new Error("stopped"); }
		vm = kernel;
		const k = kernel;
		void k.exited.then((r) => {
			hostLog(`[guest] the kernel exited (${r.reason ?? r.code})`);
			if (vm === k) {
				vm = null;
				mounted = false;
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
			kick();
			try {
				await followLog(k, false);
				await flushed(); // the saved Slidev had another deck: this one first, so the preview never shows that
				await waitForServer(k, 20_000);
			} catch (e) {
				throw new RestoreFailed(`the restored Slidev does not answer (${(e as Error)?.message ?? e})`);
			}
		} else {
			// ---- mounting ----
			set("mounting", "Mounting the Slidev runtime");
			const v = version, md = latest;
			await mustSh("mounting the Slidev image", [
				"set -e",
				"mkdir -p /opt/slidev /tmp/ov/up /tmp/ov/wk /work",
				"mountpoint -q /opt/slidev || mount -t erofs -o ro /dev/wdb /opt/slidev",
				"mountpoint -q /work || mount -t overlay overlay -o lowerdir=/opt/slidev/app,upperdir=/tmp/ov/up,workdir=/tmp/ov/wk /work",
				`cat > ${SLIDES}`,
				`: > ${LOG}`,
			].join("\n"), md);
			written = v;
			mounted = true;
			settle(v);
			kick(); // writeSlides() calls that came during the boot

			// ---- starting ----
			set("starting", "Starting Slidev (Node.js, then Vite)");
			await followLog(k, true);
			const args = ["node_modules/@slidev/cli/bin/slidev.mjs", "slides.md", "--port", String(port), "--bind", "127.0.0.1", "--base", base(), "--log", "info"];
			// Its own session, stdin from /dev/null and output to the log: nothing ties it to a vsock connection.
			await mustSh("starting Slidev", [
				`cd ${WORK}`,
				`export LD_LIBRARY_PATH=/opt/slidev/lib PATH=${PATH} NODE_ENV=development NO_COLOR=1 HOME=/root`,
				`setsid sh -c ${q(`node ${args.map(q).join(" ")}; echo "${EXIT_MARK}$?]"`)} </dev/null >>${LOG} 2>&1 &`,
			].join("\n"));
			await waitForServer(k, 15 * 60_000, () => set("starting", "Starting Slidev (Node.js loads Vite and Slidev: about a minute)"));
		}
		await sw;
		set("ready", restored ? "Slidev is running (resumed)" : "Slidev is running");
		hostLog(`[guest] ready in ${status.elapsedMs} ms: ${base()}`);
		if (cacheMode && !restored) void saveWhenWarm(k, { format: SNAP_FORMAT, disks: diskIds, cpus, memoryMiB, vmId, port, savedAt: 0, bytes: 0 });
	}

	/** Whether no tab holds this vmId's lock (preview-ws.ts holds it while a guest serves it). */
	async function lockFree(id: string): Promise<boolean> {
		if (!navigator.locks) return true;
		return navigator.locks.request(`kw-vm-${id}`, { ifAvailable: true }, (l) => l !== null);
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
			if (!a || a.served < 40 || a.active > 0 || performance.now() - a.last < 4000 || writer) continue;
			break;
		}
		try {
			const ts = performance.now();
			const snap = await k.snapshot({ dropCaches: true });
			const tsnap = performance.now() - ts;
			const bytes = encodeSnapshot(snap) as Uint8Array<ArrayBuffer>;
			const tenc = performance.now() - ts - tsnap;
			await snapcache.save({ ...meta, savedAt: Date.now(), bytes: bytes.byteLength }, bytes);
			hostLog(`[guest] saved the warm guest for the next start: ${mib(bytes.byteLength)} (snapshot ${Math.round(tsnap)} ms, encode ${Math.round(tenc)} ms, store ${Math.round(performance.now() - ts - tsnap - tenc)} ms)`);
		} catch (e) {
			hostLog(`[guest] could not save the guest: ${(e as Error)?.message ?? e}`);
		}
	}

	async function teardown() {
		mounted = false;
		const k = vm;
		vm = null;
		tail = null;
		preview?.close();
		preview = null;
		if (k) await k.stop().catch(() => {});
	}

	const guest: SlidevGuest = {
		get status() { return status; },
		onStatus(cb) { statusCbs.add(cb); return () => { statusCbs.delete(cb); }; },
		onLog(cb) { logCbs.add(cb); return () => { logCbs.delete(cb); }; },

		start(markdown) {
			if (starting) return starting;
			stopped = false;
			t0 = performance.now();
			const run = async () => {
				try {
					await boot(markdown);
				} catch (e) {
					if (!(e instanceof RestoreFailed) || stopped) throw e;
					hostLog(`[guest] ${e.message}: booting fresh`);
					await teardown();
					await snapcache.drop();
					vmId = newVmId();
					await boot(latest);
				}
			};
			starting = run().catch((e: unknown) => {
				const msg = (e as Error)?.message ?? String(e);
				if (!stopped) set("error", msg, { error: msg });
				starting = null;
				throw e;
			});
			return starting;
		},

		writeSlides(markdown) {
			latest = markdown;
			const v = ++version;
			if (!starting && !mounted) { written = v; return Promise.resolve(); } // not started: start() takes its own
			const p = new Promise<void>((resolve, reject) => waiters.push({ v, resolve, reject }));
			kick();
			return p;
		},

		previewUrl(path = "/") {
			return `${base()}${path.startsWith("/") ? path.slice(1) : path}`;
		},

		async exec(cmd) {
			if (!vm) throw new Error("the guest is not running");
			const r = await vm.exec("sh", ["-c", cmd], { user: "root", cwd: mounted ? WORK : "/" });
			return { stdout: r.stdout, stderr: r.stderr, exitCode: r.exitCode ?? 128 + (r.signal ?? 0) };
		},

		async stop() {
			stopped = true;
			settle(Infinity, new Error("the guest stopped"));
			starting = null;
			await teardown();
			set("idle", "Stopped");
		},
	};
	return guest;
}
