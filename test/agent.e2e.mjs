// A real agent edits a real deck: Claude Code (claude -p) with unslidev-mcp as
// its MCP server, and the app against the real guest in headless Chrome.
//
//   pnpm dev                     # in another shell (port 5173), or BASE=...
//   node test/agent.e2e.mjs      # CLAUDE=path/to/claude, MODEL=... to choose
//
// 1. The tab clicks Connect agent before any relay runs, and waits for one.
// 2. One session reads the skill and adds a two-column slide with notes.
// 3. Two sessions at once: one edits the cover, one writes a component and
//    uses it. The second relay joins the first one's hub.
// 4. One session takes a screenshot and says what's on the slide.
// The checks read the editor, the outline and the guest's preview, not the
// agent's own account of what it did.
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const BASE = process.env.BASE ?? "http://localhost:5173/";
const CLAUDE = process.env.CLAUDE ?? "claude";
const PORT = process.env.UNSLIDEV_MCP_PORT ?? "7330";
const out = new URL("../test-results/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const server = new URL("../mcp/server.ts", import.meta.url).pathname;
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
const shot = (page, name) => page.screenshot({ path: `${out}agent-${name}.png` });

/** One Claude Code session with only the unslidev tools; resolves with its JSON result. */
function claude(name, prompt) {
	const config = JSON.stringify({ mcpServers: { unslidev: { command: process.execPath, args: [server], env: { UNSLIDEV_MCP_PORT: PORT } } } });
	const args = ["-p", prompt, "--mcp-config", config, "--strict-mcp-config", "--allowedTools", "mcp__unslidev", "--output-format", "json"];
	if (process.env.MODEL) args.push("--model", process.env.MODEL);
	return new Promise((resolve, reject) => {
		const child = spawn(CLAUDE, args, { cwd: out, stdio: ["ignore", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (d) => (stdout += d));
		child.stderr.on("data", (d) => (stderr += d));
		child.on("error", reject);
		child.on("close", (code) => {
			try {
				const r = JSON.parse(stdout);
				log(`${name}: ${r.is_error ? "error" : "done"} in ${r.num_turns} turns, ${(r.duration_ms / 1000).toFixed(0)} s: ${String(r.result).slice(0, 300).replace(/\s+/g, " ")}`);
				resolve(r);
			} catch {
				reject(new Error(`${name} exited ${code}: ${stdout.slice(0, 500)} ${stderr.slice(0, 500)}`));
			}
		});
	});
}

const ctx = await (await chromium.launch({ channel: "chrome", headless: true })).newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
let failed = false;
const deck = () => page.evaluate(() => window.__deckTools.find((t) => t.name === "read_file").execute({}));
const frame = page.frameLocator('[data-testid="preview-frame"]');
const agentLabel = () => page.getByTestId("agent-toggle").innerText();
try {
	await page.goto(BASE);
	await page.evaluate(() => localStorage.clear());
	await page.reload();
	await page.waitForFunction(() => document.querySelector('[data-testid="status-phase"]')?.textContent === "Ready", null, { timeout: 8 * 60_000, polling: 1000 });
	await frame.locator(".slidev-page").first().waitFor({ timeout: 8 * 60_000 });
	log("guest ready");

	await page.getByTestId("agent-toggle").click();
	await page.waitForFunction(() => document.querySelector('[data-testid="agent-toggle"]')?.textContent?.includes("Waiting for agent"), null, { timeout: 10_000 });
	log(`no relay yet: "${await agentLabel()}"`);

	// ---- one session
	const before = (await deck()).split("\n---").length;
	const one = claude(
		"session 1",
		"In my unslidev deck: read the Slidev skill first. Then add a slide right after slide 2 titled 'Why unslidev', using the two-cols layout: the left column lists 'Real Slidev' and 'No install', the right column lists 'Runs in a tab' and 'Works offline'. Give it a presenter note that says 'pause here'. Then check the dev server console for errors and show the new slide in the preview.",
	);
	await page.waitForFunction(() => document.querySelector('[data-testid="agent-toggle"]')?.textContent?.includes("Agent connected"), null, { timeout: 60_000 });
	log(`relay up: "${await agentLabel()}"`);
	const r1 = await one;
	if (r1.is_error) throw new Error(`session 1 failed: ${r1.result}`);
	const md = await deck();
	const slides = await page.evaluate(() => window.__deckTools.find((t) => t.name === "get_deck").execute({}));
	const added = slides.slides.find((s) => /why unslidev/i.test(s.title ?? ""));
	if (!added) throw new Error(`no "Why unslidev" slide: ${JSON.stringify(slides.slides.map((s) => s.title))}`);
	if (added.slide !== 3) throw new Error(`"Why unslidev" is slide ${added.slide}, not 3`);
	if (added.layout !== "two-cols") throw new Error(`layout ${added.layout}`);
	if (!/pause here/i.test(md)) throw new Error("no presenter note");
	if (md.split("\n---").length <= before) throw new Error("slide count didn't grow");
	// The VM has it: its slides.md, and Slidev's own data for that slide.
	await page.waitForFunction(() => document.querySelector('[data-testid="sync-state"]')?.textContent?.includes("Synced"), null, { timeout: 60_000 });
	// Slidev in the guest takes a while to reload the deck after the write.
	let inVm;
	for (const until = Date.now() + 3 * 60_000; ; await page.waitForTimeout(3000)) {
		inVm = await page.evaluate(async (no) => {
			const g = window.__guest();
			const file = new TextDecoder().decode(await g.readFile("slides.md"));
			const json = await g.exec(`wget -qO- http://127.0.0.1:3030/__slidev/slides/${no}.json`);
			return { file, slide: JSON.parse(json.stdout || "{}") };
		}, added.route);
		if (/Why unslidev/.test(inVm.slide.title ?? "") || Date.now() > until) break;
	}
	if (!/Why unslidev/.test(inVm.file)) throw new Error("the VM's slides.md doesn't have the new slide");
	if (!/Why unslidev/.test(inVm.slide.title ?? "") || inVm.slide.frontmatter?.layout !== "two-cols") throw new Error(`Slidev's slide ${added.route}: ${JSON.stringify(inVm.slide).slice(0, 300)}`);
	log(`the VM's Slidev has slide ${added.route} "${inVm.slide.title}" (${inVm.slide.frontmatter.layout}), note: ${JSON.stringify(inVm.slide.note)}`);
	// The preview: Slidev in the slow guest can keep a slide it was compiling when the edit came (an existing
	// race, the outline's Add slide hits it too), so this one is reported, not required.
	const shown = Date.now();
	const fresh = await frame
		.locator(`.slidev-page-${added.route}`, { hasText: /Works offline/i })
		.waitFor({ state: "visible", timeout: 90_000 })
		.then(() => true, () => false);
	await page.waitForTimeout(1500);
	await shot(page, "1-two-cols");
	log(fresh ? `the preview showed it after ${((Date.now() - shown) / 1000).toFixed(0)} s` : "KNOWN BUG: the preview still shows the slide that was at this position before (Slidev HMR race in the guest)");

	// ---- two sessions at once
	const [a, b] = await Promise.all([
		claude("session 2", "In my unslidev deck, change the cover slide's main heading to 'Edited by two agents'. Keep everything else on it."),
		claude(
			"session 3",
			"In my unslidev deck, create a Vue component components/Badge.vue that renders its default slot inside a rounded pill with a green background and white text. Then add a slide at the very end titled 'Badges' that uses <Badge>agent-made</Badge>. Check the console for compile errors afterwards.",
		),
	]);
	if (a.is_error || b.is_error) throw new Error(`session 2 or 3 failed: ${a.result} / ${b.result}`);
	const md2 = await deck();
	if (!md2.includes("Edited by two agents")) throw new Error("cover heading not changed");
	if (!/<Badge>agent-made<\/Badge>/.test(md2)) throw new Error("no <Badge> slide");
	if (!/Why unslidev/i.test(md2)) throw new Error("session 2 or 3 lost session 1's slide");
	const badge = await page.evaluate(() => window.__deckTools.find((t) => t.name === "read_file").execute({ path: "components/Badge.vue" }));
	if (!/<slot/.test(badge)) throw new Error(`Badge.vue: ${badge.slice(0, 200)}`);
	const end = await page.evaluate(() => window.__deckTools.find((t) => t.name === "get_deck").execute({}));
	const last = end.slides.at(-1);
	await page.evaluate((no) => window.__deckTools.find((t) => t.name === "goto_slide").execute({ slide: no }), last.slide);
	const pill = frame.locator(`.slidev-page-${last.route}`).getByText("agent-made");
	await pill.waitFor({ state: "visible", timeout: 4 * 60_000 });
	const bg = await pill.evaluate((el) => getComputedStyle(el.closest("span,div") ?? el).backgroundColor);
	await page.waitForTimeout(1500);
	await shot(page, "2-badge");
	log(`cover edited, Badge.vue written and rendered on slide ${last.slide} (background ${bg})`);
	await page.evaluate(() => window.__deckTools.find((t) => t.name === "goto_slide").execute({ slide: 1 }));
	await frame.locator(".slidev-page-1", { hasText: "Edited by two agents" }).waitFor({ state: "visible", timeout: 4 * 60_000 });
	await page.waitForTimeout(1500);
	await shot(page, "3-cover");
	log("cover shows the new heading");

	// ---- what the agent sees
	const seen = await claude(
		"session 4",
		"In my unslidev deck, take a screenshot of the slide titled 'Badges' and tell me, in one short sentence, the background color of the pill on it and the text inside it. Answer only from the picture.",
	);
	if (seen.is_error || !/green/i.test(seen.result) || !/agent-made/i.test(seen.result)) throw new Error(`session 4 didn't see the pill: ${seen.result}`);
	log("session 4 saw the green agent-made pill in its screenshot");
	if (errors.length) log("page errors:", errors);
	log("PASS");
} catch (e) {
	failed = true;
	log("FAIL", e.message);
	const c = await page.evaluate(() => window.__deckTools.find((t) => t.name === "read_console").execute({ lines: 30 })).catch(() => null);
	if (c) log("guest console:\n" + c.log);
	await shot(page, "fail").catch(() => {});
	if (errors.length) log("page errors:", errors);
} finally {
	await ctx.close();
}
process.exit(failed ? 1 : 0);
