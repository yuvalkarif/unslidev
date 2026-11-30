// Project files against the real guest: add components/Foo.vue from the file
// tree, use <Foo/> in slides.md and see the preview render it; change a file
// inside the guest and see it reach the page; reload and see the project
// synced back into the VM (a restored snapshot, or a fresh boot). Then the
// edge cases: imports that swap a file for a folder and back, a guest file
// replaced by one with an older mtime, names with a newline or a leading
// dash, and a symlinked folder that a save or an import must not follow out
// of /work (a refused import leaves the guest as it was).
//
//   pnpm dev            # in another shell (port 5173)
//   node test/files.e2e.mjs [--keep-cache]
import { mkdirSync } from "node:fs";
import { zipSync } from "fflate";
import { chromium } from "playwright";

const BASE = process.env.BASE ?? "http://localhost:5173/";
const out = new URL("../test-results/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
const shot = (page, name) => page.screenshot({ path: `${out}files-${name}.png` });

const keep = process.argv.includes("--keep-cache");
const ctx = keep
	? await chromium.launchPersistentContext(`${out}chrome-profile`, { channel: "chrome", headless: true, viewport: { width: 1440, height: 900 } })
	: await (await chromium.launch({ channel: "chrome", headless: true })).newContext({ viewport: { width: 1440, height: 900 } });
const page = ctx.pages()[0] ?? (await ctx.newPage());
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(`console: ${m.text().slice(0, 300)}`));
const frame = page.frameLocator('[data-testid="preview-frame"]');
const ready = () => page.waitForFunction(() => document.querySelector('[data-testid="status-phase"]')?.textContent === "Ready", null, { timeout: 10 * 60_000, polling: 1000 });
const tree = (path) => page.locator(`[data-testid="file-tree"] [data-path="${path}"]`).first();
const marker = `Foo says ${Date.now() % 100000}`;

