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
import { dirName, ENTRY, isTextFile, PROTECTED, projectPath, reservedFolder, safePath, within } from "../../project/paths.ts";
import * as store from "../../project/store.ts";
import type { GuestSession } from "./useGuestSession.ts";

const PERSIST_MS = 300;
/** localStorage: the files the store hadn't taken when the last page went away (saveDraft()). */
export const DRAFT_KEY = "unslidev:drafts";
/** At most this many characters of files besides slides.md in the draft (localStorage holds about 5 M). */
const DRAFT_MAX_CHARS = 2_000_000;

interface Draft {
	/** When the page wrote it: a path in `gone` is deleted only if the store's copy is older. */
	savedAt: number;
	files: Record<string, { text: string; mtime: number }>;
	/** Paths deleted or renamed away that the store still had. */
	gone: string[];
}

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
				committed.clear();
				for (const f of all) committed.set(f.path, f.bytes);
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
				const del = batch.filter((p) => !files.value.has(p));
				await store.apply(put, del);
				for (const f of put) committed.set(f.path, f.bytes);
				for (const p of del) committed.delete(p);
			} catch (e) {
				for (const p of batch) dirty.add(p);
				throw e;
			}
		}).then(() => {
			storeErrorShown = false;
			if (draftKept && !uncommitted().length) dropDraft();
		});
	}

	// ---- the draft: what the store hasn't taken yet, kept synchronously in localStorage ----
	// A store write is asynchronous (and waits PERSIST_MS after typing), so a
	// refresh can start before it commits. saveDraft() runs from pagehide, and
	// the next load() takes whatever in it is newer than the store's copy.

	/** The bytes the store has for each path, as far as this page knows: a file whose bytes differ is unsaved. */
	const committed = new Map<string, Uint8Array>();
	let draftKept = false;
	const uncommitted = () => [...files.value.values()].filter((f) => committed.get(f.path) !== f.bytes);

	function dropDraft() {
		draftKept = false;
		try {
			localStorage.removeItem(DRAFT_KEY);
		} catch {
			/* blocked */
		}
	}

	/**
	 * Keep every text file the store hasn't taken (slides.md first), and the
	 * paths deleted or renamed away since, in localStorage, synchronously: for
	 * pagehide, when an IndexedDB write would land after the page is gone.
	 */
	function saveDraft() {
		// An import the store hasn't taken: the store keeps the previous project, whole.
		if (replacing || replacePending) return;
		const pending = uncommitted()
			.filter((f) => isTextFile(f.path, f.bytes))
			.sort((a, b) => Number(b.path === ENTRY) - Number(a.path === ENTRY));
		const gone = [...committed.keys()].filter((p) => !files.value.has(p));
		if (!pending.length && !gone.length) {
			if (draftKept) dropDraft();
			return;
		}
		const draft: Draft = { savedAt: Date.now(), files: {}, gone };
		let size = 0;
		for (const f of pending) {
			const text = fromUtf8(f.bytes);
			if (f.path !== ENTRY && size + text.length > DRAFT_MAX_CHARS) continue;
			size += text.length;
			draft.files[f.path] = { text, mtime: f.mtime };
		}
		const entry = draft.files[ENTRY];
		const tries: Draft[] = [draft, ...(entry ? [{ savedAt: draft.savedAt, files: { [ENTRY]: entry }, gone: [] }] : [])];
		for (const d of tries) {
			try {
				localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
				draftKept = true;
				return;
			} catch {
				/* full or blocked: try slides.md alone */
			}
		}
	}

	/** The draft a previous page left, read and dropped: its files newer than the store's, and the paths it had deleted. */
	function takeDraft(stored: Map<string, store.StoredFile>, trust: boolean): { put: store.StoredFile[]; gone: string[] } {
		let draft: Draft | null = null;
		try {
			draft = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? "null") as Draft | null;
		} catch {
			draft = null;
		}
		dropDraft();
		const put: store.StoredFile[] = [];
		const gone: string[] = [];
		if (!draft || typeof draft !== "object" || !draft.files) return { put, gone };
		for (const [path, d] of Object.entries(draft.files)) {
			const p = safePath(path);
			if (!p || typeof d?.text !== "string" || typeof d.mtime !== "number" || reservedFolder(p)) continue;
			const have = stored.get(p);
			// Newer than the store's copy (another tab may have saved since): or, with no usable store, the draft.
			if (have && have.mtime >= d.mtime && !trust) continue;
			if (have && fromUtf8(have.bytes) === d.text) continue;
			put.push({ path: p, bytes: toBytes(d.text), hash: "", mtime: d.mtime });
		}
		for (const path of Array.isArray(draft.gone) ? draft.gone : []) {
			const p = typeof path === "string" ? safePath(path) : null;
			const have = p ? stored.get(p) : undefined;
			if (p && have && have.mtime < draft.savedAt && !PROTECTED.has(p) && !put.some((f) => f.path === p)) gone.push(p);
		}
		return { put, gone };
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

	/**
	 * Why `p` can't be a file (or a folder): a folder is there, a file is
	 * where one of its folders would be, or, for a file, Slidev needs a folder there.
	 */
	function conflict(p: string, kind: "file" | "folder" = "file"): string | null {
		if (kind === "file") {
			const reserved = reservedFolder(p);
			if (reserved) return reserved;
		}
		if ([...files.value.keys()].some((k) => k.startsWith(`${p}/`))) return `${p} is a folder`;
		for (let d = dirName(p); d; d = dirName(d)) if (files.value.has(d)) return `${d} is a file`;
		return null;
	}

	function setFile(path: string, bytes: Uint8Array) {
		files.value.set(path, { path, bytes, hash: "", mtime: Date.now() });
		triggerRef(files);
	}

	/**
	 * Load the project, with what the last page's draft has that the store
	 * doesn't; returns why the store couldn't be used, if it couldn't.
	 */
	async function load(sample: string): Promise<string | undefined> {
		const r = await store.loadProject(sample);
		const stored = new Map(r.files.map((f) => [f.path, f]));
		const next = new Map(stored);
		for (const f of r.files) committed.set(f.path, f.bytes);
		const draft = takeDraft(stored, !!r.problem);
		for (const p of draft.gone) next.delete(p);
		const recovered: string[] = [...draft.gone];
		for (const f of draft.put) {
			// Not where a folder is now, or under a file.
			if ([...next.keys()].some((k) => k.startsWith(`${f.path}/`))) continue;
			let blocked = false;
			for (let d = dirName(f.path); d; d = dirName(d)) if (next.has(d)) blocked = true;
			if (blocked) continue;
			next.set(f.path, f);
			recovered.push(f.path);
		}
		files.value = next;
		loaded.value = true;
		if (recovered.length) void persistNow(recovered).catch(reportStoreError);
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
		const reserved = files.value.has(a) ? reservedFolder(b) : null;
		if (reserved) throw new Error(reserved);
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
		for (const f of next) {
			const reserved = reservedFolder(f.path);
			if (reserved) throw new Error(reserved);
		}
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
		saveDraft,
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
