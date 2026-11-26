// A saved guest, kept in IndexedDB: the encoded kernel snapshot (unkernel's
// encodeSnapshot(), zero pages left out) of a VM whose Slidev was up and had
// served the preview once, so its Vite has every module transformed. The
// next start() restores it instead of booting Linux, starting Node and
// warming Vite again. One entry: a newer save replaces it.

const DB = "unslidev-guest";
const STORE = "snapshots";
const KEY = "slidev";

export interface SnapMeta {
	/** Bump when what the guest runs (commands, mounts, flags) changes: older saves are ignored. */
	format: number;
	/** What the disks were when it was saved (URL + ETag/size): a restore needs the same images. */
	disks: string[];
	cpus: number;
	memoryMiB: number;
	/** The preview base baked into the saved Slidev (its --base): /vm/<vmId>/<port>/. */
	vmId: string;
	port: number;
	savedAt: number;
	bytes: number;
}

interface Row { meta: SnapMeta; data: Blob }

function open(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const req = indexedDB.open(DB, 1);
		req.onupgradeneeded = () => { req.result.createObjectStore(STORE); };
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error);
		req.onblocked = () => reject(new Error("IndexedDB is blocked by another tab"));
	});
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
	const db = await open();
	try {
		return await new Promise<T | undefined>((resolve, reject) => {
			const t = db.transaction(STORE, mode, { durability: "relaxed" });
			const req = fn(t.objectStore(STORE));
			t.oncomplete = () => resolve(req ? req.result : undefined);
			t.onerror = () => reject(t.error);
			t.onabort = () => reject(t.error ?? new Error("aborted"));
		});
	} finally {
		db.close();
	}
}

/** The saved meta, without reading the data. */
export async function loadMeta(): Promise<SnapMeta | null> {
	try {
		const row = await tx<Row>("readonly", (s) => s.get(KEY) as IDBRequest<Row>);
		return row?.meta ?? null;
	} catch {
		return null;
	}
}

export async function loadData(): Promise<Uint8Array | null> {
	const row = await tx<Row>("readonly", (s) => s.get(KEY) as IDBRequest<Row>);
	return row ? new Uint8Array(await row.data.arrayBuffer()) : null;
}

export async function save(meta: SnapMeta, data: Uint8Array<ArrayBuffer>): Promise<void> {
	await tx("readwrite", (s) => s.put({ meta, data: new Blob([data]) } satisfies Row, KEY));
}

export async function drop(): Promise<void> {
	try { await tx("readwrite", (s) => s.delete(KEY)); } catch { /* nothing to drop */ }
}