let failed = false;
try {
	await page.goto(BASE);
	// A clean project: the sample deck only.
	await page.evaluate(() => new Promise((r) => { const q = indexedDB.deleteDatabase("unslidev-projects"); q.onsuccess = q.onerror = q.onblocked = r; }));
	await page.evaluate(() => { localStorage.removeItem("unslidev:slides.md"); localStorage.setItem("unslidev:rail", "files"); });
	await page.reload();
	await page.locator(".cm-editor .cm-content").waitFor();
	await ready();
	// The first slide rendered: the client is connected, so it gets the edits' HMR.
	await frame.getByText("Hello, unslidev").first().waitFor({ timeout: 8 * 60_000 });
	log("guest ready");

	// A restore whose deck config differs from the saved guest's: Slidev restarts its
	// server on the synced headmatter, and the preview must still come up once it is Ready.
	const logHas = (text) => page.evaluate((t) => document.body.textContent.includes(t), text);
	await page.waitForFunction(() => document.body.textContent.includes("saved the warm guest"), null, { timeout: 10 * 60_000, polling: 1000 });
	log("the warm guest is saved");
	const mdc = page.locator(".cm-line", { hasText: /^mdc: true$/ }).first();
	await mdc.click();
	await page.keyboard.press("End");
	for (let i = 0; i < 4; i++) await page.keyboard.press("Backspace");
	await page.keyboard.insertText("false");
	await page.waitForFunction(() => document.querySelector('[data-testid="sync-state"]')?.textContent?.includes("Synced"), null, { timeout: 60_000 });
	await ready();
	await page.waitForTimeout(1000);
	await page.reload();
	await page.locator(".cm-editor .cm-content").waitFor();
	await ready();
	if (!(await logHas("restored the guest saved"))) throw new Error("the reload booted fresh instead of restoring the saved guest");
	await frame.getByText("Hello, unslidev").first().waitFor({ timeout: 90_000 });
	log(`after a restore with a changed config${(await logHas("restarting on config change")) ? " (Slidev restarted)" : ""}, the preview shows the deck`);
	await shot(page, "0-restore-config");

	// components/Foo.vue from the tree.
	await page.getByRole("button", { name: "New file", exact: true }).click();
	await page.getByTestId("prompt-input").fill("components/Foo.vue");
	await page.getByTestId("prompt-confirm").click();
	await page.locator(".prompt-dialog").waitFor({ state: "detached" });
	await page.waitForFunction(() => document.querySelector(".cm-content")?.getAttribute("aria-label") === "components/Foo.vue");
	await page.keyboard.insertText(`<template>\n  <div class="foo-marker">${marker}</div>\n</template>\n`);

	// <Foo/> on the cover slide.
	await page.locator('[data-testid="file-tabs"] [data-path="slides.md"]').click();
	await page.waitForFunction(() => document.querySelector(".cm-content")?.getAttribute("aria-label") === "slides.md");
	await page.locator(".cm-line", { hasText: /^# / }).first().click();
	await page.keyboard.press("End");
	await page.keyboard.insertText("\n\n<Foo/>\n");
	await frame.locator(".foo-marker", { hasText: marker }).first().waitFor({ timeout: 3 * 60_000 });
	log("the preview renders <Foo/> from components/Foo.vue");
	await shot(page, "1-foo");

	// A change made inside the guest comes back to the page.
	await page.getByTestId("console-toggle").click();
	await page.locator(".console input").fill(`mkdir -p layouts && printf '<template><div class="bar"><slot /></div></template>\\n' > layouts/bar.vue && echo done`);
	await page.locator(".console input").press("Enter");
	await tree("layouts").waitFor({ timeout: 30_000 });
	await tree("layouts").locator(".row").click();
	await tree("layouts/bar.vue").waitFor({ timeout: 10_000 });
	log("a file written in the guest shows in the tree");

	// The terminal: a shell in /work.
	await page.getByTestId("tab-terminal").click();
	await page.locator('[data-testid="terminal"][data-state="open"]').waitFor({ timeout: 60_000 });
	await page.locator('[data-testid="terminal"] .xterm-helper-textarea').focus();
	await page.keyboard.type("ls components\r");
	await page.waitForFunction(() => document.querySelector('[data-testid="terminal"] .xterm-rows')?.textContent?.includes("Foo.vue"), null, { timeout: 30_000 });
	log("the terminal lists components/Foo.vue");
	await shot(page, "2-terminal");

	// Reload: the project comes from IndexedDB and is synced into the VM.
	await page.waitForTimeout(1000);
	await page.reload();
	await page.locator(".cm-editor .cm-content").waitFor();
	await ready();
	await frame.locator(".foo-marker", { hasText: marker }).first().waitFor({ timeout: 8 * 60_000 });
	const restored = await page.evaluate(() => document.body.textContent.includes("restored the guest saved"));
	log(`after reload (${restored ? "restored snapshot" : "fresh boot"}), the preview still renders <Foo/>`);
	await tree("layouts").waitFor();
	await shot(page, "3-reloaded");

	// ---- edge cases, through the console (exec in /work) and the UI
	if (!(await page.locator(".console input").isVisible())) await page.getByTestId("console-toggle").click();
	await page.getByTestId("tab-console").click();
	let n = 0;
	/** Run a command in the guest and return its output (the text between the command and an end marker). */
	const guestSh = async (cmd) => {
		const end = `END-${Date.now()}-${n++}`;
		await page.locator(".console input").fill(`${cmd}; echo; echo E"${end.slice(1)}"`);
		await page.locator(".console input").press("Enter");
		await page.waitForFunction((e) => document.querySelector(".console .lines")?.innerText.split("\n").some((l) => l.trim() === e), end, { timeout: 60_000 });
		const text = await page.locator(".console .lines").innerText();
		const lines = text.split("\n");
		const stop = lines.findLastIndex((l) => l.trim() === end);
		const start = lines.findLastIndex((l, i) => i < stop && l.includes(end.slice(1)));
		return lines.slice(start + 1, stop).join("\n");
	};
	const until = async (what, fn, ms = 30_000) => {
		const t = Date.now() + ms;
		for (;;) {
			const v = await fn();
			if (v) return v;
			if (Date.now() > t) throw new Error(`timed out: ${what}`);
			await page.waitForTimeout(500);
		}
	};
	const newFile = async (path) => {
		await page.getByRole("button", { name: "New file", exact: true }).click();
		await page.getByTestId("prompt-input").fill(path);
		await page.getByTestId("prompt-confirm").click();
		await page.locator(".prompt-dialog").waitFor({ state: "detached" });
		await page.waitForFunction((p) => document.querySelector(".cm-content")?.getAttribute("aria-label") === p, path);
	};
	const enc = (t) => new TextEncoder().encode(t);
	const importZip = async (name, entries) => {
		await page.locator('[aria-label="Import a project zip"] input[type=file]').setInputFiles({ name, mimeType: "application/zip", buffer: Buffer.from(zipSync(entries)) });
		await page.getByRole("button", { name: "Replace project" }).click();
		await page.getByText(`Imported ${name}`).first().waitFor({ timeout: 60_000 });
		await page.waitForFunction(() => document.querySelector('[data-testid="sync-state"]')?.textContent?.includes("Synced"), null, { timeout: 60_000 });
	};

	// A leading dash is a name, not an option.
	await newFile("-dash.md");
	await page.keyboard.insertText("dash text");
	await until("-dash.md in the guest", async () => (await guestSh("cat ./-dash.md")).includes("dash text"));
	log("a file named -dash.md is written");

	// A save does not follow a symlinked folder out of /work.
	await guestSh("rm -f /tmp/evil.txt; ln -sfn /tmp linkdir");
	await newFile("linkdir/evil.txt");
	await page.keyboard.insertText("x");
	await page.waitForFunction(() => document.querySelector('[data-testid="sync-state"]')?.textContent?.includes("Sync failed"), null, { timeout: 30_000 });
	const escaped = await guestSh("[ -e /tmp/evil.txt ] && echo ESCAPED || echo STAYED; rm -f linkdir");
	if (!escaped.includes("STAYED")) throw new Error(`a save followed linkdir out of /work: ${escaped}`);
	log("a save into a symlinked folder fails instead of writing outside /work");

	// An import that needs a folder where a symbolic link is fails before the guest loses anything.
	await guestSh("ln -sfn /tmp linkdir");
	await page.locator('[aria-label="Import a project zip"] input[type=file]').setInputFiles({ name: "refused.zip", mimeType: "application/zip", buffer: Buffer.from(zipSync({ "slides.md": enc("# Refused\n"), "linkdir/x.md": enc("x") })) });
	await page.getByRole("button", { name: "Replace project" }).click();
	await page.getByText("linkdir is a symbolic link").first().waitFor({ timeout: 60_000 });
	await page.getByRole("alertdialog").waitFor({ state: "detached" });
	const kept = await guestSh("cat ./-dash.md; echo; grep -c Refused slides.md; [ -e /tmp/x.md ] && echo ESCAPED; rm -f linkdir");
	if (!kept.includes("dash text") || kept.includes("ESCAPED") || !/^0$/m.test(kept)) throw new Error(`after the refused import: ${kept}`);
	await page.waitForFunction(() => !document.querySelector(".cm-content")?.textContent?.includes("# Refused"), null, { timeout: 10_000 });
	log("an import refused by a symlinked folder leaves the guest and the editor as they were");

	// Import: a file "assets" becomes the folder assets/, and back.
	await importZip("folder.zip", { "slides.md": enc("# Folder\n"), "assets/logo.svg": enc("<svg/>") });
	const svg = await guestSh("[ -d assets ] && cat assets/logo.svg; ls -a");
	if (!svg.includes("<svg/>") || svg.includes("dash")) throw new Error(`after the folder import: ${svg}`);
	await importZip("file.zip", { "slides.md": enc("# File\n"), assets: enc("now a file") });
	const file = await guestSh("[ -f assets ] && cat assets");
	if (!file.includes("now a file")) throw new Error(`after the file import: ${file}`);
	log("imports swap a file for a folder and back");

	// The guest replaces a file with one whose mtime is older: the page still sees it.
	await guestSh("printf 'REPLACED-OLD' > /tmp/r && touch -t 200001010000 /tmp/r && mv /tmp/r assets");
	await tree("assets").locator(".row").click();
	await page.waitForFunction(() => document.querySelector(".cm-content")?.textContent?.includes("REPLACED-OLD"), null, { timeout: 30_000 });
	log("a replacement with an older mtime reaches the editor");

	// A newline in a name made in the guest is left out, and doesn't garble the rest.
	await guestSh("printf n > \"$(printf 'bad\\nname.md')\"; printf ok > ok.md");
	await tree("ok.md").waitFor({ timeout: 30_000 });
	if (await page.locator('[data-testid="file-tree"] [data-path="name.md"], [data-testid="file-tree"] [data-path="bad"]').count()) throw new Error("the newline name split into two paths");
	log("a name with a newline is left out; ok.md shows");
	await shot(page, "4-edge-cases");
	if (errors.length) log("page errors:", errors);
	log("PASS");
} catch (e) {
	failed = true;
	log("FAIL", e.message);
	await shot(page, "fail").catch(() => {});
	log("editor:", await page.locator(".cm-content").getAttribute("aria-label").catch(() => "?"), "tabs:", await page.locator('[data-testid="file-tabs"] [data-slot="tabs-tab"]').evaluateAll((t) => t.map((x) => `${x.dataset.path}${x.hasAttribute("data-selected") ? "*" : ""}`)).catch(() => "?"));
	if (errors.length) log("page errors:", errors);
} finally {
	await ctx.close();
}
process.exit(failed ? 1 : 0);
