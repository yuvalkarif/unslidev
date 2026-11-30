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

/**
 * slides.md as the page last stored it. The project store (IndexedDB) mirrors
 * slides.md to localStorage on each write, PERSIST_MS (300 ms) after an edit:
 * wait for that first.
 */
async function savedDeck(page) {
	await page.waitForTimeout(700);
	return page.evaluate(() => localStorage.getItem("unslidev:slides.md") ?? "");
}
/** Put a deck in the project store as slides.md, for the next load. */
function storeDeck(page, deck) {
	return page.evaluate(async (d) => {
		const bytes = new TextEncoder().encode(d);
		const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
		localStorage.setItem("unslidev:slides.md", d);
		await new Promise((resolve, reject) => {
			const req = indexedDB.open("unslidev-projects", 1);
			req.onupgradeneeded = () => req.result.createObjectStore("files", { keyPath: "path" });
			req.onerror = () => reject(req.error);
			req.onsuccess = () => {
				const t = req.result.transaction("files", "readwrite");
				t.objectStore("files").put({ path: "slides.md", bytes, hash, mtime: Date.now() });
				t.oncomplete = () => { req.result.close(); resolve(); };
				t.onerror = () => reject(t.error);
			};
		});
	}, deck);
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

	// ------------------------------------------------ slide operations
	const titles = () => page.locator('[data-testid="outline"] .item .title').allInnerTexts();
	const saved = () => savedDeck(page);
	const row = (i) => page.locator('[data-testid="outline"] .item').nth(i);
	const waitCount = (n) => page.waitForFunction((n) => document.querySelectorAll('[data-testid="outline"] .item').length === n, n, { timeout: 3000 });
	async function waitTitle(i, want) {
		await page
			.waitForFunction(([i, want]) => document.querySelectorAll('[data-testid="outline"] .item .title')[i]?.textContent === want, [i, want], { timeout: 3000 })
			.catch(async () => {
				throw new Error(`slide ${i + 1} should be "${want}": ${JSON.stringify(await titles())}`);
			});
	}
	async function menuOn(i, item) {
		await row(i).click({ button: "right" });
		await page.getByTestId("outline-menu").waitFor();
		await page.getByRole("menuitem", { name: item, exact: true }).click();
	}
	async function undo() {
		await page.locator(".cm-content").click();
		await page.keyboard.press("Control+z");
	}
	// The reload above restarted the mock VM; writes reach it once it's ready again.
	await page.waitForFunction(() => document.querySelector('[data-testid="status-phase"]')?.textContent === "Ready", null, { timeout: 15000 });
	const original = await titles();

	await check("+ adds a slide after the current one; Ctrl+Z takes it back", async () => {
		await page.locator('[data-testid="outline"] .item[data-no="2"]').click();
		await page.waitForTimeout(100);
		await page.getByTestId("add-slide").click();
		await waitCount(original.length + 1);
		const t = await titles();
		assert(t[2] === "New slide", `new slide at 3: ${JSON.stringify(t)}`);
		const line = await page.evaluate(() => document.querySelector(".cm-activeLine")?.textContent ?? "");
		assert(line === "# New slide", `cursor on the new heading: ${line}`);
		await page.waitForFunction(() => window.__mockLastWrite?.includes("# New slide"), null, { timeout: 3000 });
		await undo();
		await waitCount(original.length);
		assert(JSON.stringify(await titles()) === JSON.stringify(original), "undo restores the outline");
	});

	await check("Ctrl+Enter then typing: the first Ctrl+Z undoes only the typing", async () => {
		await page.locator('[data-testid="outline"] .item[data-no="2"]').click();
		await page.waitForTimeout(100);
		await page.locator(".cm-content").click();
		await page.keyboard.press("Control+Enter");
		await waitCount(original.length + 1);
		await page.keyboard.press("End");
		await page.keyboard.type(" Hi");
		await page.waitForFunction(() => (localStorage.getItem("unslidev:slides.md") ?? "").includes("# New slide Hi"), null, { timeout: 3000 });
		await page.keyboard.press("Control+z");
		await page.waitForFunction(() => !(localStorage.getItem("unslidev:slides.md") ?? "").includes("Hi"), null, { timeout: 3000 });
		assert((await titles()).length === original.length + 1, "the new slide is still there after undoing the typing");
		await page.keyboard.press("Control+z");
		await waitCount(original.length);
	});

	await check("outline context menu duplicates, moves and deletes a slide", async () => {
		await menuOn(2, "Duplicate");
		await waitCount(original.length + 1);
		let t = await titles();
		assert(t[2] === original[2] && t[3] === original[2], `duplicate: ${JSON.stringify(t)}`);
		await menuOn(3, "Move down");
		await waitTitle(4, original[2]);
		t = await titles();
		assert(t[3] === original[3], `moved down: ${JSON.stringify(t)}`);
		await page.waitForTimeout(300);
		await page.screenshot({ path: shot("desktop-outline") });
		await menuOn(4, "Delete…");
		await page.getByRole("alertdialog", { name: /Delete slide/ }).waitFor();
		await page.getByRole("button", { name: "Delete slide" }).click();
		await waitCount(original.length);
		assert(JSON.stringify(await titles()) === JSON.stringify(original), `after delete: ${JSON.stringify(await titles())}`);
	});

	await check("New slide with layout adds a two-cols slide", async () => {
		await row(0).click({ button: "right" });
		await page.getByTestId("layout-submenu").hover();
		await page.getByRole("menuitem", { name: "two-cols", exact: true }).click();
		await waitCount(original.length + 1);
		const meta = await row(1).locator(".meta").innerText();
		assert(meta === "two-cols", `layout of the new slide: ${meta}`);
		assert((await saved()).includes("---\nlayout: two-cols\n---\n\n# Left\n\n::right::"), "frontmatter and slots written");
		await undo();
		await waitCount(original.length);
	});

	await check("hide and unhide take a slide out of the numbering", async () => {
		await menuOn(1, "Hide");
		await page.waitForFunction(() => document.querySelectorAll('[data-testid="outline"] .item')[1]?.classList.contains("hidden"));
		assert((await page.getByTestId("slide-counter").innerText()).endsWith(String(original.length - 1).padStart(2, "0")), "one fewer numbered slide");
		await menuOn(1, "Unhide");
		await page.waitForFunction(() => !document.querySelectorAll('[data-testid="outline"] .item')[1]?.classList.contains("hidden"));
		assert(!(await saved()).includes("hide: true"), "hide removed again");
	});

	await check("keyboard: Alt+↓ moves a slide, Space and arrows reorder it", async () => {
		await row(1).focus();
		await page.keyboard.press("Alt+ArrowDown");
		await waitTitle(2, original[1]);
		const focused = await page.evaluate(() => document.activeElement?.querySelector(".title")?.textContent);
		assert(focused === original[1], `focus follows the moved slide: ${focused}`);
		await page.keyboard.press("Space");
		await page.keyboard.press("ArrowUp");
		await page.keyboard.press("Space");
		await waitTitle(1, original[1]);
		assert(JSON.stringify(await titles()) === JSON.stringify(original), `back in order: ${JSON.stringify(await titles())}`);
	});

	// Every animation frame, note the outline's order, so a drop that flashes the old order shows up.
	const recordOrders = () =>
		page.evaluate(() => {
			window.__orders = [];
			const tick = () => {
				const order = [...document.querySelectorAll('[data-testid="outline"] .item .title')].map((e) => e.textContent).join("|");
				if (window.__orders.at(-1) !== order) window.__orders.push(order);
				window.__ordersRaf = requestAnimationFrame(tick);
			};
			tick();
		});
	const stopOrders = () => page.evaluate(() => (cancelAnimationFrame(window.__ordersRaf), window.__orders));

	await check("dragging a slide in the outline reorders slides.md, without flashing the old order", async () => {
		const a = await row(1).boundingBox();
		const b = await row(3).boundingBox();
		await recordOrders();
		await page.mouse.move(a.x + 40, a.y + a.height / 2);
		await page.mouse.down();
		await page.mouse.move(a.x + 40, a.y + a.height, { steps: 4 });
		await page.mouse.move(b.x + 40, b.y + b.height / 2 + 6, { steps: 10 });
		// A copy follows the pointer above the page; the row stays in the list as the drop placeholder.
		const during = await page.evaluate(() => ({
			copy: document.querySelector("[data-drag-preview]")?.querySelector(".title")?.textContent,
			placeholder: [...document.querySelectorAll('[data-testid="outline"] .item')].findIndex((e) => e.hasAttribute("data-dragging")),
		}));
		assert(during.copy === original[1], `dragged copy: ${during.copy}`);
		assert(during.placeholder === 3, `placeholder at ${during.placeholder}, expected 3`);
		await page.mouse.up();
		await waitTitle(3, original[1]);
		await page.waitForTimeout(300);
		const orders = (await stopOrders()).map((o) => o.split("|").indexOf(original[1]));
		// The dragged slide only ever moves down: 1, 2, 3 and never back once dropped.
		assert(
			orders.every((pos, i) => i === 0 || pos > orders[i - 1]),
			`positions of the dragged slide over time: ${orders.join(", ")}`,
		);
		assert(!(await page.locator("[data-drag-preview]").count()), "the copy is gone after the drop");
		const doc = await saved();
		assert(doc.indexOf(`# ${original[2]}`) < doc.indexOf(`# ${original[1]}`), "slides.md follows the outline");
		await undo();
		await waitTitle(1, original[1]);
	});

	await check("a tiny wobble on press selects instead of dragging", async () => {
		// Let the editor's cursor, moved by the last undo, finish steering the preview.
		await page.waitForTimeout(500);
		const a = await row(2).boundingBox();
		await page.mouse.move(a.x + 40, a.y + a.height / 2);
		await page.mouse.down();
		await page.mouse.move(a.x + 42, a.y + a.height / 2 + 2, { steps: 2 });
		assert(!(await page.locator("[data-drag-preview]").count()), "a 2px move shouldn't start a drag");
		await page.mouse.up();
		await page
			.waitForFunction(() => document.querySelectorAll('[data-testid="outline"] .item')[2]?.hasAttribute("data-selected"), null, { timeout: 2000 })
			.catch(async () => {
				const state = await page.evaluate(() => [...document.querySelectorAll('[data-testid="outline"] .item')].map((e) => `${e.querySelector(".title").textContent}${e.hasAttribute("data-selected") ? "*" : ""}${e.hasAttribute("data-dragging") ? "D" : ""}`));
				throw new Error(`row 3 should be selected: ${state.join(", ")} / ${await page.getByTestId("slide-counter").innerText()}`);
			});
		assert(JSON.stringify(await titles()) === JSON.stringify(original), "order unchanged");
	});

	await check("dragging in a long outline scrolls it near the edge and drops in the scrolled place", async () => {
		await page.locator(".cm-content").click();
		await page.keyboard.press("Control+End");
		let extra = "";
		for (let i = 0; i < 40; i++) extra += `\n\n---\n\n# Extra ${i}\n`;
		await page.keyboard.insertText(extra);
		await waitCount(original.length + 40);
		const scroller = page.locator(".outline-scroll");
		await scroller.evaluate((el) => (el.scrollTop = 0));
		const box = await scroller.boundingBox();
		const a = await row(1).boundingBox();
		await recordOrders();
		await page.mouse.move(a.x + 40, a.y + a.height / 2);
		await page.mouse.down();
		// Right at the bottom edge, where the console's resize handle used to swallow the pointer.
		await page.mouse.move(a.x + 40, box.y + box.height - 3, { steps: 20 });
		await page.waitForFunction(() => document.querySelector(".outline-scroll").scrollTop > 200, null, { timeout: 3000 });
		// Back out of the edge so scrolling stops, then drop.
		await page.mouse.move(a.x + 40, box.y + box.height / 2, { steps: 10 });
		await page.waitForTimeout(100);
		const target = await page.evaluate(() => [...document.querySelectorAll('[data-testid="outline"] .item')].findIndex((e) => e.hasAttribute("data-dragging")));
		assert(target > 10, `placeholder after scrolling: ${target}`);
		await page.evaluate(() => (window.__orders = window.__orders.slice(-1)));
		await page.mouse.up();
		await waitTitle(target, original[1]);
		await page.waitForTimeout(300);
		const positions = (await stopOrders()).map((o) => o.split("|").indexOf(original[1]));
		assert(
			positions.every((p) => p === target),
			`the dropped slide should stay at ${target}: ${positions.join(", ")}`,
		);
		await undo();
		await waitTitle(1, original[1]);
		await undo();
		await waitCount(original.length);
	});

	await check("slide properties panel writes layout, class and notes", async () => {
		await page.locator('[data-testid="outline"] .item[data-no="2"]').click();
		await page.waitForTimeout(100);
		await page.getByTestId("status-layout").click();
		const panel = page.getByTestId("slide-properties");
		await panel.waitFor();
		await page.getByTestId("prop-class").fill("text-center");
		await page.getByTestId("prop-class").press("Enter");
		await page.getByTestId("prop-layout").fill("center");
		await page.getByTestId("prop-layout").press("Tab");
		await page.getByTestId("prop-clicks").fill("4");
		await page.getByTestId("prop-clicks").press("Enter");
		await page.waitForFunction(() => /\nclicks: 4\n/.test(localStorage.getItem("unslidev:slides.md") ?? ""), null, { timeout: 3000 }).catch(() => {
			throw new Error("typing 4 and Enter in Clicks didn't write clicks: 4");
		});
		await page.getByTestId("prop-clicks").press("ArrowUp");
		await page.waitForFunction(() => /\nclicks: 5\n/.test(localStorage.getItem("unslidev:slides.md") ?? ""), null, { timeout: 3000 });
		await page.getByTestId("prop-clicks").fill("");
		await page.getByTestId("prop-clicks").press("Enter");
		await page.waitForFunction(() => !/\nclicks:/.test(localStorage.getItem("unslidev:slides.md") ?? ""), null, { timeout: 3000 });
		await page.getByTestId("prop-notes").fill("Remember to smile");
		await page.getByTestId("prop-notes").press("Tab");
		await page.waitForFunction(() => (localStorage.getItem("unslidev:slides.md") ?? "").includes("<!--\nRemember to smile\n-->"), null, { timeout: 3000 });
		const doc = await saved();
		assert(
			doc.includes("---\nclass: text-center\nlayout: center\n---"),
			`frontmatter written: ${doc.slice(doc.indexOf("class:") - 40, doc.indexOf("class:") + 60)}`,
		);
		assert((await row(1).locator(".meta").innerText()) === "center", "outline shows the new layout");
		await page.waitForTimeout(300);
		await page.screenshot({ path: shot("desktop-properties") });
		await page.getByRole("button", { name: "Close slide properties" }).click();
		await panel.waitFor({ state: "detached" });
		// class, layout, clicks 4, 5 and cleared, notes: one undo step each.
		for (let i = 0; i < 6; i++) await undo();
		await page.waitForFunction(() => !(localStorage.getItem("unslidev:slides.md") ?? "").includes("Remember to smile"), null, { timeout: 3000 });
		assert(!(await saved()).includes("---\nclass: text-center\nlayout: center"), "undo took back every property edit");
	});

	await check("deck settings write the headmatter as one undoable edit", async () => {
		const before = await saved();
		await page.keyboard.press("Control+k");
		await page.keyboard.type("deck settings");
		await page.keyboard.press("Enter");
		await page.getByTestId("deck-settings").waitFor();
		await page.getByTestId("deck-title").fill("E2E deck");
		await page.getByTestId("deck-theme").fill("seriph");
		await page.getByTestId("deck-theme").press("Escape");
		await page.getByTestId("deck-line-numbers").click();
		await page.waitForTimeout(200);
		await page.screenshot({ path: shot("desktop-deck-settings") });
		await page.getByTestId("deck-save").click();
		await page.getByTestId("deck-settings").waitFor({ state: "detached" });
		const doc = await saved();
		const head = doc.slice(0, doc.indexOf("\n---", 4));
		assert(head.includes("theme: seriph") && head.includes("title: E2E deck") && head.includes("lineNumbers: true"), `headmatter: ${head}`);
		await undo();
		await page.waitForFunction((b) => localStorage.getItem("unslidev:slides.md") === b, before, { timeout: 3000 });
	});

	await check("preview steps clicks, switches the slides to dark and opens /export", async () => {
		// The mock deck has no clicks: give its nav some, the way Slidev reports them.
		await page.evaluate(() => {
			const w = document.querySelector('[data-testid="preview-frame"]').contentWindow;
			const nav = w.__slidev__.nav;
			let clicks = 0;
			w.__slidev__.nav = {
				go: nav.go,
				get currentSlideNo() {
					return nav.currentSlideNo;
				},
				get total() {
					return nav.total;
				},
				get clicks() {
					return clicks;
				},
				clicksTotal: 3,
				next: () => clicks++,
				prev: () => clicks--,
			};
			w.__colorMessages = [];
			w.addEventListener("message", (e) => e.data?.type === "color-schema" && w.__colorMessages.push(e.data.color));
		});
		await page.getByTestId("click-next").click();
		await page.getByTestId("click-next").click();
		await page.waitForFunction(() => document.querySelector('[data-testid="click-counter"]')?.textContent === "click 2/3", null, { timeout: 3000 });
		await page.getByTestId("click-prev").click();
		await page.waitForFunction(() => document.querySelector('[data-testid="click-counter"]')?.textContent === "click 1/3", null, { timeout: 3000 });
		await page.getByTestId("slide-dark").click();
		await page.waitForFunction(() => document.querySelector('[data-testid="preview-frame"]').contentWindow.__colorMessages?.[0] === "dark", null, {
			timeout: 3000,
		});
		const allow = await page.getByTestId("preview-frame").getAttribute("allow");
		for (const f of ["camera", "microphone", "display-capture", "fullscreen"]) assert(allow.includes(f), `iframe allow: ${allow}`);
		const [popup] = await Promise.all([page.waitForEvent("popup"), page.getByTestId("export").click()]);
		await popup.waitForLoadState();
		const path = await popup.evaluate(() => D.path);
		assert(path === "/export", `export path: ${path}`);
		await popup.close();
	});

	await check("palette snippets insert a Mermaid block at the cursor", async () => {
		await page.locator(".cm-content").click();
		await page.keyboard.press("Control+End");
		await page.keyboard.press("Control+k");
		await page.keyboard.type("mermaid");
		await page.keyboard.press("Enter");
		await page.waitForFunction(() => (localStorage.getItem("unslidev:slides.md") ?? "").includes("```mermaid\ngraph LR"), null, { timeout: 3000 });
		await page.keyboard.type("Start");
		assert((await saved()).includes("A[StartIdea]"), "cursor lands inside the snippet");
		await undo();
		await undo();
		await page.waitForFunction(() => !(localStorage.getItem("unslidev:slides.md") ?? "").includes("```mermaid"), null, { timeout: 3000 });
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

	await check("Add slide while Foo.vue's tab is active lands in slides.md, and Ctrl+Z takes it back there", async () => {
		assert((await activeTab()) === "components/Foo.vue", "Foo.vue is the active tab");
		const foo = await mockFile("components/Foo.vue");
		await page.getByTestId("rail-outline").click();
		const n = await page.locator('[data-testid="outline"] .item').count();
		await page.getByTestId("add-slide").click();
		await page.waitForFunction((n) => document.querySelectorAll('[data-testid="outline"] .item').length === n + 1, n, { timeout: 3000 });
		await page.waitForFunction(() => document.querySelector(".cm-content")?.getAttribute("aria-label") === "slides.md", null, { timeout: 3000 });
		assert((await activeTab()) === "slides.md", "the slides.md tab is active");
		await page.waitForFunction(() => new TextDecoder().decode(window.__mockFs.get("slides.md") ?? new Uint8Array()).includes("# New slide"), null, { timeout: 5000 });
		assert((await saved()).includes("# New slide"), "the new slide is stored in slides.md");
		assert((await mockFile("components/Foo.vue")) === foo, "Foo.vue is untouched");
		await page.keyboard.press("Control+z");
		await page.waitForFunction((n) => document.querySelectorAll('[data-testid="outline"] .item').length === n, n, { timeout: 3000 });
		assert(!(await saved()).includes("# New slide"), "undo removed it from slides.md");
		await page.locator('[data-testid="file-tabs"] [data-path="components/Foo.vue"]').click();
		await page.waitForFunction(() => document.querySelector(".cm-content")?.textContent?.includes("Hello Foo"));
		await page.getByTestId("rail-files").click();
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

// ---------------------------------------------------------------- decks from elsewhere
{
	const { context, page } = await openPage({ width: 1440, height: 900 });
	await page.locator(".cm-content").waitFor();
	const titles = () => page.locator('[data-testid="outline"] .item .title').allInnerTexts();
	const saved = () => savedDeck(page);
	const row = (i) => page.locator('[data-testid="outline"] .item').nth(i);
	async function open(deck) {
		await storeDeck(page, deck);
		await page.reload();
		await page.locator(".cm-content").waitFor();
	}
	async function properties(i) {
		await row(i).click();
		await page.waitForTimeout(100);
		await page.keyboard.press("Alt+Enter");
		await page.getByTestId("slide-properties").waitFor();
	}
	async function closeProperties() {
		await page.getByRole("button", { name: "Close slide properties" }).click();
		await page.getByTestId("slide-properties").waitFor({ state: "detached" });
	}

	await check("a CRLF deck: Add right after loading inserts whole slides", async () => {
		await open("# First\r\n\r\n---\r\n\r\n# Second\r\n");
		await page.getByTestId("add-slide").click();
		await page.waitForFunction(() => document.querySelectorAll('[data-testid="outline"] .item').length === 3, null, { timeout: 3000 });
		const t = await titles();
		assert(JSON.stringify(t) === JSON.stringify(["First", "New slide", "Second"]), `titles: ${JSON.stringify(t)}`);
		const doc = await saved();
		assert(doc.split("\n").includes("# Second"), `"# Second" kept whole: ${JSON.stringify(doc)}`);
	});

	await check("moving one of two identical slides keeps focus on the moved one", async () => {
		await open("# Same\n\n---\n\n# Same\n\n---\n\n# Other\n");
		await row(0).focus();
		const key = await row(0).getAttribute("data-key");
		await page.keyboard.press("Alt+ArrowDown");
		await page.waitForFunction((k) => document.querySelector(`[data-testid="outline"] [data-key="${k}"]`)?.dataset.index === "1", key, { timeout: 3000 }).catch(async () => {
			throw new Error(`the moved row should be second: ${await page.locator('[data-testid="outline"] .item').evaluateAll((els) => els.map((e) => e.dataset.key).join(","))}`);
		});
		const focused = await page.evaluate(() => ({ key: document.activeElement?.dataset.key, index: document.activeElement?.dataset.index }));
		assert(focused.key === key && focused.index === "1", `focus after the move: ${JSON.stringify(focused)} (moved ${key})`);
		await page.keyboard.press("Alt+ArrowDown");
		await page.waitForTimeout(150);
		const again = await page.evaluate(() => document.activeElement?.dataset.index);
		assert(again === "2", `focus follows a second move: ${again}`);
		assert(JSON.stringify(await titles()) === JSON.stringify(["Same", "Other", "Same"]), `order: ${JSON.stringify(await titles())}`);
	});

	await check("after moving one of two identical slides, Properties edits the moved one", async () => {
		await open("# Same\n\n---\n\n# Same\n\n---\n\n# Other\n");
		await row(0).click();
		await page.waitForTimeout(100);
		await row(0).focus();
		await page.keyboard.press("Alt+ArrowDown");
		await page.waitForTimeout(150);
		await page.keyboard.press("Alt+Enter");
		await page.getByTestId("slide-properties").waitFor();
		await page.getByTestId("prop-clicks").fill("2");
		await page.getByTestId("prop-clicks").press("Enter");
		await page.waitForFunction(() => (localStorage.getItem("unslidev:slides.md") ?? "").includes("clicks: 2"), null, { timeout: 3000 });
		const doc = await saved();
		assert(doc === "# Same\n\n---\nclicks: 2\n---\n\n# Same\n\n---\n\n# Other\n", `clicks should land on the second slide: ${JSON.stringify(doc)}`);
		await closeProperties();
	});

	await check("the status bar opens Properties for the slide the preview shows, not the editor's", async () => {
		await open("# A\n\n---\nlayout: center\n---\n\n# B\n\n---\nlayout: end\n---\n\n# C\n");
		await page.waitForFunction(() => document.querySelector('[data-testid="status-phase"]')?.textContent === "Ready", null, { timeout: 15000 });
		await row(0).click();
		await page.waitForTimeout(400);
		const next = page.getByRole("button", { name: "Next slide", exact: true });
		await next.click();
		await next.click();
		await page.waitForFunction(() => document.querySelector('[data-testid="slide-counter"]')?.textContent?.startsWith("03 /"), null, { timeout: 3000 });
		const label = await page.getByTestId("status-layout").innerText();
		assert(label.includes("end"), `status label: ${label}`);
		await page.getByTestId("status-layout").click();
		await page.getByTestId("slide-properties").waitFor();
		const layout = await page.getByTestId("prop-layout").inputValue();
		assert(layout === "end", `Properties should show slide 3 (layout end): ${JSON.stringify(layout)}`);
		await closeProperties();
	});

	await check("Add refuses while the headmatter has no closing ---, and leaves the text alone", async () => {
		const deck = "---\ntitle: Deck\n# One\n";
		await open(deck);
		await page.getByTestId("add-slide").click();
		await page.locator(".toasts").getByText("Couldn't change the slides").waitFor({ timeout: 3000 });
		await page.waitForTimeout(700);
		assert((await saved()) === deck, `slides.md changed: ${JSON.stringify(await saved())}`);
	});

	await check("hidden state follows Slidev: disabled: true and hide: \"false\" are hidden", async () => {
		await open('# A\n\n---\ndisabled: true\n---\n\n# B\n\n---\nhide: "false"\n---\n\n# C\n\n---\n\n# D <!-- say D -->\n');
		const hidden = await page.locator('[data-testid="outline"] .item').evaluateAll((els) => els.map((e) => e.classList.contains("hidden")));
		assert(JSON.stringify(hidden) === JSON.stringify([false, true, true, false]), `hidden rows: ${JSON.stringify(hidden)}`);
		assert((await row(3).locator(".slide-no").innerText()) === "02", "D is the second numbered slide");
		await properties(1);
		const checked = await page.getByTestId("prop-hide").getAttribute("aria-checked");
		assert(checked === "true", `drawer's hide switch for disabled: true: ${checked}`);
		await closeProperties();
		await properties(3);
		const notes = await page.getByTestId("prop-notes").inputValue();
		assert(notes === "say D", `inline notes in the drawer: ${JSON.stringify(notes)}`);
		await page.getByTestId("prop-notes").fill("say D louder");
		await page.getByTestId("prop-notes").press("Tab");
		await page.waitForFunction(() => (localStorage.getItem("unslidev:slides.md") ?? "").includes("# D <!-- say D louder -->"), null, { timeout: 3000 });
		assert(((await saved()).match(/<!--/g) ?? []).length === 1, `one comment: ${await saved()}`);
		await closeProperties();
	});

	await check("deck settings patch nested keys and keep text as text", async () => {
		await open("---\nfonts:\n  sans: Inter\n  provider: none\n  local: Inter\ndrawings:\n  persist: .slidev/custom\n---\n\n# A\n");
		await page.getByTestId("deck-settings-button").click();
		await page.getByTestId("deck-settings").waitFor();
		await page.getByTestId("deck-font-sans").fill("Roboto");
		await page.getByTestId("deck-title").fill("123");
		await page.getByTestId("deck-drawings").click();
		await page.getByTestId("deck-save").click();
		await page.getByTestId("deck-settings").waitFor({ state: "detached" });
		const doc = await saved();
		for (const want of ["  sans: Roboto", "  provider: none", "  local: Inter", "  persist: .slidev/custom", "  enabled: false", 'title: "123"'])
			assert(doc.includes(want), `headmatter should have ${JSON.stringify(want)}: ${doc}`);
	});

	await check("the dark toggle is off when the deck sets colorSchema", async () => {
		await open("---\ncolorSchema: light\n---\n\n# A\n");
		await page.waitForFunction(() => document.querySelector('[data-testid="status-phase"]')?.textContent === "Ready", null, { timeout: 15000 });
		const toggle = page.getByTestId("slide-dark");
		const disabled = await toggle.evaluate((el) => el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true" || el.hasAttribute("data-disabled"));
		assert(disabled, "dark toggle should be disabled");
	});
	await check("the dark toggle is off when config.colorSchema forces a scheme", async () => {
		await open("---\nconfig:\n  colorSchema: dark\n---\n\n# A\n");
		await page.waitForFunction(() => document.querySelector('[data-testid="status-phase"]')?.textContent === "Ready", null, { timeout: 15000 });
		const toggle = page.getByTestId("slide-dark");
		const state = await toggle.evaluate((el) => ({
			disabled: el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true" || el.hasAttribute("data-disabled"),
			title: el.getAttribute("title"),
		}));
		assert(state.disabled, "dark toggle should be disabled");
		assert(state.title?.includes("dark"), `toggle title: ${state.title}`);
	});
	await check("deck settings read config.colorSchema and keep it from coming back", async () => {
		await open("---\ncolorSchema: light\nconfig:\n  colorSchema: dark\n---\n\n# A\n");
		await page.getByTestId("deck-settings-button").click();
		await page.getByTestId("deck-settings").waitFor();
		const scheme = page.getByTestId("deck-color");
		assert((await scheme.innerText()).includes("Always light"), `scheme shown: ${await scheme.innerText()}`);
		await scheme.click();
		await page.getByRole("option", { name: "Follow the viewer" }).click();
		await page.getByTestId("deck-save").click();
		await page.getByTestId("deck-settings").waitFor({ state: "detached" });
		const doc = await saved();
		assert(doc.startsWith("---\ncolorSchema: auto\nconfig:\n  colorSchema: dark\n---"), `headmatter: ${JSON.stringify(doc)}`);
		await open("---\nconfig:\n  colorSchema: dark\n---\n\n# A\n");
		await page.getByTestId("deck-settings-button").click();
		await page.getByTestId("deck-settings").waitFor();
		assert((await scheme.innerText()).includes("Always dark"), `nested scheme shown: ${await scheme.innerText()}`);
		await page.keyboard.press("Escape");
		await page.getByTestId("deck-settings").waitFor({ state: "detached" });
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

// ---------------------------------------------------------------- review fixes (#8)
const storedFile = (page, path) => page.evaluate((p) => new Promise((resolve, reject) => {
	const req = indexedDB.open("unslidev-projects", 1);
	req.onerror = () => reject(req.error);
	req.onsuccess = () => {
		const r = req.result.transaction("files").objectStore("files").get(p);
		r.onsuccess = () => { resolve(r.result ? [...r.result.bytes] : null); req.result.close(); };
		r.onerror = () => reject(r.error);
	};
}), path);
const putStored = (page, path, bytes) => page.evaluate(({ p, b }) => new Promise((resolve, reject) => {
	const req = indexedDB.open("unslidev-projects", 1);
	req.onsuccess = () => {
		const t = req.result.transaction("files", "readwrite");
		t.objectStore("files").put({ path: p, bytes: new Uint8Array(b), hash: "", mtime: Date.now() });
		t.oncomplete = () => { req.result.close(); resolve(); };
		t.onerror = () => reject(t.error);
	};
}), { p: path, b: bytes });

{
	const { context, page } = await storePage();
	const latin1 = [...new TextEncoder().encode("---\ntitle: Caf"), 0xe9, ...new TextEncoder().encode("\n---\n\n# Caf"), 0xe9, 0x0a];
	await check("a read-only slides.md: slide actions are off and never write the hidden editor's text", async () => {
		await readyIn(page);
		await putStored(page, "slides.md", latin1);
		await page.reload();
		await readyIn(page);
		await page.getByTestId("binary-view").waitFor();
		await page.getByTestId("rail-outline").click();
		assert((await page.getByTestId("add-slide").getAttribute("aria-disabled")) === "true", "Add slide is enabled");
		await page.getByTestId("add-slide").click({ force: true });
		await page.keyboard.press("Control+Enter");
		await page.keyboard.press("Control+Shift+D");
		await page.waitForTimeout(800);
		const stored = await storedFile(page, "slides.md");
		assert(JSON.stringify(stored) === JSON.stringify(latin1), `the store has ${new TextDecoder().decode(new Uint8Array(stored ?? []))}`);
		const guest = await page.evaluate(() => [...(window.__mockFs.get("slides.md") ?? [])]);
		assert(JSON.stringify(guest) === JSON.stringify(latin1), `the guest has ${new TextDecoder().decode(new Uint8Array(guest))}`);
	});
	await context.close();
}

{
	// SHA-256 slowed down: the store can't commit before the reload starts.
	const { context, page } = await storePage({ slowDigestMs: 400 });
	await check("refreshing right after typing keeps the edit (slides.md and another file)", async () => {
		await readyIn(page);
		await newFile(page, "notes.txt");
		await page.keyboard.insertText("first");
		await page.waitForFunction(() => new TextDecoder().decode(window.__mockFs.get("notes.txt") ?? new Uint8Array()) === "first", null, { timeout: 5000 });
		await page.waitForTimeout(1500);
		await page.keyboard.insertText(" NOTES-FAST");
		await page.locator('[data-testid="file-tabs"] [data-path="slides.md"]').click();
		await page.locator(".cm-content").click();
		await page.keyboard.press("Control+Home");
		await page.keyboard.insertText("FAST-MARKER\n");
		await page.reload();
		await page.locator(".cm-content").waitFor();
		await page.waitForFunction(() => document.querySelector(".cm-content")?.textContent?.includes("FAST-MARKER"), null, { timeout: 3000 });
		await page.locator('[data-testid="file-tree"] [data-path="notes.txt"] .row').first().click();
		await page.waitForFunction(() => document.querySelector(".cm-content")?.textContent === "first NOTES-FAST", null, { timeout: 3000 });
		// And it reaches the store, so the draft isn't needed again.
		await page.waitForTimeout(1500);
		const stored = new TextDecoder().decode(new Uint8Array((await storedFile(page, "slides.md")) ?? []));
		assert(stored.startsWith("FAST-MARKER\n"), `the store has ${JSON.stringify(stored.slice(0, 40))}`);
	});
	await check("an older draft doesn't win over what the store has", async () => {
		await page.evaluate(() => localStorage.setItem("unslidev:drafts", JSON.stringify({ savedAt: 1, files: { "slides.md": { text: "# Stale draft\n", mtime: 1 } }, gone: ["notes.txt"] })));
		await page.reload();
		await page.locator(".cm-content").waitFor();
		await page.waitForTimeout(300);
		const text = await page.locator(".cm-content").innerText();
		assert(text.includes("FAST-MARKER") && !text.includes("Stale draft"), `the editor shows ${JSON.stringify(text.slice(0, 60))}`);
		assert(await page.locator('[data-testid="file-tree"] [data-path="notes.txt"]').count(), "the stale draft deleted notes.txt");
	});
	await context.close();
}

{
	const { context, page } = await storePage();
	const enc = (t) => new TextEncoder().encode(t);
	await check("Slidev's folders can't become files: create, rename and import refuse", async () => {
		await readyIn(page);
		await page.getByRole("button", { name: "New file", exact: true }).click();
		await page.getByTestId("prompt-input").fill("components");
		await page.getByTestId("prompt-confirm").click();
		await page.getByText(/components is a folder Slidev uses/).first().waitFor({ timeout: 5000 });
		await page.keyboard.press("Escape");
		await page.locator(".prompt-dialog").waitFor({ state: "detached" });
		await newFile(page, "notes.txt");
		await treeAction(page, "notes.txt", "Rename…");
		await page.getByTestId("prompt-input").fill("layouts");
		await page.getByTestId("prompt-confirm").click();
		await page.getByText(/layouts is a folder Slidev uses/).first().waitFor({ timeout: 5000 });
		await page.keyboard.press("Escape");
		await page.locator(".prompt-dialog").waitFor({ state: "detached" });
		await page.locator('[aria-label="Import a project zip"] input[type=file]').setInputFiles({ name: "deck.zip", mimeType: "application/zip", buffer: Buffer.from(zipSync({ "slides.md": enc("# A\n"), styles: enc("x") })) });
		await page.getByText(/styles is a folder Slidev uses/).first().waitFor({ timeout: 5000 });
		assert(!(await page.getByRole("alertdialog").count()), "the import was offered");
		assert(!(await page.evaluate(() => window.__mockFs.has("components") || window.__mockFs.has("layouts") || window.__mockFs.has("styles"))), "the guest got a reserved name as a file");
		// A file inside the folder, or a same-named file deeper down, is fine.
		await newFile(page, "pages/components");
	});

	await check("a CRLF file changed in the guest isn't echoed back as LF", async () => {
		await newFile(page, "crlf.txt");
		await page.waitForFunction(() => window.__mockFs.has("crlf.txt"));
		const writes = await page.evaluate(() => window.__mockWrites);
		await page.evaluate(() => window.__mockGuestWrite("crlf.txt", "one\r\ntwo\r\n"));
		await page.waitForFunction(() => document.querySelector(".cm-content")?.textContent?.includes("two"), null, { timeout: 3000 });
		await page.waitForTimeout(1200);
		const guest = await page.evaluate(() => new TextDecoder().decode(window.__mockFs.get("crlf.txt")));
		assert(guest === "one\r\ntwo\r\n", `the guest has ${JSON.stringify(guest)}`);
		const stored = new TextDecoder().decode(new Uint8Array((await storedFile(page, "crlf.txt")) ?? []));
		assert(stored === "one\r\ntwo\r\n", `the store has ${JSON.stringify(stored)}`);
		assert((await page.evaluate(() => window.__mockWrites)) === writes, "slides.md was written");
		assert(!(await page.getByTestId("sync-state").innerText()).includes("Editing"), "the change counts as an edit");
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
