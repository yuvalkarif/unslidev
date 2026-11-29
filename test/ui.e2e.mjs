// End-to-end check of the editor UI against the mock guest.
//   1. VITE_CACHE_DIR=node_modules/.vite-ui pnpm vite --port 5174 --strictPort
//   2. node test/ui.e2e.mjs            (UI_URL=... to point elsewhere)
// Writes screenshots to test-results/ui-*.png.
import { mkdir, readFile } from "node:fs/promises";
import { unzipSync, zipSync } from "fflate";
import { chromium } from "playwright";

const BASE = process.env.UI_URL ?? "http://localhost:5174/";
const OUT = new URL("../test-results/", import.meta.url);
await mkdir(OUT, { recursive: true });
const shot = (name) => new URL(`ui-${name}.png`, OUT).pathname;

let failures = 0;
const results = [];
async function check(name, fn) {
	const t0 = Date.now();
	try {
		await fn();
		results.push(`  ok    ${name} (${Date.now() - t0} ms)`);
	} catch (e) {
		failures++;
		results.push(`  FAIL  ${name}\n        ${String(e?.message ?? e).split("\n").join("\n        ")}`);
	}
	console.log(results.at(-1));
}
function assert(cond, msg) {
	if (!cond) throw new Error(msg);
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
const errors = [];

async function openPage(viewport) {
	const context = await browser.newContext({ viewport, acceptDownloads: true, deviceScaleFactor: 1 });
	const page = await context.newPage();
	page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
	page.on("console", (m) => m.type() === "error" && errors.push(`console: ${m.text()}`));
	// Fresh state: no saved deck / layout.
	await page.addInitScript(() => {
		if (!sessionStorage.getItem("e2e-init")) {
			localStorage.clear();
			sessionStorage.setItem("e2e-init", "1");
		}
	});
	await page.goto(new URL("?mock", BASE).href);
	return { context, page };
}

const previewText = (page) => page.frameLocator('[data-testid="preview-frame"]').locator(".slide").first().innerText();

// ---------------------------------------------------------------- desktop
{
	const { context, page } = await openPage({ width: 1440, height: 900 });

	await check("layout renders (top bar, editor, boot panel, outline, console)", async () => {
		await page.locator(".topbar").waitFor();
		await page.locator(".cm-editor .cm-content").waitFor();
		await page.getByTestId("boot-panel").waitFor();
		await page.getByTestId("console-toggle").waitFor();
		const items = await page.locator('[data-testid="outline"] .item').count();
		assert(items === 6, `expected 6 outline items for the sample deck, got ${items}`);
		const first = await page.locator('[data-testid="outline"] .item .title').first().innerText();
		assert(first === "Hello, unslidev", `first outline title: ${first}`);
		const badges = await page.locator(".cm-slide-badge").count();
		assert(badges >= 3, `slide badges in editor: ${badges}`);
	});

	await page.waitForTimeout(2200);
	await page.screenshot({ path: shot("desktop-booting") });

	await check("mock boot reaches ready and shows the preview", async () => {
		await page.waitForFunction(() => document.querySelector('[data-testid="status-phase"]')?.textContent === "Ready", null, { timeout: 15000 });
		await page.getByTestId("boot-panel").waitFor({ state: "detached" });
		await page.getByTestId("preview-frame").waitFor();
		const text = await previewText(page);
		assert(text.includes("Hello, unslidev"), `preview text: ${text.slice(0, 80)}`);
		assert((await page.getByTestId("present").getAttribute("aria-disabled")) === null, "Present should be enabled when ready");
	});

	await check("editing updates the outline and calls writeSlides (debounced)", async () => {
		const before = await page.evaluate(() => window.__mockWrites);
		// Append a new slide at the end of the document.
		await page.locator(".cm-content").click();
		await page.keyboard.press("Control+End");
		await page.keyboard.type("\n\n---\n\n# Added by the e2e test\n\nhello\n", { delay: 5 });
		await page.waitForFunction(() => document.querySelectorAll('[data-testid="outline"] .item').length === 7, null, { timeout: 3000 });
		const last = await page.locator('[data-testid="outline"] .item .title').last().innerText();
		assert(last === "Added by the e2e test", `new outline title: ${last}`);
		// Several keystrokes should collapse into very few writes.
		await page.waitForFunction((b) => window.__mockWrites > b, before, { timeout: 3000 });
		await page.waitForTimeout(700);
		const after = await page.evaluate(() => window.__mockWrites);
		assert(after - before <= 2, `debounce: ${after - before} writes for one burst of typing`);
		const last_write = await page.evaluate(() => window.__mockLastWrite);
		assert(last_write.includes("# Added by the e2e test"), "writeSlides got the latest markdown");
		await page.waitForFunction(() => document.querySelector('[data-testid="sync-state"]')?.textContent?.includes("Synced"), null, { timeout: 3000 });
		// Moving the cursor into the new slide navigates the preview to it.
		await page.waitForFunction(() => document.querySelector('[data-testid="slide-counter"]')?.textContent?.startsWith("07 /"), null, { timeout: 3000 });
		const text = await previewText(page);
		assert(text.includes("Added by the e2e test"), `preview follows cursor; got: ${text.slice(0, 80)}`);
	});

	await check("Ctrl+S flushes immediately", async () => {
		const before = await page.evaluate(() => window.__mockWrites);
		await page.keyboard.type("x");
		await page.keyboard.press("Control+s");
		await page.waitForFunction((b) => window.__mockWrites > b, before, { timeout: 300 });
		await page.keyboard.press("Backspace");
		await page.keyboard.press("Control+s");
	});

	await check("clicking an outline item changes the previewed slide", async () => {
		await page.locator('[data-testid="outline"] .item[data-no="3"]').click();
		await page.waitForFunction(() => document.querySelector('[data-testid="slide-counter"]')?.textContent?.startsWith("03 /"));
		await page.waitForFunction(
			() => document.querySelector('[data-testid="preview-frame"]')?.contentDocument?.querySelector(".slide")?.textContent?.includes("Two columns"),
			null,
			{ timeout: 3000 },
		);
		const active = await page.locator('[data-testid="outline"] .item.active .title').innerText();
		assert(active === "Two columns", `active outline item: ${active}`);
		// The editor cursor moved to that slide.
		const line = await page.evaluate(() => document.querySelector(".cm-activeLine")?.textContent ?? "");
		assert(line.includes("Two columns"), `editor active line: ${line}`);
	});

	await check("preview-side navigation is reflected in the UI", async () => {
		// Navigate inside the preview (as a presenter pressing → in the iframe would).
		await page.evaluate(() =>
			document.querySelector('[data-testid="preview-frame"]').contentWindow.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" })),
		);
		await page
			.waitForFunction(() => document.querySelector('[data-testid="slide-counter"]')?.textContent?.startsWith("04 /"), null, { timeout: 3000 })
			.catch(async (e) => {
				const state = await page.evaluate(() => ({
					counter: document.querySelector('[data-testid="slide-counter"]')?.textContent,
					inFrame: document.querySelector('[data-testid="preview-frame"]')?.contentWindow?.__slidev__?.nav.currentSlideNo,
				}));
				throw new Error(`${e.message} ${JSON.stringify(state)}`);
			});
	});


	await check("command palette finds a slide and jumps to it", async () => {
		await page.keyboard.press("Control+k");
		const palette = page.getByTestId("palette");
		await palette.waitFor();
		await page.keyboard.type("code with line");
		await page.keyboard.press("Enter");
		await palette.waitFor({ state: "detached" });
		await page.waitForFunction(() => document.querySelector('[data-testid="slide-counter"]')?.textContent?.startsWith("04 /"), null, { timeout: 3000 });
	});

	await check("command palette runs actions and closes", async () => {
		await page.getByTestId("palette-trigger").click();
		await page.keyboard.type("first slide");
		await page.keyboard.press("Enter");
		await page.waitForFunction(() => document.querySelector('[data-testid="slide-counter"]')?.textContent?.startsWith("01 /"), null, { timeout: 3000 });
	});

	await check("Alt+PageDown / Alt+PageUp step through slides from the editor", async () => {
		await page.locator(".cm-content").click();
		await page.waitForTimeout(400); // the preview follows the cursor first
		const at = () => page.evaluate(() => Number.parseInt(document.querySelector('[data-testid="slide-counter"]').textContent));
		const n = await at();
		await page.keyboard.press("Alt+PageDown");
		await page.waitForFunction((n) => Number.parseInt(document.querySelector('[data-testid="slide-counter"]').textContent) === n + 1, n, { timeout: 3000 });
		await page.keyboard.press("Alt+PageUp");
		await page.waitForFunction((n) => Number.parseInt(document.querySelector('[data-testid="slide-counter"]').textContent) === n, n, { timeout: 3000 });
		assert((await at()) === n, "back where it started");
	});

	await check("Ctrl+B hides and shows the outline, Ctrl+J the console", async () => {
		const outline = page.locator("#outline");
		await page.keyboard.press("Control+b");
		await page.waitForFunction(() => document.querySelector("#outline")?.hasAttribute("data-collapsed"));
		await page.keyboard.press("Control+b");
		await page.waitForFunction(() => !document.querySelector("#outline")?.hasAttribute("data-collapsed"));
		assert((await outline.boundingBox()).width > 150, "outline restored");
		await page.keyboard.press("Control+j");
		await page.waitForFunction(() => !document.querySelector("#console")?.hasAttribute("data-collapsed"));
		assert((await page.locator("#console").boundingBox()).height >= 170, "console opens at a usable height");
		await page.keyboard.press("Control+j");
		await page.waitForFunction(() => document.querySelector("#console")?.hasAttribute("data-collapsed"));
	});

	await check("? opens the keyboard shortcuts", async () => {
		await page.locator(".pane-head .counter").click();
		await page.keyboard.press("Shift+?");
		await page.getByRole("dialog", { name: "Keyboard shortcuts" }).waitFor();
		await page.keyboard.press("Escape");
		await page.getByRole("dialog", { name: "Keyboard shortcuts" }).waitFor({ state: "detached" });
	});

	await check("an agent can find every control by name and drive the editor", async () => {
		const res = await page.evaluate(async () => {
			const agent = window.__uiAgent;
			const entries = agent.snapshot().filter((e) => !e.offPage && e.component !== "more");
			const unnamed = entries.filter((e) => !e.label).map((e) => `${e.component} ${e.ref}`);
			const labels = entries.map((e) => e.label);
			const before = Number.parseInt(document.querySelector('[data-testid="slide-counter"]').textContent);
			const r1 = await agent.act({ steps: [{ ref: "Next slide", action: "press" }] });
			await new Promise((r) => setTimeout(r, 200));
			const afterNext = Number.parseInt(document.querySelector('[data-testid="slide-counter"]').textContent) - before;
			const r2 = await agent.act({ steps: [{ ref: "Guest console", action: "toggle" }] });
			await new Promise((r) => setTimeout(r, 200));
			const consoleOpen = !document.querySelector("#console")?.hasAttribute("data-collapsed");
			await agent.act({ steps: [{ ref: "Guest console", action: "toggle" }] });
			return { unnamed, labels, r1: r1.ok || r1.error?.message, r2: r2.ok || r2.error?.message, afterNext, consoleOpen };
		});
		assert(res.unnamed.length === 0, `unnamed: ${res.unnamed.join(", ")}`);
		for (const l of ["Slides", "Next slide", "Previous slide", "Guest console", "More actions", "Present"]) assert(res.labels.some((x) => x?.includes(l)), `${l} missing from ${JSON.stringify(res.labels)}`);
		assert(res.r1 === true && res.afterNext === 1, `press Next slide: ${res.r1} ${res.afterNext}`);
		assert(res.r2 === true && res.consoleOpen, `toggle console: ${res.r2} ${res.consoleOpen}`);
	});

	await page.waitForTimeout(400);
	await page.screenshot({ path: shot("desktop-ready") });

	await check("Download produces slides.md with the editor content", async () => {
		await page.getByTestId("more-menu").click();
		const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("download").click()]);
		assert(download.suggestedFilename() === "slides.md", `filename: ${download.suggestedFilename()}`);
		const body = await readFile(await download.path(), "utf8");
		assert(body.startsWith("---\ntheme: default"), "download starts with headmatter");
		assert(body.includes("# Added by the e2e test"), "download has the edit");
	});

	await check("content persists across reload; Reset restores the sample", async () => {
		await page.reload();
		await page.locator(".cm-content").waitFor();
		assert((await page.locator('[data-testid="outline"] .item').count()) === 7, "7 slides after reload");
		await page.getByTestId("more-menu").click();
		await page.getByTestId("reset").click();
		await page.getByRole("alertdialog", { name: "Reset to the sample deck?" }).waitFor();
		await page.getByRole("button", { name: "Reset deck" }).click();
		await page.waitForFunction(() => document.querySelectorAll('[data-testid="outline"] .item').length === 6);
		await page.locator(".cm-content").click();
		await page.keyboard.press("Control+z");
		await page.waitForFunction(() => document.querySelectorAll('[data-testid="outline"] .item').length === 7);
	});

	await check("guest console opens and shows logs", async () => {
		await page.waitForFunction(() => document.querySelector('[data-testid="status-phase"]')?.textContent === "Ready", null, { timeout: 15000 });
		await page.getByTestId("console-toggle").click();
		await page.locator(".console .lines .line").first().waitFor();
		const txt = await page.locator(".console .lines").innerText();
		assert(txt.includes("Linux version"), "kernel log visible");
		await page.locator(".console input").fill("uname -a");
		await page.locator(".console input").press("Enter");
		await page.waitForFunction(() => document.querySelector(".console .lines")?.textContent?.includes("mock: uname -a"));
	});

	await page.waitForTimeout(300);
	await page.screenshot({ path: shot("desktop-console") });

	await check("split handle resizes the editor", async () => {
		const g = await page.getByTestId("split-handle").boundingBox();
		const w0 = (await page.locator(".editor-pane").boundingBox()).width;
		await page.mouse.move(g.x + 0.5, g.y + 200);
		await page.mouse.down();
		await page.mouse.move(g.x + 160, g.y + 200, { steps: 5 });
		await page.mouse.up();
		const w1 = (await page.locator(".editor-pane").boundingBox()).width;
		assert(w1 - w0 > 120, `editor width ${w0} -> ${w1}`);
	});

	// ------------------------------------------------------------ project files
	const mockFile = (path) => page.evaluate((p) => { const b = window.__mockFs.get(p); return b ? new TextDecoder().decode(b) : null; }, path);
	const activeTab = () => page.locator('[data-testid="file-tabs"] [data-slot="tabs-tab"][data-selected]').getAttribute("data-path");

	await check("New file creates components/Foo.vue, opens it in a tab and writes it to the guest", async () => {
		await page.getByTestId("rail-files").click();
		await page.getByRole("button", { name: "New file", exact: true }).click();
		await page.getByTestId("prompt-input").fill("components/Foo.vue");
		await page.getByTestId("prompt-confirm").click();
		await page.locator(".prompt-dialog").waitFor({ state: "detached" });
		await page.waitForFunction(() => document.querySelector('[data-testid="file-tabs"] [data-slot="tabs-tab"][data-selected]')?.getAttribute("data-path") === "components/Foo.vue");
		assert((await page.locator(".cm-content").getAttribute("aria-label")) === "components/Foo.vue", "the editor shows Foo.vue");
		await page.locator('[data-testid="file-tree"] [data-path="components"]').first().waitFor();
		await page.locator('[data-testid="file-tree"] [data-path="components/Foo.vue"]').first().waitFor();
		await page.keyboard.insertText('<template><div class="foo">Hello Foo</div></template>\n');
		await page.waitForFunction(() => new TextDecoder().decode(window.__mockFs.get("components/Foo.vue") ?? new Uint8Array()).includes("Hello Foo"), null, { timeout: 5000 });
		const outline = await page.locator('[data-testid="outline"] .item').count().catch(() => 0);
		assert(outline === 0, "the outline is not shown on the Files tab");
	});

	await check("tabs switch files and keep each file's text; the outline follows slides.md only", async () => {
		await page.locator('[data-testid="file-tabs"] [data-path="slides.md"]').click();
		await page.waitForFunction(() => document.querySelector(".cm-content")?.getAttribute("aria-label") === "slides.md");
		assert((await page.locator(".cm-content").innerText()).includes("Hello, unslidev"), "slides.md text is back");
		assert(await page.getByTestId("editing-crumb").isVisible(), "the slide crumb shows for slides.md");
		await page.locator('[data-testid="file-tabs"] [data-path="components/Foo.vue"]').click();
		await page.waitForFunction(() => document.querySelector(".cm-content")?.getAttribute("aria-label") === "components/Foo.vue");
		assert((await page.locator(".cm-content").innerText()).includes("Hello Foo"), "Foo.vue kept its text");
		assert(!(await page.getByTestId("editing-crumb").isVisible().catch(() => false)), "no slide crumb for a .vue file");
	});

	await check("a change made in the guest reaches the editor and the store", async () => {
		await page.evaluate(() => window.__mockGuestWrite("components/Foo.vue", '<template><div class="foo">Changed in the guest</div></template>\n'));
		await page.waitForFunction(() => document.querySelector(".cm-content")?.textContent?.includes("Changed in the guest"));
		await page.evaluate(() => window.__mockGuestWrite("styles/index.css", ".foo { color: red }\n"));
		await page.locator('[data-testid="file-tree"] [data-path="styles"] .row').first().click();
		await page.locator('[data-testid="file-tree"] [data-path="styles/index.css"]').first().waitFor();
	});

	await check("rename and delete from the file tree's context menu", async () => {
		await page.locator('[data-testid="file-tree"] [data-path="styles/index.css"] .row').first().click({ button: "right" });
		await page.getByRole("menuitem", { name: "Rename…" }).click();
		await page.getByTestId("prompt-input").fill("styles/main.css");
		await page.getByTestId("prompt-confirm").click();
		await page.locator(".prompt-dialog").waitFor({ state: "detached" });
		await page.locator('[data-testid="file-tree"] [data-path="styles/main.css"]').first().waitFor();
		await page.waitForFunction(() => window.__mockFs.has("styles/main.css") && !window.__mockFs.has("styles/index.css"));
		await page.locator('[data-testid="file-tree"] [data-path="styles/main.css"] .row').first().click({ button: "right" });
		await page.getByRole("menuitem", { name: "Delete…" }).click();
		await page.getByRole("alertdialog", { name: "Delete main.css?" }).waitFor();
		await page.getByRole("button", { name: "Delete", exact: true }).click();
		await page.waitForFunction(() => !window.__mockFs.has("styles/main.css"));
		await page.locator('[data-testid="file-tree"] [data-path="styles/main.css"]').first().waitFor({ state: "detached" });
		await page.locator('[data-testid="file-tree"] [data-path="slides.md"] .row').first().click({ button: "right" });
		assert((await page.getByRole("menuitem", { name: "Delete…" }).getAttribute("aria-disabled")) === "true", "slides.md can't be deleted");
		await page.keyboard.press("Escape");
	});

	await check("upload puts files in public/", async () => {
		const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByTestId("upload").click()]);
		await chooser.setFiles({ name: "logo.png", mimeType: "image/png", buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]) });
		await page.locator('[data-testid="file-tree"] [data-path="public/logo.png"]').first().waitFor();
		await page.waitForFunction(() => window.__mockFs.get("public/logo.png")?.length === 8);
		await page.getByTestId("binary-view").waitFor();
		assert((await activeTab()) === "public/logo.png", "the upload opens");
	});

	await check("Export project as zip holds every file", async () => {
		await page.keyboard.press("Control+k");
		await page.keyboard.type("export project");
		const [download] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Enter")]);
		assert(download.suggestedFilename() === "slidev-project.zip", `filename: ${download.suggestedFilename()}`);
		const zip = unzipSync(new Uint8Array(await readFile(await download.path())));
		const names = Object.keys(zip).sort();
		for (const n of ["components/Foo.vue", "public/logo.png", "slides.md"]) assert(names.includes(n), `${n} missing from ${names.join(", ")}`);
		assert(new TextDecoder().decode(zip["components/Foo.vue"]).includes("Changed in the guest"), "Foo.vue content in the zip");
	});

	await check("files persist across reload, with the tabs back on slides.md", async () => {
		await page.waitForTimeout(500);
		await page.reload();
		await page.locator(".cm-content").waitFor();
		await page.locator('[data-testid="file-tree"] [data-path="components"] .row').first().click();
		await page.locator('[data-testid="file-tree"] [data-path="components/Foo.vue"]').first().waitFor();
		assert((await activeTab()) === "slides.md", "slides.md is the open tab");
		await page.waitForFunction(() => document.querySelector('[data-testid="status-phase"]')?.textContent === "Ready", null, { timeout: 15000 });
		assert((await mockFile("components/Foo.vue"))?.includes("Changed in the guest"), "start() gave the guest Foo.vue");
		await page.getByTestId("rail-outline").click();
	});

	await check("the terminal tab opens a shell; Restart Slidev shows restarting", async () => {
		await page.keyboard.press("Control+k");
		await page.keyboard.type("open terminal");
		await page.keyboard.press("Enter");
		await page.locator('[data-testid="terminal"][data-state="open"]').waitFor();
		await page.locator('[data-testid="terminal"] .xterm-helper-textarea').focus();
		await page.keyboard.type("ls\r");
		await page.waitForFunction(() => document.querySelector('[data-testid="terminal"] .xterm-rows')?.textContent?.includes("components"));
		await page.getByTestId("restart-slidev").click();
		await page.getByTestId("restarting").waitFor();
		await page.getByTestId("restarting").waitFor({ state: "detached" });
		await page.screenshot({ path: shot("desktop-files") });
		await page.getByTestId("tab-console").click();
		await page.keyboard.press("Control+j");
	});

	await check("no horizontal overflow at 1440", async () => {
		const o = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
		assert(o <= 0, `overflow ${o}px`);
	});
	await context.close();
}

