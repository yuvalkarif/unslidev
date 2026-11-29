import { describe, expect, it } from "vitest";
import {
	applyChange,
	deleteSlide,
	duplicateSlide,
	getFrontmatter,
	getNotes,
	insertSlide,
	moveSlide,
	reorderSlides,
	setFrontmatter,
	setHeadmatter,
	setHeadmatterMany,
	setNotes,
	toChange,
	setFrontmatterMany,
	toggleHidden,
} from "./slideOps.ts";
import { parseSlides } from "./slides.ts";

const md = (...lines: string[]) => lines.join("\n");
const titles = (text: string) => parseSlides(text).map((s) => s.title);
const lineAt = (text: string, line: number) => text.split("\n")[line];

const DECK = md(
	"---",
	"theme: default",
	"title: Demo",
	"layout: cover",
	"class: text-center",
	"---",
	"",
	"# One",
	"",
	"---",
	"",
	"# Two",
	"",
	"```md",
	"---",
	"not a separator",
	"---",
	"```",
	"",
	"---",
	"layout: center",
	"---",
	"",
	"# Three",
	"",
	"<!--",
	"Notes for three",
	"-->",
	"",
);

const PLAIN = md("# One", "", "text", "", "---", "", "# Two", "", "---", "", "# Three", "");

describe("insertSlide", () => {
	it("adds a slide after the given one and puts the cursor on its heading", () => {
		const r = insertSlide(DECK, 0);
		expect(titles(r.text)).toEqual(["One", "New slide", "Two", "Three"]);
		expect(r.index).toBe(1);
		expect(lineAt(r.text, r.line)).toBe("# New slide");
		// The code fence's "---" lines are untouched.
		expect(r.text).toContain("```md\n---\nnot a separator\n---\n```");
	});

	it("appends at the end and keeps a single trailing newline", () => {
		const r = insertSlide(DECK, 2);
		expect(titles(r.text)).toEqual(["One", "Two", "Three", "New slide"]);
		expect(r.text.endsWith("# New slide\n")).toBe(true);
		expect(r.text).toContain("-->\n\n---\n\n# New slide");
	});

	it("creates a frontmatter block for a layout", () => {
		const r = insertSlide(PLAIN, 1, { layout: "two-cols", content: "# Left\n\n::right::\n\n# Right" });
		const s = parseSlides(r.text)[2];
		expect(s.layout).toBe("two-cols");
		expect(s.title).toBe("Left");
		expect(titles(r.text)).toEqual(["One", "Two", "Left", "Three"]);
	});

	it("can put a slide first without moving the headmatter", () => {
		const r = insertSlide(DECK, -1);
		const slides = parseSlides(r.text);
		expect(slides.map((s) => s.title)).toEqual(["New slide", "One", "Two", "Three"]);
		expect(slides[0].frontmatter.theme).toBe("default");
		expect(slides[0].frontmatter.layout).toBeUndefined();
		// The old first slide keeps its own keys.
		expect(slides[1].frontmatter).toEqual({ layout: "cover", class: "text-center" });
	});

	it("works on a deck without headmatter", () => {
		const r = insertSlide(PLAIN, 0);
		expect(titles(r.text)).toEqual(["One", "New slide", "Two", "Three"]);
		expect(r.text.startsWith("# One\n")).toBe(true);
	});

	it("never turns the next line into frontmatter", () => {
		const r = insertSlide("# A", 0, { content: "plain text right away" });
		expect(parseSlides(r.text).map((s) => s.title)).toEqual(["A", "plain text right away"]);
		expect(r.text).toBe("# A\n\n---\n\nplain text right away");
	});
});

describe("duplicateSlide", () => {
	it("copies a middle slide, its frontmatter and notes included", () => {
		const r = duplicateSlide(DECK, 2);
		const slides = parseSlides(r.text);
		expect(slides.map((s) => s.title)).toEqual(["One", "Two", "Three", "Three"]);
		expect(slides[3].layout).toBe("center");
		expect(getNotes(r.text, 3)).toBe("Notes for three");
		expect(r.index).toBe(3);
	});

	it("copies the first slide without the deck's settings", () => {
		const r = duplicateSlide(DECK, 0);
		const slides = parseSlides(r.text);
		expect(slides.map((s) => s.title)).toEqual(["One", "One", "Two", "Three"]);
		expect(slides[1].frontmatter).toEqual({ layout: "cover", class: "text-center" });
		expect(slides[0].frontmatter.theme).toBe("default");
	});

	it("copies a code slide with a fenced separator", () => {
		const r = duplicateSlide(DECK, 1);
		expect(titles(r.text)).toEqual(["One", "Two", "Two", "Three"]);
		expect(r.text.match(/not a separator/g)).toHaveLength(2);
	});

	it("copies the first slide of a deck without headmatter", () => {
		const r = duplicateSlide(PLAIN, 0);
		expect(titles(r.text)).toEqual(["One", "One", "Two", "Three"]);
		expect(r.text.startsWith("# One\n\ntext\n\n---\n\n# One\n")).toBe(true);
	});
});

