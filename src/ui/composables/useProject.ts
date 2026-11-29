// The project as the page holds it: the files (from the IndexedDB store, the
// source of truth), the empty folders made in the tree, the open editor tabs,
// and every change to them, which goes to the store and, debounced, to the guest.
import { computed, ref, shallowRef, triggerRef } from "vue";
import type { GuestFileChange, SlidevGuest } from "../../guest/types.ts";
import { fromUtf8, toBytes } from "../../project/hash.ts";
import { ENTRY, isTextFile, PROTECTED, projectPath, within } from "../../project/paths.ts";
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

	const persistTimers = new Map<string, ReturnType<typeof setTimeout>>();
	function persist(path: string) {
		clearTimeout(persistTimers.get(path));
		persistTimers.set(path, setTimeout(() => {
			persistTimers.delete(path);
			const f = files.value.get(path);
			if (f) void store.makeFile(path, f.bytes, f.mtime).then((sf) => store.apply([sf])).catch(reportStoreError);
		}, PERSIST_MS));
	}
	let storeErrorShown = false;
	function reportStoreError(e: unknown) {
		if (storeErrorShown) return;
		storeErrorShown = true;
		hooks.notice?.(`Couldn't save to the browser's storage: ${(e as Error)?.message ?? e}`);
	}

	function setFile(path: string, bytes: Uint8Array) {
		files.value.set(path, { path, bytes, hash: "", mtime: Date.now() });
		triggerRef(files);
	}

	async function load(sample: string) {
		const list = await store.loadProject(sample);
		files.value = new Map(list.map((f) => [f.path, f]));
		loaded.value = true;
	}

	const text = (path: string) => {
		const f = files.value.get(path);
		return f ? fromUtf8(f.bytes) : null;
	};
	const isText = (path: string) => {
		const f = files.value.get(path);
		return !!f && isTextFile(path, f.bytes);
	};

	/** Every file but slides.md, for SlidevGuest.start(). */
	const extraFiles = () => new Map([...files.value].filter(([p]) => p !== ENTRY).map(([p, f]) => [p, f.bytes]));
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
		const bytes = toBytes(data);
		setFile(p, bytes);
		await store.apply([await store.makeFile(p, bytes)]);
		session.scheduleFile(p, bytes);
		await session.flush();
		return p;
	}

	/** Add or overwrite files (uploads). */
	async function put(list: Array<{ path: string; bytes: Uint8Array }>) {
		const stored = await Promise.all(list.map((f) => store.makeFile(projectPath(f.path), f.bytes)));
		for (const f of stored) {
			files.value.set(f.path, f);
			session.scheduleFile(f.path, f.bytes);
			if (isTextFile(f.path, f.bytes)) hooks.external(f.path, fromUtf8(f.bytes));
		}
		triggerRef(files);
		await store.apply(stored);
		await session.flush();
	}

	async function mkdir(path: string) {
		const p = projectPath(path);
		folders.value = new Set([...folders.value, p]);
		await session.guest.value?.mkdir(p).catch(() => {});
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

	async function remove(path: string) {
		const p = projectPath(path);
		if (PROTECTED.has(p)) throw new Error(`${p} can't be deleted`);
		const gone = [...files.value.keys()].filter((k) => within(k, p));
		for (const k of gone) {
			files.value.delete(k);
			session.forget(k);
			clearTimeout(persistTimers.get(k));
			closeTab(k);
		}
		folders.value = new Set([...folders.value].filter((d) => !within(d, p)));
		triggerRef(files);
		await store.apply([], gone);
		await session.guest.value?.remove(p, { recursive: true });
	}

	async function rename(from: string, to: string) {
		const a = projectPath(from), b = projectPath(to);
		if (a === b) return;
		if (PROTECTED.has(a)) throw new Error(`${a} can't be renamed`);
		if (files.value.has(b) || [...files.value.keys()].some((k) => within(k, b))) throw new Error(`${b} exists already`);
		await session.flush();
		const moved = [...files.value.entries()].filter(([k]) => within(k, a));
		const put: store.StoredFile[] = [];
		for (const [k, f] of moved) {
			const n = b + k.slice(a.length);
			files.value.delete(k);
			files.value.set(n, { ...f, path: n });
			put.push({ ...f, path: n });
			session.forget(k);
			session.markSynced(n, f.bytes);
			if (tabs.value.includes(k)) tabs.value = tabs.value.map((t) => (t === k ? n : t));
			if (active.value === k) active.value = n;
			hooks.renamed(k, n);
		}
		folders.value = new Set([...folders.value].map((d) => (within(d, a) ? b + d.slice(a.length) : d)));
		triggerRef(files);
		await store.apply(put, moved.map(([k]) => k));
		await session.guest.value?.rename(a, b);
	}

	/** Replace the whole project (an import), and bring the guest in line. */
	async function replace(list: Array<{ path: string; bytes: Uint8Array }>) {
		const stored = await Promise.all(list.map((f) => store.makeFile(f.path, f.bytes)));
		const keep = new Set(stored.map((f) => f.path));
		for (const t of [...tabs.value]) if (!keep.has(t)) closeTab(t);
		for (const p of files.value.keys()) if (!keep.has(p)) session.forget(p);
		files.value = new Map(stored.map((f) => [f.path, f]));
		folders.value = new Set();
		await store.replaceAll(stored);
		for (const f of stored) {
			session.markSynced(f.path, f.bytes);
			if (isTextFile(f.path, f.bytes)) hooks.external(f.path, fromUtf8(f.bytes));
		}
		const r = await session.guest.value?.syncProject(allFiles());
		if (r?.kept.size) applyGuestChanges([...r.kept].map(([path, bytes]) => ({ path, bytes })));
	}

	/** Changes made in the guest. The page's own unsent edits win over them. */
	function applyGuestChanges(changes: GuestFileChange[]) {
		const put: Promise<store.StoredFile>[] = [];
		const del: string[] = [];
		for (const c of changes) {
			if (session.isPending(c.path)) continue;
			if (c.bytes) {
				const old = files.value.get(c.path);
				if (old && old.bytes.length === c.bytes.length && old.bytes.every((x, i) => x === c.bytes![i])) continue;
				files.value.set(c.path, { path: c.path, bytes: c.bytes, hash: "", mtime: Date.now() });
				session.markSynced(c.path, c.bytes);
				put.push(store.makeFile(c.path, c.bytes));
				if (isTextFile(c.path, c.bytes)) hooks.external(c.path, fromUtf8(c.bytes));
			} else if (files.value.has(c.path) && !PROTECTED.has(c.path)) {
				files.value.delete(c.path);
				session.forget(c.path);
				del.push(c.path);
				closeTab(c.path);
			}
		}
		triggerRef(files);
		if (put.length || del.length) void Promise.all(put).then((p) => store.apply(p, del)).catch(reportStoreError);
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
		extraFiles,
		allFiles,
		edit,
		create,
		put,
		mkdir,
		remove,
		rename,
		replace,
		openTab,
		closeTab,
		applyGuestChanges,
		watchGuest,
		exportZip,
	};
}

export type Project = ReturnType<typeof useProject>;