// ---------------------------------------------------------------- mobile
{
	const { context, page } = await openPage({ width: 390, height: 844 });
	await page.locator(".cm-content").waitFor();
	await page.waitForTimeout(2200);
	await page.screenshot({ path: shot("mobile-booting") });
	await check("mobile: boots to ready", async () => {
		await page.waitForFunction(() => document.querySelector('[data-testid="status-phase"]')?.textContent === "Ready", null, { timeout: 15000 });
		await page.getByTestId("preview-frame").waitFor();
	});
	await page.waitForTimeout(500);
	await page.screenshot({ path: shot("mobile-ready") });
	await check("mobile: nothing overflows horizontally", async () => {
		const o = await page.evaluate(() => {
			const vw = document.documentElement.clientWidth;
			const bad = [];
			for (const el of document.querySelectorAll(".topbar *, .pane-head *")) {
				const r = el.getBoundingClientRect();
				if (r.width && (r.right > vw + 0.5 || r.left < -0.5)) bad.push(`${el.className || el.tagName} ${Math.round(r.left)}..${Math.round(r.right)}`);
			}
			return { scroll: document.documentElement.scrollWidth - vw, bad };
		});
		assert(o.scroll <= 0 && o.bad.length === 0, JSON.stringify(o));
	});
	await context.close();
}