describe("deleteSlide", () => {
	it("removes a middle slide", () => {
		const r = deleteSlide(DECK, 1);
		expect(titles(r.text)).toEqual(["One", "Three"]);
		expect(r.text).not.toContain("not a separator");
		expect(r.index).toBe(1);
	});

	it("removes the last slide and its notes", () => {
		const r = deleteSlide(DECK, 2);
		expect(titles(r.text)).toEqual(["One", "Two"]);
		expect(r.text).not.toContain("Notes for three");
		expect(r.text.endsWith("```\n")).toBe(true);
	});

	it("keeps the deck's headmatter when the first slide goes", () => {
		const r = deleteSlide(DECK, 0);
		const slides = parseSlides(r.text);
		expect(slides.map((s) => s.title)).toEqual(["Two", "Three"]);
		expect(slides[0].frontmatter).toEqual({ theme: "default", title: "Demo" });
		expect(r.text.startsWith("---\ntheme: default\ntitle: Demo\n---\n")).toBe(true);
	});

	it("merges the next slide's frontmatter into the headmatter", () => {
		const text = md("---", "theme: seriph", "---", "# A", "", "---", "layout: center", "class: x", "---", "", "# B", "");
		const r = deleteSlide(text, 0);
		expect(parseSlides(r.text)[0].frontmatter).toEqual({ theme: "seriph", layout: "center", class: "x" });
		expect(titles(r.text)).toEqual(["B"]);
	});

	it("drops the separator when the first slide of a plain deck goes", () => {
		const r = deleteSlide(PLAIN, 0);
		expect(r.text).toBe("# Two\n\n---\n\n# Three\n");
	});

	it("leaves an empty slide (and the deck settings) when the only slide goes", () => {
		expect(deleteSlide("# Only\n", 0).text).toBe("\n");
		const r = deleteSlide(md("---", "theme: seriph", "layout: cover", "---", "# Only", ""), 0);
		expect(r.text).toBe("---\ntheme: seriph\n---\n\n");
	});
});

describe("moveSlide", () => {
	it("moves a slide down and back up to the same text", () => {
		const down = moveSlide(PLAIN, 1, 2);
		expect(titles(down.text)).toEqual(["One", "Three", "Two"]);
		expect(down.index).toBe(2);
		const up = moveSlide(down.text, 2, 1);
		expect(up.text).toBe(PLAIN);
	});

	it("moves the code slide past others with its fence intact", () => {
		const r = moveSlide(DECK, 1, 2);
		expect(titles(r.text)).toEqual(["One", "Three", "Two"]);
		expect(r.text).toContain("```md\n---\nnot a separator\n---\n```");
		expect(getNotes(r.text, 1)).toBe("Notes for three");
		expect(lineAt(r.text, r.line)).toBe("# Two");
	});

	it("moving to the top keeps the deck settings first and the slide's own keys with it", () => {
		const r = moveSlide(DECK, 2, 0);
		const slides = parseSlides(r.text);
		expect(slides.map((s) => s.title)).toEqual(["Three", "One", "Two"]);
		expect(slides[0].frontmatter).toEqual({ theme: "default", title: "Demo", layout: "center" });
		expect(slides[1].frontmatter).toEqual({ layout: "cover", class: "text-center" });
		const back = moveSlide(r.text, 0, 2);
		expect(parseSlides(back.text).map((s) => [s.title, s.frontmatter])).toEqual(parseSlides(DECK).map((s) => [s.title, s.frontmatter]));
	});

	it("moving the first slide takes its layout's props along", () => {
		const text = md("---", "theme: seriph", "layout: image", "image: /a.png", "---", "# A", "", "---", "layout: image", "image: /b.png", "---", "", "# B", "");
		const r = moveSlide(text, 0, 1);
		const [first, second] = parseSlides(r.text);
		expect(first.frontmatter).toEqual({ theme: "seriph", layout: "image", image: "/b.png" });
		expect(second.frontmatter).toEqual({ layout: "image", image: "/a.png" });
		expect(second.title).toBe("A");
	});

	it("moves the first slide of a plain deck down", () => {
		const r = moveSlide(PLAIN, 0, 1);
		expect(titles(r.text)).toEqual(["Two", "One", "Three"]);
		expect(r.text.startsWith("# Two\n")).toBe(true);
	});

	it("clamps the target and ignores no-op moves", () => {
		expect(moveSlide(PLAIN, 0, -5).text).toBe(PLAIN);
		expect(titles(moveSlide(PLAIN, 0, 99).text)).toEqual(["Two", "Three", "One"]);
	});

	it("does not split slides on --- inside an HTML comment", () => {
		const text = md("# A", "", "<!--", "---", "commented", "-->", "", "---", "", "# B", "");
		expect(titles(text)).toEqual(["A", "B"]);
		const r = moveSlide(text, 1, 0);
		expect(titles(r.text)).toEqual(["B", "A"]);
		expect(r.text).toContain("<!--\n---\ncommented\n-->");
	});
});

