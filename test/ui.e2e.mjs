// End-to-end check of the editor UI against the mock guest.
//   1. VITE_CACHE_DIR=node_modules/.vite-ui pnpm vite --port 5174 --strictPort
//   2. node test/ui.e2e.mjs            (UI_URL=... to point elsewhere)
// Writes screenshots to test-results/ui-*.png.
import { mkdir, readFile } from "node:fs/promises";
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
