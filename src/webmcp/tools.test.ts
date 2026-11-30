import { describe, expect, test } from "vitest";
import { parseSlides } from "../ui/slides.ts";
import { REFERENCES } from "./skill.ts";
import { deckTools, setSlideContent, type DeckHost } from "./tools.ts";

const DECK = `---
theme: seriph
title: Talk
---

# Cover

---
layout: two-cols
---

# Two

left

::right::

right

<!--
say hi
-->

---

# Three
`;

function fakeHost(files: Record<string, string> = {}) {
	const state = { files: new Map(Object.entries({ "slides.md": DECK, ...files })), shown: 1, asked: [] as string[], answer: true, writes: 0 };
	const host: DeckHost = {
		paths: () => [...state.files.keys()].sort(),
		text: (p) => state.files.get(p) ?? null,
		writeDeck: (next) => {
			state.writes++;
			state.files.set("slides.md", next);
		},
		writeFile: async (p, t) => void state.files.set(p, t),
		removeFile: async (p) => void state.files.delete(p),
		goTo: (no) => void (state.shown = no),
		current: () => state.shown,
		status: () => ({ vm: "ready", ready: true, sync: "synced" }),
		log: () => ["a", "b", "c"],
		confirm: async (title) => (state.asked.push(title), state.answer),
		capture: async (no, clicks) => ({ png: "iVBOR", width: 1280, height: 720, no: no ?? state.shown, clicks: clicks ?? 0, clicksTotal: 2 }),
	};
	const tools = Object.fromEntries(deckTools(host).map((t) => [t.name, t]));
	const call = (name: string, input: Record<string, unknown> = {}) => tools[name]!.execute(input);
	return { state, call, tools: Object.values(tools), deck: () => state.files.get("slides.md")! };
}

