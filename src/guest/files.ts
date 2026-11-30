// The project's files in the guest's /work, through exec: list and hash,
// read, write (beside the file, then rename over it, so Slidev's watcher
// never reads half a file), sync with the page's store, and watch for
// changes made in the guest. Writes go through the guest, not a 9p mount,
// because only writes made inside the guest raise inotify for Slidev.
//
// Every change the page makes (write, remove, rename, mkdir, sync) runs one
// at a time, in the order the page asked for it, so a slow write can't land
// after a remove or a rename of its path.
import type { ExecOptions, ExecResult, Subprocess } from "unkernel";
import { sha256Hex, toBytes } from "../project/hash.ts";
import { baseName, dirName, IMAGE_FILES, projectPath, reservedFolder, SLIDEV_DIRS, within } from "../project/paths.ts";
import type { GuestFileChange, GuestFileEntry, ProjectFiles, ProjectSyncResult } from "./types.ts";

export const WORK = "/work";
/** Inside the overlay, so a rename from here into the project is atomic. */
const STAGE = `${WORK}/.cache/unslidev-stage`;
const POLL_MS = 3000;
/** Without inotifyd, every this many polls hash every file, for changes that kept size, times and inode. */
const FULL_SCAN_EVERY = 10;
// Slidev's watchers miss files in a folder that did not exist when it started (a new
// components/ is never scanned), so these always exist, empty or not (paths.ts SLIDEV_DIRS).
const ENSURE_DIRS = `mkdir -p ${SLIDEV_DIRS.map((d) => `${WORK}/${d}`).join(" ")}`;

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/** A project path as a shell word that can't be read as an option ("-x" -> './-x'). */
const qp = (p: string) => q(`./${p}`);

// The project's files: everything but the runtime's directories, plus Slidev's drawings
// (unless .slidev or drawings is a symbolic link: the scan stays in /work).
// Names with control characters (a newline made in the terminal) can't be project paths,
// and are left out, so every listing below can be read a line at a time.
const PRUNE = `\\( -name node_modules -o -name .vite -o -name .cache -o -name .slidev -o -name .git -o -name '*[[:cntrl:]]*' \\) -prune`;
const findFiles = () =>
	`{ find . ${PRUNE} -o -type f ! -name '*.unslidev-tmp' -print0; [ ! -L .slidev ] && [ ! -L .slidev/drawings ] && [ -d .slidev/drawings ] && find .slidev/drawings -name '*[[:cntrl:]]*' -prune -o -type f -print0; true; }`;
/** inode:size:mtime:ctime: a file replaced, even by one with an older mtime, gets a new inode or ctime. */
const SIG_FORMAT = "%i:%s:%Y:%Z %n";

// Fails when a folder on the way to a project path is a symbolic link: writes
// stay in /work. Pure shell, so it costs no process per file.
const INWORK = `inwork() { p=$1; while [ -n "$p" ] && [ "$p" != . ]; do if [ -L "${WORK}/$p" ]; then echo "$p is a symbolic link" >&2; return 1; fi; case $p in */*) p=\${p%/*};; *) return 0;; esac; done; }`;
/** Clear what stands where a file goes ($t): a link is removed, a folder is an error. */
const CLEAR_TARGET = `if [ -L "$t" ]; then rm -f -- "$t"; elif [ -d "$t" ]; then echo "\${t#${WORK}/} is a folder" >&2; exit 1; fi`;

export interface FilesHost {
	exec(file: string, args: string[], opts: ExecOptions & { encoding: "buffer" }): Promise<ExecResult<Uint8Array>>;
	exec(file: string, args: string[], opts?: ExecOptions & { encoding?: "utf8" }): Promise<ExecResult<string>>;
	spawn(file: string, args: string[]): Promise<Subprocess>;
	/** "up": /work is mounted; "waiting": it will be (writes wait); "off": not started (writes are dropped: start() takes the project). */
	state(): "off" | "waiting" | "up";
	log(msg: string): void;
	/** A write reached the guest. */
	onWritten?(path: string): void;
}

interface Pending {
	bytes: Uint8Array;
	waiters: Array<{ resolve: () => void; reject: (e: unknown) => void }>;
}

