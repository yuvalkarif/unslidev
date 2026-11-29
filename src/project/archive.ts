// Zip export and import, and import from GitHub (a repo, a folder in one, or
// a gist). The VM has no network: the page fetches, and the caller writes
// the result to the store and the guest.
import { unzipSync, zipSync, type Zippable } from "fflate";
import { IGNORED_DIRS, safePath } from "./paths.ts";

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

/** Strip a single top folder shared by every path ("deck-main/slides.md" -> "slides.md"). */
function stripCommonRoot(files: ImportedFile[]): ImportedFile[] {
	const firsts = new Set(files.map((f) => (f.path.includes("/") ? f.path.split("/")[0] : "")));
	if (firsts.size !== 1 || firsts.has("")) return files;
	const root = [...firsts][0]!;
	return files.map((f) => ({ ...f, path: f.path.slice(root.length + 1) }));
}

/** Keep the files a project can hold: valid paths, outside ignored directories, within the limits. */
export function cleanImport(files: ImportedFile[]): ImportedFile[] {
	const out: ImportedFile[] = [];
	let total = 0;
	for (const f of stripCommonRoot(files)) {
		const p = safePath(f.path);
		if (!p || p.split("/").some((s) => s === "__MACOSX" || s === ".DS_Store")) continue;
		total += f.bytes.length;
		if (out.length >= IMPORT_MAX_FILES || total > IMPORT_MAX_BYTES) throw new Error(`the import is too large (over ${IMPORT_MAX_FILES} files or ${IMPORT_MAX_BYTES / 2 ** 20} MiB)`);
		out.push({ path: p, bytes: f.bytes });
	}
	if (!out.some((f) => f.path === "slides.md")) throw new Error("it has no slides.md at its root");
	return out;
}

export function unzipProject(zip: Uint8Array): ImportedFile[] {
	const entries = unzipSync(zip, { filter: (f) => !f.name.endsWith("/") && !IGNORED_DIRS.some((d) => f.name.split("/").includes(d)) });
	return cleanImport(Object.entries(entries).map(([path, bytes]) => ({ path, bytes })));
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

async function getBytes(url: string, signal?: AbortSignal): Promise<Uint8Array> {
	const r = await fetch(url, { signal });
	if (!r.ok) throw new Error(`${url} answered ${r.status}`);
	return new Uint8Array(await r.arrayBuffer());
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
	if (src.kind === "gist") {
		type Gist = { files: Record<string, { filename: string; raw_url: string; truncated: boolean; content?: string }> };
		const g = await getJson<Gist>(`https://api.github.com/gists/${src.id}`, signal);
		const list = Object.values(g.files);
		let doneN = 0;
		const files = await pool(list, 6, async (f) => {
			const bytes = !f.truncated && f.content !== undefined ? new TextEncoder().encode(f.content) : await getBytes(f.raw_url, signal);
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
	const blobs = t.tree.filter((e) => e.type === "blob" && e.path.startsWith(prefix) && safePath(e.path.slice(prefix.length)));
	if (blobs.length > IMPORT_MAX_FILES) throw new Error(`the repository has ${blobs.length} files; at most ${IMPORT_MAX_FILES} can be imported`);
	const size = blobs.reduce((n, b) => n + (b.size ?? 0), 0);
	if (size > IMPORT_MAX_BYTES) throw new Error(`the repository holds ${(size / 2 ** 20).toFixed(0)} MiB; at most ${IMPORT_MAX_BYTES / 2 ** 20} MiB can be imported`);
	let doneN = 0;
	const raw = `https://raw.githubusercontent.com/${src.owner}/${src.repo}/${ref.split("/").map(encodeURIComponent).join("/")}/`;
	const files = await pool(blobs, 8, async (b) => {
		const bytes = await getBytes(raw + b.path.split("/").map(encodeURIComponent).join("/"), signal);
		onProgress?.(++doneN, blobs.length);
		return { path: b.path.slice(prefix.length), bytes };
	});
	return cleanImport(files);
}
