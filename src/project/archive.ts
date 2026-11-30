// Zip export and import, and import from GitHub (a repo, a folder in one, or
// a gist). The VM has no network: the page fetches, and the caller writes
// the result to the store and the guest.
import { AsyncUnzipInflate, Unzip, Zip, ZipDeflate, ZipPassThrough, type UnzipFile } from "fflate";
import { dirName, extName, IGNORED_DIRS, projectPath, reservedFolder } from "./paths.ts";

export interface ImportedFile {
	path: string;
	bytes: Uint8Array;
}

/** At most this much in one import, so a huge repo can't fill IndexedDB. */
export const IMPORT_MAX_BYTES = 64 * 2 ** 20;
export const IMPORT_MAX_FILES = 2000;

/** Formats that are compressed already: stored as they are. */
const COMPRESSED = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "mp4", "webm", "mov", "mp3", "ogg", "woff", "woff2", "zip", "gz", "pdf"]);

export function zipProject(files: Iterable<{ path: string; bytes: Uint8Array; mtime?: number }>): Uint8Array {
	// One entry at a time (fflate's streaming Zip): zipSync's object of names
	// would make a file named __proto__ a prototype, not an entry.
	const chunks: Uint8Array[] = [];
	let failure: unknown = null;
	const zip = new Zip((err, chunk) => {
		if (err) failure ??= err;
		else chunks.push(chunk);
	});
	for (const f of files) {
		const entry = COMPRESSED.has(extName(f.path)) ? new ZipPassThrough(f.path) : new ZipDeflate(f.path, { level: 6 });
		entry.mtime = f.mtime ?? Date.now();
		zip.add(entry);
		entry.push(f.bytes, true);
	}
	zip.end();
	if (failure) throw failure;
	const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
	let at = 0;
	for (const c of chunks) { out.set(c, at); at += c.length; }
	return out;
}

const tooLarge = () => new Error(`the import is too large (over ${IMPORT_MAX_FILES} files or ${IMPORT_MAX_BYTES / 2 ** 20} MiB)`);

/** A running count of an import's files and bytes, checked before each is read. */
export class ImportBudget {
	files = 0;
	bytes = 0;
	addFile() {
		if (++this.files > IMPORT_MAX_FILES) throw tooLarge();
	}
	addBytes(n: number) {
		this.bytes += n;
		if (this.bytes > IMPORT_MAX_BYTES) throw tooLarge();
	}
}

/** Entries an import leaves out: macOS litter and the runtime's directories. */
function skipped(name: string): boolean {
	const segs = name.split(/[\\/]/);
	if (segs.some((s) => s === "__MACOSX" || s === ".DS_Store")) return true;
	const drawings = segs.findIndex((s, i) => s === ".slidev" && segs[i + 1] === "drawings") >= 0;
	return !drawings && segs.some((s) => (IGNORED_DIRS as readonly string[]).includes(s));
}

/**
 * Check every name as the archive spells it, then strip a single top folder
 * shared by every path ("deck-main/slides.md" -> "slides.md"). Names that
 * leave the project, two names for one path, or a path that is both a file
 * and a folder fail the import.
 */
export function cleanImport(files: ImportedFile[]): ImportedFile[] {
	const valid: Array<ImportedFile & { name: string }> = [];
	let total = 0;
	for (const f of files) {
		if (skipped(f.path)) continue;
		if (/^([\\/]|[A-Za-z]:)/.test(f.path) || f.path.split(/[\\/]/).includes("..")) throw new Error(`"${f.path}" points outside the project`);
		let p: string;
		try {
			p = projectPath(f.path);
		} catch (e) {
			throw new Error(`"${f.path}" can't be used: ${(e as Error).message}`);
		}
		total += f.bytes.length;
		if (valid.length >= IMPORT_MAX_FILES || total > IMPORT_MAX_BYTES) throw tooLarge();
		valid.push({ path: p, bytes: f.bytes, name: f.path });
	}
	const firsts = new Set(valid.map((f) => (f.path.includes("/") ? f.path.split("/")[0] : "")));
	const root = firsts.size === 1 && !firsts.has("") ? [...firsts][0]! : null;
	const byPath = new Map<string, string>();
	const out: ImportedFile[] = [];
	for (const f of valid) {
		const p = root ? f.path.slice(root.length + 1) : f.path;
		const other = byPath.get(p);
		if (other !== undefined) throw new Error(`"${other}" and "${f.name}" are both ${p}`);
		byPath.set(p, f.name);
		out.push({ path: p, bytes: f.bytes });
	}
	for (const p of byPath.keys()) {
		const reserved = reservedFolder(p);
		if (reserved) throw new Error(reserved);
		for (let d = dirName(p); d; d = dirName(d)) if (byPath.has(d)) throw new Error(`${d} is both a file and a folder`);
	}
	if (!byPath.has("slides.md")) throw new Error("it has no slides.md at its root");
	return out;
}