// ---------------------------------------------------------------- store and edits
// Each context starts with an empty IndexedDB. SHA-256 is slowed down so a
// store write is still in flight when the next action comes.
async function storePage({ slowDigestMs = 0, init } = {}) {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const page = await context.newPage();
	page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
	await page.addInitScript(({ ms, setup }) => {
		if (!sessionStorage.getItem("e2e-init")) {
			localStorage.clear();
			localStorage.setItem("unslidev:rail", "files");
			if (setup) new Function(setup)();
			sessionStorage.setItem("e2e-init", "1");
		}
		if (ms) {
			const digest = crypto.subtle.digest.bind(crypto.subtle);
			crypto.subtle.digest = (alg, data) => new Promise((r) => setTimeout(r, window.__digestMs ?? ms)).then(() => digest(alg, data));
		}
	}, { ms: slowDigestMs, setup: init ?? "" });
	await page.goto(new URL("?mock", BASE).href);
	await page.locator(".cm-editor .cm-content").waitFor();
	return { context, page };
}
const readyIn = (page) => page.waitForFunction(() => document.querySelector('[data-testid="status-phase"]')?.textContent === "Ready", null, { timeout: 15000 });
/** The store's paths once `ok(paths)` holds, or after `ms`. */
async function storedWhen(page, ok, ms = 9000) {
	const until = Date.now() + ms;
	for (;;) {
		const keys = await storedPaths(page);
		if (ok(keys) || Date.now() > until) return keys;
		await page.waitForTimeout(250);
	}
}
const storedPaths = (page) => page.evaluate(() => new Promise((resolve, reject) => {
	const req = indexedDB.open("unslidev-projects", 1);
	req.onerror = () => reject(req.error);
	req.onsuccess = () => {
		const r = req.result.transaction("files").objectStore("files").getAllKeys();
		r.onsuccess = () => { resolve(r.result); req.result.close(); };
		r.onerror = () => reject(r.error);
	};
}));
async function newFile(page, path) {
	await page.getByRole("button", { name: "New file", exact: true }).click();
	await page.getByTestId("prompt-input").fill(path);
	await page.getByTestId("prompt-confirm").click();
	await page.locator(".prompt-dialog").waitFor({ state: "detached" });
	await page.waitForFunction((p) => document.querySelector(".cm-content")?.getAttribute("aria-label") === p, path);
}
async function treeAction(page, path, item) {
	await page.locator(`[data-testid="file-tree"] [data-path="${path}"] .row`).first().click({ button: "right" });
	await page.getByRole("menuitem", { name: item }).click();
}

