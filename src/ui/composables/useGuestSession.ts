// Owns the SlidevGuest: boot, status/log streams, and the debounced
// editor -> guest sync of each project file.
import { computed, onBeforeUnmount, reactive, ref, shallowRef } from "vue";
import { track } from "../../analytics.ts";
import type { GuestPhase, GuestStatus, ProjectFiles, SlidevGuest } from "../../guest/types.ts";
import { fromUtf8 } from "../../project/hash.ts";
import { ENTRY } from "../../project/paths.ts";

export type SyncState = "synced" | "pending" | "queued" | "writing" | "error";

const WRITE_DEBOUNCE_MS = 400;
const MAX_LOG_LINES = 4000;

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)|\x1b[()][0-9A-B]/g;

export function browserSupport(): string[] {
	const problems: string[] = [];
	const wasm = globalThis.WebAssembly as unknown as { Suspending?: unknown } | undefined;
	if (!wasm) problems.push("WebAssembly is not available.");
	else if (typeof wasm.Suspending !== "function")
		problems.push("WebAssembly JSPI (WebAssembly.Suspending) is not supported. Use a recent Chrome or Edge (137+).");
	if (!globalThis.crossOriginIsolated)
		problems.push("The page is not cross-origin isolated (needs COOP/COEP headers), so SharedArrayBuffer is unavailable.");
	if (!("serviceWorker" in navigator)) problems.push("Service workers are unavailable (private window or insecure origin?).");
	return problems;
}