const CRC_TABLE = (() => {
	const t = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		t[n] = c >>> 0;
	}
	return t;
})();
function crc32(bytes: Uint8Array): number {
	let c = 0xffffffff;
	for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

interface CentralEntry {
	name: string;
	crc: number;
	size: number;
	offset: number;
}

const incomplete = (why: string) => new Error(`it isn't a complete zip (${why})`);

/** A zip name as fflate decodes it: UTF-8 when flagged, else one byte per character. */
function zipName(b: Uint8Array, utf8: boolean): string {
	if (utf8) return new TextDecoder().decode(b);
	let s = "";
	for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]!);
	return s;
}

/**
 * The central directory, checked: the end record is there, the directory
 * fits before it, and every entry's local header and data lie before the
 * directory. A truncated zip fails here, before anything is offered.
 */
export function centralDirectory(buf: Uint8Array): CentralEntry[] {
	const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
	const u16 = (i: number) => v.getUint16(i, true);
	const u32 = (i: number) => v.getUint32(i, true);
	const u64 = (i: number) => u32(i) + u32(i + 4) * 2 ** 32;
	let eocd = -1;
	for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
		if (u32(i) === 0x06054b50 && i + 22 + u16(i + 20) === buf.length) { eocd = i; break; }
	}
	if (eocd < 0) throw incomplete("no end of central directory");
	let count = u16(eocd + 10), cdSize = u32(eocd + 12), cdOffset = u32(eocd + 16), cdEnd = eocd;
	if (u16(eocd + 4) !== 0 || u16(eocd + 6) !== 0 || u16(eocd + 8) !== count) throw incomplete("it spans several disks");
	if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
		const loc = eocd - 20;
		if (loc < 0 || u32(loc) !== 0x07064b50) throw incomplete("no ZIP64 locator");
		const rec = u64(loc + 8);
		if (rec + 56 > loc || u32(rec) !== 0x06064b50) throw incomplete("no ZIP64 end record");
		count = u64(rec + 32);
		cdSize = u64(rec + 40);
		cdOffset = u64(rec + 48);
		cdEnd = rec;
	}
	if (cdOffset + cdSize > cdEnd) throw incomplete("the central directory runs past its end");
	if (count > IMPORT_MAX_FILES * 4) throw tooLarge();
	const out: CentralEntry[] = [];
	let at = cdOffset;
	for (let n = 0; n < count; n++) {
		if (at + 46 > cdOffset + cdSize || u32(at) !== 0x02014b50) throw incomplete(`entry ${n + 1} of ${count} is missing`);
		const flags = u16(at + 8), fnl = u16(at + 28), es = u16(at + 30), cl = u16(at + 32);
		let csize = u32(at + 20), size = u32(at + 24), offset = u32(at + 42);
		const name = zipName(buf.subarray(at + 46, at + 46 + fnl), !!(flags & 0x800));
		// ZIP64 extra field: the 64-bit values, in order, for each 32-bit one that is all ones.
		for (let e = at + 46 + fnl; e + 4 <= at + 46 + fnl + es; e += 4 + u16(e + 2)) {
			if (u16(e) !== 1) continue;
			let x = e + 4;
			if (size === 0xffffffff) { size = u64(x); x += 8; }
			if (csize === 0xffffffff) { csize = u64(x); x += 8; }
			if (offset === 0xffffffff) offset = u64(x);
		}
		if (offset + 30 > cdOffset || u32(offset) !== 0x04034b50) throw incomplete(`${name} has no local header`);
		if (offset + 30 + u16(offset + 26) + u16(offset + 28) + csize > cdOffset) throw incomplete(`${name} is cut short`);
		out.push({ name, crc: u32(at + 16), size, offset });
		at += 46 + fnl + es + cl;
	}
	return out.sort((a, b) => a.offset - b.offset);
}

