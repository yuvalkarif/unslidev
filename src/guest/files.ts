// The project's files in the guest's /work, through exec: list and hash,
// read, write (beside the file, then rename over it, so Slidev's watcher
// never reads half a file), sync with the page's store, and watch for
// changes made in the guest. Writes go through the guest, not a 9p mount,
// because only writes made inside the guest raise inotify for Slidev.
import type { ExecOptions, ExecResult, Subprocess } from "unkernel";
import { sha256Hex, toBytes } from "../project/hash.ts";
import { baseName, dirName, IMAGE_FILES, projectPath, within } from "../project/paths.ts";
import type { GuestFileChange, GuestFileEntry, ProjectFiles, ProjectSyncResult } from "./types.ts";

export const WORK = "/work";
const STAMP = "/tmp/.unslidev-scan";
/** Inside the overlay, so a rename from here into the project is atomic. */
const STAGE = `${WORK}/.cache/unslidev-stage`;
const POLL_MS = 3000;
// Slidev's watchers miss files in a folder that did not exist when it started (a new
// components/ is never scanned), so these always exist, empty or not.
const SLIDEV_DIRS = ["components", "layouts", "public", "setup", "styles", "snippets", "pages"];
const ENSURE_DIRS = `mkdir -p ${SLIDEV_DIRS.map((d) => `${WORK}/${d}`).join(" ")}`;

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