describe("slide identity", () => {
	it("reports where each slide came from", () => {
		expect(insertSlide(PLAIN, 0).from).toEqual([0, null, 1, 2]);
		expect(duplicateSlide(PLAIN, 2).from).toEqual([0, 1, 2, null]);
		expect(deleteSlide(PLAIN, 1).from).toEqual([0, 2]);
		expect(moveSlide(PLAIN, 0, 2).from).toEqual([1, 2, 0]);
		expect(setFrontmatter(PLAIN, 1, "class", "x").from).toBeUndefined();
	});
});

describe("reorderSlides", () => {
	it("applies a whole new order", () => {
		const r = reorderSlides(PLAIN, [2, 0, 1], 0);
		expect(titles(r.text)).toEqual(["Three", "One", "Two"]);
		expect(r.index).toBe(1);
	});
	it("rejects an order that drops a slide", () => {
		expect(() => reorderSlides(PLAIN, [0, 1, 1])).toThrow();
	});
});

describe("frontmatter", () => {
	it("adds a frontmatter block to a slide without one", () => {
		const r = setFrontmatter(PLAIN, 1, "layout", "center");
		expect(parseSlides(r.text)[1].layout).toBe("center");
		expect(r.text).toContain("---\nlayout: center\n---\n\n# Two");
	});

	it("replaces and removes keys, and drops an emptied block", () => {
		const a = setFrontmatter(DECK, 2, "layout", "end");
		expect(parseSlides(a.text)[2].layout).toBe("end");
		const b = setFrontmatter(a.text, 2, "layout", null);
		expect(parseSlides(b.text)[2].frontmatter).toEqual({});
		expect(b.text).toContain("```\n\n---\n\n# Three");
	});

	it("creates the headmatter for the first slide of a plain deck", () => {
		const r = setHeadmatter(PLAIN, "theme", "seriph");
		expect(r.text.startsWith("---\ntheme: seriph\n---\n# One")).toBe(true);
		expect(titles(r.text)).toEqual(["One", "Two", "Three"]);
		const back = setHeadmatter(r.text, "theme", null);
		expect(back.text).toBe(PLAIN);
	});

	it("replaces a multi-line entry as a whole", () => {
		const text = md("---", "fonts:", "  sans: Inter", "  mono: Fira Code", "title: x", "---", "# A", "");
		const r = setHeadmatter(text, "fonts", { sans: "Roboto", mono: "Fira Code" });
		expect(r.text).toBe(md("---", "fonts:", "  sans: Roboto", "  mono: Fira Code", "title: x", "---", "# A", ""));
		expect(getFrontmatter(r.text, 0)).toEqual({ fonts: { sans: "Roboto", mono: "Fira Code" }, title: "x" });
		expect(setHeadmatter(text, "fonts", {}).text).toContain("fonts: {}\ntitle: x");
	});

	it("reads quoted and commented values", () => {
		const text = md("---", 'title: "A: B"', "theme: 'it''s'", "lineNumbers: true # yes", "---", "");
		expect(getFrontmatter(text, 0)).toEqual({ title: "A: B", theme: "it's", lineNumbers: true });
	});

	it("sets several headmatter keys at once", () => {
		const r = setHeadmatterMany(DECK, { theme: "seriph", title: null, aspectRatio: "4/3" });
		expect(parseSlides(r.text)[0].frontmatter).toEqual({ theme: "seriph", layout: "cover", class: "text-center", aspectRatio: "4/3" });
	});

	it("writes typed values that read back the same", () => {
		const title = setHeadmatter(PLAIN, "title", "123");
		expect(title.text.startsWith('---\ntitle: "123"\n---\n')).toBe(true);
		expect(getFrontmatter(title.text, 0).title).toBe("123");
		for (const v of ["A # B", "a: b", "#fff", "- x", "true", "", " padded "]) {
			expect(getFrontmatter(setHeadmatter(PLAIN, "title", v).text, 0).title).toBe(v);
		}
		const n = setFrontmatterMany(PLAIN, 1, { clicks: 4, zoom: 0.8, hide: true });
		expect(n.text).toContain("---\nclicks: 4\nzoom: 0.8\nhide: true\n---\n");
		expect(getFrontmatter(n.text, 1)).toEqual({ clicks: 4, zoom: 0.8, hide: true });
	});

	it("keeps a scalar's quoting when its type stays, and replaces it when the type changes", () => {
		const text = md("---", "title: 'Old' # the deck", 'clicks: "3"', "---", "# A", "");
		const r = setHeadmatterMany(text, { title: "New", clicks: 4 });
		expect(r.text).toBe(md("---", "title: 'New' # the deck", "clicks: 4", "---", "# A", ""));
	});

	it("patches nested keys and keeps their siblings, types and comments", () => {
		const text = md(
			"---",
			"# deck settings",
			"fonts:",
			"  sans: Inter",
			"  provider: none # offline",
			"  local: Inter",
			"drawings:",
			"  persist: .slidev/my-drawings",
			"title: x",
			"---",
			"# A",
			"",
		);
		const r = setHeadmatterMany(text, { "fonts.sans": "Roboto", "fonts.mono": "Fira Code", "drawings.enabled": false });
		expect(getFrontmatter(r.text, 0)).toEqual({
			fonts: { sans: "Roboto", provider: "none", local: "Inter", mono: "Fira Code" },
			drawings: { persist: ".slidev/my-drawings", enabled: false },
			title: "x",
		});
		expect(r.text).toContain("# deck settings\n");
		expect(r.text).toContain("provider: none # offline");
		// Removing the last nested key removes the map.
		const back = setHeadmatterMany(r.text, { "drawings.enabled": null, "drawings.persist": null });
		expect(getFrontmatter(back.text, 0).drawings).toBeUndefined();
		expect(() => setHeadmatterMany(text, { "fonts.a b": "x" })).toThrow();
	});

	it("refuses to rewrite frontmatter that isn't valid YAML", () => {
		const text = md("---", "title: [unclosed", "---", "# A", "");
		expect(() => setHeadmatter(text, "theme", "seriph")).toThrow(/YAML/);
	});

	it("toggles hide, which takes the slide out of the numbering", () => {
		const r = toggleHidden(PLAIN, 1);
		const s = parseSlides(r.text);
		expect(s.map((x) => x.no)).toEqual([1, null, 2]);
		const back = toggleHidden(r.text, 1);
		expect(back.text).toBe(PLAIN);
	});

	it("unhides a bodyless slide without merging it into the next one", () => {
		for (const next of [["---", "layout: center", "---"], ["---"]]) {
			const text = md("# One", "", "---", "hide: true", "---", ...next, "", "# Three", "");
			const r = toggleHidden(text, 1);
			expect(r.text).toBe(md("# One", "", "---", "", ...next, "", "# Three", ""));
			expect(parseSlides(r.text).map((s) => [s.no, s.layout])).toEqual([
				[1, undefined],
				[2, undefined],
				[3, next.length > 1 ? "center" : undefined],
			]);
		}
	});

	it("unhides a bodyless last slide at the end of the file", () => {
		for (const text of [md("# One", "", "---", "hide: true", "---"), md("# One", "", "---", "hide: true", "---", "")]) {
			const r = toggleHidden(text, 1);
			expect(parseSlides(r.text).map((s) => s.no)).toEqual([1, 2]);
		}
	});

	it("unhides a bodyless first slide followed by the next slide's frontmatter", () => {
		const text = md("---", "hide: true", "---", "---", "layout: center", "---", "", "# Two", "");
		const r = toggleHidden(text, 0);
		expect(parseSlides(r.text).map((s) => [s.no, s.layout])).toEqual([
			[1, undefined],
			[2, "center"],
		]);
	});

	it("unhides a slide disabled with disabled: true", () => {
		const text = md("# A", "", "---", "disabled: true", "---", "", "# B", "");
		const r = toggleHidden(text, 1);
		expect(parseSlides(r.text)[1].no).toBe(2);
	});

	it("rejects bad keys and indexes", () => {
		expect(() => setFrontmatter(PLAIN, 0, "a b", "x")).toThrow();
		expect(() => setFrontmatter(PLAIN, 7, "layout", "x")).toThrow(RangeError);
	});
});