export function useGuestSession(options: { mock: boolean; onGuest?: (g: SlidevGuest) => Array<() => void> }) {
	const guest = shallowRef<SlidevGuest | null>(null);
	const status = ref<GuestStatus>({ phase: "idle", message: "Waiting to start", elapsedMs: 0 });
	const unsupported = ref<string[]>([]);
	const logLines = ref<string[]>([]);
	const sync = ref<SyncState>("synced");
	const syncError = ref("");
	/** elapsedMs at which each phase was first entered in this run. */
	const phaseAt = reactive<Partial<Record<GuestPhase, number>>>({});
	const now = ref(performance.now());
	const startedAt = ref(0);
	let partial = "";
	let unsubs: (() => void)[] = [];
	let ticker: ReturnType<typeof setInterval> | undefined;

	const ready = computed(() => status.value.phase === "ready");
	const busy = computed(() => !["idle", "ready", "error"].includes(status.value.phase));
	const elapsedMs = computed(() => {
		if (!startedAt.value) return 0;
		if (!busy.value) return status.value.elapsedMs || now.value - startedAt.value;
		return Math.max(status.value.elapsedMs, now.value - startedAt.value);
	});

	function pushLog(text: string) {
		const clean = (partial + text.replace(ANSI, "")).replace(/\r\n/g, "\n");
		const parts = clean.split("\n");
		partial = parts.pop() ?? "";
		// A bare \r rewinds the line (progress bars): keep what follows it.
		const lines = parts.map((l) => l.slice(l.lastIndexOf("\r") + 1));
		if (!lines.length) return;
		const next = logLines.value.concat(lines);
		logLines.value = next.length > MAX_LOG_LINES ? next.slice(-MAX_LOG_LINES) : next;
	}
	function note(text: string) {
		pushLog(`⁣${text}\n`); // invisible marker: UI renders these as notes
	}

	function onStatus(s: GuestStatus) {
		if (!options.mock && s.phase !== status.value.phase) {
			if (s.phase === "ready") track("vm_ready", { boot_seconds: Math.round(s.elapsedMs / 1000) });
			if (s.phase === "error") track("vm_error", { phase: status.value.phase });
		}
		status.value = { ...s };
		if (phaseAt[s.phase] === undefined) phaseAt[s.phase] = s.elapsedMs;
		if (s.phase === "ready") void flush();
		if (s.phase === "error") note(`error: ${s.error ?? s.message}`);
		if (s.phase === "ready" || s.phase === "error") stopTicker();
	}
	function stopTicker() {
		if (ticker) clearInterval(ticker);
		ticker = undefined;
	}

	// --- writes: per path, debounced; the newest content of each path wins ---
	type Data = string | Uint8Array;
	const latest = new Map<string, Data>();
	const lastSent = new Map<string, Data>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let inflight: Promise<void> | null = null;

	const same = (a: Data | undefined, b: Data | undefined) => {
		if (a === b) return true;
		if (a === undefined || b === undefined || typeof a === "string" || typeof b === "string") return false;
		return a.length === b.length && a.every((x, i) => x === b[i]);
	};
	const dirtyPaths = () => [...latest].filter(([p, d]) => !same(d, lastSent.get(p))).map(([p]) => p);

	function schedule(markdown: string) {
		scheduleFile(ENTRY, markdown);
	}

	function scheduleFile(path: string, data: Data) {
		latest.set(path, data);
		if (timer) clearTimeout(timer);
		timer = undefined;
		settle();
		if (dirtyPaths().length) timer = setTimeout(() => void flush(), WRITE_DEBOUNCE_MS);
	}

	/** Content the guest already has (it changed it, or a sync wrote it): nothing to send. */
	function markSynced(path: string, data: Data) {
		latest.set(path, data);
		lastSent.set(path, data);
	}
	function forget(path: string) {
		latest.delete(path);
		lastSent.delete(path);
	}
	/** Whether the page has edits to this path the guest doesn't have yet. */
	function isPending(path: string) {
		return latest.has(path) && !same(latest.get(path), lastSent.get(path));
	}

	/** Guest file operations (a remove, a rename, a project sync) running now. */
	let ops = 0;
	function settle() {
		if (syncError.value) sync.value = "error";
		else if (inflight || ops) sync.value = "writing";
		else if (dirtyPaths().length) sync.value = ready.value ? "pending" : "queued";
		else sync.value = "synced";
	}
	function failed(what: string, e: unknown) {
		syncError.value = e instanceof Error ? e.message : String(e);
		note(`${what} failed: ${syncError.value}`);
	}

	/**
	 * Run a file operation on the guest, if there is one: the sync state says
	 * "Syncing" until it ends, and "Sync failed" if it throws (it rethrows).
	 */
	async function guestOp<T>(what: string, fn: (g: SlidevGuest) => Promise<T>): Promise<T | undefined> {
		const g = guest.value;
		if (!g) return undefined;
		ops++;
		syncError.value = "";
		settle();
		try {
			return await fn(g);
		} catch (e) {
			failed(what, e);
			throw e;
		} finally {
			ops--;
			settle();
		}
	}

	/**
	 * Send every pending edit to the guest. Resolves with the first write's
	 * error message, or null once the guest has them all (or isn't up yet:
	 * then they wait for it, and `sync` says "queued").
	 */
	async function flush(): Promise<string | null> {
		if (timer) clearTimeout(timer);
		timer = undefined;
		const g = guest.value;
		if (!g || !ready.value) {
			settle();
			return null;
		}
		if (inflight) {
			await inflight;
			return flush();
		}
		const batch = dirtyPaths().map((p) => [p, latest.get(p)!] as const);
		if (!batch.length) {
			settle();
			return syncError.value || null;
		}
		syncError.value = "";
		let error: string | null = null;
		inflight = Promise.all(
			batch.map(([p, d]) =>
				g.writeFile(p, d).then(
					// Forgotten meanwhile (deleted or renamed): the guest's copy is not the page's.
					() => void (latest.has(p) && lastSent.set(p, d)),
					(e: unknown) => {
						failed(`writing ${p}`, e);
						error ??= syncError.value;
					},
				),
			),
		).then(() => {}).finally(() => {
			inflight = null;
		});
		settle();
		await inflight;
		if (!error && dirtyPaths().length) return flush();
		settle();
		return error;
	}

	// --- lifecycle ------------------------------------------------------------
	/** Start a guest with the project as `project()` returns it when the guest is created, so a change made meanwhile is not lost. */
	async function boot(project: () => ProjectFiles) {
		await shutdown();
		for (const k of Object.keys(phaseAt)) delete phaseAt[k as GuestPhase];
		latest.clear();
		lastSent.clear();
		sync.value = "synced";
		startedAt.value = performance.now();
		now.value = startedAt.value;
		stopTicker();
		ticker = setInterval(() => (now.value = performance.now()), 250);

		if (!options.mock) {
			unsupported.value = browserSupport();
			if (unsupported.value.length) {
				stopTicker();
				track("browser_unsupported", { jspi: typeof (globalThis.WebAssembly as { Suspending?: unknown } | undefined)?.Suspending === "function", isolated: globalThis.crossOriginIsolated, service_worker: "serviceWorker" in navigator });
				status.value = { phase: "error", message: "This browser can't run the VM", error: unsupported.value.join(" "), elapsedMs: 0 };
				return;
			}
		}

		let g: SlidevGuest;
		try {
			if (options.mock) g = (await import("../../guest/mock.ts")).createMockGuest();
			else g = (await import("../../guest/index.ts")).createSlidevGuest();
		} catch (e) {
			fail(e, "Could not create the guest");
			return;
		}
		guest.value = g;
		unsubs = [g.onStatus(onStatus), g.onLog(pushLog), ...(options.onGuest?.(g) ?? [])];
		onStatus(g.status);
		try {
			const files = project();
			await g.start(fromUtf8(files.get(ENTRY) ?? new Uint8Array()), files);
		} catch (e) {
			fail(e, "The guest failed to start");
		}
	}

	function fail(e: unknown, message: string) {
		const error = e instanceof Error ? e.message : String(e);
		if (!options.mock && status.value.phase !== "error") track("vm_error", { phase: status.value.phase });
		stopTicker();
		status.value = { phase: "error", message, error, elapsedMs: status.value.elapsedMs || performance.now() - startedAt.value };
		note(`${message}: ${error}`);
	}

	async function shutdown() {
		unsubs.forEach((u) => u());
		unsubs = [];
		const g = guest.value;
		guest.value = null;
		if (g) await g.stop().catch(() => {});
	}

	async function exec(cmd: string) {
		const g = guest.value;
		if (!g) return;
		pushLog(`⁣$ ${cmd}\n`);
		try {
			const r = await g.exec(cmd);
			if (r.stdout) pushLog(r.stdout.endsWith("\n") ? r.stdout : r.stdout + "\n");
			if (r.stderr) pushLog(r.stderr.endsWith("\n") ? r.stderr : r.stderr + "\n");
			if (r.exitCode) note(`exit ${r.exitCode}`);
		} catch (e) {
			note(`exec failed: ${e instanceof Error ? e.message : String(e)}`);
		}
	}

	function clearLog() {
		logLines.value = [];
	}

	onBeforeUnmount(() => {
		stopTicker();
		void shutdown();
	});

	return { guest, status, ready, busy, elapsedMs, phaseAt, unsupported, logLines, sync, syncError, boot, schedule, scheduleFile, markSynced, forget, isPending, flush, guestOp, exec, clearLog };
}

export type GuestSession = ReturnType<typeof useGuestSession>;
