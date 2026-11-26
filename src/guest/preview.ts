// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// Adapted from unkernel (MIT, web/src/preview.ts) for unslidev: the page side
// of the guest preview, without unkernel's Browser window (React, window
// manager). The service worker public/vm-sw.js relays requests for
// /vm/<vmId>/<port>/<path> here; this page answers the ones for its vmId with
// vm.fetch() on the guest's 127.0.0.1:<port> (the full path: the guest's
// server has /vm/<vmId>/<port>/ as its base) and streams the body back in
// chunks. The message format is at the top of vm-sw.js. WebSockets take
// another way (preview-ws.ts). Same-origin: the guest's pages can reach this
// page, so trusted content only.
import { serveWebSockets, type GuestConnector } from "./preview-ws.ts";
import { serviceWorker, swSupported } from "./sw.ts";

/** What the relay needs of the kernel handle: the SDK's vm.fetch(), and vm.connect() for WebSockets. */
export interface GuestFetcher extends GuestConnector {
	fetch(input: string, init?: RequestInit): Promise<Response>;
}

interface RelayRequest {
	t: "kw-vm-fetch";
	vmId: string;
	port: number;
	method: string;
	/** Path and query. */
	path: string;
	headers: [string, string][];
	body: ArrayBuffer | null;
}

/** Relayed requests running at once; the rest wait. Vite's first page load asks for a few hundred modules. */
const MAX_ACTIVE = 12;
/** Chunks sent ahead of the service worker's asking. */
const CREDITS = 4;
/** Not passed on to the guest: hop-by-hop, and what vm.fetch() sets itself. */
const SKIP = new Set(["host", "connection", "keep-alive", "transfer-encoding", "upgrade", "content-length", "accept-encoding"]);

/** Service workers exist (secure contexts: https, localhost). */
export const previewSupported = swSupported;

/** A random vmId: the preview URLs' /vm/<vmId>/ (each guest its own, so tabs do not answer for each other). */
export const newVmId = (): string => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("");

export interface PreviewServer {
	/** Resolves once the service worker is active. */
	readonly ready: Promise<void>;
	/** Stop answering (requests then time out in the worker with a 502); every WebSocket ends. */
	close(): void;
	/** Requests answered so far, running now, and when the last one started or ended (performance.now()). */
	activity(): { served: number; active: number; last: number };
}

/**
 * Answer the preview's requests for vmId with the handle getVm() gives (null:
 * the kernel is not running, requests get 503). Registers the service worker.
 */
export function servePreview(vmId: string, getVm: () => GuestFetcher | null, log: (msg: string) => void = () => {}): PreviewServer {
	let active = 0;
	let served = 0;
	let last = 0;
	let closed = false;
	const waiting: Array<() => void> = [];
	const ws = serveWebSockets(vmId, getVm);

	const slot = (): Promise<void> => {
		if (active < MAX_ACTIVE) { active++; return Promise.resolve(); }
		return new Promise((r) => waiting.push(() => { active++; r(); }));
	};
	const release = () => { active--; served++; last = performance.now(); waiting.shift()?.(); };

	function onRelay(e: MessageEvent) {
		const d = e.data as Partial<RelayRequest> | null;
		const port = e.ports[0];
		// Another guest's (or another tab's) kernel: its own page answers.
		if (closed || !port || d?.t !== "kw-vm-fetch" || d.vmId !== vmId) return;
		port.postMessage({ t: "accept" });
		last = performance.now();
		void serve(d as RelayRequest, port);
	}

	async function serve(r: RelayRequest, port: MessagePort) {
		const abort = new AbortController();
		let cancelled = false, credits = CREDITS;
		let wake: (() => void) | null = null;
		port.onmessage = (e: MessageEvent<{ t?: string }>) => {
			if (e.data?.t === "more") credits++;
			else if (e.data?.t === "cancel") { cancelled = true; abort.abort(); }
			const w = wake;
			wake = null;
			w?.();
		};
		await slot();
		try {
			if (cancelled) return;
			const handle = getVm();
			if (!handle) { port.postMessage({ t: "error", status: 503, message: "The guest is not running: start it, then reload the preview." }); return; }
			const headers = new Headers();
			for (const [k, v] of r.headers) {
				if (SKIP.has(k.toLowerCase())) continue;
				try { headers.append(k, v); } catch { /* a value Headers refuses */ }
			}
			headers.set("accept-encoding", "identity"); // a synthesized response is not decoded by the browser
			const guest = `http://localhost:${r.port}`;
			if (headers.has("origin")) headers.set("origin", guest); // as the guest's server sees itself (CSRF checks)
			let res: Response;
			try {
				res = await handle.fetch(guest + r.path, { method: r.method, headers, body: r.body, redirect: "manual", signal: abort.signal });
			} catch (e) {
				if (!cancelled) port.postMessage({ t: "error", status: 502, message: `Nothing answered on the guest's port ${r.port} (${(e as Error)?.message ?? e}). Is the server up?` });
				return;
			}
			port.postMessage({ t: "head", status: res.status, statusText: res.statusText, headers: [...res.headers] });
			const reader = res.body?.getReader();
			if (reader) {
				for (;;) {
					while (credits <= 0 && !cancelled) await new Promise<void>((w) => { wake = w; });
					if (cancelled) { void reader.cancel().catch(() => {}); return; }
					const { done, value } = await reader.read();
					if (done) break;
					if (!value?.byteLength) continue;
					const copy = value.slice(); // its own ArrayBuffer to transfer (the stream's may be shared or reused)
					credits--;
					port.postMessage({ t: "chunk", data: copy.buffer }, [copy.buffer]);
				}
			}
			if (!cancelled) port.postMessage({ t: "end" });
		} catch (e) {
			if (!cancelled) port.postMessage({ t: "error", status: 502, message: `The guest's response failed: ${(e as Error)?.message ?? e}` });
		} finally {
			release();
			port.close();
		}
	}

	let ready: Promise<void>;
	if (previewSupported()) {
		navigator.serviceWorker.addEventListener("message", onRelay);
		navigator.serviceWorker.startMessages(); // this page is not controlled (the scope is /vm/)
		ready = serviceWorker().then(() => {});
		ready.catch((e: Error) => log(`[preview] the service worker failed: ${e.message}`));
	} else {
		ready = Promise.reject(new Error("The preview needs a secure context (https or localhost): it runs on a service worker."));
		ready.catch(() => {});
	}
	return {
		ready,
		close() {
			if (closed) return;
			closed = true;
			if (previewSupported()) navigator.serviceWorker.removeEventListener("message", onRelay);
			ws.close();
		},
		activity: () => ({ served, active: active + waiting.length, last }),
	};
}