describe("notes", () => {
	it("reads the trailing comment", () => {
		expect(getNotes(DECK, 2)).toBe("Notes for three");
		expect(getNotes(DECK, 0)).toBe("");
		expect(getNotes("# A\n\n<!-- short -->\n", 0)).toBe("short");
	});

	it("ignores a comment that is not last", () => {
		expect(getNotes("# A\n\n<!-- hidden -->\n\ntext\n", 0)).toBe("");
	});

	it("ignores a comment inside a closed code fence", () => {
		expect(getNotes("# A\n\n```html\n<!-- code -->\n```\n", 0)).toBe("");
	});

	it("reads and edits a comment on the heading's line, as Slidev does", () => {
		const text = md("# One <!-- note -->", "", "---", "", "# Two", "");
		expect(getNotes(text, 0)).toBe("note");
		const replaced = setNotes(text, 0, "new");
		expect(replaced.text).toBe(md("# One <!-- new -->", "", "---", "", "# Two", ""));
		expect(replaced.text.match(/<!--/g)).toHaveLength(1);
		const multi = setNotes(text, 0, "a\nb");
		expect(multi.text).toBe(md("# One", "", "<!--", "a", "b", "-->", "", "---", "", "# Two", ""));
		expect(titles(multi.text)).toEqual(["One", "Two"]);
		expect(setNotes(text, 0, "").text).toBe(md("# One", "", "---", "", "# Two", ""));
	});

	it("adds, replaces and removes notes", () => {
		const added = setNotes(PLAIN, 1, "Say hi\nThen go on");
		expect(added.text).toContain("# Two\n\n<!--\nSay hi\nThen go on\n-->\n\n---");
		expect(getNotes(added.text, 1)).toBe("Say hi\nThen go on");
		const replaced = setNotes(added.text, 1, "Only this");
		expect(getNotes(replaced.text, 1)).toBe("Only this");
		const removed = setNotes(replaced.text, 1, "");
		expect(removed.text).toBe(PLAIN);
	});

	it("keeps --> out of the notes so the comment stays closed", () => {
		const r = setNotes(PLAIN, 2, "a --> b");
		expect(titles(r.text)).toEqual(["One", "Two", "Three"]);
		expect(getNotes(r.text, 2)).toBe("a -- > b");
	});
});

