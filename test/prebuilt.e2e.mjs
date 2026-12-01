// The prebuilt warm guest (src/guest/prebuilt.ts), the whole app in headless
// Chrome against the real guest, each run in a fresh browser profile:
//   1. first visit: the guest log shows the prebuilt restore, the sample
//      deck's first slide renders, an edit hot-updates, and the warm guest is
//      saved to IndexedDB once the preview has loaded;
//   2. a second visit in that profile restores the saved guest from IndexedDB
//      and does not download the snapshot again;
//   3. fallbacks, in new profiles: a corrupted snapshot (one byte flipped)
//      and a missing one (404) both boot fresh, as far as "Starting Linux"
//      (--full-fresh: the corrupted one all the way to the first slide).
// Prints the times from navigation to Ready and to the first slide.
//
//   node test/prebuilt.e2e.mjs [--runs 3] [--full-fresh] [--skip-fallback]
//   (BASE, default http://localhost:5173/: a dev server or a static build; a dev server is started there if none answers)
// Needs public/images with a manifest.json that lists a snapshot for this base.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("..", import.meta.url));
const BASE = process.env.BASE ?? "http://localhost:5173/";
const out = new URL("../test-results/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const RUNS = Number(arg("--runs", "1"));
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);

const up = async () => { try { return (await fetch(BASE)).ok; } catch { return false; } };
let server = null;
if (!(await up())) {
	server = spawn(process.execPath, [`${root}node_modules/vite/bin/vite.js`, "--port", new URL(BASE).port, "--strictPort"], {
		cwd: root, stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, VITE_CACHE_DIR: "node_modules/.vite-prebuilt-test", UNSLIDEV_NO_HMR: "1" },
	});
	for (let i = 0; !(await up()); i++) {
		if (i > 150 || server.exitCode !== null) throw new Error("vite did not start");
		await new Promise((r) => setTimeout(r, 200));
	}
}

const guestLog = (page) => page.evaluate(() => document.body.textContent ?? "");
const now = (page) => page.evaluate(() => Math.round(performance.now()));
const phase = (page) => page.evaluate(() => document.querySelector('[data-testid="status-phase"]')?.textContent ?? "");
const waitLog = (page, re, ms) => page.waitForFunction((src) => new RegExp(src).test(document.body.textContent ?? ""), re.source, { timeout: ms, polling: 250 });

