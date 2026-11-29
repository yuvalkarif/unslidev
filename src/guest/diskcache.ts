// The disk images, kept in the Cache API under their SHA-256 (manifest.json),
// so that later visits read them from disk and a deploy, which gives every
// file on GitHub Pages a new ETag, changes nothing. public/coi-sw.js answers
// /unslidev-disk-cache/<sha256> from the cache, Range requests included. The
// key is at the origin's root, not under the app's base, so that main and
// its PR previews (/<repo>/pr/<n>/) share one copy of each image. The
// page stores an image only after checking its SHA-256, so a cached image
// needs no check in the guest.
//
// The page uses the cached URL only when the service worker that controls
// it answers that URL with the image (a one-byte Range GET). That leaves out
// the first visit, a hard reload, and a page controlled by an older worker
// without the disk cache (a PR preview's first visit, under main's worker).
// Otherwise the kernel reads the image from its network URL as before, and
// store() caches it once the guest is up.
//
// Pruning: every deployment on the origin shares the cache, and a guest in
// another tab may still read an image that this one has no use for. So
// prune() never drops an image the current manifest lists, nor one that any
// page used in the last GRACE_MS (localStorage keeps when each was last
// used; a running guest refreshes it), and it runs at boot, never after a
// store().

const DISKS = "unslidev-disks";
/** The preview relay's cache (public/vm-sw.js). */
const VM_CACHE = "unslidev-vm";
/** localStorage: { [sha256]: when a page last used that cached image (ms) }. */
const USED = "unslidev:disks-used";
/** How long an image nobody uses stays cached. */
export const GRACE_MS = 14 * 24 * 3600_000;

const PREFIX = "/unslidev-disk-cache/";
const key = (sha256: string) => new URL(`${PREFIX}${sha256}`, location.href).href;
const shaOf = (url: string) => new URL(url).pathname.slice(PREFIX.length).split("/")[0] ?? "";

const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");

function readUsed(): Record<string, number> | null {
	try {
		const v = JSON.parse(localStorage.getItem(USED) ?? "{}");
		return v && typeof v === "object" ? v : {};
	} catch {
		return null; // no localStorage: prune() keeps everything
	}
}

function writeUsed(m: Record<string, number>) {
	try { localStorage.setItem(USED, JSON.stringify(m)); } catch { /* not kept: prune() errs on keeping */ }
}

/** Record that a guest uses these images now. */
export function touch(sha256s: string[], now = Date.now()) {
	const m = readUsed();
	if (!m || !sha256s.length) return;
	for (const s of sha256s) m[s] = now;
	writeUsed(m);
}

/** The URL that serves this image from the cache, or null when it would not be served from there. */
export async function cachedUrl(sha256: string, name: string): Promise<string | null> {
	if (typeof caches === "undefined" || !navigator.serviceWorker?.controller) return null;
	try {
		const hit = await (await caches.open(DISKS)).match(key(sha256));
		if (!hit) return null;
		await hit.body?.cancel();
		// Through whichever worker controls the page now: it must serve the image, not 404 it.
		const url = `${key(sha256)}/${name}`;
		const r = await fetch(url, { headers: { range: "bytes=0-0" }, cache: "no-store" });
		await r.body?.cancel();
		if (r.status !== 206 || r.headers.get("etag") !== `"${sha256}"`) return null;
		touch([sha256]);
		return url;
	} catch {
		return null;
	}
}

/**
 * Cache the image at `url` (normally from the HTTP cache: the kernel just
 * read it) if its SHA-256 matches. Returns what happened, for the log.
 */
export async function store(url: string, sha256: string, size: number): Promise<string> {
	if (typeof caches === "undefined") return "no Cache API";
	const cache = await caches.open(DISKS);
	const k = key(sha256);
	if (!(await cache.match(k))) {
		const res = await fetch(url, { cache: "force-cache" });
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		const data = await res.arrayBuffer();
		if (data.byteLength !== size) throw new Error(`got ${data.byteLength} bytes, not ${size}`);
		const got = hex(await crypto.subtle.digest("SHA-256", data));
		if (got !== sha256) throw new Error(`its SHA-256 is ${got}, not ${sha256}`);
		await cache.put(k, new Response(data, { headers: { "content-type": "application/octet-stream", "content-length": String(size) } }));
	}
	touch([sha256]);
	return "cached";
}

/**
 * Drop the cached images that neither `keep` (the current manifest's) lists
 * nor any page used within GRACE_MS. An image with no record of use gets one
 * now, so it too stays for GRACE_MS. Returns the SHA-256s it dropped.
 */
export async function prune(keep: string[], now = Date.now()): Promise<string[]> {
	if (typeof caches === "undefined") return [];
	const used = readUsed();
	if (!used) return [];
	const dropped: string[] = [];
	try {
		const cache = await caches.open(DISKS);
		const present = new Set<string>();
		for (const r of await cache.keys()) {
			const sha = shaOf(r.url);
			present.add(sha);
			if (keep.includes(sha)) continue;
			const last = used[sha];
			if (typeof last !== "number") { used[sha] = now; continue; }
			if (now - last < GRACE_MS) continue;
			await cache.delete(r);
			present.delete(sha);
			dropped.push(sha);
		}
		for (const s of Object.keys(used)) if (!present.has(s)) delete used[s];
		writeUsed(used);
	} catch { /* nothing cached */ }
	return dropped;
}

/**
 * Drop the preview responses public/vm-sw.js cached for guests that are
 * gone: keep those of the vmIds in `live` (this page's guest, the saved
 * one) and of any vmId whose lock a tab holds (preview-ws.ts). Other
 * deployments' guests hold their lock while they run, so their entries stay.
 */
export async function prunePreviewCache(live: string[]): Promise<void> {
	if (typeof caches === "undefined") return;
	try {
		const held = navigator.locks ? (await navigator.locks.query()).held ?? [] : [];
		const keep = new Set([...live, ...held.flatMap((l) => l.name?.startsWith("kw-vm-") ? [l.name.slice(6)] : [])]);
		const cache = await caches.open(VM_CACHE);
		for (const r of await cache.keys()) {
			const id = /\/vm\/([A-Za-z0-9_-]{1,64})\/\d{1,5}\//.exec(new URL(r.url).pathname)?.[1];
			if (!id || !keep.has(id)) await cache.delete(r);
		}
	} catch { /* none */ }
}
