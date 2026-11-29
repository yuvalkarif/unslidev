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
import type { GuestPhase, GuestStatus, GuestTerminal, ProjectFiles, SlidevGuest } from "./types.ts";
import { createGuestFiles } from "./files.ts";
import { ENTRY, projectPath, restartsSlidev, within } from "../project/paths.ts";
import { toBytes } from "../project/hash.ts";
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
	/** Extra flags for Slidev's Node (before the script: V8 flags too), for experiments. */
	nodeOptions?: string;
}

const WORK = "/work";
const LOG = "/tmp/slidev.log";
const EXIT_MARK = "[slidev exited: ";
/** Bump when the commands, mounts or flags of a fresh boot change: older saves are ignored. */
// 2: Slidev starts with the project synced in and its standard folders made (files.ts).
const SNAP_FORMAT = 2;
const PATH = "/opt/slidev/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

/** A saved guest could not be used: boot fresh. */
class RestoreFailed extends Error {}
/** The disk bytes the guest got are not the images' (manifest.json): boot again, past the HTTP cache. */
class ImageCorrupt extends Error {}

/** public/images/manifest.json (image/manifest.mjs): size and MD5 of each image. */
type Manifest = Record<string, { size: number; md5: string }>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const mib = (n: number) => `${(n / 2 ** 20).toFixed(0)} MiB`;

export function createSlidevGuest(opts: SlidevGuestOptions = {}): SlidevGuest {
	const port = opts.port ?? 3030;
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
	/** Set by verifyDisks() when the disk bytes are wrong: waitForServer() gives up at once. */
	let diskProblem: string | null = null;
	let cacheMode = opts.cache ?? true;

	let mounted = false;
	/** The project as the page last gave it (start(), writes, removes, renames): what a boot syncs into /work. */
	let project = new Map<string, Uint8Array>();
	/** A terminal was opened: the guest's state is the user's now, so it is not saved as the warm VM. */
	let terminalUsed = false;
	let restarting: Promise<void> | null = null;
	/** A snapshot being taken: a terminal waits for it, so its shell is never in the warm VM. */
	let snapshotting: Promise<unknown> | null = null;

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

	/** Where each image is now (URL, ETag, size): a saved guest is only good for the same images. */
	async function probeDisks(urls: string[]) {
		return Promise.all(urls.map(async (url) => {
			const name = new URL(url).pathname;
			try {
				const h = await fetch(url, { method: "HEAD", cache: "no-cache" });
				if (!h.ok) throw new Error(`HTTP ${h.status}`);
				return { url, size: Number(h.headers.get("content-length")) || 0, id: `${name}#${h.headers.get("etag") ?? h.headers.get("last-modified") ?? ""}#${h.headers.get("content-length") ?? ""}` };
			} catch (e) {
				throw new Error(`The disk image ${name} is not reachable (${(e as Error)?.message ?? e})`);
			}
		}));
	}

	/** What each disk should hold (manifest.json beside the image), or null where unknown or out of date. */
	async function expected(manifestUrl: string, disks: Array<{ url: string; size: number }>): Promise<Array<{ size: number; md5: string } | null>> {
		let m: Manifest | null = null;
		try {
			const r = await fetch(manifestUrl, { cache: "no-cache" });
			if (r.ok) m = await r.json() as Manifest;
		} catch { /* none */ }
		if (!m) { hostLog("[guest] no images manifest: the disk bytes are not checked"); return disks.map(() => null); }
		return disks.map((d) => {
			const name = new URL(d.url).pathname.split("/").pop()!;
			const e = m![name];
			if (!e) return null;
			if (e.size !== d.size) { hostLog(`[guest] manifest.json says ${name} has ${e.size} bytes, the server ${d.size}: not checked (rebuild the manifest)`); return null; }
			return e;
		});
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
		const cores = navigator.hardwareConcurrency || 2;
		const cpus = cpuBlock ? 1 : Math.max(1, opts.cpus ?? Math.min(4, cores));
		const memoryMiB = opts.memoryMiB ?? 2048;
		if (cpuBlock) hostLog(`[guest] one CPU only: ${cpuBlock}`);
		const sw = serviceWorker(); // registers while the kernel boots
		sw.catch(() => {});

		const consoleText = new TextDecoder();
		const abs = (u: string) => new URL(u, location.href).href;
		const busted = (u: string) => bust ? `${u}${u.includes("?") ? "&" : "?"}v=${bust}` : u;
		// VITE_IMAGES_BASE: PR previews on GitHub Pages share the main site's images.
		const images = import.meta.env.VITE_IMAGES_BASE ?? `${import.meta.env.BASE_URL}images/`;
		const distroUrl = busted(abs(opts.distroUrl ?? `${images}alpine.erofs`));
		const imageUrl = busted(abs(opts.imageUrl ?? `${images}slidev.erofs`));
		const [distroDisk, imageDisk] = await probeDisks([distroUrl, imageUrl]);
		const want = await expected(new URL("manifest.json", imageUrl).href, [distroDisk!, imageDisk!]);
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
				const snap = decodeSnapshot(await snapcache.loadData(meta)); // size and SHA-256 checked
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
			// The saved guest dropped its file cache: it reads the images again, so check them too.
			const check = verifyDisks(k, want);
			try {
				await followLog(k, false);
				// The saved Slidev had another project: this one first, so the preview never shows that.
				await syncStarted();
				await waitForServer(k, 20_000);
			} catch (e) {
				const bad = await check;
				if (bad) throw new ImageCorrupt(bad);
				throw new RestoreFailed(`the restored Slidev does not answer (${(e as Error)?.message ?? e})`);
			}
			const bad = await check;
			if (bad) throw new ImageCorrupt(bad);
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
		if (cacheMode && !restored) void saveWhenWarm(k, { format: SNAP_FORMAT, disks: diskIds, cpus, memoryMiB, vmId, port, savedAt: 0, bytes: 0, sha256: "" });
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
			const digest = await snapcache.sha256(bytes);
			const tenc = performance.now() - ts - tsnap;
			if (vm !== k || stopped || terminalUsed) return;
			await snapcache.save({ ...meta, savedAt: Date.now(), bytes: bytes.byteLength, sha256: digest }, bytes);
			hostLog(`[guest] saved the warm guest for the next start: ${mib(bytes.byteLength)} (snapshot ${Math.round(tsnap)} ms, encode + digest ${Math.round(tenc)} ms, store ${Math.round(performance.now() - ts - tsnap - tenc)} ms)`);
		} catch (e) {
			hostLog(`[guest] could not save the guest: ${(e as Error)?.message ?? e}`);
		}
	}

	async function teardown() {
		mounted = false;
		files.stopWatching();
		const k = vm;
		vm = null;
		tail = null;
		preview?.close();
		preview = null;
		if (k) await k.stop().catch(() => {});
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

	/** Vite restarts its server in place after a config or setup/ change: give it a moment, then wait until it answers. */
	async function waitAfterRestart() {
		await sleep(1500);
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
			starting = run().catch((e: unknown) => {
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
