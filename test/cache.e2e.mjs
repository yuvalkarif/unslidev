// The browser caches without a guest, in headless Chrome against the dev
// server (src/guest/diskcache.ts, src/guest/snapcache.ts, public/coi-sw.js):
//   1. coi-sw.js serves a cached image: GET, Range (any case), HEAD, If-Range, 416.
//   2. cachedUrl() probes the controlling worker: an older worker that does not
//      serve the disk cache gets null (the network URL), not a URL that 404s.
//   3. Two deployments: B's prune() keeps A's image while A used it recently,
//      and drops it only after the grace period.
//   4. prunePreviewCache() keeps the entries of live and locked vmIds only.
//   5. A snapshot with one byte flipped anywhere fails loadData()'s digest.
//   6. An image not in the cache (any more) comes from ?src= with the cached
//      URL's ETag, only when ?size= matches.
//   7. prune() keeps a stale image while a guest holds its lock.
//   8. manifestKey() matches the whole URL: a query is another image.
//   9. A vmId lock taken ifAvailable fails in a second tab while the first holds it.
//  10. Two saves at once leave a meta that matches its data.
//
//   node test/cache.e2e.mjs        (uses BASE, default http://localhost:5173, or starts vite there)
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("..", import.meta.url));
const BASE = process.env.BASE ?? "http://localhost:5173";
const up = async () => { try { return (await fetch(`${BASE}/`)).ok; } catch { return false; } };
let server = null;
if (!(await up())) {
	server = spawn(process.execPath, [`${root}node_modules/vite/bin/vite.js`, "--port", new URL(BASE).port || "5173", "--strictPort"], {
		cwd: root, stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, VITE_CACHE_DIR: "node_modules/.vite-cache-test", UNSLIDEV_NO_HMR: "1" },
	});
	for (let i = 0; !(await up()); i++) {
		if (i > 100 || server.exitCode !== null) throw new Error("vite did not start");
		await new Promise((r) => setTimeout(r, 200));
	}
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
let failed = false;
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed = true; };
try {
	const ctx = await browser.newContext();
	const page = await ctx.newPage();
	page.on("pageerror", (e) => console.log(`pageerror: ${e.message}`));
	// The mock app registers coi-sw.js; a reload puts the page under it.
	await page.goto(`${BASE}/?mock`);
	await page.evaluate(() => navigator.serviceWorker.ready);
	await page.reload();
	await page.waitForFunction(() => !!navigator.serviceWorker.controller);

	// ---- 1. coi-sw.js ----
	const sw = await page.evaluate(async () => {
		const sha = "a".repeat(64);
		const bytes = new Uint8Array(1000).map((_, i) => i % 251);
		await (await caches.open("unslidev-disks")).put(`/unslidev-disk-cache/${sha}`,
			new Response(bytes, { headers: { "content-type": "application/octet-stream", "content-length": "1000" } }));
		const url = `/unslidev-disk-cache/${sha}/x.erofs`;
		const get = async (init) => { const r = await fetch(url, { cache: "no-store", ...init }); const b = new Uint8Array(await r.arrayBuffer()); return { s: r.status, len: b.length, first: b[0], cl: r.headers.get("content-length"), cr: r.headers.get("content-range") }; };
		return {
			whole: await get({}),
			range: await get({ headers: { range: "BYTES=10-19" } }),
			suffix: await get({ headers: { range: "bytes=-5" } }),
			head: await get({ method: "HEAD", headers: { range: "bytes=10-19" } }),
			ifRangeOther: await get({ headers: { range: "bytes=10-19", "if-range": '"other"' } }),
			ifRangeSame: await get({ headers: { range: "bytes=10-19", "if-range": `"${sha}"` } }),
			past: await get({ headers: { range: "bytes=2000-" } }),
			missing: (await fetch(`/unslidev-disk-cache/${"b".repeat(64)}/x`, { cache: "no-store" })).status,
		};
	});
	check(sw.whole.s === 200 && sw.whole.len === 1000, `GET: 200, 1000 bytes (${JSON.stringify(sw.whole)})`);
	check(sw.range.s === 206 && sw.range.len === 10 && sw.range.first === 10 && sw.range.cr === "bytes 10-19/1000", `Range BYTES=10-19: 206 (${JSON.stringify(sw.range)})`);
	check(sw.suffix.s === 206 && sw.suffix.len === 5 && sw.suffix.first === 995 % 251, `Range bytes=-5: the last 5 bytes (${JSON.stringify(sw.suffix)})`);
	check(sw.head.s === 200 && sw.head.cl === "1000" && sw.head.len === 0, `HEAD with Range: 200, the full length (${JSON.stringify(sw.head)})`);
	check(sw.ifRangeOther.s === 200 && sw.ifRangeOther.len === 1000, `If-Range mismatch: 200, the whole image (${JSON.stringify(sw.ifRangeOther)})`);
	check(sw.ifRangeSame.s === 206 && sw.ifRangeSame.len === 10, `If-Range match: 206 (${JSON.stringify(sw.ifRangeSame)})`);
	check(sw.past.s === 416, `Range past the end: 416 (${sw.past.s})`);
	check(sw.missing === 404, `not cached: 404 (${sw.missing})`);

	// ---- 2. cachedUrl() probes the controller ----
	const good = await page.evaluate(async () => (await import("/src/guest/diskcache.ts")).cachedUrl("a".repeat(64), "x.erofs", "https://example.test/x.erofs", 1000));
	check(good === `${BASE}/unslidev-disk-cache/${"a".repeat(64)}/x.erofs?src=https%3A%2F%2Fexample.test%2Fx.erofs&size=1000`, `cachedUrl() under coi-sw.js: the cache URL (${good})`);
	// A page under a worker without the disk cache (scope /test/fixtures/, more specific than /).
	await page.evaluate(() => navigator.serviceWorker.register("/test/fixtures/no-disk-sw.js", { scope: "/test/fixtures/" }).then((r) =>
		new Promise((res) => { const w = r.installing ?? r.waiting ?? r.active; if (w.state === "activated") res(); else w.addEventListener("statechange", () => w.state === "activated" && res()); })));
	const old = await ctx.newPage();
	await old.goto(`${BASE}/test/fixtures/page?mock`);
	await old.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith("no-disk-sw.js"), null, { timeout: 15000 });
	const bad = await old.evaluate(async () => (await import("/src/guest/diskcache.ts")).cachedUrl("a".repeat(64), "x.erofs", "https://example.test/x.erofs", 1000));
	check(bad === null, `cachedUrl() under a worker without the disk cache: null (${bad})`);
	await old.close();

	// ---- 3. two deployments share the disk cache ----
	const prune = await page.evaluate(async () => {
		const dc = await import("/src/guest/diskcache.ts");
		const A = "1".repeat(64), B = "2".repeat(64);
		const cache = await caches.open("unslidev-disks");
		for (const s of [A, B]) await cache.put(`/unslidev-disk-cache/${s}`, new Response(new Uint8Array(4)));
		localStorage.removeItem("unslidev:disks-used");
		const now = Date.now();
		dc.touch([A], now); // deployment A runs image A
		const has = async (s) => !!(await cache.match(`/unslidev-disk-cache/${s}`));
		const r = {};
		r.firstDropped = await dc.prune([B], now); // deployment B boots image B
		r.aAfterFirst = await has(A);
		r.secondDropped = await dc.prune([B], now + dc.GRACE_MS - 60_000); // A last used just inside the grace period
		r.aAfterSecond = await has(A);
		r.thirdDropped = await dc.prune([B], now + dc.GRACE_MS + 60_000); // nobody used A for longer
		r.aAfterThird = await has(A);
		r.bAfterThird = await has(B);
		r.A = A;
		return r;
	});
	check(prune.firstDropped.length === 0 && prune.aAfterFirst, "B's prune keeps A's image that A uses");
	check(prune.secondDropped.length === 0 && prune.aAfterSecond, "B's prune keeps A's image within the grace period");
	check(prune.thirdDropped.includes(prune.A) && !prune.aAfterThird && prune.bAfterThird, "B's prune drops A's image after the grace period, keeps B's");

	// ---- 4. the preview relay's cache ----
	const vm = await page.evaluate(async () => {
		const dc = await import("/src/guest/diskcache.ts");
		const cache = await caches.open("unslidev-vm");
		for (const id of ["live", "gone", "other"]) await cache.put(`/vm/${id}/3030/m.js?v=1`, new Response("x"));
		let release;
		const held = new Promise((r) => { release = r; });
		const locked = new Promise((r) => navigator.locks.request("kw-vm-other", () => { r(); return held; }));
		await locked;
		await dc.prunePreviewCache(["live"]);
		const left = (await cache.keys()).map((r) => new URL(r.url).pathname.split("/")[2]).sort();
		release();
		return left;
	});
	check(JSON.stringify(vm) === JSON.stringify(["live", "other"]), `prunePreviewCache keeps the live and the locked vmId (${vm})`);

	// ---- 5. a flipped byte fails the digest ----
	const snap = await page.evaluate(async () => {
		const sc = await import("/src/guest/snapcache.ts");
		const n = 64 * 2 ** 20 + 12345;
		const data = new Uint8Array(n);
		for (let o = 0; o < n; o += 65536) crypto.getRandomValues(data.subarray(o, Math.min(n, o + 65536)));
		const meta = { format: 0, disks: [], cpus: 1, memoryMiB: 1, appBase: "/", vmId: "t", port: 1, savedAt: 0, bytes: n, digest: await sc.digest(data) };
		await sc.save(meta, data);
		const t = performance.now();
		const back = await sc.loadData(meta);
		const loadMs = performance.now() - t;
		const same = back.length === n && back[n - 1] === data[n - 1];
		// A byte that 4 KiB of every MiB would not have sampled.
		const at = 3 * 2 ** 20 + 5000;
		data[at] ^= 1;
		const flippedDigest = await sc.digest(data);
		// The same flip in the stored record.
		await new Promise((res, rej) => {
			const req = indexedDB.open("unslidev-guest", 1);
			req.onsuccess = () => {
				const tx = req.result.transaction("snapshots", "readwrite");
				tx.objectStore("snapshots").put(new Blob([data]), "data");
				tx.oncomplete = () => { req.result.close(); res(); };
				tx.onerror = () => rej(tx.error);
			};
			req.onerror = () => rej(req.error);
		});
		let error = null;
		try { await sc.loadData(meta); } catch (e) { error = e.message; }
		await sc.drop();
		return { same, loadMs, changed: flippedDigest !== meta.digest, error };
	});
	check(snap.same, `loadData() returns the saved bytes (64 MiB in ${Math.round(snap.loadMs)} ms)`);
	check(snap.changed, "digest() changes when one byte outside the old samples flips");
	check(/does not match its digest/.test(snap.error ?? ""), `loadData() refuses the flipped record (${snap.error})`);

	// ---- 6. the worker's network fallback ----
	const fb = await page.evaluate(async () => {
		const src = new URL("/favicon.svg", location.href).href;
		const bytes = new Uint8Array(await (await fetch(src, { cache: "no-store" })).arrayBuffer());
		const sha = "c".repeat(64);
		await (await caches.open("unslidev-disks")).delete(`/unslidev-disk-cache/${sha}`);
		const url = (size) => `/unslidev-disk-cache/${sha}/x.erofs?${new URLSearchParams({ src, size: String(size) })}`;
		const range = await fetch(url(bytes.length), { headers: { range: "bytes=2-9" }, cache: "no-store" });
		const part = new Uint8Array(await range.arrayBuffer());
		const head = await fetch(url(bytes.length), { method: "HEAD", cache: "no-store" });
		const wrong = await fetch(url(bytes.length + 1), { headers: { range: "bytes=0-0" }, cache: "no-store" });
		return {
			s: range.status, etag: range.headers.get("etag"), cr: range.headers.get("content-range"),
			same: part.length === 8 && part.every((b, i) => b === bytes[i + 2]),
			head: head.status, headLen: head.headers.get("content-length"), size: bytes.length, wrong: wrong.status, sha,
		};
	});
	check(fb.s === 206 && fb.same && fb.etag === `"${fb.sha}"` && fb.cr === `bytes 2-9/${fb.size}`, `not cached: the range from ?src= under the SHA-256 ETag (${JSON.stringify(fb)})`);
	check(fb.head === 200 && fb.headLen === String(fb.size), `not cached: HEAD from ?src= (${fb.head}, ${fb.headLen})`);
	check(fb.wrong === 404, `not cached, ?src= of another size: 404 (${fb.wrong})`);

	// ---- 7. prune() and a guest's lock on its image ----
	const locked = await page.evaluate(async () => {
		const dc = await import("/src/guest/diskcache.ts");
		const C = "3".repeat(64);
		const cache = await caches.open("unslidev-disks");
		await cache.put(`/unslidev-disk-cache/${C}`, new Response(new Uint8Array(4)));
		const now = Date.now();
		dc.touch([C], now - dc.GRACE_MS - 60_000); // stale
		const release = await dc.holdDisk(C); // a guest (here, another tab's) runs on it
		const r = { held: await dc.prune([], now) };
		r.kept = !!(await cache.match(`/unslidev-disk-cache/${C}`));
		release();
		r.free = await dc.prune([], now);
		r.after = !!(await cache.match(`/unslidev-disk-cache/${C}`));
		r.C = C;
		return r;
	});
	check(!locked.held.includes(locked.C) && locked.kept, "prune() keeps a stale image whose lock a guest holds");
	check(locked.free.includes(locked.C) && !locked.after, "prune() drops it once the guest let go");

	// ---- 8. manifestKey() ----
	const keys = await page.evaluate(async () => {
		const { manifestKey } = await import("/src/guest/index.ts");
		const m = { "alpine.erofs": { size: 1, md5: "" } };
		const mu = new URL("/images/manifest.json", location.href).href;
		const k = (u) => manifestKey(new URL(u, location.href).href, m, mu);
		return { plain: k("/images/alpine.erofs"), hash: k("/images/alpine.erofs#x"), query: k("/images/alpine.erofs?variant=custom"), other: k("/elsewhere/alpine.erofs") };
	});
	check(keys.plain === "alpine.erofs" && keys.hash === "alpine.erofs" && keys.query === null && keys.other === null, `manifestKey(): exact URL only (${JSON.stringify(keys)})`);

	// ---- 9. the vmId lock across tabs ----
	const second = await ctx.newPage();
	await second.goto(`${BASE}/?mock`);
	await page.evaluate(async () => { const { hold } = await import("/src/guest/locks.ts"); window.__vmLock = await hold("kw-vm-e2e", { ifAvailable: true }); });
	const other = await second.evaluate(async () => { const { hold } = await import("/src/guest/locks.ts"); const r = await hold("kw-vm-e2e", { ifAvailable: true }); r?.(); return r !== null; });
	await page.evaluate(() => window.__vmLock?.());
	const afterRelease = await second.evaluate(async () => { const { hold } = await import("/src/guest/locks.ts"); const r = await hold("kw-vm-e2e", { ifAvailable: true }); r?.(); return r !== null; });
	await second.close();
	check(!other && afterRelease, `a second tab cannot claim a held vmId, and can once it is released (${other}, ${afterRelease})`);

	// ---- 10. concurrent saves ----
	const both = await page.evaluate(async () => {
		const sc = await import("/src/guest/snapcache.ts");
		const mk = async (fill, id, extra) => {
			const data = new Uint8Array(4 * 2 ** 20 + extra).fill(fill);
			return { data, meta: { format: 0, disks: [], cpus: 1, memoryMiB: 1, appBase: "/", vmId: id, port: 1, savedAt: 0, bytes: data.byteLength, digest: await sc.digest(data) } };
		};
		const a = await mk(1, "a", 1), b = await mk(2, "b", 2);
		await Promise.all([sc.save(a.meta, a.data), sc.save(b.meta, b.data)]);
		const meta = await sc.loadMeta();
		if (!meta) return { vmId: null, error: "no meta" };
		let error = null;
		try { await sc.loadData(meta); } catch (e) { error = e.message; }
		await sc.drop();
		return { vmId: meta?.vmId, error };
	});
	check(both.vmId && both.error === null, `two saves at once: the meta (${both.vmId}) matches the data (${both.error ?? "ok"})`);
} catch (e) {
	failed = true;
	console.error(`FAIL: ${e?.stack ?? e}`);
} finally {
	await browser.close();
	server?.kill();
}
console.log(failed ? "\nFAIL" : "\nPASS");
process.exit(failed ? 1 : 0);
