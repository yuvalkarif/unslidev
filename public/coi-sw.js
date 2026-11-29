// The editor's own service worker, for hosts that cannot send response
// headers (GitHub Pages). The kernel's worker CPUs share memory
// (SharedArrayBuffer), which needs a cross-origin isolated page: COOP
// same-origin and COEP require-corp on the document and on its workers'
// scripts. This worker adds them to those responses and leaves every other
// request alone (same-origin subresources need no CORP).
//
// Registered by src/coi.ts at the app's base, only when the page is not
// isolated already (the dev server and `vite preview` send the headers).
// The preview's worker (vm-sw.js, scope <base>vm/) is more specific, so
// preview documents stay its own.
//
// A plain script, not a module, and not part of the TypeScript build.
"use strict";

self.addEventListener("install", () => { self.skipWaiting(); });
self.addEventListener("activate", (event) => { event.waitUntil(self.clients.claim()); });

self.addEventListener("fetch", (event) => {
	const req = event.request;
	if (req.cache === "only-if-cached" && req.mode !== "same-origin") return;
	if (new URL(req.url).origin !== location.origin) return;
	if (req.mode !== "navigate" && req.destination !== "worker" && req.destination !== "sharedworker") return;
	event.respondWith(isolated(req));
});

async function isolated(req) {
	const res = await fetch(req);
	if (res.type === "opaqueredirect" || res.status === 0) return res;
	const headers = new Headers(res.headers);
	headers.set("cross-origin-opener-policy", "same-origin");
	headers.set("cross-origin-embedder-policy", "require-corp");
	headers.set("cross-origin-resource-policy", "same-origin");
	return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
