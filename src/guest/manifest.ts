// public/images/manifest.json (image/manifest.mjs): each image's size, MD5
// and SHA-256 under its file name, the image's themes, and the prebuilt warm
// guests (image/snapshot.mjs), one per app base. Read as JSON, checked
// field by field: an entry that does not look right is left out.

/** An image: what the guest checks the bytes it reads against. */
export interface ImageEntry { size: number; md5: string; sha256?: string }

/** A prebuilt warm guest: the zstd of an encodeSnapshot(), beside the manifest. */
export interface SnapshotEntry {
	file: string;
	/** Size and SHA-256 of the compressed file. */
	size: number;
	sha256: string;
	/** Size and snapcache.digest() of the decompressed snapshot. */
	bytes: number;
	digest: string;
	/** src/guest/index.ts's SNAP_FORMAT when it was taken. */
	format: number;
	/** The app base its Slidev serves under (<appBase>vm/<vmId>/<port>/). */
	appBase: string;
	vmId: string;
	port: number;
	cpus: number;
	memoryMiB: number;
	/** Its disks' ids, as resolveDisks() gives them (Disk.id). */
	disks: string[];
	/** Optional: the preview's immutable responses, for the preview cache (previewpack.ts). */
	preview?: { file: string; size: number; sha256: string };
}

export interface Manifest {
	images: Record<string, ImageEntry>;
	themes: string[];
	snapshots: SnapshotEntry[];
}

/** What a saved or prebuilt guest must have been taken with, for this page to restore it. */
export interface GuestFit {
	format: number;
	appBase: string;
	port: number;
	memoryMiB: number;
	cpus: number;
	disks: string[];
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isHex = (v: unknown): v is string => isStr(v) && /^[0-9a-f]{64}$/.test(v);
/** A file beside the manifest: a plain name, nothing that climbs out. */
const isFile = (v: unknown): v is string => isStr(v) && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v);

function snapshotEntry(v: unknown): SnapshotEntry | null {
	if (!isObj(v)) return null;
	const { file, size, sha256, bytes, digest, format, appBase, vmId, port, cpus, memoryMiB, disks, preview } = v;
	if (!isFile(file) || !isNum(size) || !isHex(sha256) || !isNum(bytes) || !isStr(digest) || !isNum(format) || !isStr(appBase) ||
		!isStr(vmId) || !/^[A-Za-z0-9_-]{1,64}$/.test(vmId) || !isNum(port) || !isNum(cpus) || !isNum(memoryMiB) ||
		!Array.isArray(disks) || !disks.every(isStr)) return null;
	const e: SnapshotEntry = { file, size, sha256, bytes, digest, format, appBase, vmId, port, cpus, memoryMiB, disks: [...disks] };
	if (isObj(preview) && isFile(preview.file) && isNum(preview.size) && isHex(preview.sha256)) e.preview = { file: preview.file, size: preview.size, sha256: preview.sha256 };
	return e;
}

/** The manifest's JSON as a Manifest (null: not an object). */
export function parseManifest(json: unknown): Manifest | null {
	if (!isObj(json)) return null;
	const images: Record<string, ImageEntry> = {};
	for (const [k, v] of Object.entries(json)) {
		if (k === "themes" || k === "snapshots" || !isObj(v) || !isNum(v.size) || !isStr(v.md5)) continue;
		images[k] = { size: v.size, md5: v.md5, ...(isStr(v.sha256) ? { sha256: v.sha256 } : {}) };
	}
	const themes = Array.isArray(json.themes) ? json.themes.filter(isStr) : [];
	const snapshots = Array.isArray(json.snapshots) ? json.snapshots.flatMap((s) => snapshotEntry(s) ?? []) : [];
	return { images, themes, snapshots };
}

/** The manifest at `url`, or null (none, or unreadable). */
export async function loadManifest(url: string): Promise<Manifest | null> {
	try {
		const r = await fetch(url, { cache: "no-cache" });
		return r.ok ? parseManifest(await r.json()) : null;
	} catch {
		return null;
	}
}

/** Where the images are by default (VITE_IMAGES_BASE: PR previews on GitHub Pages share the main site's), as absolute URLs. */
export function defaultImages(): { distroUrl: string; imageUrl: string; manifestUrl: string } {
	const images = import.meta.env.VITE_IMAGES_BASE ?? `${import.meta.env.BASE_URL}images/`;
	const imageUrl = new URL(`${images}slidev.erofs`, location.href).href;
	return { distroUrl: new URL(`${images}alpine.erofs`, location.href).href, imageUrl, manifestUrl: new URL("manifest.json", imageUrl).href };
}

/**
 * The manifest's name for the image at `url`: the entry whose URL (resolved
 * beside the manifest) is `url` exactly, query included, the fragment aside.
 * Else null: another image, or the same path with a query that may pick
 * other bytes.
 */
export function manifestKey(url: string, images: Record<string, ImageEntry> | null, manifestUrl: string): string | null {
	if (!images) return null;
	const want = new URL(url);
	want.hash = "";
	return Object.keys(images).find((k) => new URL(k, manifestUrl).href === want.href) ?? null;
}

/**
 * The disk ids resolveDisks() gives these images when the server agrees with
 * the manifest on their sizes, or null when the manifest lacks one's SHA-256.
 */
export function expectedDiskIds(m: Manifest, urls: string[], manifestUrl: string): string[] | null {
	const ids = urls.map((u) => {
		const k = manifestKey(u, m.images, manifestUrl);
		const sha = k ? m.images[k]?.sha256 : undefined;
		return k && sha ? `${k}#sha256:${sha}` : null;
	});
	return ids.every((id) => id !== null) ? ids as string[] : null;
}

/** Whether a guest taken with `got` can be restored where `want` holds. */
export function fits(got: GuestFit, want: GuestFit): boolean {
	return got.format === want.format && got.appBase === want.appBase && got.cpus === want.cpus && got.memoryMiB === want.memoryMiB &&
		got.port === want.port && got.disks.join("\n") === want.disks.join("\n");
}

/** The prebuilt guest this page can restore, if the manifest has one. */
export function matchSnapshot(snapshots: SnapshotEntry[], want: GuestFit): SnapshotEntry | null {
	return snapshots.find((s) => fits(s, want)) ?? null;
}