export function createGuestFiles(host: FilesHost) {
	/** The hash page and guest agree a file has: after a write, a sync or a reported change. */
	const known = new Map<string, string>();
	/** Each file's stat signature when its hash was last taken: a scan hashes only files whose signature moved. */
	const sigs = new Map<string, string>();
	/** Bumped on every write or delete the page asks for: a scan that overlaps one ignores that path. */
	const epoch = new Map<string, number>();
	/** Bumped by a sync: a scan that overlaps one publishes nothing. */
	let generation = 0;
	const pending = new Map<string, Pending>();
	const running = new Set<string>();
	const changeCbs = new Set<(c: GuestFileChange[]) => void>();
	/** Paths to hash on the next scan whatever their signature: named by inotifyd, or skipped by a scan. */
	const hints = new Set<string>();
	let hasTar: boolean | null = null;
	let hasStat: boolean | null = null;
	let scanning: Promise<void> | null = null;
	let rescan = false;
	let watcher: Subprocess | null = null;
	let watchedDirs = "";
	let pollTimer: ReturnType<typeof setInterval> | undefined;
	let polls = 0;
	let fullNext = false;
	let scanTimer: ReturnType<typeof setTimeout> | undefined;
	let watching = false;

	const bump = (p: string) => epoch.set(p, (epoch.get(p) ?? 0) + 1);

	let lock: Promise<unknown> = Promise.resolve();
	/** Run a change to /work after every change asked for before it. */
	function locked<T>(fn: () => Promise<T>): Promise<T> {
		const run = lock.then(fn, fn);
		lock = run.catch(() => {});
		return run;
	}

	async function sh(cmd: string, input?: Uint8Array | string) {
		const r = await host.exec("sh", ["-c", cmd], { user: "root", cwd: WORK, input });
		if (r.exitCode !== 0) throw new Error((r.stderr || r.stdout).trim() || `exit ${r.exitCode ?? `signal ${r.signal}`}`);
		return r.stdout;
	}

	const rel = (p: string) => p.replace(/^\.\//, "");

	function parseSums(out: string): Map<string, string> {
		const m = new Map<string, string>();
		for (const line of out.split("\n")) {
			const at = line.indexOf("  ");
			if (at !== 64) continue;
			m.set(rel(line.slice(at + 2)), line.slice(0, 64));
		}
		return m;
	}

	/** SHA-256 of these files; a file gone meanwhile is left out. */
	async function hashPaths(paths: string[]): Promise<Map<string, string>> {
		if (!paths.length) return new Map();
		return parseSums(await sh("xargs -0 -r sha256sum -- 2>/dev/null; true", paths.map((p) => `./${p}`).join("\0")));
	}

	/** Every project file with its stat signature ("" without stat), and every directory. */
	async function listTree(): Promise<{ files: Map<string, string>; dirs: string[] }> {
		hasStat ??= (await host.exec("stat", ["-c", SIG_FORMAT, "."], { user: "root", cwd: WORK }).catch(() => null))?.exitCode === 0;
		const out = await sh([
			`echo "@dirs"; find . ${PRUNE} -o -type d -print`,
			`echo "@files"; ${findFiles()} | ${hasStat ? `xargs -0 -r stat -c '${SIG_FORMAT}' -- 2>/dev/null; true` : `tr '\\0' '\\n'`}`,
		].join("\n"));
		const [, dirsPart = "", filesPart = ""] = out.split(/^@(?:dirs|files)$/m);
		const dirs = dirsPart.split("\n").filter(Boolean).map((d) => d.replace(/^\.\/?/, "")).filter(Boolean);
		const files = new Map<string, string>();
		for (const line of filesPart.split("\n")) {
			if (!line) continue;
			if (!hasStat) { files.set(rel(line), ""); continue; }
			const at = line.indexOf(" ");
			if (at > 0) files.set(rel(line.slice(at + 1)), line.slice(0, at));
		}
		return { files, dirs };
	}

	async function listFiles(): Promise<GuestFileEntry[]> {
		const { files } = await listTree();
		const sums = await hashPaths([...files.keys()]);
		const list: GuestFileEntry[] = [];
		for (const [path, sig] of files) {
			const hash = sums.get(path);
			if (hash) list.push({ path, hash, size: Number(sig.split(":")[1] ?? NaN) });
		}
		if (!hasStat) {
			const sizes = await sh(`xargs -0 -r wc -c -- 2>/dev/null; true`, list.map((f) => `./${f.path}`).join("\0"));
			const m = new Map(sizes.split("\n").map((l) => /^\s*(\d+) (.*)$/.exec(l)).filter((x) => !!x).map((x) => [rel(x[2]!), Number(x[1])]));
			for (const f of list) f.size = m.get(f.path) ?? 0;
		}
		return list.sort((a, b) => a.path.localeCompare(b.path));
	}

	async function readFile(path: string): Promise<Uint8Array> {
		const p = projectPath(path);
		const r = await host.exec("cat", ["--", `./${p}`], { user: "root", cwd: WORK, encoding: "buffer" });
		if (r.exitCode !== 0) throw new Error(`reading ${p}: ${new TextDecoder().decode(r.stderr).trim()}`);
		return r.stdout;
	}

	async function put(p: string, bytes: Uint8Array) {
		const d = dirName(p);
		const tmp = `${d ? `${d}/` : ""}.${baseName(p)}.unslidev-tmp`;
		await sh([
			INWORK,
			`t=${q(`${WORK}/${p}`)}`,
			d ? `inwork ${q(d)} || exit 1; mkdir -p -- ${qp(d)} || exit 1` : "",
			CLEAR_TARGET,
			`cat > ${qp(tmp)} && mv -f -- ${qp(tmp)} "$t" || { rm -f -- ${qp(tmp)}; exit 1; }`,
		].join("\n"), bytes);
		known.set(p, await sha256Hex(bytes));
		sigs.delete(p);
	}

	async function drain(p: string) {
		if (running.has(p)) return;
		running.add(p);
		try {
			while (host.state() === "up" && pending.has(p)) {
				await locked(async () => {
					// Taken when its turn comes: a remove or rename asked for meanwhile has dropped or moved it.
					const job = pending.get(p);
					if (!job || host.state() !== "up") return;
					pending.delete(p);
					try {
						await put(p, job.bytes);
						job.waiters.forEach((w) => w.resolve());
						host.onWritten?.(p);
					} catch (e) {
						job.waiters.forEach((w) => w.reject(e));
					}
				});
			}
		} finally {
			running.delete(p);
		}
	}

	function writeFile(path: string, data: Uint8Array | string): Promise<void> {
		const p = projectPath(path);
		bump(p);
		if (host.state() === "off") return Promise.resolve();
		return new Promise<void>((resolve, reject) => {
			const job = pending.get(p) ?? { bytes: new Uint8Array(), waiters: [] };
			job.bytes = toBytes(data);
			job.waiters.push({ resolve, reject });
			pending.set(p, job);
			void drain(p);
		});
	}

	/** Queued writes under `dir` (every one without it) are not needed any more: they resolve unwritten. */
	function dropPending(dir?: string) {
		for (const [p, job] of [...pending]) {
			if (dir !== undefined && !within(p, dir)) continue;
			pending.delete(p);
			job.waiters.forEach((w) => w.resolve());
		}
	}

	/** Queued writes under `a` now go to the same paths under `b`, after the rename. */
	function movePending(a: string, b: string) {
		const moved: string[] = [];
		for (const [p, job] of [...pending]) {
			if (!within(p, a)) continue;
			const n = b + p.slice(a.length);
			pending.delete(p);
			bump(n);
			pending.set(n, job);
			moved.push(n);
		}
		return moved;
	}

	/** /work is up: write what waited for it. */
	function resume() {
		for (const p of pending.keys()) void drain(p);
	}

	/** Drop queued writes (the guest stopped): their promises reject. */
	function abort(err: unknown) {
		generation++;
		for (const job of pending.values()) job.waiters.forEach((w) => w.reject(err));
		pending.clear();
	}

	/** Resolves once every write queued so far is in the guest. */
	async function flushed() {
		while (pending.size || running.size) await new Promise((r) => setTimeout(r, 20));
	}

	function remove(path: string, opts: { recursive?: boolean } = {}) {
		const p = projectPath(path);
		dropPending(p);
		for (const k of [...known.keys()]) if (within(k, p)) { known.delete(k); sigs.delete(k); bump(k); }
		bump(p);
		return locked(() => sh(`rm -f${opts.recursive ? "r" : ""} -- ${qp(p)} && ${ENSURE_DIRS}`)).then(() => {});
	}

	function rename(from: string, to: string) {
		const a = projectPath(from), b = projectPath(to);
		for (const k of [...known.keys()]) {
			if (!within(k, a)) continue;
			const h = known.get(k)!;
			const n = b + k.slice(a.length);
			known.delete(k);
			sigs.delete(k);
			known.set(n, h);
			bump(k);
			bump(n);
		}
		const moved = movePending(a, b);
		const d = dirName(b);
		const done = locked(() =>
			sh([
				INWORK,
				d ? `inwork ${q(d)} || exit 1; mkdir -p -- ${qp(d)} || exit 1` : "",
				`if [ -e ${qp(b)} ] || [ -L ${qp(b)} ]; then echo ${q(`${b} exists already`)} >&2; exit 1; fi`,
				`mv -- ${qp(a)} ${qp(b)} && ${ENSURE_DIRS}`,
			].join("\n")).catch((e: Error) => {
				throw new Error(`renaming ${a} to ${b}: ${e.message}`);
			}),
		).then(() => {});
		for (const n of moved) void drain(n);
		return done;
	}

	function mkdir(path: string) {
		const p = projectPath(path);
		return locked(() => sh(`${INWORK}\ninwork ${q(p)} && mkdir -p -- ${qp(p)}`)).then(() => {});
	}

	function syncProject(files: ProjectFiles): Promise<ProjectSyncResult> {
		const want = new Map<string, Uint8Array>();
		for (const [path, bytes] of files) want.set(projectPath(path), bytes);
		for (const p of want.keys()) {
			// Before anything changes: a file where one of Slidev's folders goes would break every later sync.
			const reserved = reservedFolder(p);
			if (reserved) return Promise.reject(new Error(reserved));
			for (let d = dirName(p); d; d = dirName(d)) if (want.has(d)) return Promise.reject(new Error(`${d} is both a file and a folder in the project`));
		}
		// The project given here has every write queued before it: they are done.
		dropPending();
		generation++;
		for (const p of new Set([...want.keys(), ...known.keys()])) bump(p);
		return locked(async () => {
			const hashes = new Map<string, string>();
			for (const [p, bytes] of want) hashes.set(p, await sha256Hex(bytes));
			await sh(ENSURE_DIRS);
			const tree = await listTree();
			const have = await hashPaths([...tree.files.keys()]);
			const write = [...want].filter(([p]) => have.get(p) !== hashes.get(p));
			// Files in the way of a wanted path ("assets" before "assets/logo.png") are never wanted, so they go here, first.
			const removed = [...have.keys()].filter((p) => !want.has(p) && !(IMAGE_FILES as readonly string[]).includes(p));
			const kept = new Map<string, Uint8Array>();
			for (const p of IMAGE_FILES) if (have.has(p) && !want.has(p)) kept.set(p, await readFile(p));

			// Before anything is removed: every folder a wanted path needs must be one, or a file this sync removes.
			// (Symbolic links are never listed, so none is removed: one on the way fails the sync here.)
			const going = new Set(removed);
			const parents = new Set<string>();
			for (const p of want.keys()) for (let d = dirName(p); d; d = dirName(d)) if (!going.has(d)) parents.add(d);
			if (parents.size) {
				await sh([
					"while IFS= read -r d; do",
					`if [ -L "./$d" ]; then echo "$d is a symbolic link" >&2; exit 1; fi`,
					`if [ -e "./$d" ] && [ ! -d "./$d" ]; then echo "$d is in the way of a folder" >&2; exit 1; fi`,
					"done",
				].join("\n"), [...parents].join("\n") + "\n");
			}
			if (removed.length) await sh("xargs -0 -r rm -f --", removed.map((p) => `./${p}`).join("\0"));
			if (write.length) {
				hasTar ??= (await host.exec("sh", ["-c", "command -v tar"], { user: "root" })).exitCode === 0;
				if (hasTar) {
					const { makeTar } = await import("../project/tar.ts");
					const tar = makeTar(write.map(([path, bytes]) => ({ path, bytes })));
					// Unpack beside the project, then rename each file in: Slidev never sees half a file.
					await sh([
						"set -e",
						`rm -rf ${STAGE}; mkdir -p ${STAGE}; cd ${STAGE}; tar -x`,
						`find . -type f -print0 | xargs -0 -r sh -c '${[
							"set -e",
							INWORK,
							`for f; do f=\${f#./}; case $f in */*) d=\${f%/*};; *) d=.;; esac; t="${WORK}/$f"`,
							`inwork "$d"; mkdir -p -- "${WORK}/$d"`,
							`if [ -L "$t" ]; then rm -f -- "$t"; elif [ -d "$t" ]; then rm -rf -- "$t"; fi`,
							`mv -f -- "$f" "$t"; done`,
						].join("\n")}' _`,
						`cd /; rm -rf ${STAGE}`,
					].join("\n"), tar);
				} else {
					for (const [p, bytes] of write) await put(p, bytes);
				}
			}
			known.clear();
			sigs.clear();
			for (const [p, h] of hashes) known.set(p, h);
			for (const p of kept.keys()) known.set(p, have.get(p)!);
			const written = new Set(write.map(([p]) => p));
			for (const [p, sig] of tree.files) if (known.has(p) && !written.has(p) && sig) sigs.set(p, sig);
			generation++;
			return { written: [...written], removed, kept };
		});
	}

	// ---- changes made in the guest ----

	function emit(changes: GuestFileChange[]) {
		if (!changes.length) return;
		for (const cb of changeCbs) {
			try { cb(changes); } catch (e) { console.error(e); }
		}
	}

	/** Find what changed in the guest since the last look, and report what the page doesn't know. */
	async function scanOnce() {
		if (host.state() !== "up") return;
		const gen = generation;
		const before = new Map(epoch);
		const forced = new Set(hints);
		hints.clear();
		const full = fullNext || !hasStat;
		fullNext = false;
		const retry = (p: string) => { sigs.delete(p); hints.add(p); };
		const changed = (p: string) => (epoch.get(p) ?? 0) === (before.get(p) ?? 0) && !pending.has(p) && !running.has(p);

		let tree: Awaited<ReturnType<typeof listTree>>;
		try {
			tree = await listTree();
		} catch (e) {
			forced.forEach((p) => hints.add(p));
			throw e;
		}
		const toHash = [...tree.files].filter(([p, sig]) => full || forced.has(p) || !known.has(p) || !sig || sigs.get(p) !== sig).map(([p]) => p);
		const sums = await hashPaths(toHash);

		const found: Array<{ path: string; bytes: Uint8Array | null; hash?: string; sig?: string }> = [];
		let overlapped = false;
		for (const p of toHash) {
			const h = sums.get(p);
			if (!h) { retry(p); continue; } // gone or unreadable: the next scan sees which
			if (!changed(p)) { retry(p); overlapped = true; continue; }
			if (known.get(p) === h) { sigs.set(p, tree.files.get(p)!); continue; }
			let bytes: Uint8Array;
			try { bytes = await readFile(p); } catch { retry(p); continue; }
			found.push({ path: p, bytes, hash: await sha256Hex(bytes), sig: tree.files.get(p) });
		}
		for (const p of known.keys()) if (!tree.files.has(p)) found.push({ path: p, bytes: null });

		// Publish only what nothing has touched since this scan began.
		if (gen !== generation) { found.forEach((c) => retry(c.path)); scheduleScan(); return; }
		const changes: GuestFileChange[] = [];
		for (const c of found) {
			if (!changed(c.path)) { retry(c.path); overlapped = true; continue; }
			if (c.bytes) {
				known.set(c.path, c.hash!);
				// The bytes may be newer than the signature: hash this path again next time.
				if (c.hash === sums.get(c.path) && c.sig) sigs.set(c.path, c.sig);
				else retry(c.path);
			} else {
				known.delete(c.path);
				sigs.delete(c.path);
			}
			changes.push({ path: c.path, bytes: c.bytes });
		}
		emit(changes);
		if (overlapped) scheduleScan(1000);
		const key = tree.dirs.sort().join("\n");
		if (watching && key !== watchedDirs) void watch(["", ...tree.dirs], key);
	}

	function scan(): Promise<void> {
		if (scanning) { rescan = true; return scanning; }
		scanning = (async () => {
			do {
				rescan = false;
				try { await scanOnce(); } catch (e) { if (host.state() === "up") host.log(`[guest] looking for file changes failed: ${(e as Error)?.message ?? e}`); }
			} while (rescan);
		})().finally(() => { scanning = null; });
		return scanning;
	}

	function scheduleScan(ms = 250) {
		if (!watching) return;
		if (scanTimer) clearTimeout(scanTimer);
		scanTimer = setTimeout(() => { scanTimer = undefined; void scan(); }, ms);
	}

	function startPolling(why: string) {
		if (pollTimer || !watching) return;
		host.log(`[guest] ${why}: looking for file changes every ${POLL_MS / 1000} s`);
		pollTimer = setInterval(() => {
			if (document.visibilityState !== "visible") return;
			if (++polls % FULL_SCAN_EVERY === 0) fullNext = true;
			void scan();
		}, POLL_MS);
	}

	/** An inotifyd line, "event<TAB>/work/dir<TAB>name": hash that path on the next scan. */
	function hint(line: string) {
		const [, dir, name] = line.split("\t");
		if (!dir || !name || !(dir === WORK || dir.startsWith(`${WORK}/`))) return;
		const p = `${dir.slice(WORK.length + 1)}${dir === WORK ? "" : "/"}${name}`;
		if (!p.endsWith(".unslidev-tmp")) hints.add(p);
	}

	/** inotifyd on every project directory (it does not recurse): any event schedules a scan. */
	async function watch(dirs: string[], key: string) {
		watchedDirs = key;
		const old = watcher;
		watcher = null;
		await old?.close().catch(() => {});
		if (!watching) return;
		try {
			const args = ["-", ...dirs.map((d) => `${d ? `${WORK}/${d}` : WORK}:cwymndM`)];
			const child = await host.spawn("inotifyd", args);
			if (!watching) { await child.close().catch(() => {}); return; }
			watcher = child;
			if (pollTimer) clearInterval(pollTimer);
			pollTimer = undefined;
			void child.stderr.cancel().catch(() => {});
			void (async () => {
				const reader = child.stdout.getReader();
				const dec = new TextDecoder();
				let partial = "";
				for (;;) {
					const { done, value } = await reader.read();
					if (done) break;
					const lines = (partial + dec.decode(value, { stream: true })).split("\n");
					partial = lines.pop() ?? "";
					lines.forEach(hint);
					scheduleScan();
				}
			})().catch(() => {}).finally(() => {
				// Gone while still wanted: nothing else would notice the guest's changes.
				if (watching && watcher === child) {
					watcher = null;
					watchedDirs = "";
					startPolling("inotifyd exited");
				}
			});
		} catch (e) {
			startPolling(`no inotifyd (${(e as Error)?.message ?? e})`);
		}
	}

	async function startWatching() {
		if (watching) return;
		watching = true;
		await host.exec("sh", ["-c", "pkill -x inotifyd"], { user: "root" }).catch(() => {});
		await scan();
		if (watching && !watcher) await watch([""], "");
		scheduleScan(0);
	}

	function stopWatching() {
		watching = false;
		generation++;
		if (pollTimer) clearInterval(pollTimer);
		pollTimer = undefined;
		if (scanTimer) clearTimeout(scanTimer);
		const w = watcher;
		watcher = null;
		watchedDirs = "";
		void w?.close().catch(() => {});
	}

	return {
		listFiles,
		readFile,
		writeFile,
		remove,
		rename,
		mkdir,
		syncProject,
		dropPending,
		movePending,
		resume,
		abort,
		flushed,
		startWatching,
		stopWatching,
		pollFiles: () => scan(),
		/** Report changes the page should take (the image's own files after a sync). */
		announce: emit,
		onFileChange(cb: (c: GuestFileChange[]) => void) {
			changeCbs.add(cb);
			return () => { changeCbs.delete(cb); };
		},
	};
}

export type GuestFiles = ReturnType<typeof createGuestFiles>;
