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
	toggleHidden,
	yamlValue,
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
		expect(getFrontmatter(text, 0)).toEqual({ title: "A: B", theme: "it's", lineNumbers: "true" });
	});

	it("sets several headmatter keys at once", () => {
		const r = setHeadmatterMany(DECK, { theme: "seriph", title: null, aspectRatio: "4/3" });
		expect(parseSlides(r.text)[0].frontmatter).toEqual({ theme: "seriph", layout: "cover", class: "text-center", aspectRatio: "4/3" });
	});

	it("quotes values only when YAML needs it", () => {
		expect(yamlValue("center")).toBe("center");
		expect(yamlValue("https://example.com/a.png")).toBe("https://example.com/a.png");
		expect(yamlValue("text-center bg-red")).toBe("text-center bg-red");
		expect(yamlValue("a: b")).toBe('"a: b"');
		expect(yamlValue("#fff")).toBe('"#fff"');
		expect(yamlValue("")).toBe('""');
		expect(yamlValue("- x")).toBe('"- x"');
		expect(yamlValue("Hello # world")).toBe('"Hello # world"');
	});

	it("toggles hide, which takes the slide out of the numbering", () => {
		const r = toggleHidden(PLAIN, 1);
		const s = parseSlides(r.text);
		expect(s.map((x) => x.no)).toEqual([1, null, 2]);
		const back = toggleHidden(r.text, 1);
		expect(back.text).toBe(PLAIN);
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

	it("ignores a comment inside a code fence", () => {
		expect(getNotes("# A\n\n```html\n<!-- code -->\n", 0)).toBe("");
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
