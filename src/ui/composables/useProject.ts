// The project as the page holds it: the files (from the IndexedDB store, the
// source of truth), the empty folders made in the tree, the open editor tabs,
// and every change to them, which goes to the store and, debounced, to the guest.
//
// The in-memory map is what counts: the store writer runs one transaction at
// a time and writes each dirty path as the map has it when its turn comes,
// so a slow write can't bring back a file deleted or renamed after it.
import { computed, ref, shallowRef, triggerRef } from "vue";
import type { GuestFileChange, SlidevGuest } from "../../guest/types.ts";
import { fromUtf8, toBytes } from "../../project/hash.ts";
import { dirName, ENTRY, isTextFile, PROTECTED, projectPath, within } from "../../project/paths.ts";
import * as store from "../../project/store.ts";
import type { GuestSession } from "./useGuestSession.ts";

const PERSIST_MS = 300;

export interface ProjectHooks {
	/** A file's content changed from outside the editor (the guest, an import): show it. */
	external(path: string, text: string): void;
	/** A file is gone or moved: drop or move its editor state. */
	closed(path: string): void;
	renamed(from: string, to: string): void;
	/** A guest change could not be applied, or was ignored. */
	notice?(message: string): void;
}

/** An import the guest took, but the store didn't: it is in the editor and the VM, and the next Save retries the store. */
export class ImportNotStored extends Error {
	constructor(cause: unknown) {
		super(`It's in the editor and the VM, but the browser's storage didn't take it, so Save tries again: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
		this.name = "ImportNotStored";
	}
}

export function useProject(session: GuestSession, hooks: ProjectHooks) {
	const files = shallowRef(new Map<string, store.StoredFile>());
	const folders = ref(new Set<string>());
	const tabs = ref<string[]>([ENTRY]);
	const active = ref(ENTRY);
	const loaded = ref(false);

	const paths = computed(() => [...files.value.keys()].sort());
	/** Paths for the tree: files, and folders with no files as "dir/". */
	const treePaths = computed(() => {
		const out = [...paths.value];
		for (const d of folders.value) if (!out.some((p) => within(p, d))) out.push(`${d}/`);
		return out;
	});

	/** Paths whose store copy may differ from `files`: the writer puts or deletes each. */
	const dirty = new Set<string>();
	let storeTimer: ReturnType<typeof setTimeout> | undefined;
	let storeChain: Promise<void> = Promise.resolve();
	/** Bumped by every change to the project: a guest sync started before an import won't apply its result after it. */
	let revision = 0;
	/** An import the store hasn't taken yet: the next flush replaces the whole store, until one succeeds. */
	let replacePending = false;
	/** An import waiting on the guest: the store keeps the previous project until the guest has the new one. */
	let replacing: Promise<void> | null = null;

	function storeOp(fn: () => Promise<void>): Promise<void> {
		const run = storeChain.then(fn);
		storeChain = run.catch(() => {});
		return run;
	}

	/** Write every dirty path to the store. Rejects when the store fails (the paths stay dirty). */
	function flushStore(): Promise<void> {
		clearTimeout(storeTimer);
		storeTimer = undefined;
		return storeOp(async () => {
			if (replacing) return; // the import commits (or rolls back) the store when the guest is done
			if (replacePending) {
				dirty.clear();
				// A path changed while hashing is dirty again, and written by the next flush.
				const all = await Promise.all([...files.value.values()].map((f) => store.makeFile(f.path, f.bytes, f.mtime)));
				await store.replaceAll(all);
				replacePending = false;
			}
			if (!dirty.size) return;
			const batch = [...dirty];
			dirty.clear();
			try {
				const hashed = await Promise.all(batch.flatMap((p) => {
					const f = files.value.get(p);
					return f ? [store.makeFile(p, f.bytes, f.mtime)] : [];
				}));
				// Changed or gone while hashing: written as it is now (it is dirty again), not as it was.
				const put = hashed.filter((f) => files.value.get(f.path)?.bytes === f.bytes);
				await store.apply(put, batch.filter((p) => !files.value.has(p)));
			} catch (e) {
				for (const p of batch) dirty.add(p);
				throw e;
			}
		}).then(() => {
			storeErrorShown = false;
		});
	}
	function markDirty(paths: Iterable<string>) {
		revision++;
		for (const p of paths) dirty.add(p);
	}
	/** An edit: written after a pause in typing, or at once by save(). */
	function persist(path: string) {
		markDirty([path]);
		clearTimeout(storeTimer);
		storeTimer = setTimeout(() => void flushStore().catch(reportStoreError), PERSIST_MS);
	}
	/** Anything else: written now. */
	function persistNow(paths: Iterable<string>) {
		markDirty(paths);
		return flushStore();
	}

	let storeErrorShown = false;
	function reportStoreError(e: unknown) {
		if (storeErrorShown) return;
		storeErrorShown = true;
		hooks.notice?.(`Couldn't save to the browser's storage: ${(e as Error)?.message ?? e}`);
	}

	/**
	 * Save: the store has every edit when it resolves (it rejects when the
	 * store fails), and the guest result says whether the guest has them too.
	 */
	async function save(): Promise<{ guest: "synced" | "queued" | string }> {
		await replacing;
		const guestDone = session.flush();
		await flushStore();
		const error = await guestDone;
		return { guest: error ?? (session.ready.value ? "synced" : "queued") };
	}

	/** Why `p` can't be a file: a folder is there, or a file is where one of its folders would be. */
	function conflict(p: string): string | null {
		if ([...files.value.keys()].some((k) => k.startsWith(`${p}/`))) return `${p} is a folder`;
		for (let d = dirName(p); d; d = dirName(d)) if (files.value.has(d)) return `${d} is a file`;
		return null;
	}

	function setFile(path: string, bytes: Uint8Array) {
		files.value.set(path, { path, bytes, hash: "", mtime: Date.now() });
		triggerRef(files);
	}

	/** Load the project; returns why the store couldn't be used, if it couldn't. */
	async function load(sample: string): Promise<string | undefined> {
		const r = await store.loadProject(sample);
		files.value = new Map(r.files.map((f) => [f.path, f]));
		loaded.value = true;
		return r.problem;
	}

	const text = (path: string) => {
		const f = files.value.get(path);
		return f ? fromUtf8(f.bytes) : null;
	};
	const isText = (path: string) => {
		const f = files.value.get(path);
		return !!f && isTextFile(path, f.bytes);
	};

	const allFiles = () => new Map([...files.value].map(([p, f]) => [p, f.bytes]));

	/** The editor changed a file. */
	function edit(path: string, value: string) {
		setFile(path, toBytes(value));
		persist(path);
		session.scheduleFile(path, value);
	}

	async function create(path: string, data: Uint8Array | string = "") {
		const p = projectPath(path);
		if (files.value.has(p)) throw new Error(`${p} exists already`);
		const problem = conflict(p);
		if (problem) throw new Error(problem);
		const bytes = toBytes(data);
		setFile(p, bytes);
		session.scheduleFile(p, bytes);
		const guestDone = session.flush();
		// The file exists either way: a store failure is reported, not thrown.
		await persistNow([p]).catch(reportStoreError);
		await guestDone;
		return p;
	}

	/** Add or overwrite files (uploads). */
	async function put(list: Array<{ path: string; bytes: Uint8Array }>) {
		const now = Date.now();
		const added = list.map((f) => ({ path: projectPath(f.path), bytes: f.bytes, hash: "", mtime: now }));
		for (const f of added) {
			const problem = conflict(f.path);
			if (problem) throw new Error(problem);
		}
		for (const f of added) {
			files.value.set(f.path, f);
			session.scheduleFile(f.path, f.bytes);
			if (isTextFile(f.path, f.bytes)) hooks.external(f.path, fromUtf8(f.bytes));
		}
		triggerRef(files);
		const guestDone = session.flush();
		await persistNow(added.map((f) => f.path)).catch(reportStoreError);
		await guestDone;
	}

	async function mkdir(path: string) {
		const p = projectPath(path);
		folders.value = new Set([...folders.value, p]);
		await session.guestOp(`making ${p}`, (g) => g.mkdir(p)).catch(() => {});
		return p;
	}

	function closeTab(path: string) {
		const i = tabs.value.indexOf(path);
		if (i < 0) return;
		tabs.value = tabs.value.filter((t) => t !== path);
		if (!tabs.value.length) tabs.value = [ENTRY];
		if (active.value === path) active.value = tabs.value[Math.min(i, tabs.value.length - 1)]!;
		hooks.closed(path);
	}

	function openTab(path: string) {
		if (!files.value.has(path)) return;
		if (!tabs.value.includes(path)) tabs.value = [...tabs.value, path];
		active.value = path;
	}

	// Each change below updates the map, then calls the guest before any await,
	// so the guest sees the project's changes in the order the page made them.

	async function remove(path: string) {
		const p = projectPath(path);
		if (PROTECTED.has(p)) throw new Error(`${p} can't be deleted`);
		const gone = [...files.value.keys()].filter((k) => within(k, p));
		for (const k of gone) {
			files.value.delete(k);
			session.forget(k);
			closeTab(k);
		}
		folders.value = new Set([...folders.value].filter((d) => !within(d, p)));
		triggerRef(files);
		const guestDone = session.guestOp(`deleting ${p}`, (g) => g.remove(p, { recursive: true }));
		await Promise.all([persistNow(gone), guestDone]);
	}

	async function rename(from: string, to: string) {
		const a = projectPath(from), b = projectPath(to);
		if (a === b) return;
		if (PROTECTED.has(a)) throw new Error(`${a} can't be renamed`);
		if (within(b, a)) throw new Error(`${a} can't move into itself`);
		if (files.value.has(b) || [...files.value.keys()].some((k) => within(k, b))) throw new Error(`${b} exists already`);
		for (let d = dirName(b); d; d = dirName(d)) if (files.value.has(d)) throw new Error(`${d} is a file`);
		const moved = [...files.value.entries()].filter(([k]) => within(k, a));
		const unsent: Array<[string, Uint8Array]> = [];
		for (const [k, f] of moved) {
			const n = b + k.slice(a.length);
			files.value.delete(k);
			files.value.set(n, { ...f, path: n });
			// Edits the guest hasn't had yet go to the new path, after the guest's own rename.
			if (session.isPending(k)) unsent.push([n, f.bytes]);
			else session.markSynced(n, f.bytes);
			session.forget(k);
			if (tabs.value.includes(k)) tabs.value = tabs.value.map((t) => (t === k ? n : t));
			if (active.value === k) active.value = n;
			hooks.renamed(k, n);
		}
		folders.value = new Set([...folders.value].map((d) => (within(d, a) ? b + d.slice(a.length) : d)));
		triggerRef(files);
		const guestDone = session.guestOp(`renaming ${a}`, (g) => g.rename(a, b));
		for (const [n, bytes] of unsent) session.scheduleFile(n, bytes);
		await Promise.all([persistNow(moved.flatMap(([k]) => [k, b + k.slice(a.length)])), guestDone]);
	}

	/**
	 * Replace the whole project (an import). The guest takes it first: when it
	 * refuses (a symbolic link in the way, say), the previous project comes
	 * back and the store never changed. Then the store: when that fails, the
	 * replacement stays queued and the next Save retries all of it (it throws
	 * an ImportNotStored). With no guest yet, the store goes first.
	 */
	async function replace(list: Array<{ path: string; bytes: Uint8Array }>) {
		await replacing;
		const now = Date.now();
		const next = list.map((f) => ({ path: projectPath(f.path), bytes: f.bytes, hash: "", mtime: now }));
		const before = { files: files.value, folders: folders.value, tabs: [...tabs.value], active: active.value };
		const keep = new Set(next.map((f) => f.path));
		for (const t of [...tabs.value]) if (!keep.has(t)) closeTab(t);
		for (const p of files.value.keys()) session.forget(p);
		files.value = new Map(next.map((f) => [f.path, f]));
		folders.value = new Set();
		const rev = ++revision;
		for (const f of next) {
			session.markSynced(f.path, f.bytes);
			if (isTextFile(f.path, f.bytes)) hooks.external(f.path, fromUtf8(f.bytes));
		}
		clearTimeout(storeTimer);
		// Before start() has the guest, it takes the project as it is then (useGuestSession.boot).
		const guestDone = session.guestOp("syncing the project", (g) => g.syncProject(allFiles()));
		let release!: () => void;
		replacing = new Promise<void>((r) => (release = r));
		let r: Awaited<typeof guestDone>;
		try {
			r = await guestDone;
		} catch (e) {
			rollback(before, next.map((f) => f.path));
			throw e;
		} finally {
			replacing = null;
			release();
		}
		replacePending = true;
		try {
			await flushStore();
		} catch (e) {
			throw new ImportNotStored(e);
		} finally {
			// The image's own files, unless the project changed again since.
			if (r?.kept.size && rev === revision) applyGuestChanges([...r.kept].map(([path, bytes]) => ({ path, bytes })));
		}
	}

	/** Put the project back as it was before an import the guest refused, in the page and (best effort) in the guest. */
	function rollback(before: { files: Map<string, store.StoredFile>; folders: Set<string>; tabs: string[]; active: string }, imported: string[]) {
		revision++;
		for (const p of imported) {
			session.forget(p);
			if (!before.files.has(p)) hooks.closed(p);
		}
		files.value = before.files;
		folders.value = before.folders;
		tabs.value = before.tabs.filter((t) => before.files.has(t));
		if (!tabs.value.length) tabs.value = [ENTRY];
		active.value = tabs.value.includes(before.active) ? before.active : tabs.value[0]!;
		for (const [p, f] of before.files) if (isTextFile(p, f.bytes)) hooks.external(p, fromUtf8(f.bytes));
		// The store still has the previous project, but for edits it hadn't taken: write every path the import touched.
		markDirty([...before.files.keys(), ...imported]);
		void flushStore().catch(reportStoreError);
		const all = allFiles();
		void session.guestOp("restoring the project", (g) => g.syncProject(all)).then(() => {
			for (const [p, bytes] of all) if (files.value.get(p)?.bytes === bytes) session.markSynced(p, bytes);
		}, () => {});
	}

	/** Changes made in the guest. The page's own unsent edits win over them. */
	function applyGuestChanges(changes: GuestFileChange[]) {
		const touched: string[] = [];
		for (const c of changes) {
			if (session.isPending(c.path)) continue;
			if (c.bytes) {
				const old = files.value.get(c.path);
				if (old && old.bytes.length === c.bytes.length && old.bytes.every((x, i) => x === c.bytes![i])) continue;
				files.value.set(c.path, { path: c.path, bytes: c.bytes, hash: "", mtime: Date.now() });
				session.markSynced(c.path, c.bytes);
				touched.push(c.path);
				if (isTextFile(c.path, c.bytes)) hooks.external(c.path, fromUtf8(c.bytes));
			} else if (files.value.has(c.path) && !PROTECTED.has(c.path)) {
				files.value.delete(c.path);
				session.forget(c.path);
				touched.push(c.path);
				closeTab(c.path);
			}
		}
		triggerRef(files);
		if (touched.length) void persistNow(touched).catch(reportStoreError);
	}

	function watchGuest(g: SlidevGuest) {
		return [g.onFileChange(applyGuestChanges)];
	}

	async function exportZip(): Promise<Blob> {
		const { zipProject } = await import("../../project/archive.ts");
		const zip = zipProject([...files.value.values()]);
		return new Blob([zip as Uint8Array<ArrayBuffer>], { type: "application/zip" });
	}

	return {
		files,
		folders,
		paths,
		treePaths,
		tabs,
		active,
		loaded,
		load,
		text,
		isText,
		allFiles,
		save,
		flushStore,
		edit,
		create,
		put,
		mkdir,
		remove,
		rename,
		replace,
		conflict,
		openTab,
		closeTab,
		applyGuestChanges,
		watchGuest,
		exportZip,
	};
}

export type Project = ReturnType<typeof useProject>;
