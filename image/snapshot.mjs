// The prebuilt warm guest: a snapshot of the VM that a first visit would
// otherwise boot and warm itself (about two minutes to the first slide),
// taken under Node at build time, which the page downloads and restores
// instead (seconds). The VM is the one src/guest/index.ts boots fresh: the
// same CPUs, memory, mounts, project sync (files.ts), flags and environment,
// with the editor's sample deck (src/ui/sample.md, a first visit's deck) and
// Slidev under <appBase>vm/prebuilt/3030/. Before the snapshot:
//   1. crawl the page's module graph (crawl.mjs): Vite transforms every module,
//      Slidev's layouts module (which the editor fetches) and its layouts too
//   2. load the preview three times in headless Chrome, as the editor's iframe
//      would: through a relay to vm.fetch(), its HMR WebSocket to vm.connect()
//      (UnoCSS's client asks for every CSS layer again over it), and the
//      editor's own fetch of the layouts module. A first visit's preview load
//      then finds nothing left to compile: a layout the build never compiled
//      brings UnoCSS new classes, and it regenerates and reloads its CSS
//      (about 8 s in the guest). The last load records each response
//      public/vm-sw.js would cache: the preview pack, which the page seeds
//      that cache with
//   3. drop the guest's caches, compact its memory, snapshot and encode.
//      Slidev's Node is not garbage-collected first: a full GC (through its
//      inspector) saved 60-100 MiB, 5-9 MiB compressed, but cost the first
//      visit's preview load 1.5-2 s and the returning visit's 0.8 s, even
//      with V8's bytecode and baseline code flushing off
// Writes, beside the images (--out, default public/images; <slug> is "root"
// for "/", else the base with its slashes trimmed, other non-alphanumerics -> "-"):
//   slidev-<slug>.snap.zst      encodeSnapshot(), its disks given the
//                               identity the page's HTTP disks have
//                               ("base prebuilt:<name> <size> "<sha256>""),
//                               which its rebaseDisks() turns into the URL it
//                               reads; zstd -19 without long-distance matching
//                               (an 8 MiB window: the page's JS decoder is 10x
//                               slower with --long)
//   slidev-<slug>.preview.pack  gzip of: u32 LE length, JSON {entries: [{path,
//                               status, headers, offset, length}]}, then the
//                               bodies those index
//   slidev-<slug>.snap.json     its manifest entry, which manifest.mjs lists
//                               under "snapshots" while the images match
// Before the entry is written, the compressed file is restored under Node (its
// disks given back their Node identities) and Slidev must serve its page and
// client entry. Any failure exits non-zero and leaves the previous files.
//
//   node --experimental-wasm-jspi image/snapshot.mjs --base / [--out public/images]
//
// Needs: the images (alpine.erofs, slidev.erofs) in the out directory, the
// zstd CLI, and Google Chrome (playwright's channel "chrome"; on Linux
// `pnpm exec playwright install chrome`, or a system google-chrome).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { chromium } from "playwright";
import { createKernel, decodeSnapshot, encodeSnapshot } from "unkernel";
import { guestGet, settle } from "./crawl.mjs";

const { values: argv } = parseArgs({ options: { base: { type: "string" }, out: { type: "string" } } });
const appBase = argv.base;
if (!appBase || !/^\/(?:[^/]+\/)*$/.test(appBase)) throw new Error("usage: snapshot.mjs --base <the app's base: / or /unslidev/> [--out dir]");
const root = new URL("../", import.meta.url);
const out = argv.out ? pathToFileURL(`${resolve(argv.out)}/`) : new URL("public/images/", root);
const slug = appBase === "/" ? "root" : appBase.replace(/^\/+|\/+$/g, "").replace(/[^A-Za-z0-9]+/g, "-");
const names = { snap: `slidev-${slug}.snap.zst`, pack: `slidev-${slug}.preview.pack`, entry: `slidev-${slug}.snap.json` };