describe("toChange", () => {
	it("finds the smallest replacement", () => {
		const r = insertSlide(PLAIN, 0);
		const c = toChange(PLAIN, r.text);
		expect(applyChange(PLAIN, c)).toBe(r.text);
		expect(c.from).toBeGreaterThan(5);
		expect(c.to - c.from).toBeLessThan(5);
	});

	it("keeps CRLF line endings and a BOM", () => {
		const text = "﻿" + PLAIN.replace(/\n/g, "\r\n");
		const r = moveSlide(text, 2, 0);
		expect(r.text.startsWith("﻿# Three\r\n")).toBe(true);
		expect(r.text.includes("\n") && !/[^\r]\n/.test(r.text)).toBe(true);
	});
});

describe("round trips", () => {
	it("leaves untouched slides byte for byte", () => {
		const odd = md("# A", "text", "---", "", "# B", "--- ", "layout: x", "---  ", "# C", "----", "# D", "---", "");
		const r = setFrontmatter(odd, 1, "class", "c");
		const c = toChange(odd, r.text);
		// Only slide B's separator changed.
		expect(odd.slice(0, c.from)).toBe("# A\ntext\n---\n");
		expect(odd.slice(c.to)).toContain("--- \nlayout: x\n---  \n# C\n----\n# D\n---\n");
	});
});