{
	const { context, page } = await storePage({ slowDigestMs: 400 });

	await check("Save during boot waits for the store: the edit survives a reload at once", async () => {
		assert((await page.getByTestId("status-phase").innerText()) !== "Ready", "still booting");
		await page.locator(".cm-content").click();
		await page.keyboard.press("Control+Home");
		await page.keyboard.insertText("SAVE-MARKER\n");
		await page.keyboard.press("Control+s");
		await page.getByText("Saved locally", { exact: true }).waitFor({ timeout: 5000 });
		await page.reload();
		await page.locator(".cm-content").waitFor();
		await page.waitForFunction(() => document.querySelector(".cm-content")?.textContent?.includes("SAVE-MARKER"), null, { timeout: 3000 });
	});

	await check("an edit still being stored doesn't bring back a file deleted after it", async () => {
		await readyIn(page);
		await newFile(page, "notes.txt");
		await page.evaluate(() => (window.__digestMs = 2500));
		await page.keyboard.insertText("draft");
		await page.waitForTimeout(350); // the store write has started, and waits on SHA-256
		await treeAction(page, "notes.txt", "Delete…");
		await page.getByRole("button", { name: "Delete", exact: true }).click();
		await page.waitForTimeout(3500); // past the slow write: a stale put has landed by now
		const keys = await storedWhen(page, (k) => !k.includes("notes.txt"));
		assert(!keys.includes("notes.txt"), `the store still has notes.txt: ${keys.join(", ")}`);
		assert(!(await page.evaluate(() => window.__mockFs.has("notes.txt"))), "the guest still has notes.txt");
		await page.evaluate(() => (window.__digestMs = 400));
	});

	await check("an edit still being stored lands on the renamed path, not the old one", async () => {
		await newFile(page, "a.txt");
		await page.evaluate(() => (window.__digestMs = 2500));
		await page.keyboard.insertText("moved text");
		await page.waitForTimeout(350);
		await treeAction(page, "a.txt", "Rename…");
		await page.getByTestId("prompt-input").fill("b.txt");
		await page.getByTestId("prompt-confirm").click();
		await page.locator(".prompt-dialog").waitFor({ state: "detached" });
		await page.waitForTimeout(3500);
		const keys = await storedWhen(page, (k) => !k.includes("a.txt") && k.includes("b.txt"));
		assert(!keys.includes("a.txt") && keys.includes("b.txt"), `stored: ${keys.join(", ")}`);
		await page.waitForFunction(() => new TextDecoder().decode(window.__mockFs.get("b.txt") ?? new Uint8Array()) === "moved text" && !window.__mockFs.has("a.txt"), null, { timeout: 3000 });
		await page.evaluate(() => (window.__digestMs = 0));
	});

	await check("a renamed file keeps its undo history", async () => {
		await page.locator('[data-testid="file-tabs"] [data-path="b.txt"]').click();
		await page.waitForFunction(() => document.querySelector(".cm-content")?.getAttribute("aria-label") === "b.txt");
		await page.locator(".cm-content").click();
		await page.keyboard.press("Control+z");
		await page.waitForFunction(() => document.querySelector(".cm-content")?.textContent === "", null, { timeout: 2000 });
	});

	await check("closing the active tab drops its editor state: a recreated file opens empty", async () => {
		await newFile(page, "old.txt");
		await page.keyboard.insertText("old notes");
		await page.waitForFunction(() => new TextDecoder().decode(window.__mockFs.get("old.txt") ?? new Uint8Array()) === "old notes", null, { timeout: 3000 });
		await page.getByRole("button", { name: "Close old.txt" }).click();
		await page.waitForFunction(() => document.querySelector(".cm-content")?.getAttribute("aria-label") !== "old.txt");
		await treeAction(page, "old.txt", "Delete…");
		await page.getByRole("button", { name: "Delete", exact: true }).click();
		await page.waitForFunction(() => !window.__mockFs.has("old.txt"));
		await newFile(page, "old.txt");
		const text = await page.locator(".cm-content").innerText();
		assert(!text.includes("old notes"), `the editor shows: ${JSON.stringify(text)}`);
		await page.waitForFunction(() => window.__mockFs.get("old.txt")?.length === 0);
	});

	const importZip = (entries) =>
		page.locator('[aria-label="Import a project zip"] input[type=file]').setInputFiles({ name: "deck.zip", mimeType: "application/zip", buffer: Buffer.from(zipSync(entries)) });
	const enc = (t) => new TextEncoder().encode(t);
	const importRaw = (bytes) =>
		page.locator('[aria-label="Import a project zip"] input[type=file]').setInputFiles({ name: "deck.zip", mimeType: "application/zip", buffer: Buffer.from(bytes) });

	await check("zip import rejects names that collide once normalized, and names leaving the project", async () => {
		await importZip({ "deck/slides.md": enc("# A\n"), "deck/x//y.md": enc("1"), "deck/x/y.md": enc("2") });
		await page.getByText(/are both x\/y\.md/).waitFor({ timeout: 5000 });
		await importZip({ "slides.md": enc("# A\n"), "../evil.md": enc("x") });
		await page.getByText(/points outside the project/).waitFor({ timeout: 5000 });
		await importZip({ "slides.md": enc("# A\n"), assets: enc("x"), "assets/logo.svg": enc("<svg/>") });
		await page.getByText("assets is both a file and a folder").waitFor({ timeout: 5000 });
		assert(!(await page.getByRole("alertdialog").count()), "no import was offered");
	});

	await check("zip import strips one top folder and takes names starting with a dash", async () => {
		await importZip({ "deck/slides.md": enc("# Imported deck\n"), "deck/-notes.md": enc("dash") });
		await page.getByRole("button", { name: "Replace project" }).click();
		await page.getByText("Imported deck.zip").waitFor({ timeout: 20000 });
		await page.waitForFunction(() => new TextDecoder().decode(window.__mockFs.get("-notes.md") ?? new Uint8Array()) === "dash" && !window.__mockFs.has("b.txt"));
		await page.waitForFunction(() => document.querySelector('[data-testid="sync-state"]')?.textContent?.includes("Synced"), null, { timeout: 3000 });
	});

	await check("a UTF-16 text file opens read-only instead of being rewritten as UTF-8", async () => {
		const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByTestId("upload").click()]);
		await chooser.setFiles({ name: "utf16.txt", mimeType: "text/plain", buffer: Buffer.from([0xff, 0xfe, 0x68, 0, 0x69, 0]) });
		await page.getByTestId("binary-view").waitFor();
	});

	await check("a read-only file rewritten as UTF-8 in the guest opens in the editor as itself, not slides.md", async () => {
		const mockFile = (path) => page.evaluate((p) => { const b = window.__mockFs.get(p); return b ? new TextDecoder().decode(b) : null; }, path);
		const deck = await mockFile("slides.md");
		await page.evaluate(() => window.__mockGuestWrite("public/utf16.txt", "now utf8"));
		await page.getByTestId("binary-view").waitFor({ state: "detached" });
		await page.waitForFunction(() => document.querySelector(".cm-content")?.getAttribute("aria-label") === "public/utf16.txt", null, { timeout: 3000 });
		assert((await page.locator(".cm-content").innerText()) === "now utf8", `the editor shows: ${await page.locator(".cm-content").innerText()}`);
		await page.locator(".cm-content").click();
		await page.keyboard.press("Control+End");
		await page.keyboard.insertText("!");
		await page.waitForFunction(() => new TextDecoder().decode(window.__mockFs.get("public/utf16.txt") ?? new Uint8Array()) === "now utf8!", null, { timeout: 3000 });
		assert((await mockFile("slides.md")) === deck, "typing changed slides.md");
	});

	await check("a truncated zip, or one whose entry fails its checksum, is refused before anything is offered", async () => {
		const full = zipSync({ "slides.md": enc("# Whole\n"), "big.txt": enc("x".repeat(5000)) });
		await importRaw(full.subarray(0, full.length - 10));
		await page.getByText(/isn't a complete zip/).waitFor({ timeout: 5000 });
		const stored = zipSync({ "slides.md": enc("# Whole\n"), "crc.txt": enc("hello-crc") }, { level: 0 });
		const at = Buffer.from(stored).indexOf("hello-crc");
		stored[at] ^= 1;
		await importRaw(stored);
		await page.getByText(/crc\.txt doesn't match its checksum/).waitFor({ timeout: 5000 });
		assert(!(await page.getByRole("alertdialog").count()), "no import was offered");
	});

	await check("an import that can't reach the store stays queued: Save fails until the store takes all of it", async () => {
		await page.evaluate(() => {
			const t = IDBDatabase.prototype.transaction;
			IDBDatabase.prototype.transaction = function (s, mode) {
				if (window.__idbFail && mode === "readwrite") throw new DOMException("read-only for the test", "UnknownError");
				return t.call(this, s, mode);
			};
			window.__idbFail = true;
		});
		await importZip({ "slides.md": enc("# Retry deck\n"), "retry.txt": enc("r") });
		await page.getByRole("button", { name: "Replace project" }).click();
		await page.getByText("Imported deck.zip, but couldn't save it").waitFor({ timeout: 10000 });
		await page.locator(".cm-content").click();
		await page.keyboard.press("Control+s");
		await page.getByText("Couldn't save to the browser's storage").first().waitFor({ timeout: 5000 });
		assert(!(await page.getByText("Saved and synced to the VM").count()), "Save said it synced");
		let keys = await storedPaths(page);
		assert(keys.includes("-notes.md") && !keys.includes("retry.txt"), `stored: ${keys.join(", ")}`);
		await page.evaluate(() => (window.__idbFail = false));
		await page.keyboard.press("Control+s");
		await page.getByText("Saved and synced to the VM").first().waitFor({ timeout: 5000 });
		keys = await storedPaths(page);
		assert(keys.includes("retry.txt") && !keys.includes("-notes.md") && !keys.includes("public/utf16.txt"), `stored: ${keys.join(", ")}`);
	});

	await check("an import the guest refuses leaves the project, the guest and the store as they were", async () => {
		await page.getByRole("alertdialog").waitFor({ state: "detached" });
		await page.evaluate(() => (window.__mockSyncFail = "linkdir is a symbolic link"));
		await importZip({ "slides.md": enc("# Refused deck\n"), "linkdir/x.md": enc("x") });
		await page.getByRole("button", { name: "Replace project" }).click();
		await page.getByText("linkdir is a symbolic link").first().waitFor({ timeout: 5000 });
		await page.evaluate(() => (window.__mockSyncFail = ""));
		await page.waitForFunction(() => document.querySelector(".cm-content")?.textContent?.includes("Retry deck"), null, { timeout: 3000 });
		assert(!(await page.locator('[data-testid="file-tree"] [data-path="linkdir/x.md"]').count()), "the tree shows the refused import");
		await page.waitForFunction(() => window.__mockFs.has("retry.txt") && !window.__mockFs.has("linkdir/x.md"), null, { timeout: 3000 });
		await page.waitForTimeout(800);
		const keys = await storedPaths(page);
		assert(keys.includes("retry.txt") && !keys.includes("linkdir/x.md"), `stored: ${keys.join(", ")}`);
		const deck = await page.evaluate(() => new Promise((resolve) => {
			const req = indexedDB.open("unslidev-projects", 1);
			req.onsuccess = () => { const r = req.result.transaction("files").objectStore("files").get("slides.md"); r.onsuccess = () => { resolve(new TextDecoder().decode(r.result.bytes)); req.result.close(); }; };
		}));
		assert(deck === "# Retry deck\n", `stored slides.md: ${JSON.stringify(deck)}`);
	});
	await context.close();
}

{
	const { context, page } = await storePage({ init: "" });
	await page.addInitScript(() => {
		indexedDB.open = () => { throw new DOMException("blocked for the test", "SecurityError"); };
	});
	await page.reload();
	await page.locator(".cm-content").waitFor();
	await check("without IndexedDB, Save says only slides.md was saved, not that everything was", async () => {
		await readyIn(page);
		await newFile(page, "notes.txt");
		await page.keyboard.insertText("kept in memory");
		await page.keyboard.press("Control+s");
		await page.getByText("Only slides.md could be saved").first().waitFor({ timeout: 5000 });
		assert(!(await page.getByText(/^Saved/).count()), "a Saved toast showed");
	});
	await check("without IndexedDB or localStorage, Save says nothing was saved", async () => {
		await page.evaluate(() => {
			Storage.prototype.setItem = () => { throw new DOMException("full for the test", "QuotaExceededError"); };
		});
		await page.locator('[data-testid="file-tabs"] [data-path="slides.md"]').click();
		await page.locator(".cm-content").click();
		await page.keyboard.insertText("x");
		await page.keyboard.press("Control+s");
		await page.getByText(/localStorage refused slides\.md/).first().waitFor({ timeout: 5000 });
	});
	await context.close();
}

{
	const { context, page } = await storePage();
	await check("the guest starts with slides.md's stored bytes, not decoded and encoded again", async () => {
		const latin1 = [...new TextEncoder().encode("# Caf"), 0xe9, 0x0a];
		await page.evaluate((bytes) => new Promise((resolve, reject) => {
			const req = indexedDB.open("unslidev-projects", 1);
			req.onsuccess = () => {
				const t = req.result.transaction("files", "readwrite");
				t.objectStore("files").put({ path: "slides.md", bytes: new Uint8Array(bytes), hash: "", mtime: Date.now() });
				t.oncomplete = () => { req.result.close(); resolve(); };
				t.onerror = () => reject(t.error);
			};
		}), latin1);
		await page.reload();
		await readyIn(page);
		const got = await page.evaluate(() => [...(window.__mockFs.get("slides.md") ?? [])]);
		assert(JSON.stringify(got) === JSON.stringify(latin1), `the guest has ${JSON.stringify(got)}`);
	});
	await context.close();
}

for (const [name, sabotage] of [
	["the store can't be read", `IDBDatabase.prototype.transaction = function () { throw new DOMException("broken for the test", "UnknownError"); };`],
	["moving the deck into the store can't commit", `const t = IDBDatabase.prototype.transaction; IDBDatabase.prototype.transaction = function (s, mode) { if (mode === "readwrite") throw new DOMException("read-only for the test", "UnknownError"); return t.call(this, s, mode); };`],
]) {
	const legacy = "---\ntitle: Legacy\n---\n\n# Legacy deck\n";
	const init = `localStorage.setItem("unslidev:slides.md", ${JSON.stringify(legacy)});`;
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const page = await context.newPage();
	page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
	await page.addInitScript(({ init, sabotage }) => {
		if (!sessionStorage.getItem("e2e-init")) {
			localStorage.clear();
			new Function(init)();
			sessionStorage.setItem("e2e-init", "1");
		}
		new Function(sabotage)();
	}, { init, sabotage });
	await check(`when ${name}, the deck from localStorage opens, not the sample`, async () => {
		await page.goto(new URL("?mock", BASE).href);
		await page.locator(".cm-content").waitFor();
		await page.waitForFunction(() => document.querySelector(".cm-content")?.textContent?.includes("Legacy deck"), null, { timeout: 3000 });
		await page.getByText("Opened the copy of slides.md this browser kept").waitFor({ timeout: 3000 });
		await page.locator(".cm-content").click();
		await page.keyboard.press("Control+End");
		await page.keyboard.insertText("\nmore\n");
		await page.waitForTimeout(600);
		const kept = await page.evaluate(() => localStorage.getItem("unslidev:slides.md"));
		assert(kept?.includes("# Legacy deck") && kept.includes("more"), `localStorage: ${JSON.stringify(kept?.slice(0, 80))}`);
	});
	await context.close();
}

// ---------------------------------------------------------------- unsupported
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const page = await context.newPage();
	await page.addInitScript(() => {
		delete WebAssembly.Suspending;
	});
	await check("no JSPI: clear unsupported message instead of a crash", async () => {
		await page.goto(BASE);
		await page.getByRole("heading", { name: "This browser can't run the VM" }).waitFor({ timeout: 5000 });
		const phase = await page.getByTestId("status-phase").innerText();
		assert(phase === "Unsupported", `pill: ${phase}`);
		await page.locator(".cm-content").waitFor();
	});
	await page.screenshot({ path: shot("desktop-unsupported") });
	await context.close();
}

await browser.close();

const relevant = errors.filter((e) => !/favicon/.test(e));
if (relevant.length) {
	failures++;
	console.log(`  FAIL  page errors:\n        ${relevant.join("\n        ")}`);
}
console.log(failures ? `\n${failures} failing` : "\nall checks passed");
process.exit(failures ? 1 : 0);
