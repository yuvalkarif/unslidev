// The editor's own service worker (scope: the app's base), registered by
// src/coi.ts. Two jobs:
//
// 1. Cross-origin isolation for hosts that cannot send response headers
//    (GitHub Pages). The kernel's worker CPUs share memory
//    (SharedArrayBuffer), which needs COOP same-origin and COEP require-corp
//    on the document and on its workers' scripts. This worker adds them to
//    those responses. Same-origin subresources need no CORP.
//
// 2. The disk images from the Cache API (src/guest/diskcache.ts). The page
//    keeps each image it has checked against manifest.json's SHA-256 in the
//    cache "unslidev-disks", under /unslidev-disk-cache/<sha256> (at the
//    origin's root: main and its PR previews share it). A request for
//    that URL from the page or its kernel worker (a blob worker, which this
//    worker controls with its page) is answered from there, Range requests
//    included, with the SHA-256 as its ETag. A deploy then changes neither
//    the bytes nor the disk's identity, so the browser downloads nothing and
//    the saved guest stays good. Not in the cache: 404, and the page uses
//    the network URL.
//
// The preview's worker (vm-sw.js, scope <base>vm/) is more specific, so
// preview documents stay its own.
//
// A plain script, not a module, and not part of the TypeScript build.
"use strict";

const DISKS = "unslidev-disks";
const DISK_PREFIX = "/unslidev-disk-cache/";

self.addEventListener("install", () => { self.skipWaiting(); });
self.addEventListener("activate", (event) => { event.waitUntil(self.clients.claim()); });

self.addEventListener("fetch", (event) => {
	const req = event.request;
	if (req.cache === "only-if-cached" && req.mode !== "same-origin") return;
	const url = new URL(req.url);
	if (url.origin !== location.origin) return;
	if (url.pathname.startsWith(DISK_PREFIX)) { event.respondWith(disk(req, url)); return; }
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

/** An image from the cache: the whole of it, or the one range asked for. */
async function disk(req, url) {
	const sha = url.pathname.slice(DISK_PREFIX.length).split("/")[0];
	const hit = await (await caches.open(DISKS)).match(`${url.origin}${DISK_PREFIX}${sha}`);
	if (!hit) return new Response("not cached\n", { status: 404, headers: { "cache-control": "no-store" } });
	// A Cache API body as a Blob stays on disk: slice() reads only the range.
	const blob = await hit.blob();
	const size = blob.size;
	const headers = {
		"content-type": "application/octet-stream", "accept-ranges": "bytes", "etag": `"${sha}"`,
		"cache-control": "no-store", "cross-origin-resource-policy": "same-origin",
	};
	const range = req.headers.get("range");
	if (!range) return new Response(req.method === "HEAD" ? null : blob, { status: 200, headers: { ...headers, "content-length": String(size) } });
	const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
	let start = m && m[1] !== "" ? Number(m[1]) : NaN, end = m && m[2] !== "" ? Number(m[2]) : size - 1;
	if (m && m[1] === "" && m[2] !== "") { start = Math.max(0, size - Number(m[2])); end = size - 1; } // bytes=-N
	if (!(start >= 0) || start >= size || end < start) {
		return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${size}` } });
	}
	end = Math.min(end, size - 1);
	const part = blob.slice(start, end + 1);
	return new Response(req.method === "HEAD" ? null : part, {
		status: 206,
		headers: { ...headers, "content-length": String(part.size), "content-range": `bytes ${start}-${end}/${size}` },
	});
}