describe("deck tools", () => {
	test("every tool has a schema the agent can read", () => {
		for (const t of fakeHost().tools) {
			expect(t.name).toMatch(/^[a-z_]+$/);
			expect(t.description.length).toBeGreaterThan(20);
			expect(t.inputSchema.type).toBe("object");
		}
	});

	test("the skill: overview with unslidev's notes, and each reference", async () => {
		const { call } = fakeHost();
		const overview = (await call("get_slidev_skill")) as string;
		expect(overview).toContain("Working on this deck (unslidev)");
		expect(overview).toContain("# Slidev - Presentation Slides for Developers");
		expect(REFERENCES).toContain("core-layouts");
		expect(await call("get_slidev_skill", { reference: "core-layouts" })).toContain("layout");
		expect(await call("get_slidev_skill", { reference: "references/core-syntax.md" })).toContain("---");
		await expect(call("get_slidev_skill", { reference: "nope" })).rejects.toThrow(/No reference named/);
	});

	test("get_deck lists the slides by position", async () => {
		const { call } = fakeHost({ "components/A.vue": "<template/>" });
		const d = (await call("get_deck")) as { headmatter: Record<string, unknown>; slides: { slide: number; title: string; layout: string | null }[]; files: string[] };
		expect(d.headmatter).toMatchObject({ theme: "seriph", title: "Talk" });
		expect(d.slides.map((s) => [s.slide, s.title, s.layout])).toEqual([
			[1, "Cover", null],
			[2, "Two", "two-cols"],
			[3, "Three", null],
		]);
		expect(d.files).toEqual(["components/A.vue", "slides.md"]);
	});

	test("get_slide gives frontmatter, content and notes", async () => {
		const { call } = fakeHost();
		const s = (await call("get_slide", { slide: 2 })) as { frontmatter: object; content: string; notes: string };
		expect(s.frontmatter).toEqual({ layout: "two-cols" });
		expect(s.content.startsWith("# Two")).toBe(true);
		expect(s.content).toContain("::right::");
		expect(s.notes).toBe("say hi");
		await expect(call("get_slide", { slide: 9 })).rejects.toThrow(/no slide 9/);
	});

	test("update_slide changes content, notes and frontmatter, and keeps the rest", async () => {
		const { call, deck } = fakeHost();
		await call("update_slide", { slide: 2, content: "# Two, again\n\nnew", notes: "new note", frontmatter: { class: "text-center" } });
		const slides = parseSlides(deck());
		expect(slides).toHaveLength(3);
		expect(slides[1]!.frontmatter).toEqual({ layout: "two-cols", class: "text-center" });
		expect(slides[1]!.title).toBe("Two, again");
		expect(deck()).toContain("new note");
		expect(deck()).not.toContain("say hi");
		expect(deck()).toContain("# Cover");
		expect(deck()).toContain("# Three");
		expect(deck().endsWith("# Three\n")).toBe(true);
	});

	test("update_slide refuses content with a separator", async () => {
		const { call, state } = fakeHost();
		await expect(call("update_slide", { slide: 3, content: "# A\n\n---\n\n# B" })).rejects.toThrow(/separator/);
		expect(state.writes).toBe(0);
	});

	test("update_slide on the first slide sets the headmatter", async () => {
		const { call, deck } = fakeHost();
		await call("update_slide", { slide: 1, frontmatter: { theme: "default", title: null } });
		expect(parseSlides(deck())[0]!.frontmatter).toEqual({ theme: "default" });
	});

	test("setSlideContent on a deck without headmatter or a final newline", () => {
		const out = setSlideContent("# One\n\n---\n\n# Two", 1, "# 2");
		expect(out).toBe("# One\n\n---\n\n# 2");
		expect(setSlideContent("# One\n\n---\n\n# Two", 0, "# 1")).toBe("# 1\n\n---\n\n# Two");
	});

	test("insert, move and remove slides", async () => {
		const { call, deck } = fakeHost();
		await call("insert_slide", { after: 3, content: "# Four", frontmatter: { layout: "end" }, notes: "bye" });
		let slides = parseSlides(deck());
		expect(slides.map((s) => s.title)).toEqual(["Cover", "Two", "Three", "Four"]);
		expect(slides[3]!.layout).toBe("end");
		expect(deck()).toContain("bye");
		await call("move_slide", { slide: 4, to: 2 });
		slides = parseSlides(deck());
		expect(slides.map((s) => s.title)).toEqual(["Cover", "Four", "Two", "Three"]);
		await call("remove_slide", { slide: 2 });
		slides = parseSlides(deck());
		expect(slides.map((s) => s.title)).toEqual(["Cover", "Two", "Three"]);
		expect(slides[0]!.frontmatter).toMatchObject({ theme: "seriph" });
		await expect(call("insert_slide", { after: 1, content: "# A\n---\n# B" })).rejects.toThrow(/splits into/);
	});

	test("edit_file replaces exact text once, or everywhere with replace_all", async () => {
		const { call, deck, state } = fakeHost({ "styles/index.css": "a { color: red }\nb { color: red }\n" });
		await call("edit_file", { path: "slides.md", old_string: "# Three", new_string: "# Third" });
		expect(deck()).toContain("# Third");
		await expect(call("edit_file", { path: "styles/index.css", old_string: "red", new_string: "blue" })).rejects.toThrow(/appears 2 times/);
		await call("edit_file", { path: "styles/index.css", old_string: "red", new_string: "blue", replace_all: true });
		expect(state.files.get("styles/index.css")).toBe("a { color: blue }\nb { color: blue }\n");
		await expect(call("edit_file", { path: "slides.md", old_string: "missing", new_string: "x" })).rejects.toThrow(/isn't in slides.md/);
		await expect(call("edit_file", { path: "nope.md", old_string: "a", new_string: "b" })).rejects.toThrow(/write_file/);
	});

	test("write_file and read_file, with paths kept in the project", async () => {
		const { call } = fakeHost();
		expect(await call("write_file", { path: "/work/components/Hi.vue", content: "<template>hi</template>" })).toEqual({ path: "components/Hi.vue", created: true });
		expect(await call("read_file", { path: "components/Hi.vue" })).toBe("<template>hi</template>");
		expect(await call("read_file")).toBe(DECK);
		await expect(call("read_file", { path: "../etc/passwd" })).rejects.toThrow(/leaves the project/);
		await expect(call("write_file", { path: "node_modules/x.js", content: "" })).rejects.toThrow(/runtime owns/);
	});

	test("delete_file asks the person", async () => {
		const { call, state } = fakeHost({ "components/A.vue": "a", "components/B.vue": "b" });
		state.answer = false;
		await expect(call("delete_file", { path: "components/A.vue" })).rejects.toThrow(/declined/);
		expect(state.files.has("components/A.vue")).toBe(true);
		state.answer = true;
		expect(await call("delete_file", { path: "components" })).toEqual({ deleted: ["components/A.vue", "components/B.vue"] });
		expect(state.asked).toHaveLength(2);
		await expect(call("delete_file", { path: "slides.md" })).rejects.toThrow(/can't be deleted/);
	});

	test("goto_slide shows a slide by its position, and skips hidden ones", async () => {
		const { call, state } = fakeHost({ "slides.md": "# A\n\n---\nhide: true\n---\n\n# B\n\n---\n\n# C\n" });
		expect(await call("goto_slide", { slide: 3 })).toEqual({ route: 2 });
		expect(state.shown).toBe(2);
		await expect(call("goto_slide", { slide: 2 })).rejects.toThrow(/hidden/);
	});

	test("screenshot_slide returns the picture with the slide it shows", async () => {
		const { call } = fakeHost({ "slides.md": "# A\n\n---\nhide: true\n---\n\n# B\n\n---\n\n# C\n" });
		expect(await call("screenshot_slide", { slide: 3, clicks: 1 })).toEqual({
			image: { mimeType: "image/png", data: "iVBOR" },
			slide: 3,
			route: 2,
			title: "C",
			clicks: 1,
			clicksTotal: 2,
			size: [1280, 720],
		});
		expect(await call("screenshot_slide")).toMatchObject({ slide: 1, route: 1, title: "A" });
		await expect(call("screenshot_slide", { slide: 2 })).rejects.toThrow(/hidden/);
	});

	test("read_console returns the end of the log", async () => {
		const { call } = fakeHost();
		expect(await call("read_console", { lines: 2 })).toMatchObject({ log: "b\nc", ready: true });
	});
});
