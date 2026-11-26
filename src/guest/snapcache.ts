// A saved guest, kept in IndexedDB: the encoded kernel snapshot (unkernel's
// encodeSnapshot(), zero pages left out) of a VM whose Slidev was up and had
// served the preview once, so its Vite has every module transformed. The
// next start() restores it instead of booting Linux, starting Node and
// warming Vite again. One saved guest: a newer save replaces it.
//
// Two records, so that a save counts only once it is whole: "data" (the
// bytes) and "meta" (what they are, their size and SHA-256). A save first
// replaces the data and deletes the meta in one transaction, then, once that
// has committed, writes the meta (durability "strict"). A tab closed or a
// browser killed in between leaves data without meta: nothing to restore,
// and the next save overwrites it. A load checks size and digest before the
// bytes are used.

const DB = "unslidev-guest";
const STORE = "snapshots";
const META = "meta";
const DATA = "data";
/** The single record of the first format (no digest): dropped. */
const LEGACY = "slidev";

export interface SnapMeta {
	/** Bump when what the guest runs (commands, mounts, flags) changes: older saves are ignored. */
	format: number;
	/** What the disks were when it was saved (URL + ETag + size): a restore needs the same images. */
	disks: string[];
	cpus: number;
	memoryMiB: number;
	/** The preview base baked into the saved Slidev (its --base): /vm/<vmId>/<port>/. */
	vmId: string;
	port: number;
	savedAt: number;
	bytes: number;
	/** SHA-256 of the data, hex. */
	sha256: string;
}

function open(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const req = indexedDB.open(DB, 1);
		req.onupgradeneeded = () => { req.result.createObjectStore(STORE); };
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error);
		req.onblocked = () => reject(new Error("IndexedDB is blocked by another tab"));
	});
}

async function tx<T>(mode: IDBTransactionMode, durability: IDBTransactionDurability, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
	const db = await open();
	try {
		return await new Promise<T | undefined>((resolve, reject) => {
			const t = db.transaction(STORE, mode, { durability });
			const req = fn(t.objectStore(STORE));
			t.oncomplete = () => resolve(req ? req.result : undefined);
			t.onerror = () => reject(t.error);
			t.onabort = () => reject(t.error ?? new Error("aborted"));
		});
	} finally {
		db.close();
	}
}

const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");
export const sha256 = async (data: Uint8Array<ArrayBuffer>) => hex(await crypto.subtle.digest("SHA-256", data));

/** The meta of a complete save, or null. */
export async function loadMeta(): Promise<SnapMeta | null> {
	try {
		const m = await tx<SnapMeta>("readonly", "default", (s) => s.get(META) as IDBRequest<SnapMeta>);
		return m && typeof m.sha256 === "string" && m.bytes > 0 ? m : null;
	} catch {
		return null;
	}
}

/** The data of the save `meta` describes, checked against its size and digest (throws if it does not match). */
export async function loadData(meta: SnapMeta): Promise<Uint8Array<ArrayBuffer>> {
	const blob = await tx<Blob>("readonly", "default", (s) => s.get(DATA) as IDBRequest<Blob>);
	if (!(blob instanceof Blob)) throw new Error("its data is missing");
	if (blob.size !== meta.bytes) throw new Error(`its data has ${blob.size} bytes, not ${meta.bytes}`);
	const data = new Uint8Array(await blob.arrayBuffer());
	const d = await sha256(data);
	if (d !== meta.sha256) throw new Error("its data does not match its digest");
	return data;
}

export async function save(meta: SnapMeta, data: Uint8Array<ArrayBuffer>): Promise<void> {
	await tx("readwrite", "relaxed", (s) => { s.delete(META); s.delete(LEGACY); s.put(new Blob([data]), DATA); });
	await tx("readwrite", "strict", (s) => s.put(meta, META));
}

export async function drop(): Promise<void> {
	try { await tx("readwrite", "default", (s) => { s.delete(META); s.delete(DATA); s.delete(LEGACY); }); } catch { /* nothing to drop */ }
}
