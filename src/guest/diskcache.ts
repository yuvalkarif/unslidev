// The disk images, kept in the Cache API under their SHA-256 (manifest.json),
// so that later visits read them from disk and a deploy, which gives every
// file on GitHub Pages a new ETag, changes nothing. public/coi-sw.js answers
// /unslidev-disk-cache/<sha256> from the cache, Range requests included. The
// key is at the origin's root, not under the app's base, so that main and
// its PR previews (/<repo>/pr/<n>/) share one copy of each image. The
// page stores an image only after checking its SHA-256, so a cached image
// needs no check in the guest.
//
// The page uses the cached URL only when the app's service worker controls
// it (not on the first visit, nor after a hard reload) and the cache has the
// image. Otherwise the kernel reads the image from its network URL as
// before, and store() caches it once the guest is up.

const DISKS = "unslidev-disks";
/** The preview relay's cache (public/vm-sw.js). */
const VM_CACHE = "unslidev-vm";

const key = (sha256: string) => new URL(`/unslidev-disk-cache/${sha256}`, location.href).href;

const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");

/** The URL that serves this image from the cache, or null when it would not be served from there. */
export async function cachedUrl(sha256: string, name: string): Promise<string | null> {
	if (typeof caches === "undefined" || !navigator.serviceWorker?.controller) return null;
	try {
		const hit = await (await caches.open(DISKS)).match(key(sha256));
		if (!hit) return null;
		await hit.body?.cancel();
		return `${key(sha256)}/${name}`;
	} catch {
		return null;
	}
}

/**
 * Cache the image at `url` (normally from the HTTP cache: the kernel just
 * read it) if its SHA-256 matches, and drop every other cached image.
 * Returns what happened, for the log.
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
	return "cached";
}

/** Drop the cached images other than these (an image changed). */
export async function keepOnly(sha256s: string[]): Promise<void> {
	if (typeof caches === "undefined") return;
	try {
		const cache = await caches.open(DISKS);
		const keep = new Set(sha256s.map(key));
		for (const r of await cache.keys()) if (!keep.has(r.url)) await cache.delete(r);
	} catch { /* nothing cached */ }
}

/** Forget the preview responses public/vm-sw.js cached: a fresh guest has another vmId and maybe other modules. */
export async function clearPreviewCache(): Promise<void> {
	if (typeof caches === "undefined") return;
	try { await caches.delete(VM_CACHE); } catch { /* none */ }
}
