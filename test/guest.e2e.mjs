// End-to-end check of the guest runtime in headless Chrome (JSPI, cross-origin
// isolated, service worker): guest-test.html boots Slidev inside unkernel with
// a two-slide deck and shows previewUrl("/") in an iframe. Asserts that
//   1. the iframe renders the first slide's heading from inside the Slidev app,
//   2. writeSlides() with a changed heading updates it by HMR (same document,
//      no reload),
//   3. previewUrl("/2") shows slide 2 (history routing under the preview base),
// and on the second run also /presenter/1 and /overview. A third run reads
// the images lazily (?prefetch=0) from the browser's cache and deletes them
// from it while the guest mounts: coi-sw.js must fall back to the network
// URL, and the guest must still come up (EVICT=0 skips it).
// It runs twice: a fresh boot (?cache=fresh), which saves the warm guest in
// IndexedDB, then (after that page closed) a second page that restores it.
// Screenshots: test-results/guest-*.png. Timings are printed at the end.
//
//   node test/guest.e2e.mjs            (uses the dev server on :5173, or starts one)
//   BASE=http://localhost:5173 CPUS=4 RESTORE=0 QUERY=image=/images/warm/slidev.erofs node test/guest.e2e.mjs
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("..", import.meta.url));
const BASE = process.env.BASE ?? "http://localhost:5173";
const OUT = `${root}test-results`;
mkdirSync(OUT, { recursive: true });
const t0 = Date.now();
const sec = (ms) => `${(ms / 1000).toFixed(1)} s`;
const say = (msg) => console.log(`[${sec(Date.now() - t0).padStart(7)}] ${msg}`);

async function up() {
	try { return (await fetch(`${BASE}/guest-test.html`)).ok; } catch { return false; }
}

let server = null;
if (!(await up())) {
	const port = new URL(BASE).port || "5173";
	say(`starting vite on :${port}`);
	server = spawn(process.execPath, [`${root}node_modules/vite/bin/vite.js`, "--port", port, "--strictPort"], {
		cwd: root, stdio: ["ignore", "pipe", "pipe"],
		env: { ...process.env, VITE_CACHE_DIR: "node_modules/.vite-guest", UNSLIDEV_NO_HMR: "1" },
	});
	server.stderr.on("data", (d) => process.stderr.write(d));
	for (let i = 0; !(await up()); i++) {
		if (i > 100 || server.exitCode !== null) throw new Error("vite did not start");
		await new Promise((r) => setTimeout(r, 200));
	}
}

const heading = (preview, text) => preview.locator(".slidev-layout h1", { hasText: text }).first();

