// The project's files, kept in IndexedDB ("unslidev-projects", apart from the
// VM snapshot's database): path -> { bytes, hash, mtime }. The page is the
// source of truth: the guest's /work is brought in line with this store on
// every start and restore (SlidevGuest.syncProject), so files survive image
// upgrades and dropped snapshots.
//
// Where IndexedDB is unavailable (some private windows) the store keeps its
// files in memory, and slides.md alone in localStorage; a write that leaves a
// file in memory only rejects with a PartialSaveError, so a save says so.
import { sha256Hex } from "./hash.ts";
import { ENTRY } from "./paths.ts";

const DB = "unslidev-projects";
const FILES = "files";
/** Where the deck lived before this store (App.vue): migrated into it on first load. */
export const LEGACY_KEY = "unslidev:slides.md";

export interface StoredFile {
	path: string;
	bytes: Uint8Array;
	/** SHA-256 hex of bytes. */
	hash: string;
	mtime: number;
}

let dbp: Promise<IDBDatabase | null> | null = null;

function open(): Promise<IDBDatabase | null> {
	dbp ??= new Promise<IDBDatabase | null>((resolve) => {
		try {
			const req = indexedDB.open(DB, 1);
			req.onupgradeneeded = () => {
				req.result.createObjectStore(FILES, { keyPath: "path" });
			};
			req.onsuccess = () => resolve(req.result);
			req.onerror = () => resolve(null);
			req.onblocked = () => resolve(null);
		} catch {
			resolve(null);
		}
	});
	return dbp;
}

function done(t: IDBTransaction): Promise<void> {
	return new Promise((resolve, reject) => {
		t.oncomplete = () => resolve();
		t.onerror = () => reject(t.error);
		t.onabort = () => reject(t.error ?? new Error("aborted"));
	});
}

const memory = new Map<string, StoredFile>();

function legacyGet(): string | null {
	try {
		return localStorage.getItem(LEGACY_KEY);
	} catch {
		return null;
	}
}

/** Whether localStorage took the deck. */
function legacySet(text: string): boolean {
	try {
		localStorage.setItem(LEGACY_KEY, text);
		return true;
	} catch {
		return false; // full or blocked
	}
}

/**
 * A write that only reached memory: without IndexedDB, slides.md goes to
 * localStorage, and these files are gone when the tab closes.
 */
export class PartialSaveError extends Error {
	readonly lost: string[];
	/** Whether slides.md was saved (to localStorage). */
	readonly entrySaved: boolean;
	constructor(lost: string[], entrySaved: boolean) {
		const n = lost.length;
		super(
			entrySaved
				? `Only slides.md could be saved: the browser's storage (IndexedDB) isn't available, so ${n === 1 ? lost[0] : `${n} other files`} ${n === 1 ? "is" : "are"} kept in this tab only.`
				: `The browser's storage isn't available (no IndexedDB, and localStorage refused slides.md): ${n === 1 ? lost[0] : `${n} files`} ${n === 1 ? "is" : "are"} kept in this tab only.`,
		);
		this.name = "PartialSaveError";
		this.lost = lost;
		this.entrySaved = entrySaved;
	}
}

/** In memory only: slides.md goes to localStorage, and every other file put is reported lost. */
function memoryOnly(put: StoredFile[], entrySaved: boolean | null) {
	const lost = put.filter((f) => f.path !== ENTRY || entrySaved === false).map((f) => f.path);
	if (lost.length) throw new PartialSaveError(lost, entrySaved !== false);
}

export async function makeFile(path: string, bytes: Uint8Array, mtime = Date.now()): Promise<StoredFile> {
	return { path, bytes, hash: await sha256Hex(bytes), mtime };
}

/** Every file in the store. */
export async function loadAll(): Promise<StoredFile[]> {
	const db = await open();
	if (!db) return [...memory.values()];
	const t = db.transaction(FILES, "readonly");
	const req = t.objectStore(FILES).getAll() as IDBRequest<StoredFile[]>;
	await done(t);
	return req.result.map((f) => ({ ...f, bytes: new Uint8Array(f.bytes) }));
}

/**
 * Put and delete files in one transaction. Without IndexedDB, rejects with a
 * PartialSaveError when a file put could only be kept in memory.
 */
export async function apply(put: StoredFile[], del: string[] = []): Promise<void> {
	const entry = put.find((f) => f.path === ENTRY);
	const entrySaved = entry ? legacySet(new TextDecoder().decode(entry.bytes)) : null;
	const db = await open();
	if (!db) {
		for (const p of del) memory.delete(p);
		for (const f of put) memory.set(f.path, f);
		return memoryOnly(put, entrySaved);
	}
	const t = db.transaction(FILES, "readwrite");
	const s = t.objectStore(FILES);
	for (const p of del) s.delete(p);
	for (const f of put) s.put(f);
	await done(t);
}

/** Replace the whole project. */
export async function replaceAll(files: StoredFile[]): Promise<void> {
	const db = await open();
	if (!db) {
		memory.clear();
		for (const f of files) memory.set(f.path, f);
		const entry = files.find((f) => f.path === ENTRY);
		return memoryOnly(files, entry ? legacySet(new TextDecoder().decode(entry.bytes)) : null);
	} else {
		const t = db.transaction(FILES, "readwrite");
		const s = t.objectStore(FILES);
		s.clear();
		for (const f of files) s.put(f);
		await done(t);
	}
	const entry = files.find((f) => f.path === ENTRY);
	if (entry) legacySet(new TextDecoder().decode(entry.bytes));
}

export interface LoadedProject {
	files: StoredFile[];
	/** Why the store could not be used, when the deck came from localStorage (or the sample) instead. */
	problem?: string;
}

/**
 * The project, after migrating the localStorage deck into an empty store
 * (or starting from `sample` when there is neither). Always has slides.md.
 * When the store can't be read, or the migration can't commit, the deck
 * comes from localStorage, never the sample over it.
 */
export async function loadProject(sample: string): Promise<LoadedProject> {
	const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
	let files: StoredFile[];
	try {
		files = await loadAll();
	} catch (e) {
		const text = legacyGet();
		return { files: [await makeFile(ENTRY, new TextEncoder().encode(text ?? sample))], problem: `reading the saved project failed: ${message(e)}` };
	}
	if (files.some((f) => f.path === ENTRY)) return { files };
	const f = await makeFile(ENTRY, new TextEncoder().encode(legacyGet() ?? sample));
	try {
		await apply([f]);
	} catch (e) {
		return { files: [...files, f], problem: `moving slides.md into the project store failed: ${message(e)}` };
	}
	return { files: [...files, f] };
}
