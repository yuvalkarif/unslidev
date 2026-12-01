// The deck's WebMCP tools (src/webmcp/) in the page, against the mock guest,
// through a stand-in document.modelContext that keeps what the page registers.
//   1. VITE_CACHE_DIR=node_modules/.vite-ui pnpm vite --port 5174 --strictPort
//   2. node test/webmcp.e2e.mjs        (UI_URL=... to point elsewhere)
import { chromium } from "playwright";

const BASE = process.env.UI_URL ?? "http://localhost:5174/";

let failures = 0;
async function check(name, fn) {
	const t0 = Date.now();
	try {
		await fn();
		console.log(`  ok    ${name} (${Date.now() - t0} ms)`);
	} catch (e) {
		failures++;
		console.log(`  FAIL  ${name}\n        ${String(e?.message ?? e).split("\n").join("\n        ")}`);
	}
}
function assert(cond, msg) {
	if (!cond) throw new Error(msg);
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
await page.addInitScript(() => {
	localStorage.clear();
	const tools = new Map();
	Object.defineProperty(document, "modelContext", {
		value: {
			registerTool(tool, { signal } = {}) {
				tools.set(tool.name, tool);
				signal?.addEventListener("abort", () => tools.delete(tool.name));
				return Promise.resolve();
			},
		},
	});
	window.__webmcp = {
		names: () => [...tools.keys()].sort(),
		schema: (name) => tools.get(name)?.inputSchema,
		call: async (name, input) => {
			try {
				return { ok: await tools.get(name).execute(input) };
			} catch (e) {
				return { error: String(e?.message ?? e) };
			}
		},
	};
});
await page.goto(new URL("?mock", BASE).href);
const call = (name, input = {}) => page.evaluate(([n, i]) => window.__webmcp.call(n, i), [name, input]);
const editorText = () => page.evaluate(() => document.querySelector(".cm-content")?.innerText ?? "");

await check("the page registers the deck's tools next to ui-sdk's", async () => {
	await page.waitForFunction(() => window.__webmcp.names().includes("get_deck"), null, { timeout: 15000 });
	const names = await page.evaluate(() => window.__webmcp.names());
	for (const n of ["get_slidev_skill", "get_deck", "get_slide", "update_slide", "insert_slide", "move_slide", "remove_slide", "goto_slide", "read_file", "edit_file", "write_file", "delete_file", "read_console", "snapshot", "act", "query"])
		assert(names.includes(n), `${n} is missing: ${names.join(", ")}`);
	const schema = await page.evaluate(() => window.__webmcp.schema("get_slidev_skill"));
	assert(schema.properties.reference.type === "string", "the skill takes a reference name");
});

await check("get_slidev_skill and get_deck read the deck", async () => {
	const skill = await call("get_slidev_skill");
	assert(skill.ok?.includes("Working on this deck (unslidev)") && skill.ok.includes("## Core References"), `skill: ${JSON.stringify(skill).slice(0, 120)}`);
	const deck = await call("get_deck");
	assert(deck.ok?.slides.length === 6, `slides: ${JSON.stringify(deck).slice(0, 200)}`);
	assert(deck.ok.slides[0].title === "Hello, unslidev", `first: ${deck.ok.slides[0].title}`);
});

await check("update_slide and insert_slide land in the editor and the outline", async () => {
	await page.waitForFunction(() => document.querySelector('[data-testid="status-phase"]')?.textContent === "Ready", null, { timeout: 15000 });
	const up = await call("update_slide", { slide: 2, content: "# Edited by the agent\n\nHello from WebMCP" });
	assert(up.ok?.changed, `update: ${JSON.stringify(up)}`);
	const ins = await call("insert_slide", { after: 2, content: "# Inserted", frontmatter: { layout: "center" } });
	assert(ins.ok?.slide?.layout === "center", `insert: ${JSON.stringify(ins)}`);
	const text = await editorText();
	assert(text.includes("Edited by the agent") && text.includes("# Inserted"), "the editor shows both edits");
	await page.waitForFunction(() => document.querySelectorAll('[data-testid="outline"] .item').length === 7, null, { timeout: 3000 });
});

await check("goto_slide moves the preview", async () => {
	const r = await call("goto_slide", { slide: 3 });
	assert(r.ok?.route === 3, `goto: ${JSON.stringify(r)}`);
	const deck = await call("get_deck");
	assert(deck.ok.currentSlide === 3, `current slide: ${deck.ok.currentSlide}`);
});

await check("an agent's edit is one undo step in the editor", async () => {
	await page.locator(".cm-content").click();
	await page.keyboard.press("Control+z");
	const after = await call("read_file");
	assert(!after.ok.includes("# Inserted"), "undo removed the inserted slide");
	assert(after.ok.includes("Edited by the agent"), "undo kept the earlier edit");
});

await check("edit_file refuses ambiguous or stale text", async () => {
	const r = await call("edit_file", { path: "slides.md", old_string: "---", new_string: "***" });
	assert(/appears \d+ times/.test(r.error ?? ""), `ambiguous: ${JSON.stringify(r)}`);
	const s = await call("edit_file", { path: "slides.md", old_string: "not in the deck", new_string: "x" });
	assert(/isn't in slides.md/.test(s.error ?? ""), `stale: ${JSON.stringify(s)}`);
});

await check("write_file creates a component and opens it; delete_file asks first", async () => {
	const w = await call("write_file", { path: "components/Hello.vue", content: "<template><b>hi</b></template>\n" });
	assert(w.ok?.created, `write: ${JSON.stringify(w)}`);
	await page.getByRole("tab", { name: "Hello.vue" }).waitFor({ timeout: 3000 });
	const del = call("delete_file", { path: "components/Hello.vue" });
	// A dialog that is closing stays in the DOM until its animation ends.
	const dialog = page.locator('[role="alertdialog"][data-open]');
	await dialog.waitFor();
	assert((await dialog.innerText()).includes("components/Hello.vue"), "the dialog names the file");
	await dialog.getByRole("button", { name: "Cancel" }).click();
	assert(/declined/.test((await del).error ?? ""), "cancel refuses the delete");
	const again = call("delete_file", { path: "components/Hello.vue" });
	await dialog.waitFor();
	await dialog.getByRole("button", { name: "Delete" }).click();
	assert((await again).ok?.deleted?.[0] === "components/Hello.vue", "delete runs once the person agrees");
	const deck = await call("get_deck");
	assert(!deck.ok.files.includes("components/Hello.vue"), `files: ${deck.ok.files.join(", ")}`);
});

await check("read_console returns the guest's log", async () => {
	const r = await call("read_console", { lines: 5 });
	assert(typeof r.ok?.log === "string" && r.ok.ready === true, `console: ${JSON.stringify(r).slice(0, 200)}`);
});

await browser.close();
if (errors.length) {
	failures++;
	console.log(`  FAIL  page errors:\n        ${errors.join("\n        ")}`);
}
console.log(failures ? `\n${failures} failing` : "\nall checks passed");
process.exit(failures ? 1 : 0);
