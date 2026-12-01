// The prebuilt guest's preview pack (image/snapshot.mjs): the responses
// public/vm-sw.js would have kept in its cache ("unslidev-vm") had the page
// loaded the preview itself, so that a first visit's preview takes Vite's
// optimized dependencies from there instead of through the guest.
//
// The file is gzip of: a u32 (little-endian) N, N bytes of UTF-8 JSON
// {entries: [{path, status, headers, offset, length}]}, then the bodies,
// which offset and length index (from the end of the JSON). `path` is the
// request's path and query, the app's base included.
//
// Only what vm-sw.js itself stores goes in, stored as it would store it
// (the same URL key, the guest's headers less those it drops, its COEP and
// CORP): 200s for <base>vm/<vmId>/<port>/node_modules/.vite/..., immutable,
// without Vary: *. The entries are the prebuilt guest's vmId only. Before
// seeding, the cache's other entries of that vmId go: an earlier deploy's
// prebuilt guest (its `?v=` hashes are not this one's, but nothing else
// would ever drop them while some tab holds that vmId).

const VM_CACHE = "unslidev-vm";
/** vm-sw.js's DROP, and the headers it sets. */
const DROP = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-connection", "set-cookie", "set-cookie2",
	"cross-origin-embedder-policy", "cross-origin-resource-policy", "cross-origin-opener-policy"]);
const OPTIMIZED = /^\/node_modules\/\.vite\/[^?]*$/;

export interface PackEntry {
	path: string;
	status: number;
	headers: Record<string, string>;
	body: Uint8Array;
}

/** The entries of a decompressed pack (throws on a malformed one). */
export function parsePack(bytes: Uint8Array): PackEntry[] {
	if (bytes.length < 4) throw new Error("the preview pack is truncated");
	const n = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true);
	if (4 + n > bytes.length) throw new Error("the preview pack's index runs past its end");
	const index = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + n))) as { entries?: unknown };
	if (!Array.isArray(index.entries)) throw new Error("the preview pack has no entries");
	const bodies = bytes.subarray(4 + n);
	return index.entries.map((e: unknown, i: number) => {
		const { path, status, headers, offset, length } = (e ?? {}) as Record<string, unknown>;
		if (typeof path !== "string" || !path.startsWith("/") || typeof status !== "number" || !headers || typeof headers !== "object" ||
			!Number.isInteger(offset) || !Number.isInteger(length) || (offset as number) < 0 || (length as number) < 0 ||
			(offset as number) + (length as number) > bodies.length) throw new Error(`the preview pack's entry ${i} is malformed`);
		const h: Record<string, string> = {};
		for (const [k, v] of Object.entries(headers)) if (typeof v === "string") h[k.toLowerCase()] = v;
		return { path, status, headers: h, body: bodies.subarray(offset as number, (offset as number) + (length as number)) };
	});
}

/** Whether vm-sw.js would cache this response of the guest at <prefix> (<base>vm/<vmId>/<port>). */
export function cacheable(e: PackEntry, prefix: string): boolean {
	if (e.status !== 200 || !e.path.startsWith(`${prefix}/`)) return false;
	if (!OPTIMIZED.test(e.path.slice(prefix.length).split("?")[0]!)) return false;
	if (!/\bimmutable\b/i.test(e.headers["cache-control"] ?? "")) return false;
	return !/(^|,)\s*\*\s*(,|$)/.test(e.headers.vary ?? "");
}

/** The headers vm-sw.js stores with a relayed response. */
export function storedHeaders(h: Record<string, string>): Headers {
	const out = new Headers();
	for (const [k, v] of Object.entries(h)) {
		if (DROP.has(k)) continue;
		try { out.append(k, v); } catch { /* a value the browser refuses */ }
	}
	out.set("cross-origin-embedder-policy", "require-corp");
	out.set("cross-origin-resource-policy", "same-origin");
	return out;
}

async function sha256(b: Uint8Array<ArrayBuffer>) {
	return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", b)), (x) => x.toString(16).padStart(2, "0")).join("");
}

/**
 * Seed the preview cache from the pack at `url` (its size and SHA-256
 * checked first) for the guest at <prefix>, after dropping that prefix's
 * other entries. Without a pack, only the drop. Returns what it did, for
 * the log; throws when the pack is unusable (the cache is then only pruned).
 */
export async function seedPreviewCache(prefix: string, pack: { url: string; size: number; sha256: string } | null): Promise<string> {
	if (typeof caches === "undefined") return "no Cache API";
	let entries: PackEntry[] = [];
	if (pack) {
		const r = await fetch(pack.url);
		if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
		const packed = new Uint8Array(await r.arrayBuffer());
		if (packed.byteLength !== pack.size) throw new Error(`it has ${packed.byteLength} bytes, not ${pack.size}`);
		if ((await sha256(packed)) !== pack.sha256) throw new Error("its SHA-256 does not match the manifest's");
		const raw = new Uint8Array(await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
		entries = parsePack(raw).filter((e) => cacheable(e, prefix));
	}
	const cache = await caches.open(VM_CACHE);
	const keep = new Set(entries.map((e) => new URL(e.path, location.origin).href));
	let dropped = 0;
	for (const req of await cache.keys()) {
		const u = new URL(req.url);
		if (u.pathname.startsWith(`${prefix}/`) && !keep.has(u.href) && await cache.delete(req)) dropped++;
	}
	await Promise.all(entries.map((e) => cache.put(new Request(new URL(e.path, location.origin)),
		new Response(e.body.slice(), { status: 200, statusText: "OK", headers: storedHeaders(e.headers) }))));
	return `${entries.length} preview responses cached${dropped ? `, ${dropped} older ones dropped` : ""}`;
}