describe("structural edits keep frontmatter valid", () => {
	it("splits a flow-style headmatter by key", () => {
		const text = md("---", "{theme: default, layout: image, image: /one.png}", "---", "# One", "", "---", "", "# Two", "");
		const r = moveSlide(text, 0, 1);
		const [first, second] = parseSlides(r.text);
		expect(first.frontmatter).toEqual({ theme: "default" });
		expect(second.frontmatter).toEqual({ layout: "image", image: "/one.png" });
		expect(titles(r.text)).toEqual(["Two", "One"]);
	});

	it("classifies a quoted key by its name", () => {
		const text = md("---", "theme: seriph", '"layout": cover', "---", "# One", "", "---", "", "# Two", "");
		const r = moveSlide(text, 0, 1);
		const [first, second] = parseSlides(r.text);
		expect(first.frontmatter).toEqual({ theme: "seriph" });
		expect(second.frontmatter).toEqual({ layout: "cover" });
	});

	it("refuses to split an anchor from its alias and leaves the text alone", () => {
		const text = md("---", "fonts: &f", "  sans: Inter", "class: *f", "---", "# One", "", "---", "", "# Two", "");
		expect(() => moveSlide(text, 0, 1)).toThrow(/alias/);
		expect(() => duplicateSlide(text, 0)).toThrow(/alias/);
		// Ops that leave the first slide in place don't need to split it.
		expect(titles(insertSlide(text, 1).text)).toEqual(["One", "Two", "New slide"]);
	});

	it("refuses structural ops while a frontmatter block is unclosed", () => {
		const text = md("---", "title: Deck", "# One");
		for (const op of [() => insertSlide(text, 0), () => duplicateSlide(text, 0), () => deleteSlide(text, 0), () => setFrontmatter(text, 0, "theme", "x")])
			expect(op).toThrow(/closing "---"/);
	});
});

