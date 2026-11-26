// Owns the SlidevGuest: boot, status/log streams, and the debounced
// editor -> guest slides.md sync.
import { computed, onBeforeUnmount, reactive, ref, shallowRef } from "vue";
import type { GuestPhase, GuestStatus, SlidevGuest } from "../../guest/types.ts";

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

export function useGuestSession(options: { mock: boolean }) {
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

	// --- writes -------------------------------------------------------------
	let latest = "";
	let lastSent = "";
	let timer: ReturnType<typeof setTimeout> | undefined;
	let inflight: Promise<void> | null = null;

	function schedule(markdown: string) {
		latest = markdown;
		if (timer) clearTimeout(timer);
		if (markdown === lastSent && !inflight) {
			sync.value = "synced";
			return;
		}
		sync.value = ready.value ? "pending" : "queued";
		timer = setTimeout(() => void flush(), WRITE_DEBOUNCE_MS);
	}

	async function flush(): Promise<void> {
		if (timer) clearTimeout(timer);
		timer = undefined;
		const g = guest.value;
		if (!g || !ready.value) {
			if (latest !== lastSent) sync.value = "queued";
			return;
		}
		if (inflight) {
			await inflight;
			return flush();
		}
		if (latest === lastSent) {
			sync.value = "synced";
			return;
		}
		const snapshot = latest;
		sync.value = "writing";
		inflight = g
			.writeSlides(snapshot)
			.then(() => {
				lastSent = snapshot;
				syncError.value = "";
			})
			.catch((e: unknown) => {
				syncError.value = e instanceof Error ? e.message : String(e);
				note(`writeSlides failed: ${syncError.value}`);
			})
			.finally(() => {
				inflight = null;
			});
		await inflight;
		if (syncError.value) sync.value = "error";
		else if (latest !== lastSent) return flush();
		else sync.value = "synced";
	}

	// --- lifecycle ------------------------------------------------------------
	async function boot(markdown: string) {
		await shutdown();
		for (const k of Object.keys(phaseAt)) delete phaseAt[k as GuestPhase];
		latest = lastSent = markdown;
		sync.value = "synced";
		startedAt.value = performance.now();
		now.value = startedAt.value;
		stopTicker();
		ticker = setInterval(() => (now.value = performance.now()), 250);

		if (!options.mock) {
			unsupported.value = browserSupport();
			if (unsupported.value.length) {
				stopTicker();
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
		unsubs = [g.onStatus(onStatus), g.onLog(pushLog)];
		onStatus(g.status);
		try {
			await g.start(markdown);
		} catch (e) {
			fail(e, "The guest failed to start");
		}
	}

	function fail(e: unknown, message: string) {
		const error = e instanceof Error ? e.message : String(e);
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

	return { guest, status, ready, busy, elapsedMs, phaseAt, unsupported, logLines, sync, syncError, boot, schedule, flush, exec, clearLog };
}

export type GuestSession = ReturnType<typeof useGuestSession>;