// The project's files: everything but the runtime's directories, plus Slidev's drawings.
const PRUNE = `\\( -name node_modules -o -name .vite -o -name .cache -o -name .slidev -o -name .git \\) -prune`;
const findFiles = (extra = "") =>
	`{ find . ${PRUNE} -o -type f ! -name '*.unslidev-tmp' ${extra} -print0; [ -d .slidev/drawings ] && find .slidev/drawings -type f ${extra} -print0; true; }`;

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
	/** Bumped on every write or delete the page asks for: a scan that overlaps one ignores that path. */
	const epoch = new Map<string, number>();
	const pending = new Map<string, Pending>();
	const running = new Set<string>();
	const changeCbs = new Set<(c: GuestFileChange[]) => void>();
	let hasTar: boolean | null = null;
	let scanning: Promise<void> | null = null;
	let rescan = false;
	let watcher: Subprocess | null = null;
	let watchedDirs = "";
	let pollTimer: ReturnType<typeof setInterval> | undefined;
	let scanTimer: ReturnType<typeof setTimeout> | undefined;
	let watching = false;

	const bump = (p: string) => epoch.set(p, (epoch.get(p) ?? 0) + 1);

	async function sh(cmd: string, input?: Uint8Array | string) {
		const r = await host.exec("sh", ["-c", cmd], { user: "root", cwd: WORK, input });
		if (r.exitCode !== 0) throw new Error((r.stderr || r.stdout).trim() || `exit ${r.exitCode ?? `signal ${r.signal}`}`);
		return r.stdout;
	}

	function parseSums(out: string): Map<string, string> {
		const m = new Map<string, string>();
		for (const line of out.split("\n")) {
			const at = line.indexOf("  ");
			if (at !== 64) continue;
			m.set(line.slice(at + 2).replace(/^\.\//, ""), line.slice(0, 64));
		}
		return m;
	}

	async function hashAll(): Promise<Map<string, string>> {
		return parseSums(await sh(`${findFiles()} | xargs -0 -r sha256sum`));
	}

	async function listFiles(): Promise<GuestFileEntry[]> {
		const out = await sh(`${findFiles()} | xargs -0 -r sh -c 'for f; do printf "%s %s\\n" "$(wc -c < "$f")" "$(sha256sum "$f")"; done' _`);
		const list: GuestFileEntry[] = [];
		for (const line of out.split("\n")) {
			const m = /^\s*(\d+) ([0-9a-f]{64}) {2}(.*)$/.exec(line);
			if (m) list.push({ size: Number(m[1]), hash: m[2]!, path: m[3]!.replace(/^\.\//, "") });
		}
		return list.sort((a, b) => a.path.localeCompare(b.path));
	}

	async function readFile(path: string): Promise<Uint8Array> {
		const p = projectPath(path);
		const r = await host.exec("cat", ["--", p], { user: "root", cwd: WORK, encoding: "buffer" });
		if (r.exitCode !== 0) throw new Error(`reading ${p}: ${new TextDecoder().decode(r.stderr).trim()}`);
		return r.stdout;
	}

	async function put(p: string, bytes: Uint8Array) {
		const tmp = `${dirName(p) ? `${dirName(p)}/` : ""}.${baseName(p)}.unslidev-tmp`;
		await sh(`${dirName(p) ? `mkdir -p ${q(dirName(p))} && ` : ""}cat > ${q(tmp)} && mv -f ${q(tmp)} ${q(p)}`, bytes);
		known.set(p, await sha256Hex(bytes));
	}

	async function drain(p: string) {
		if (running.has(p)) return;
		running.add(p);
		try {
			while (host.state() === "up") {
				const job = pending.get(p);
				if (!job) break;
				pending.delete(p);
				try {
					await put(p, job.bytes);
					job.waiters.forEach((w) => w.resolve());
					host.onWritten?.(p);
				} catch (e) {
					job.waiters.forEach((w) => w.reject(e));
				}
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

	/** /work is up: write what waited for it. */
	function resume() {
		for (const p of pending.keys()) void drain(p);
	}

	/** Drop queued writes (the guest stopped): their promises reject. */
	function abort(err: unknown) {
		for (const job of pending.values()) job.waiters.forEach((w) => w.reject(err));
		pending.clear();
	}

	/** Resolves once every write queued so far is in the guest. */
	async function flushed() {
		while (pending.size || running.size) await new Promise((r) => setTimeout(r, 20));
	}

	async function remove(path: string, opts: { recursive?: boolean } = {}) {
		const p = projectPath(path);
		for (const k of [...known.keys()]) if (within(k, p)) { known.delete(k); bump(k); }
		bump(p);
		await sh(`rm -f${opts.recursive ? "r" : ""} -- ${q(p)}; ${ENSURE_DIRS}`);
	}

	async function rename(from: string, to: string) {
		const a = projectPath(from), b = projectPath(to);
		for (const k of [...known.keys()]) {
			if (!within(k, a)) continue;
			const h = known.get(k)!;
			known.delete(k);
			known.set(b + k.slice(a.length), h);
			bump(k);
			bump(b + k.slice(a.length));
		}
		await sh(`${dirName(b) ? `mkdir -p ${q(dirName(b))} && ` : ""}[ ! -e ${q(b)} ] && mv -- ${q(a)} ${q(b)} && ${ENSURE_DIRS}`).catch((e: Error) => {
			throw new Error(`renaming ${a} to ${b}: ${e.message || "the target exists"}`);
		});
	}

	async function mkdir(path: string) {
		await sh(`mkdir -p -- ${q(projectPath(path))}`);
	}

	async function syncProject(files: ProjectFiles): Promise<ProjectSyncResult> {
		const want = new Map<string, { bytes: Uint8Array; hash: string }>();
		for (const [path, bytes] of files) {
			const p = projectPath(path);
			want.set(p, { bytes, hash: await sha256Hex(bytes) });
		}
		await sh(ENSURE_DIRS);
		const have = await hashAll();
		const write = [...want].filter(([p, f]) => have.get(p) !== f.hash);
		const removed = [...have.keys()].filter((p) => !want.has(p) && !(IMAGE_FILES as readonly string[]).includes(p));
		const kept = new Map<string, Uint8Array>();
		for (const p of IMAGE_FILES) if (have.has(p) && !want.has(p)) kept.set(p, await readFile(p));

		if (write.length) {
			hasTar ??= (await host.exec("sh", ["-c", "command -v tar"], { user: "root" })).exitCode === 0;
			if (hasTar) {
				const { makeTar } = await import("../project/tar.ts");
				const tar = makeTar(write.map(([path, f]) => ({ path, bytes: f.bytes })));
				// Unpack beside the project, then rename each file in: Slidev never sees half a file.
				await sh([
					`rm -rf ${STAGE} && mkdir -p ${STAGE} && cd ${STAGE} && tar -x`,
					`find . -type f | while IFS= read -r f; do f=\${f#./}; d=$(dirname "$f"); mkdir -p "${WORK}/$d" && mv -f "$f" "${WORK}/$f" || exit 1; done`,
					`cd / && rm -rf ${STAGE}`,
				].join("\n"), tar);
			} else {
				for (const [p, f] of write) await put(p, f.bytes);
			}
		}
		if (removed.length) {
			await sh("xargs -0 -r rm -f --", removed.join("\0"));
		}
		known.clear();
		for (const [p, f] of want) known.set(p, f.hash);
		for (const p of kept.keys()) known.set(p, have.get(p)!);
		await sh(`touch ${STAMP}`).catch(() => {});
		return { written: write.map(([p]) => p), removed, kept };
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
		const before = new Map(epoch);
		const out = await sh([
			`touch ${STAMP}.next`,
			`echo "@dirs"; find . ${PRUNE} -o -type d -print`,
			`echo "@files"; ${findFiles()} | tr '\\0' '\\n'`,
			`echo "@sums"; if [ -f ${STAMP} ]; then ${findFiles(`-newer ${STAMP}`)} | xargs -0 -r sha256sum; fi`,
			`mv -f ${STAMP}.next ${STAMP}`,
		].join("\n"));
		const [, dirsPart = "", filesPart = "", sumsPart = ""] = out.split(/^@(?:dirs|files|sums)$/m);
		const dirs = dirsPart.split("\n").filter(Boolean).map((d) => d.replace(/^\.\/?/, "")).filter(Boolean);
		const all = new Set(filesPart.split("\n").filter(Boolean).map((f) => f.replace(/^\.\//, "")));
		const sums = parseSums(sumsPart);
		// New files older than the stamp (copied with their times) were not hashed: hash them now.
		const unhashed = [...all].filter((p) => !known.has(p) && !sums.has(p));
		if (unhashed.length) for (const [p, h] of parseSums(await sh("xargs -0 -r sha256sum --", unhashed.join("\0")))) sums.set(p, h);

		const changed = (p: string) => (epoch.get(p) ?? 0) === (before.get(p) ?? 0) && !pending.has(p) && !running.has(p);
		const changes: GuestFileChange[] = [];
		for (const [p, h] of sums) {
			if (known.get(p) === h || !changed(p)) continue;
			let bytes: Uint8Array;
			try { bytes = await readFile(p); } catch { continue; }
			if (!changed(p)) continue;
			known.set(p, await sha256Hex(bytes));
			changes.push({ path: p, bytes });
		}
		for (const p of [...known.keys()]) {
			if (all.has(p) || !changed(p)) continue;
			known.delete(p);
			changes.push({ path: p, bytes: null });
		}
		emit(changes);
		const key = dirs.sort().join("\n");
		if (watching && key !== watchedDirs) void watch(["", ...dirs], key);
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
		if (scanTimer) clearTimeout(scanTimer);
		scanTimer = setTimeout(() => { scanTimer = undefined; void scan(); }, ms);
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
			void child.stderr.cancel().catch(() => {});
			void (async () => {
				const reader = child.stdout.getReader();
				for (;;) {
					const { done } = await reader.read();
					if (done) break;
					scheduleScan();
				}
			})().catch(() => {});
		} catch (e) {
			host.log(`[guest] no inotifyd (${(e as Error)?.message ?? e}): looking for file changes every ${POLL_MS / 1000} s`);
			pollTimer ??= setInterval(() => { if (document.visibilityState === "visible") void scan(); }, POLL_MS);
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
