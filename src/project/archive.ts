// Zip export and import, and import from GitHub (a repo, a folder in one, or
// a gist). The VM has no network: the page fetches, and the caller writes
// the result to the store and the guest.
import { AsyncUnzipInflate, Unzip, zipSync, type Zippable } from "fflate";
import { dirName, IGNORED_DIRS, projectPath } from "./paths.ts";

export interface ImportedFile {
	path: string;
	bytes: Uint8Array;
}

/** At most this much in one import, so a huge repo can't fill IndexedDB. */
export const IMPORT_MAX_BYTES = 64 * 2 ** 20;
export const IMPORT_MAX_FILES = 2000;

export function zipProject(files: Iterable<{ path: string; bytes: Uint8Array; mtime?: number }>): Uint8Array {
	const tree: Zippable = {};
	for (const f of files) tree[f.path] = [f.bytes, { mtime: f.mtime ?? Date.now() }];
	return zipSync(tree, { level: 6 });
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
		for (let d = dirName(p); d; d = dirName(d)) if (byPath.has(d)) throw new Error(`${d} is both a file and a folder`);
	}
	if (!byPath.has("slides.md")) throw new Error("it has no slides.md at its root");
	return out;
}

/** Unzip a project, streaming: the limits hold for the inflated bytes, and big entries inflate in a worker. */
export async function unzipProject(zip: Blob): Promise<ImportedFile[]> {
	if (zip.size > IMPORT_MAX_BYTES) throw tooLarge();
	const budget = new ImportBudget();
	const entries: ImportedFile[] = [];
	const done: Promise<void>[] = [];
	let failure: unknown = null;
	const unzip = new Unzip((f) => {
		if (failure || f.name.endsWith("/") || skipped(f.name)) return;
		try {
			budget.addFile();
			// The size the header gives fails early; the inflated bytes are counted too, since it can lie.
			if ((f.originalSize ?? 0) > IMPORT_MAX_BYTES - budget.bytes) throw tooLarge();
		} catch (e) {
			failure = e;
			return;
		}
		const chunks: Uint8Array[] = [];
		done.push(new Promise<void>((resolve) => {
			f.ondata = (err, chunk, final) => {
				if (failure) return resolve();
				try {
					if (err) throw err;
					budget.addBytes(chunk.length);
				} catch (e) {
					failure = e;
					f.terminate();
					return resolve();
				}
				chunks.push(chunk);
				if (!final) return;
				const bytes = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
				let at = 0;
				for (const c of chunks) { bytes.set(c, at); at += c.length; }
				entries.push({ path: f.name, bytes });
				resolve();
			};
			f.start();
		}));
	});
	unzip.register(AsyncUnzipInflate);
	const reader = zip.stream().getReader();
	for (;;) {
		const { done: end, value } = await reader.read();
		if (failure) {
			await reader.cancel().catch(() => {});
			break;
		}
		unzip.push(value ?? new Uint8Array(), end);
		if (end) break;
	}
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
