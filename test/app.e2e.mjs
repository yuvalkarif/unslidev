// End-to-end check of the whole app against the real guest (no mock):
// open the editor, wait for Slidev to come up inside unkernel, see the first
// slide in the preview, edit the deck in CodeMirror and watch the preview
// hot-update, then jump to slide 3 from the outline.
//
//   pnpm dev            # in another shell (port 5173)
//   node test/app.e2e.mjs [--keep-cache]
//
// Fresh boots take a few minutes under emulation; a second run in the same
// profile restores the VM snapshot from IndexedDB (--keep-cache reuses
// test-results/chrome-profile).
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const BASE = process.env.BASE ?? "http://localhost:5173/";
const out = new URL("../test-results/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
const shot = (page, name) => page.screenshot({ path: `${out}app-${name}.png` });

const keep = process.argv.includes("--keep-cache");
const ctx = keep
	? await chromium.launchPersistentContext(`${out}chrome-profile`, { channel: "chrome", headless: true, viewport: { width: 1440, height: 900 } })
	: await (await chromium.launch({ channel: "chrome", headless: true })).newContext({ viewport: { width: 1440, height: 900 } });
const page = ctx.pages()[0] ?? (await ctx.newPage());
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
let failed = false;
try {
	await page.goto(BASE);
	await page.evaluate(() => localStorage.removeItem("unslidev:slides.md"));
	await page.reload();
	await page.locator(".cm-editor .cm-content").waitFor();
	log("editor up");
	await page.waitForTimeout(3000);
	await shot(page, "1-booting");

	await page.waitForFunction(() => document.querySelector('[data-testid="status-phase"]')?.textContent === "Ready", null, { timeout: 8 * 60_000, polling: 1000 });
	// The guest console says which start this was (src/guest/index.ts).
	const restored = await page.evaluate(() => document.body.textContent.includes("restored the guest saved"));
	log(`guest ready (${restored ? "restored the saved snapshot" : "fresh boot"})`);
	const frame = page.frameLocator('[data-testid="preview-frame"]');
	await frame.locator(".slidev-page").first().waitFor({ timeout: 8 * 60_000 });
	await page.getByTestId("preview-loading").waitFor({ state: "detached", timeout: 8 * 60_000 }).catch(() => {});
	const first = await page.locator('[data-testid="outline"] .item .title').first().innerText();
	await frame.getByText(first, { exact: false }).first().waitFor({ timeout: 60_000 });
	log(`first slide shows "${first}"`);
	await shot(page, "2-ready");

	// Edit the cover heading: the preview must update in place (HMR).
	await page.evaluate(() => { window.__frameLoads = 0; document.querySelector('[data-testid="preview-frame"]').addEventListener("load", () => window.__frameLoads++); });
	const line = page.locator(".cm-line", { hasText: /^# / }).first();
	await line.click();
	await page.keyboard.press("End");
	const marker = ` edited ${Date.now() % 10000}`;
	await page.keyboard.type(marker, { delay: 10 });
	await frame.getByText(marker.trim(), { exact: false }).first().waitFor({ timeout: 90_000 });
	const loads = await page.evaluate(() => window.__frameLoads);
	if (loads !== 0) throw new Error(`preview reloaded ${loads}x instead of hot-updating`);
	log(`edit "${marker.trim()}" hot-updated the preview`);
	await shot(page, "3-edited");

	// Outline click navigates the running deck.
	await page.locator('[data-testid="outline"] .item[data-no="3"]').click();
	await page.waitForFunction(() => document.querySelector('[data-testid="slide-counter"]')?.textContent?.startsWith("03 /"), null, { timeout: 60_000 });
	const title3 = await page.locator('[data-testid="outline"] .item[data-no="3"] .title').innerText();
	// Slidev keeps neighbouring slides in the DOM: check the deck's own state
	// and that slide 3's page is the visible one.
	const preview = page.frame({ url: /\/vm\// });
	await preview.waitForFunction(() => window.__slidev__?.nav?.currentSlideNo === 3, null, { timeout: 90_000 });
	await frame.locator(".slidev-page-3", { hasText: title3 }).waitFor({ state: "visible", timeout: 30_000 });
	await page.waitForTimeout(1500); // let the slide transition finish
	const visible = await preview.evaluate(() => [...document.querySelectorAll(".slidev-page")].filter((e) => e.checkVisibility()).map((e) => e.className));
	if (visible.length !== 1 || !visible[0].includes("slidev-page-3")) throw new Error(`visible slides after nav: ${JSON.stringify(visible)}`);
	log(`outline → slide 3 "${title3}"`);
	await shot(page, "4-slide3");
	if (keep) {
		// Let the guest save its warm snapshot so the next run restores it. A save
		// is complete once its "meta" record exists (src/guest/snapcache.ts writes
		// it last); a restored guest does not save again, so an unchanged one counts.
		// (page.evaluate awaits the promise; waitForFunction would not.)
		const savedAt = () => page.evaluate(() => new Promise((res) => {
			const r = indexedDB.open("unslidev-guest", 1);
			r.onupgradeneeded = () => r.result.createObjectStore("snapshots");
			r.onsuccess = () => { const g = r.result.transaction("snapshots").objectStore("snapshots").get("meta"); g.onsuccess = () => { res(g.result?.savedAt ?? 0); r.result.close(); }; g.onerror = () => res(0); };
			r.onerror = () => res(0);
		}));
		for (const until = Date.now() + 5 * 60_000; ; await page.waitForTimeout(2000)) {
			const at = await savedAt();
			if (at > t0 || (restored && at > 0)) break;
			if (Date.now() > until) throw new Error("the warm snapshot was not saved within 5 min");
		}
		log("warm snapshot saved");
	}
	if (errors.length) log("page errors:", errors);
	log("PASS");
} catch (e) {
	failed = true;
	log("FAIL", e.message);
	await shot(page, "fail").catch(() => {});
	if (errors.length) log("page errors:", errors);
} finally {
	await ctx.close();
}
process.exit(failed ? 1 : 0);