describe("deck defaults on the first slide", () => {
	const text = md("---", "transition: fade", "---", "# One", "", "---", "transition: slide-left", "---", "", "# Two", "");

	it("refuses to move a slide to the top when it would overwrite a deck setting", () => {
		expect(() => moveSlide(text, 1, 0)).toThrow(/transition: fade.*transition: slide-left/);
		expect(() => deleteSlide(text, 0)).toThrow(/transition/);
	});

	it("refuses when the slide's key would override a deck setting made under config:", () => {
		const nested = md("---", "config:", "  transition: fade", "---", "# One", "", "---", "transition: slide-left", "---", "", "# Two", "");
		expect(() => moveSlide(nested, 1, 0)).toThrow(/config\.transition: fade.*transition: slide-left/);
		const fonts = md("---", "config:", "  fonts:", "    sans: Inter", "---", "# One", "", "---", "fonts:", "  sans: Roboto", "---", "", "# Two", "");
		expect(() => moveSlide(fonts, 1, 0)).toThrow(/fonts/);
		// A setting the deck leaves at Slidev's default would change too.
		const other = md("---", "config:", "  transition: fade", "---", "# One", "", "---", "fonts:", "  sans: Roboto", "---", "", "# Two", "");
		expect(() => moveSlide(other, 1, 0)).toThrow(/default.*fonts/);
	});

	it("refuses when a per-slide setting would become the deck's default", () => {
		// No deck transition: Slidev's default is none, and slide 2's slide-left would apply to every slide.
		const implicit = md("---", "theme: seriph", "---", "# One", "", "---", "transition: slide-left", "---", "", "# Two", "");
		expect(() => moveSlide(implicit, 1, 0)).toThrow(/default \(null\).*transition: slide-left/);
		expect(() => deleteSlide(implicit, 0)).toThrow(/transition/);
		// The same without any headmatter, and for clickAnimation, which both levels read.
		const bare = md("# One", "", "---", "transition: slide-left", "---", "", "# Two", "");
		expect(() => moveSlide(bare, 1, 0)).toThrow(/transition/);
		const click = md("---", "theme: seriph", "---", "# One", "", "---", "clickAnimation: fade", "---", "", "# Two", "");
		expect(() => moveSlide(click, 1, 0)).toThrow(/clickAnimation/);
		// A value equal to Slidev's default changes nothing.
		const same = md("# One", "", "---", "lineNumbers: false", "---", "", "# Two", "");
		expect(parseSlides(moveSlide(same, 1, 0).text)[0].frontmatter).toEqual({ lineNumbers: false });
	});

	it("refuses a ```yaml block that would become the headmatter of a deck without settings", () => {
		const fenced = md("# One", "", "---", "", "```yaml", "transition: fade", "```", "", "# Two", "");
		expect(() => moveSlide(fenced, 1, 0)).toThrow(/default \(null\).*transition: fade/);
		expect(() => deleteSlide(fenced, 0)).toThrow(/transition/);
		const own = md("# One", "", "---", "", "```yaml", "layout: cover", "```", "", "# Two", "");
		expect(parseSlides(moveSlide(own, 1, 0).text)[0].frontmatter).toEqual({ layout: "cover" });
	});

	it("lets the deck's inferred title follow the new first slide", () => {
		// Without a deck title, Slidev takes it from the first slide's heading or title.
		const headings = md("# First", "", "---", "", "# Second", "");
		expect(titles(moveSlide(headings, 1, 0).text)).toEqual(["Second", "First"]);
		const titled = md("---", "theme: seriph", "---", "# One", "", "---", "title: Intro", "---", "", "# Two", "");
		expect(parseSlides(moveSlide(titled, 1, 0).text)[0].frontmatter).toEqual({ theme: "seriph", title: "Intro" });
		// A deck title set on both sides still has to agree.
		const both = md("---", "title: Deck", "---", "# One", "", "---", "title: Intro", "---", "", "# Two", "");
		expect(() => moveSlide(both, 1, 0)).toThrow(/title: Deck.*title: Intro/);
	});

	it("still moves a slide whose keys are its own", () => {
		const own = md("---", "theme: seriph", "---", "# One", "", "---", "layout: image", "image: /a.png", "class: big", "---", "", "# Two", "");
		const r = moveSlide(own, 1, 0);
		expect(parseSlides(r.text).map((s) => s.frontmatter)).toEqual([{ theme: "seriph", layout: "image", image: "/a.png", class: "big" }, {}]);
		const bare = md("# One", "", "---", "layout: cover", "---", "", "# Two", "");
		expect(parseSlides(moveSlide(bare, 1, 0).text)[0].frontmatter).toEqual({ layout: "cover" });
	});

	it("allows the move when both values agree", () => {
		const same = text.replace("slide-left", "fade");
		const r = moveSlide(same, 1, 0);
		expect(parseSlides(r.text)[0].frontmatter).toEqual({ transition: "fade" });
		expect(titles(r.text)).toEqual(["Two", "One"]);
	});
});

describe("block frontmatter", () => {
	const text = md("# One", "", "---", "", "```yaml", "layout: cover", "hide: true", "```", "", "# Two", "", "---", "", "# Three", "");

	it("reads a ```yaml block as the slide's frontmatter", () => {
		const s = parseSlides(text);
		expect(s[1].layout).toBe("cover");
		expect(s[1].hidden).toBe(true);
		expect(s[1].title).toBe("Two");
		expect(s.map((x) => x.no)).toEqual([1, null, 2]);
		expect(s[1].fencedFrontmatter).toEqual([4, 7]);
		expect(getFrontmatter(text, 1)).toEqual({ layout: "cover", hide: true });
	});

	it("edits the block in place instead of adding a --- block", () => {
		const r = setFrontmatter(text, 1, "layout", "center");
		expect(r.text).toBe(text.replace("layout: cover", "layout: center"));
		const shown = toggleHidden(text, 1);
		expect(shown.text).toContain("```yaml\nlayout: cover\n```");
		expect(parseSlides(shown.text)[1].no).toBe(2);
		// Emptied, the block goes and the slide keeps its text.
		const empty = setFrontmatterMany(text, 1, { layout: null, hide: null });
		expect(empty.text).toBe(md("# One", "", "---", "", "# Two", "", "---", "", "# Three", ""));
	});

	it("moves a slide with block frontmatter", () => {
		const r = moveSlide(text, 1, 2);
		expect(parseSlides(r.text).map((s) => [s.title, s.layout])).toEqual([
			["One", undefined],
			["Three", undefined],
			["Two", "cover"],
		]);
	});
});

