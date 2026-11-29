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

	// ------------------------------------------------ slide operations
	const titles = () => page.locator('[data-testid="outline"] .item .title').allInnerTexts();
	const saved = () => page.evaluate(() => localStorage.getItem("unslidev:slides.md") ?? "");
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
	const saved = () => page.evaluate(() => localStorage.getItem("unslidev:slides.md") ?? "");
	const row = (i) => page.locator('[data-testid="outline"] .item').nth(i);
	async function open(deck) {
		await page.evaluate((d) => localStorage.setItem("unslidev:slides.md", d), deck);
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