/** Boot the guest page and run the three checks; returns its timings (ms). */
async function run(ctx, label, query, extra = false, evict = false) {
	const timings = {};
	const page = await ctx.newPage();
	page.on("console", (m) => {
		const t = m.text();
		if (t.startsWith("[status]") && !t.includes("Downloading")) say(`${label}: ${t}`);
		if (evict && t.startsWith("[status] mounting")) {
			evict = false;
			void page.evaluate(async () => {
				const c = await caches.open("unslidev-disks");
				return Promise.all((await c.keys()).map((r) => c.delete(r)));
			}).then((d) => say(`${label}: deleted ${d.length} cached images while mounting`));
		}
		else if (m.type() === "error" && !/favicon|Failed to load resource/.test(t)) say(`${label}: console.error: ${t.slice(0, 300)}`);
	});
	page.on("pageerror", (e) => say(`${label}: pageerror: ${e.message}`));
	const params = new URLSearchParams(query);
	if (process.env.CPUS) params.set("cpus", process.env.CPUS);
	for (const [k, v] of new URLSearchParams(process.env.QUERY ?? "")) params.set(k, v); // e.g. QUERY="image=/images/warm/slidev.erofs"
	await page.goto(`${BASE}/guest-test.html?${params}`);

	await page.waitForFunction(() => ["ready", "error"].includes(window.guest?.status.phase), null, { timeout: 15 * 60_000, polling: 250 });
	const status = await page.evaluate(() => window.guest.status);
	Object.assign(timings, await page.evaluate(() => window.guestTimings));
	if (status.phase !== "ready") throw new Error(`${label}: the guest failed: ${status.error ?? status.message}`);
	const readyAt = Date.now();
	say(`${label}: ready (${sec(status.elapsedMs)} after start())`);

	const frame = await (await page.waitForSelector("#preview")).contentFrame();
	const preview = page.frameLocator("#preview");
	say(`${label}: iframe ${await page.evaluate(() => document.getElementById("preview").src)}`);

	// 1. The first slide, rendered by the Slidev app (a heading inside its slide layout).
	await heading(preview, "Hello from unkernel").waitFor({ state: "visible", timeout: 10 * 60_000 });
	timings.firstSlide = Date.now() - readyAt;
	say(`${label}: 1. first slide rendered (${sec(timings.firstSlide)} after ready)`);
	await page.screenshot({ path: `${OUT}/guest-${label}-1-first.png` });

	// 2. HMR: same document, new heading.
	let navigations = 0;
	page.on("framenavigated", (f) => { if (f === frame) navigations++; });
	await frame.evaluate(() => { window.__sameDocument = true; });
	const hmrStart = Date.now();
	await page.evaluate(() => window.guest.writeSlides(window.deck("Edited via HMR")));
	timings.writeSlides = Date.now() - hmrStart;
	await heading(preview, "Edited via HMR").waitFor({ state: "visible", timeout: 3 * 60_000 });
	timings.hmr = Date.now() - hmrStart;
	const same = await frame.evaluate(() => window.__sameDocument === true);
	if (!same || navigations) throw new Error(`${label}: the iframe reloaded instead of hot-updating (sameDocument ${same}, navigations ${navigations})`);
	say(`${label}: 2. HMR update shown without a reload (${sec(timings.hmr)}; writeSlides() resolved in ${timings.writeSlides} ms)`);
	await page.screenshot({ path: `${OUT}/guest-${label}-2-hmr.png` });

	// 3. /2: slide 2 by URL (the history router under /vm/<vmId>/3030/).
	const navStart = Date.now();
	say(`${label}: iframe ${await page.evaluate(() => (document.getElementById("preview").src = window.guest.previewUrl("/2")))}`);
	await heading(preview, "Slide Two").waitFor({ state: "visible", timeout: 5 * 60_000 });
	timings.slide2 = Date.now() - navStart;
	const path2 = new URL(frame.url()).pathname;
	if (!path2.endsWith("/2")) throw new Error(`${label}: the iframe is at ${path2}, not /2`);
	say(`${label}: 3. slide 2 shown at ${path2} (${sec(timings.slide2)})`);
	await page.screenshot({ path: `${OUT}/guest-${label}-3-slide2.png` });

	if (extra) {
		// 4. Presenter mode and 5. the overview (not in the brief's three; checked on the warm guest).
		const go = (p) => page.evaluate((p) => (document.getElementById("preview").src = window.guest.previewUrl(p)), p);
		// A burst of writes: serialized, each promise resolves, the last one wins.
		let t = Date.now();
		await go("/");
		await heading(preview, "Edited via HMR").waitFor({ state: "visible", timeout: 5 * 60_000 });
		await page.evaluate(() => Promise.all([1, 2, 3, 4, 5].map((i) => window.guest.writeSlides(window.deck(`Burst ${i}`)))));
		await heading(preview, "Burst 5").waitFor({ state: "visible", timeout: 60_000 });
		timings.burst = Date.now() - t;
		say(`${label}: 2b. five rapid writeSlides() calls: "Burst 5" shown (${sec(timings.burst)})`);
		t = Date.now();
		await go("/presenter/1");
		await preview.locator(".slidev-presenter").first().waitFor({ state: "visible", timeout: 5 * 60_000 });
		await preview.locator(".slidev-presenter h1", { hasText: "Burst 5" }).first().waitFor({ state: "visible", timeout: 5 * 60_000 });
		timings.presenter = Date.now() - t;
		say(`${label}: 4. presenter mode at /presenter/1 (${sec(timings.presenter)})`);
		await page.screenshot({ path: `${OUT}/guest-${label}-4-presenter.png` });
		t = Date.now();
		await go("/overview");
		await heading(preview, "Slide Two").waitFor({ state: "visible", timeout: 5 * 60_000 });
		timings.overview = Date.now() - t;
		say(`${label}: 5. overview at /overview (${sec(timings.overview)})`);
		await page.screenshot({ path: `${OUT}/guest-${label}-5-overview.png` });
	}
	writeFileSync(`${OUT}/guest-${label}.log`, await page.evaluate(() => window.guestLog()));
	return { page, timings };
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
let failed = false;
const all = {};
try {
	const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
	const fresh = await run(ctx, "fresh", "cache=fresh");
	all.fresh = fresh.timings;
	if (process.env.RESTORE !== "0") {
		// The warm guest is saved once the preview went quiet.
		const saveStart = Date.now();
		await fresh.page.waitForFunction(() => /saved the warm guest|could not save/.test(window.guestLog()), null, { timeout: 5 * 60_000, polling: 500 });
		const line = await fresh.page.evaluate(() => window.guestLog().split("\n").find((l) => /saved the warm guest|could not save/.test(l)));
		say(`fresh: ${line}`);
		if (!/saved the warm guest/.test(line)) throw new Error(`fresh: ${line}`);
		all.fresh.saveWait = Date.now() - saveStart;
		await fresh.page.close();
		const restored = await run(ctx, "restore", "", true);
		const log = await restored.page.evaluate(() => window.guestLog());
		if (!/restored the guest saved/.test(log)) throw new Error("restore: the second page booted fresh instead of restoring");
		say(`restore: ${log.split("\n").find((l) => /restored the guest saved/.test(l))}`);
		all.restore = restored.timings;
		if (process.env.EVICT !== "0") {
			// The restored page reads the images from the network and then caches them.
			await restored.page.waitForFunction(async () => (await (await caches.open("unslidev-disks")).keys()).length >= 2, null, { timeout: 5 * 60_000, polling: 1000 });
			// guest-test.html does not register the app's worker (src/coi.ts does): register it, so the next page reads the cache.
			await restored.page.evaluate(() => navigator.serviceWorker.register("/coi-sw.js", { scope: "/" }).then((r) =>
				new Promise((res) => { const w = r.installing ?? r.waiting ?? r.active; if (w.state === "activated") res(); else w.addEventListener("statechange", () => w.state === "activated" && res()); })));
			await restored.page.close();
			const ev = await run(ctx, "evict", "cache=0&prefetch=0", false, true);
			const evLog = await ev.page.evaluate(() => window.guestLog());
			if (!/disk images from the browser's cache: alpine\.erofs, slidev\.erofs/.test(evLog)) throw new Error("evict: the guest did not read the images from the browser's cache");
			if (await ev.page.evaluate(async () => (await (await caches.open("unslidev-disks")).keys()).length) !== 0) throw new Error("evict: the cached images were not deleted");
			say("evict: the guest came up on the network fallback after its cached images were deleted");
			all.evict = ev.timings;
		}
	}
	console.log("\nPASS");
} catch (e) {
	failed = true;
	console.error(`\nFAIL: ${e?.message ?? e}`);
	for (const p of browser.contexts().flatMap((c) => c.pages())) {
		await p.screenshot({ path: `${OUT}/guest-fail.png` }).catch(() => {});
		const log = await p.evaluate(() => window.guestLog?.() ?? "").catch(() => "");
		console.error(`--- guest log (tail) ---\n${log.slice(-4000)}`);
	}
} finally {
	console.log("timings (ms):", JSON.stringify(all));
	await browser.close();
	server?.kill();
}
process.exit(failed ? 1 : 0);