describe("frontmatter edits by key", () => {
	it("edits and clears a quoted key after another entry", () => {
		const text = md("# A", "", "---", "layout: cover", '"clicks": 1', "---", "", "# B", "");
		const set = setFrontmatter(text, 1, "clicks", 3);
		expect(getFrontmatter(set.text, 1)).toEqual({ layout: "cover", clicks: 3 });
		const cleared = setFrontmatter(text, 1, "clicks", null);
		expect(getFrontmatter(cleared.text, 1)).toEqual({ layout: "cover" });
	});

	it("refuses a nested edit under an alias instead of replacing the map", () => {
		const text = md("---", "base: &x", "  sans: Inter", "fonts: *x", "---", "# A", "");
		expect(() => setHeadmatter(text, "fonts.sans", "Roboto")).toThrow(/alias/);
		expect(() => setHeadmatter(text, "fonts.sans", null)).toThrow(/alias/);
	});
});

describe("block frontmatter on the new first slide", () => {
	it("folds it into the deck's headmatter, where Slidev would read it as code", () => {
		const text = md("---", "theme: seriph", "---", "# One", "", "---", "", "```yaml", "layout: cover", "```", "", "# Two", "");
		const r = moveSlide(text, 1, 0);
		const [first, second] = parseSlides(r.text);
		expect(first.frontmatter).toEqual({ theme: "seriph", layout: "cover" });
		expect(first.title).toBe("Two");
		expect(r.text).not.toContain("```yaml");
		expect(second.title).toBe("One");
	});

	it("refuses to move a first slide whose headmatter is a ```yaml block", () => {
		const text = md("```yaml", "theme: seriph", "```", "", "# One", "", "---", "", "# Two", "");
		expect(parseSlides(text)[0].frontmatter).toEqual({ theme: "seriph" });
		expect(() => moveSlide(text, 0, 1)).toThrow(/yaml/);
		expect(titles(insertSlide(text, 1).text)).toEqual(["One", "Two", "New slide"]);
	});
});

describe("an emptied --- block above a ```yaml example", () => {
	const example = ["```yaml", "layout: center", "```"];

	it("is kept when its last key is removed, so the example stays code", () => {
		const text = md("# One", "", "---", "class: big", "---", ...example, "", "---", "", "# Three", "");
		const r = setFrontmatter(text, 1, "class", null);
		expect(r.text).toBe(md("# One", "", "---", "---", ...example, "", "---", "", "# Three", ""));
		expect(parseSlides(r.text).map((s) => s.frontmatter)).toEqual([{}, {}, {}]);
		const head = md("---", "theme: seriph", "---", ...example, "");
		expect(setHeadmatter(head, "theme", null).text).toBe(md("---", "---", ...example, ""));
	});

	it("is kept when the first slide moves down and leaves its deck settings behind", () => {
		const text = md("---", "theme: seriph", "---", ...example, "", "---", "", "# Two", "");
		const r = moveSlide(text, 0, 1);
		expect(r.text).toBe(md("---", "theme: seriph", "---", "", "# Two", "", "---", "---", ...example, ""));
		expect(parseSlides(r.text).map((s) => s.frontmatter)).toEqual([{ theme: "seriph" }, {}]);
	});

	it("is kept on a copy of the first slide whose keys all stay with the deck", () => {
		const text = md("---", "theme: seriph", "---", ...example, "", "# One", "");
		const r = duplicateSlide(text, 0);
		expect(r.text).toBe(md("---", "theme: seriph", "---", ...example, "", "# One", "", "---", "---", ...example, "", "# One", ""));
		expect(parseSlides(r.text).map((s) => s.frontmatter)).toEqual([{ theme: "seriph" }, {}]);
	});

	it("keeps an emptied ```yaml frontmatter block when a second ```yaml block follows it", () => {
		const text = md("# One", "", "---", "", "```yaml", "class: big", "```", "", ...example, "", "---", "", "# Three", "");
		const r = setFrontmatter(text, 1, "class", null);
		expect(r.text).toBe(md("# One", "", "---", "", "```yaml", "```", "", ...example, "", "---", "", "# Three", ""));
		expect(parseSlides(r.text).map((s) => s.frontmatter)).toEqual([{}, {}, {}]);
	});

	it("is still removed when no ```yaml block follows it", () => {
		const text = md("# One", "", "---", "class: big", "---", "", "# Two", "");
		expect(setFrontmatter(text, 1, "class", null).text).toBe(md("# One", "", "---", "", "# Two", ""));
	});
});