/** At most this many entries inflate at once, so a zip of big files can't start a worker for each. */
const INFLATE_AT_ONCE = 3;

/**
 * Unzip a project: the central directory is checked first, every entry is
 * checked against it (name, size, CRC), the limits hold for the inflated
 * bytes, and big entries inflate in a worker.
 */
export async function unzipProject(zip: Blob): Promise<ImportedFile[]> {
	if (zip.size > IMPORT_MAX_BYTES) throw tooLarge();
	const buf = new Uint8Array(await zip.arrayBuffer());
	const central = centralDirectory(buf);
	const budget = new ImportBudget();
	const entries: ImportedFile[] = [];
	const done: Promise<void>[] = [];
	let failure: unknown = null;
	let seen = 0;
	type Job = { file: UnzipFile; finish: () => void };
	const active = new Set<Job>();
	const waiting: Job[] = [];
	/** The first failure wins: stop the workers, and settle every entry still open. */
	const fail = (e: unknown) => {
		failure ??= e;
		const open = [...waiting, ...active];
		waiting.length = 0;
		active.clear();
		for (const j of open) {
			j.file.terminate();
			j.finish();
		}
	};
	const startNext = () => {
		while (!failure && active.size < INFLATE_AT_ONCE && waiting.length) {
			const j = waiting.shift()!;
			active.add(j);
			j.file.start();
		}
	};
	const unzip = new Unzip((f) => {
		if (failure) return;
		const want = central[seen++];
		if (!want || want.name !== f.name) return fail(incomplete(`${f.name} isn't in its central directory`));
		if (f.name.endsWith("/") || skipped(f.name)) return;
		try {
			budget.addFile();
			// The sizes fail early; the inflated bytes are counted too, and checked against the directory.
			if (Math.max(f.originalSize ?? 0, want.size) > IMPORT_MAX_BYTES - budget.bytes) throw tooLarge();
		} catch (e) {
			return fail(e);
		}
		const chunks: Uint8Array[] = [];
		let got = 0;
		done.push(new Promise<void>((resolve) => {
			let settled = false;
			const job: Job = {
				file: f,
				finish: () => {
					if (settled) return;
					settled = true;
					active.delete(job);
					resolve();
					startNext();
				},
			};
			const finish = job.finish;
			f.ondata = (err, chunk, final) => {
				if (failure) return finish();
				try {
					if (err) throw err;
					budget.addBytes(chunk.length);
					got += chunk.length;
					if (got > want.size) throw incomplete(`${f.name} is longer than its directory says`);
				} catch (e) {
					fail(e);
					return finish();
				}
				chunks.push(chunk);
				if (!final) return;
				const bytes = new Uint8Array(got);
				let at = 0;
				for (const c of chunks) { bytes.set(c, at); at += c.length; }
				if (got !== want.size || crc32(bytes) !== want.crc) fail(incomplete(`${f.name} doesn't match its checksum`));
				else entries.push({ path: f.name, bytes });
				finish();
			};
			waiting.push(job);
			startNext();
		}));
	});
	unzip.register(AsyncUnzipInflate);
	try {
		const CHUNK = 1 << 20;
		for (let i = 0; i < buf.length && !failure; i += CHUNK) unzip.push(buf.subarray(i, i + CHUNK), i + CHUNK >= buf.length);
	} catch (e) {
		fail(e);
	}
	if (!failure && seen !== central.length) fail(incomplete(`${central.length - seen} of its entries are missing`));
	await Promise.all(done);
	if (failure) throw failure;
	return cleanImport(entries);
}

export type RemoteSource =
	| { kind: "github"; owner: string; repo: string; ref?: string; dir: string }
	| { kind: "gist"; id: string };

/** What a GitHub or gist URL points at, or null. */
export function parseRemote(url: string): RemoteSource | null {
	let u: URL;
	try {
		u = new URL(url.trim());
	} catch {
		return null;
	}
	const parts = u.pathname.split("/").filter(Boolean);
	if (u.hostname === "gist.github.com") {
		const id = parts.at(-1);
		return id && /^[0-9a-f]+$/i.test(id) ? { kind: "gist", id } : null;
	}
	if (u.hostname !== "github.com" || parts.length < 2) return null;
	const [owner, rawRepo, kind, ref, ...rest] = parts;
	const repo = rawRepo!.replace(/\.git$/, "");
	if (kind === "tree" && ref) return { kind: "github", owner: owner!, repo, ref, dir: rest.join("/") };
	return { kind: "github", owner: owner!, repo, dir: "" };
}

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
	const r = await fetch(url, { signal, headers: { accept: "application/vnd.github+json" } });
	if (r.status === 403 || r.status === 429) throw new Error("GitHub's rate limit was reached; try again in an hour");
	if (!r.ok) throw new Error(`${new URL(url).hostname} answered ${r.status}`);
	return r.json() as Promise<T>;
}