// From the app's source, so that a snapshot always says what the page that restores it checks.
const source = (p) => readFileSync(new URL(p, root), "utf8");
const FORMAT = Number(/^const SNAP_FORMAT = (\d+);$/m.exec(source("src/guest/index.ts"))?.[1]);
if (!FORMAT) throw new Error("src/guest/index.ts: no `const SNAP_FORMAT = <n>;`");
const DIRS = JSON.parse(/\bSLIDEV_DIRS = (\[[^\]]*\])/.exec(source("src/project/paths.ts"))?.[1] ?? "null");
if (!DIRS?.length) throw new Error("src/project/paths.ts: no SLIDEV_DIRS");
const deck = readFileSync(new URL("src/ui/sample.md", root));
const heading = /^# (.+)$/m.exec(deck.toString())?.[1];
if (!heading) throw new Error("src/ui/sample.md has no # heading to wait for");

// As src/guest/index.ts boots: its defaults (cpus up to 4, 2048 MiB, port 3030) and constants.
const CPUS = 4;
const MEM = 2048;
const PORT = 3030;
const VM_ID = "prebuilt";
const BASE = `${appBase}vm/${VM_ID}/${PORT}/`;
const WORK = "/work";
const LOG = "/tmp/slidev.log";
const EXIT_MARK = "[slidev exited: ";
const PATH = "/opt/slidev/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
/** What public/vm-sw.js caches (relay(): `cacheable`): Vite's optimized deps, under the prefix. */
const OPTIMIZED = /^\/node_modules\/\.vite\/[^?]*$/;
/** Not part of a recorded response: hop-by-hop, and the length (the page's Response has its own). */
const HOP = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-connection", "content-length"]);

/**
 * A recorded response's headers as the page stores them. Vite answers Chrome's Origin (the
 * relay's) with Access-Control-Allow-Origin and Vary: Origin: the first names the relay, not
 * the page, and the second would never let a seeded entry match, since a page cannot build a
 * Request with an Origin header for the Cache API. The body is the same for every origin.
 */
function forPage(h) {
	const out = Object.fromEntries(Object.entries(h).filter(([k]) => !k.startsWith("access-control-")));
	const vary = (out.vary ?? "").split(",").map((v) => v.trim()).filter((v) => v && v.toLowerCase() !== "origin");
	if (vary.length) out.vary = vary.join(", ");
	else delete out.vary;
	return out;
}

const t0 = Date.now();
const say = (m) => console.error(`[snapshot ${slug} ${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
const mib = (n) => `${(n / 2 ** 20).toFixed(1)} MiB`;
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const timings = {};
const mark = (k) => { timings[k] = Date.now() - t0; };

async function fileSha256(file) {
	const h = createHash("sha256");
	for await (const b of createReadStream(file)) h.update(b);
	return h.digest("hex");
}

/** src/guest/snapcache.ts digest(): SHA-256 over the length and the SHA-256 of each 8 MiB chunk. */
function digest(data) {
	const CHUNK = 8 * 2 ** 20;
	const count = Math.ceil(data.byteLength / CHUNK);
	const buf = Buffer.alloc(24 + 32 * count);
	buf.write(`${data.byteLength}:${CHUNK}:`.padEnd(24, " "));
	for (let i = 0; i < count; i++) createHash("sha256").update(data.subarray(i * CHUNK, (i + 1) * CHUNK)).digest().copy(buf, 24 + 32 * i);
	return `t1:${sha256(buf)}`;
}

/** A zstd frame's window size (RFC 8878 3.1.1.1): what a decoder must keep. */
function zstdWindow(b) {
	if (b.readUInt32LE(0) !== 0xfd2fb528) throw new Error("not a zstd frame");
	const fhd = b[4];
	if (fhd & 0x20) throw new Error("a single-segment frame: its window is the whole content");
	const exp = b[5] >> 3, base = 2 ** (10 + exp);
	return base + (base / 8) * (b[5] & 7);
}

function run(cmd, args, opts = {}) {
	const r = spawnSync(cmd, args, { maxBuffer: 2 ** 31, ...opts });
	if (r.error) throw new Error(`${cmd}: ${r.error.message}`);
	if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")}: exit ${r.status}: ${r.stderr ?? ""}`);
	return r;
}

