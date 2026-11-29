import { describe, expect, it } from "vitest";
import { layoutsModuleUrl } from "./layouts.ts";
import { createSlideIds } from "./outline/ids.ts";
import { slideKeys } from "./outline/keys.ts";
import { moveSlide } from "./slideOps.ts";
import { inferredTitle, parseSlides } from "./slides.ts";

const md = (...lines: string[]) => lines.join("\n");
const deck = (...fms: string[]) => md(...fms.flatMap((fm, i) => [...(i ? [""] : []), "---", fm, "---", "", `# S${i}`]), "");

describe("hidden slides", () => {
	it("follow Slidev's rule: hide or disabled is truthy once parsed as YAML", () => {
		const slides = parseSlides(deck("title: x", 'hide: "false"', "hide: false", "hide: yes", "disabled: true", "hide: 0", "hide: true"));
		expect(slides.map((s) => s.no)).toEqual([1, null, 2, null, null, 3, null]);
		expect(slides[1].hidden).toBe(true);
	});

	it("reads typed frontmatter", () => {
		const [s] = parseSlides(md("---", "title: 123 # number", "layout: cover", "clicks: 3", "---", "# A"));
		expect(s.frontmatter).toEqual({ title: 123, layout: "cover", clicks: 3 });
		expect(s.layout).toBe("cover");
	});
});

describe("slide ids", () => {
	const keysOf = (text: string) => slideKeys(text, parseSlides(text));

	it("follow a slide op even when two slides have the same text", () => {
		const text = md("# Same", "", "---", "", "# Same", "", "---", "", "# Other", "");
		const ids = createSlideIds();
		const before = ids.update(keysOf(text));
		const r = moveSlide(text, 0, 2);
		ids.permute(r.from!);
		expect(ids.update(keysOf(r.text))).toEqual([before[1], before[2], before[0]]);
	});

	it("stay put when a slide is edited, and match by content when slides come and go", () => {
		const ids = createSlideIds();
		const a = ids.update(keysOf(md("# A", "", "---", "", "# B", "")));
		expect(ids.update(keysOf(md("# A!", "", "---", "", "# B", "")))).toEqual(a);
		const b = ids.update(keysOf(md("# A!", "", "---", "", "# New", "", "---", "", "# B", "")));
		expect(b[0]).toBe(a[0]);
		expect(b[2]).toBe(a[1]);
		expect(new Set(b).size).toBe(3);
	});
});

describe("layoutsModuleUrl", () => {
	it("resolves the guest's root-relative preview URL against the page", () => {
		expect(layoutsModuleUrl("/unslidev/vm/abc/3030/", "https://example.github.io/unslidev/?x=1")).toBe(
			"https://example.github.io/unslidev/vm/abc/3030/@slidev/layouts",
		);
		expect(layoutsModuleUrl("http://localhost:5173/vm/a/3030/", "http://other/")).toBe("http://localhost:5173/vm/a/3030/@slidev/layouts");
	});
});

describe("inferredTitle", () => {
	it("reads the first slide's title the way @slidev/parser does", () => {
		expect(inferredTitle(md("# First", "", "---", "", "# Second", ""))).toBe("First");
		expect(inferredTitle(md("---", "name: Named", "---", "# First", ""))).toBe("Named");
		expect(inferredTitle(md("```yaml", "title: Fenced", "```", "", "# First", ""))).toBe("Fenced");
		expect(inferredTitle(md("```js", "# not a heading", "```", "", "## Real", ""))).toBe("Real");
		expect(inferredTitle(md("Text only", "", "<!--", "# a note", "-->", ""))).toBeUndefined();
	});

	it("skips hidden slides, as Slidev's loader does", () => {
		expect(inferredTitle(md("---", "hide: true", "---", "# Cover", "", "---", "", "# Shown", ""))).toBe("Shown");
	});
});