/** Fetch a file, counting its bytes against the import's budget as they arrive. */
async function getBytes(url: string, budget: ImportBudget, signal?: AbortSignal): Promise<Uint8Array> {
	const r = await fetch(url, { signal });
	if (!r.ok) throw new Error(`${url} answered ${r.status}`);
	if (!r.body) return new Uint8Array(0);
	const reader = r.body.getReader();
	const chunks: Uint8Array[] = [];
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			budget.addBytes(value.length);
			chunks.push(value);
		}
	} catch (e) {
		await reader.cancel().catch(() => {});
		throw e;
	}
	const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
	let at = 0;
	for (const c of chunks) { out.set(c, at); at += c.length; }
	return out;
}

async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
	const out: R[] = new Array(items.length);
	let next = 0;
	await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
		while (next < items.length) {
			const i = next++;
			out[i] = await fn(items[i]!);
		}
	}));
	return out;
}

/** Fetch a project from GitHub (api.github.com for the tree, raw.githubusercontent.com for the files) or a gist. */
export async function fetchRemote(src: RemoteSource, signal?: AbortSignal, onProgress?: (done: number, total: number) => void): Promise<ImportedFile[]> {
	const budget = new ImportBudget();
	if (src.kind === "gist") {
		type Gist = { files: Record<string, { filename: string; raw_url: string; size: number; truncated: boolean; content?: string }> };
		const g = await getJson<Gist>(`https://api.github.com/gists/${src.id}`, signal);
		const list = Object.values(g.files);
		if (list.length > IMPORT_MAX_FILES || list.reduce((n, f) => n + (f.size ?? 0), 0) > IMPORT_MAX_BYTES) throw tooLarge();
		let doneN = 0;
		const files = await pool(list, 6, async (f) => {
			let bytes: Uint8Array;
			if (!f.truncated && f.content !== undefined) {
				bytes = new TextEncoder().encode(f.content);
				budget.addBytes(bytes.length);
			} else {
				bytes = await getBytes(f.raw_url, budget, signal);
			}
			onProgress?.(++doneN, list.length);
			// Gists are flat: "components__Foo.vue" is how a folder is spelled there by convention.
			return { path: f.filename.replace(/__/g, "/"), bytes };
		});
		return cleanImport(files);
	}
	const api = `https://api.github.com/repos/${src.owner}/${src.repo}`;
	const ref = src.ref ?? (await getJson<{ default_branch: string }>(api, signal)).default_branch;
	type Tree = { tree: Array<{ path: string; type: string; size?: number }>; truncated: boolean };
	const t = await getJson<Tree>(`${api}/git/trees/${encodeURIComponent(ref)}?recursive=1`, signal);
	const prefix = src.dir ? `${src.dir.replace(/\/$/, "")}/` : "";
	const blobs = t.tree.filter((e) => e.type === "blob" && e.path.startsWith(prefix) && !skipped(e.path.slice(prefix.length)));
	if (blobs.length > IMPORT_MAX_FILES) throw new Error(`the repository has ${blobs.length} files; at most ${IMPORT_MAX_FILES} can be imported`);
	const size = blobs.reduce((n, b) => n + (b.size ?? 0), 0);
	if (size > IMPORT_MAX_BYTES) throw new Error(`the repository holds ${(size / 2 ** 20).toFixed(0)} MiB; at most ${IMPORT_MAX_BYTES / 2 ** 20} MiB can be imported`);
	let doneN = 0;
	const raw = `https://raw.githubusercontent.com/${src.owner}/${src.repo}/${ref.split("/").map(encodeURIComponent).join("/")}/`;
	const files = await pool(blobs, 8, async (b) => {
		const bytes = await getBytes(raw + b.path.split("/").map(encodeURIComponent).join("/"), budget, signal);
		onProgress?.(++doneN, blobs.length);
		return { path: b.path.slice(prefix.length), bytes };
	});
	return cleanImport(files);
}
