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
//    the saved guest stays good. Not in the cache: the network URL the
//    page put in the query (?src=<url>&size=<bytes>), the request's range
//    of it, with the same ETag, so a guest whose image left the cache
//    while it ran (another tab, a cleared cache) goes on reading. The
//    response must have the size the page expects, or it is a 404. Without
//    ?src=: 404, and the page uses the network URL.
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

/**
 * An image from the cache: the whole of it, or the one range a GET asks for.
 * A HEAD gets the length without reading the image. An If-Range that is not
 * the image's ETag (strong, its SHA-256) gets the whole image.
 */
async function disk(req, url) {
	const sha = url.pathname.slice(DISK_PREFIX.length).split("/")[0];
	const hit = await (await caches.open(DISKS)).match(`${url.origin}${DISK_PREFIX}${sha}`);
	const etag = `"${sha}"`;
	if (!hit) return network(req, url, etag);
	const headers = {
		"content-type": "application/octet-stream", "accept-ranges": "bytes", "etag": etag,
		"cache-control": "no-store", "cross-origin-resource-policy": "same-origin",
	};
	if (req.method === "HEAD") {
		const length = hit.headers.get("content-length") ?? String((await hit.blob()).size);
		hit.body?.cancel().catch(() => {});
		return new Response(null, { status: 200, headers: { ...headers, "content-length": length } });
	}
	// A Cache API body as a Blob stays on disk: slice() reads only the range.
	const blob = await hit.blob();
	const size = blob.size;
	const whole = () => new Response(blob, { status: 200, headers: { ...headers, "content-length": String(size) } });
	const range = req.method === "GET" ? req.headers.get("range") : null;
	if (!range) return whole();
	const ifRange = req.headers.get("if-range");
	if (ifRange !== null && ifRange.trim() !== etag) return whole();
	const m = /^bytes\s*=\s*(\d*)\s*-\s*(\d*)$/i.exec(range.trim());
	if (!m) return whole(); // another unit, or several ranges: the whole image, as RFC 9110 allows
	let start = m[1] !== "" ? Number(m[1]) : NaN, end = m[2] !== "" ? Number(m[2]) : size - 1;
	if (m[1] === "" && m[2] !== "") { start = Math.max(0, size - Number(m[2])); end = size - 1; } // bytes=-N
	if (!(start >= 0) || start >= size || end < start) {
		return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${size}` } });
	}
	end = Math.min(end, size - 1);
	const part = blob.slice(start, end + 1);
	return new Response(part, {
		status: 206,
		headers: { ...headers, "content-length": String(part.size), "content-range": `bytes ${start}-${end}/${size}` },
	});
}

const notCached = () => new Response("not cached\n", { status: 404, headers: { "cache-control": "no-store" } });

/**
 * The image is not cached (any more): the same request to its network URL
 * (?src=), past If-Range (the network's ETag is not the SHA-256), answered
 * under the cached URL's ETag. Only an http(s) URL, and only when the
 * total size matches ?size=: other bytes are not this image.
 */
async function network(req, url, etag) {
	const src = url.searchParams.get("src");
	const size = url.searchParams.get("size");
	let target;
	try { target = new URL(src ?? ""); } catch { return notCached(); }
	if (!/^https?:$/.test(target.protocol) || !size) return notCached();
	const headers = new Headers();
	const range = req.headers.get("range");
	if (range && req.method === "GET") headers.set("range", range);
	let res;
	try {
		res = await fetch(target.href, { method: req.method === "HEAD" ? "HEAD" : "GET", headers, cache: "no-cache", credentials: "same-origin" });
	} catch {
		return new Response("network error\n", { status: 502, headers: { "cache-control": "no-store" } });
	}
	const total = res.status === 206 ? /\/(\d+)\s*$/.exec(res.headers.get("content-range") ?? "")?.[1] : res.headers.get("content-length");
	if ((res.status !== 200 && res.status !== 206) || total !== size) {
		res.body?.cancel().catch(() => {});
		return res.status === 416 ? new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } }) : notCached();
	}
	const out = new Headers({
		"content-type": "application/octet-stream", "accept-ranges": "bytes", "etag": etag,
		"cache-control": "no-store", "cross-origin-resource-policy": "same-origin",
	});
	for (const h of ["content-length", "content-range"]) { const v = res.headers.get(h); if (v !== null) out.set(h, v); }
	return new Response(req.method === "HEAD" ? null : res.body, { status: res.status, headers: out });
}