const images = {};
for (const name of ["alpine.erofs", "slidev.erofs"]) {
	const file = new URL(name, out);
	images[name] = { path: fileURLToPath(file), size: statSync(file).size, sha256: await fileSha256(file) };
}
/** The identity part an HTTP disk of these bytes has in the page ("<url> <size> <validator>"), with a placeholder URL. */
const placeholder = (name) => `prebuilt:${name} ${images[name].size} "${images[name].sha256}"`;
const nodeDisks = () => ({
	distro: images["alpine.erofs"].path,
	disks: [{ kind: "file", path: images["slidev.erofs"].path, readOnly: true }],
});

let vm = null, relay = null, browser = null;
const tmp = []; // files to remove when this ends, written or not
try {
	vm = await createKernel({ ...nodeDisks(), worker: true, cpus: CPUS, memoryMiB: MEM, vsock: true, log: () => {} });
	mark("booted");
	say(`booted (${CPUS} CPUs, ${MEM} MiB); Slidev under ${BASE}`);
	const sh = async (cmd, opts = {}) => {
		const r = await vm.exec("sh", ["-c", cmd], { user: "root", cwd: "/", ...opts });
		if (r.exitCode !== 0) throw new Error(`${cmd.slice(0, 80)}: exit ${r.exitCode ?? `signal ${r.signal}`}: ${r.stderr || r.stdout}`);
		return r;
	};
	const slidevLog = async () => (await sh(`cat ${LOG}`)).stdout;

	// Keep in step with src/guest/index.ts boot() (fresh: mounting, syncStarted(), launchSlidev()).
	await sh([
		"set -e",
		"mkdir -p /opt/slidev /tmp/ov/up /tmp/ov/wk /work",
		"mountpoint -q /opt/slidev || mount -t erofs -o ro /dev/wdb /opt/slidev",
		"mountpoint -q /work || mount -t overlay overlay -o lowerdir=/opt/slidev/app,upperdir=/tmp/ov/up,workdir=/tmp/ov/wk /work",
		"echo 1 > /proc/sys/kernel/print-fatal-signals || true",
		`: > ${LOG}`,
	].join("\n"));
	// The project a first visit syncs: the deck, and Slidev's standard folders (files.ts ENSURE_DIRS).
	await sh(`mkdir -p ${DIRS.map((d) => `${WORK}/${d}`).join(" ")} && cat > ${WORK}/slides.md`, { input: deck });
	const args = ["node_modules/@slidev/cli/bin/slidev.mjs", "slides.md", "--port", String(PORT), "--bind", "127.0.0.1", "--base", BASE, "--log", "info"];
	await sh([
		`cd ${WORK}`,
		`export LD_LIBRARY_PATH=/opt/slidev/lib PATH=${PATH} NODE_ENV=development NO_COLOR=1 HOME=/root NODE_COMPILE_CACHE=${WORK}/.cache/node`,
		`setsid sh -c ${q(`node ${args.map(q).join(" ")}; echo "${EXIT_MARK}$?]"`)} </dev/null >>${LOG} 2>&1 &`,
	].join("\n"));

	for (let i = 0; ; i++) {
		try {
			const r = await vm.fetch(`http://localhost:${PORT}${BASE}`, { headers: { accept: "text/html" }, signal: AbortSignal.timeout(15000) });
			await r.body?.cancel();
			if (r.ok) break;
		} catch { /* not listening yet */ }
		if (i % 10 === 9) {
			const log = await slidevLog();
			if (log.includes(EXIT_MARK)) throw new Error(`Slidev exited:\n${log.slice(-3000)}`);
			if (i > 1200) throw new Error(`Slidev did not answer ${BASE} in 10 minutes:\n${log.slice(-3000)}`);
		}
		await sleep(500);
	}
	mark("slidevAnswers");
	say("Slidev answers");
	const get = guestGet(vm, PORT, BASE);
	const crawled = await settle("crawl", { get, base: BASE, log: slidevLog, say });
	mark("crawled");

	// ---- the relay: Chrome's requests to the guest's Slidev ----
	/** The responses public/vm-sw.js would cache, while a load records them: path -> {status, headers, body}. */
	let recording = null;
	let active = 0, lastActive = Date.now(), failures = [];
	relay = createServer(async (req, res) => {
		active++;
		try {
			const chunks = [];
			for await (const c of req) chunks.push(c);
			const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => k !== "host" && k !== "connection"));
			const r = await vm.fetch(`http://localhost:${PORT}${req.url}`, {
				method: req.method, headers, body: req.method === "GET" || req.method === "HEAD" ? undefined : Buffer.concat(chunks),
			});
			const body = Buffer.from(await r.arrayBuffer());
			const h = {};
			r.headers.forEach((v, k) => { if (!HOP.has(k)) h[k] = v; });
			if (r.status >= 400) failures.push(`${r.status} ${req.method} ${req.url}`);
			// relay()'s condition in public/vm-sw.js: a GET under the prefix, not a navigation or a range,
			// of an optimized dep, answered 200 with an immutable Cache-Control and no Vary: *.
			const path = new URL(req.url, "http://x").pathname;
			if (recording && req.method === "GET" && req.headers["sec-fetch-mode"] !== "navigate" && !req.headers.range &&
				path.startsWith(BASE) && OPTIMIZED.test(path.slice(BASE.length - 1)) && r.status === 200 &&
				/\bimmutable\b/i.test(h["cache-control"] ?? "") && !/(^|,)\s*\*\s*(,|$)/.test(h.vary ?? "")) {
				// Bodies as the page gets them: an encoded one would need decoding first.
				if (h["content-encoding"]) failures.push(`${req.url}: content-encoding ${h["content-encoding"]} (not recorded)`);
				else recording.set(req.url, { status: r.status, headers: forPage(h), body });
			}
			res.writeHead(r.status, { ...h, "content-length": body.length });
			res.end(req.method === "HEAD" ? undefined : body);
		} catch (e) {
			failures.push(`relay ${req.method} ${req.url}: ${e?.message ?? e}`);
			if (!res.headersSent) res.writeHead(502);
			res.end();
		} finally {
			active--;
			lastActive = Date.now();
		}
	});
	// Vite's HMR socket too, over vm.connect() as public/vm-ws.js's is: the page's client talks over it at
	// once (UnoCSS's unocss:hmr asks for each CSS layer again, Slidev's server refs sync), and a guest
	// that never saw that pays for it on the first visit.
	const sockets = new Set();
	let upgrades = 0;
	relay.on("upgrade", async (req, socket, head) => {
		upgrades++;
		sockets.add(socket);
		socket.on("close", () => sockets.delete(socket));
		try {
			const { readable, writable } = await vm.connect(PORT);
			const w = writable.getWriter();
			const lines = [`${req.method} ${req.url} HTTP/1.1`];
			// Host and Origin as src/guest/preview-ws.ts sends them: the guest's server as it sees itself.
			const as = { host: `localhost:${PORT}`, origin: `http://localhost:${PORT}` };
			for (let i = 0; i < req.rawHeaders.length; i += 2) {
				const k = req.rawHeaders[i];
				lines.push(`${k}: ${as[k.toLowerCase()] ?? req.rawHeaders[i + 1]}`);
			}
			await w.write(Buffer.from(`${lines.join("\r\n")}\r\n\r\n`, "latin1"));
			if (head?.length) await w.write(new Uint8Array(head));
			socket.on("data", (b) => { w.write(new Uint8Array(b)).catch(() => socket.destroy()); });
			socket.on("close", () => { w.close().catch(() => {}); });
			let first = true;
			for await (const b of readable) {
				if (first && !Buffer.from(b.subarray(0, 12)).toString("latin1").startsWith("HTTP/1.1 101")) {
					failures.push(`relay WebSocket ${req.url}: ${Buffer.from(b.subarray(0, 80)).toString("latin1").split("\r\n")[0]}`);
				}
				first = false;
				if (!socket.write(b)) await new Promise((r) => socket.once("drain", r));
			}
		} catch (e) {
			if (!socket.destroyed) failures.push(`relay WebSocket ${req.url}: ${e?.message ?? e}`);
		}
		socket.destroy();
	});
	await new Promise((r) => relay.listen(0, "127.0.0.1", r));
	const url = `http://127.0.0.1:${relay.address().port}${BASE}`;

	browser = await chromium.launch({ channel: "chrome", headless: true });
	const loads = [];
	/** A first visit's load: a new context each (no HTTP cache), until the first slide shows and the requests stop. */
	async function load(label) {
		failures = [];
		upgrades = 0;
		const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
		const errors = [];
		let requests = 0;
		ctx.on("request", () => requests++);
		const page = await ctx.newPage();
		page.on("pageerror", (e) => errors.push(e.message));
		const t = Date.now();
		await page.goto(url, { waitUntil: "commit", timeout: 10 * 60_000 });
		await page.locator(".slidev-layout h1", { hasText: heading }).first().waitFor({ state: "visible", timeout: 10 * 60_000 });
		const ms = Date.now() - t;
		// What the editor asks once the slide is live (App.vue, SlidePreview.vue layouts()), from the preview's realm.
		const layouts = await page.evaluate((u) => fetch(u).then((r) => r.status), `${BASE}@slidev/layouts`);
		if (layouts !== 200) failures.push(`${layouts} ${BASE}@slidev/layouts`);
		// Then what comes after the first render (dynamic imports, the next slides' prefetch): until 3 s of quiet.
		for (const until = Date.now() + 120_000; (active || Date.now() - lastActive < 3000) && Date.now() < until;) await sleep(200);
		await ctx.close();
		for (const so of sockets) so.destroy();
		loads.push(ms);
		if (!upgrades) failures.push("no WebSocket: Vite's HMR client did not connect");
		say(`${label}: first slide in ${ms} ms (${requests} requests, ${upgrades} WebSocket${upgrades === 1 ? "" : "s"}${errors.length ? `, page errors: ${errors.join("; ")}` : ""})`);
		if (failures.length) throw new Error(`${label}: the preview's requests failed:\n${failures.slice(0, 20).join("\n")}`);
	}
	await load("Chrome load 1");
	await load("Chrome load 2");
	mark("chrome");

	recording = new Map();
	await load("Chrome load 3 (recorded)");
	const recorded = recording;
	recording = null;
	await browser.close();
	browser = null;
	relay.close();
	relay = null;
	mark("lastLoad");

	// ---- snapshot ----
	await sh("sync; echo 3 > /proc/sys/vm/drop_caches; echo 1 > /proc/sys/vm/compact_memory");
	const snap = await vm.snapshot({ dropCaches: true });
	await vm.stop();
	vm = null;
	mark("snapshot");
	const nodeState = structuredClone(snap.disks);
	const [distro, image] = snap.disks;
	if (snap.disks.length !== 2 || !distro.identity.startsWith("distro ") || !image.identity.startsWith("file-ro ") || distro.gen || image.gen) {
		throw new Error(`unexpected disks in the snapshot: ${JSON.stringify(snap.disks)}`);
	}
	// The distro: its identity is its content (the same in the page); the stamp is its inner disk's.
	distro.name = placeholder("alpine.erofs");
	distro.stamp = `base ${placeholder("alpine.erofs")}`;
	// The image: a BaseDisk over an HttpBase.
	snap.disks[1] = { name: placeholder("slidev.erofs"), identity: `base ${placeholder("slidev.erofs")}`, gen: 0 };
	const bytes = encodeSnapshot(snap);
	const fingerprint = snap.fingerprint;
	say(`snapshot: ${mib(bytes.byteLength)} encoded (${mib(snap.freeBytes ?? 0)} free left out)`);

	// ---- compress, and read it back ----
	const raw = fileURLToPath(new URL(`.${names.snap}.raw.tmp`, out));
	const zst = fileURLToPath(new URL(`.${names.snap}.tmp`, out));
	tmp.push(raw, zst);
	writeFileSync(raw, bytes);
	// A file, not stdin, so that the frame says its content size. -19 keeps a 8 MiB window: no --long or --ultra.
	run("zstd", ["-19", "-T0", "-q", "-f", raw, "-o", zst], { stdio: ["ignore", "inherit", "pipe"] });
	rmSync(raw);
	mark("compressed");
	const packed = readFileSync(zst);
	const window = zstdWindow(packed);
	if (window > 8 * 2 ** 20) throw new Error(`${names.snap}: a ${mib(window)} window (8 MiB at most)`);
	const back = run("zstd", ["-dc", zst]).stdout;
	if (back.byteLength !== bytes.byteLength || sha256(back) !== sha256(bytes)) throw new Error(`${names.snap} does not decompress to the snapshot`);
	say(`${names.snap}: ${mib(packed.byteLength)} (zstd -19, ${mib(window)} window)`);

	// ---- the self-check: restore what was written, as Node disks, and ask Slidev for its page ----
	const check = decodeSnapshot(back);
	check.disks = nodeState;
	const tr = Date.now();
	vm = await createKernel({ ...nodeDisks(), worker: true, cpus: CPUS, vsock: true, restore: check, log: () => {} });
	const restoreMs = Date.now() - tr;
	const page = await vm.fetch(`http://localhost:${PORT}${BASE}`, { headers: { accept: "text/html" }, signal: AbortSignal.timeout(60_000) });
	const html = await page.text();
	const entry = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]).find((u) => u.endsWith("/main.ts"));
	if (page.status !== 200 || !entry) throw new Error(`self-check: the restored Slidev answered ${page.status} without its client entry:\n${html.slice(0, 1000)}`);
	const main = await vm.fetch(`http://localhost:${PORT}${entry}`, { signal: AbortSignal.timeout(60_000) });
	const mainText = await main.text();
	if (main.status !== 200 || !/javascript/.test(main.headers.get("content-type") ?? "") || !mainText.length) {
		throw new Error(`self-check: the restored Slidev served ${entry} with ${main.status} ${main.headers.get("content-type")}`);
	}
	say(`self-check: restored in ${restoreMs} ms, Slidev served its page and ${entry} in ${Date.now() - tr - restoreMs} ms`);
	await vm.stop();
	vm = null;
	mark("checked");

	// ---- the preview pack ----
	const list = [...recorded].sort(([a], [b]) => a.localeCompare(b));
	let offset = 0;
	const entries = list.map(([path, r]) => {
		const e = { path, status: r.status, headers: r.headers, offset, length: r.body.byteLength };
		offset += r.body.byteLength;
		return e;
	});
	const json = Buffer.from(JSON.stringify({ entries }));
	const head = Buffer.alloc(4);
	head.writeUInt32LE(json.byteLength);
	const pack = gzipSync(Buffer.concat([head, json, ...list.map(([, r]) => r.body)]), { level: 9 });
	const packTmp = fileURLToPath(new URL(`.${names.pack}.tmp`, out));
	tmp.push(packTmp);
	writeFileSync(packTmp, pack);
	say(`${names.pack}: ${entries.length} responses, ${mib(offset)} (${mib(pack.byteLength)} gzipped)`);

	// ---- in place: the files, then the entry that lists them ----
	const manifestEntry = {
		file: names.snap, size: packed.byteLength, sha256: sha256(packed),
		bytes: bytes.byteLength, digest: digest(bytes), format: FORMAT,
		appBase, vmId: VM_ID, port: PORT, cpus: CPUS, memoryMiB: MEM,
		disks: ["alpine.erofs", "slidev.erofs"].map((n) => `${n}#sha256:${images[n].sha256}`),
		...(entries.length ? { preview: { file: names.pack, size: pack.byteLength, sha256: sha256(pack) } } : {}),
	};
	mark("done");
	// What the manifest leaves out: how it was made (manifest.mjs drops a snapshot of another unkernel).
	const build = {
		unkernel: JSON.parse(readFileSync(new URL("node_modules/unkernel/package.json", root), "utf8")).version, fingerprint,
		builtAt: new Date().toISOString(), timingsMs: timings, chromeFirstSlideMs: loads, restoreMs, modules: crawled.modules, packEntries: entries.length,
	};
	renameSync(zst, fileURLToPath(new URL(names.snap, out)));
	if (entries.length) renameSync(packTmp, fileURLToPath(new URL(names.pack, out)));
	else rmSync(new URL(names.pack, out), { force: true });
	writeFileSync(new URL(names.entry, out), `${JSON.stringify({ ...manifestEntry, build }, null, "\t")}\n`);
	console.log(JSON.stringify(manifestEntry, null, "\t"));
	say(`wrote ${names.snap}, ${entries.length ? `${names.pack}, ` : ""}${names.entry} in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
} catch (e) {
	console.error(`[snapshot ${slug}] failed: ${e?.stack ?? e}`);
	process.exitCode = 1;
} finally {
	await browser?.close().catch(() => {});
	relay?.close();
	await vm?.stop().catch(() => {});
	for (const f of tmp) rmSync(f, { force: true });
}
process.exit(process.exitCode ?? 0);