/** Open the app in `ctx`, wait for Ready and the first slide; returns the times (ms from navigation) and the page. */
const open = new Set();
/** The guest log of every page still open, for the post-mortem. */
async function dump() {
	for (const [label, page] of open) {
		const text = await guestLog(page).catch(() => null);
		if (text) { writeFileSync(`${out}prebuilt-fail-${label}.txt`, text.replace(/(?=\[guest\])/g, "\n")); log(`  ${label}'s log: ${out}prebuilt-fail-${label}.txt`); }
		await page.screenshot({ path: `${out}prebuilt-fail-${label}.png` }).catch(() => {});
	}
	open.clear();
}
async function visit(ctx, label, { edit = false } = {}) {
	const page = await ctx.newPage();
	open.add([label, page]);
	const errors = [];
	page.on("pageerror", (e) => errors.push(e.message));
	const snapRequests = [];
	page.on("request", (r) => { if (/\.snap\.zst/.test(r.url())) snapRequests.push(r.url()); });
	await page.goto(BASE);
	await page.waitForFunction(() => document.querySelector('[data-testid="status-phase"]')?.textContent === "Ready", null, { timeout: 4 * 60_000, polling: 100 });
	const ready = await now(page);
	const frame = page.frameLocator('[data-testid="preview-frame"]');
	const first = await page.locator('[data-testid="outline"] .item .title').first().innerText();
	await frame.locator(".slidev-page").first().waitFor({ timeout: 8 * 60_000 });
	await frame.getByText(first, { exact: false }).first().waitFor({ timeout: 8 * 60_000 });
	const slide = await now(page);
	log(`${label}: Ready at ${ready} ms, first slide "${first}" at ${slide} ms`);
	await page.screenshot({ path: `${out}prebuilt-${label}.png` });
	if (edit) {
		await page.evaluate(() => { window.__frameLoads = 0; document.querySelector('[data-testid="preview-frame"]').addEventListener("load", () => window.__frameLoads++); });
		const line = page.locator(".cm-line", { hasText: /^# / }).first();
		await line.click();
		await page.keyboard.press("End");
		const marker = ` edited ${Date.now() % 10000}`;
		const te = Date.now();
		await page.keyboard.type(marker, { delay: 10 });
		await frame.getByText(marker.trim(), { exact: false }).first().waitFor({ timeout: 90_000 });
		const loads = await page.evaluate(() => window.__frameLoads);
		if (loads !== 0) throw new Error(`${label}: the preview reloaded ${loads}x instead of hot-updating`);
		log(`${label}: the edit hot-updated the preview in ${Date.now() - te} ms (typing included)`);
	}
	return { page, ready, slide, errors, snapRequests };
}

const lines = (text, re) => text.split(/(?=\[guest\])/).filter((l) => re.test(l)).map((l) => l.slice(0, 400).trim());
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const profiles = [];
async function freshContext() {
	const dir = mkdtempSync(join(tmpdir(), "unslidev-prebuilt-"));
	profiles.push(dir);
	return chromium.launchPersistentContext(dir, { channel: "chrome", headless: true, viewport: { width: 1440, height: 900 } });
}

let failed = false;
const results = { first: [], returning: [] };
try {
	for (let run = 0; run < RUNS; run++) {
		// ---- 1. first visit ----
		const ctx = await freshContext();
		try {
			const v = await visit(ctx, `first-${run}`, { edit: run === 0 });
			const text = await guestLog(v.page);
			if (!/restored the prebuilt guest/.test(text)) throw new Error(`first visit: no prebuilt restore:\n${lines(text, /prebuilt|booting fresh/).join("\n")}`);
			// Once, and after src/coi.ts's reload where there is one (the page before it is not isolated).
			if (v.snapRequests.length !== 1) throw new Error(`first visit: ${v.snapRequests.length} snapshot downloads, not 1`);
			for (const l of lines(text, /prebuilt|resumed on|ready in/)) log(`  ${l}`);
			await waitLog(v.page, /saved the warm guest|could not save/, 5 * 60_000);
			const saved = lines(await guestLog(v.page), /saved the warm guest|could not save/)[0];
			log(`  ${saved}`);
			if (!/saved the warm guest/.test(saved)) throw new Error("first visit: the snapshot was not saved");
			results.first.push({ ready: v.ready, slide: v.slide });
			if (v.errors.length) log("  page errors:", v.errors);
			// cacheDisks() runs after the save: let it finish, so the next visit is a returning one in full.
			await waitLog(v.page, /slidev\.erofs is in the browser's cache|could not keep slidev\.erofs/, 3 * 60_000).catch(() => log("  (the images were not cached within 3 min)"));
			await v.page.close();

			// ---- 2. a returning visit in the same profile ----
			const r = await visit(ctx, `returning-${run}`);
			const rtext = await guestLog(r.page);
			if (!/restored the guest saved/.test(rtext)) throw new Error(`returning visit: not restored from IndexedDB:\n${lines(rtext, /restore|booting fresh/).join("\n")}`);
			if (r.snapRequests.length) throw new Error(`returning visit: downloaded the snapshot again (${r.snapRequests.join(", ")})`);
			for (const l of lines(rtext, /restored the guest saved|ready in/)) log(`  ${l}`);
			results.returning.push({ ready: r.ready, slide: r.slide });
			await r.page.close();
		} catch (e) {
			await dump();
			throw e;
		} finally {
			await ctx.close();
		}
	}

	// ---- 3. fallbacks ----
	if (!process.argv.includes("--skip-fallback")) {
		for (const [label, fulfil] of [
			["corrupt", async (route) => {
				const res = await route.fetch();
				const body = await res.body();
				body[body.length >> 1] ^= 0xff;
				await route.fulfill({ response: res, body });
			}],
			["missing", (route) => route.fulfill({ status: 404, body: "not found" })],
		]) {
			const ctx = await freshContext();
			try {
				await ctx.route(/\.snap\.zst(\?|$)/, fulfil);
				const page = await ctx.newPage();
				await page.goto(BASE);
				await waitLog(page, /could not use the prebuilt guest/, 3 * 60_000);
				const why = lines(await guestLog(page), /could not use the prebuilt guest/)[0];
				log(`${label}: ${why}`);
				const full = label === "corrupt" && process.argv.includes("--full-fresh");
				if (full) {
					await page.close();
					// A failed snapshot is not tried again in this browser: this visit boots fresh without downloading it.
					const v = await visit(ctx, "fresh", { edit: true });
					const text = await guestLog(v.page);
					if (!/did not work in this browser before: booting fresh/.test(text)) throw new Error("fresh: the failed snapshot was tried again");
					if (v.snapRequests.length) throw new Error("fresh: downloaded the failed snapshot again");
					results.fresh = { ready: v.ready, slide: v.slide };
				} else {
					await page.waitForFunction(() => /Starting Linux|Mounting|Starting Slidev/.test(document.body.textContent ?? ""), null, { timeout: 3 * 60_000, polling: 250 });
					const marked = await page.evaluate(() => localStorage.getItem("unslidev:prebuilt-failed"));
					if (label === "corrupt" && !marked) throw new Error("corrupt: the failed snapshot was not remembered");
					if (label === "missing" && marked) throw new Error("missing: a 404 was remembered as a broken snapshot");
					log(`${label}: booting fresh (${await phase(page)})`);
				}
			} finally {
				await ctx.close();
			}
		}
	}
	const sum = (k) => results[k].length ? `Ready ${median(results[k].map((r) => r.ready))} ms, first slide ${median(results[k].map((r) => r.slide))} ms (median of ${results[k].length})` : "-";
	log(`first visit: ${sum("first")}; returning: ${sum("returning")}${results.fresh ? `; fresh boot: Ready ${results.fresh.ready} ms, first slide ${results.fresh.slide} ms` : ""}`);
	console.log(JSON.stringify(results));
	log("PASS");
} catch (e) {
	failed = true;
	log("FAIL", e.message);

} finally {
	for (const d of profiles) rmSync(d, { recursive: true, force: true });
	server?.kill();
}
process.exit(failed ? 1 : 0);
