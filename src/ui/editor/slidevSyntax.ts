// A @lezer/markdown extension that teaches the markdown parser Slidev's slide
// structure, so "layout: two-cols\n---" is frontmatter and not a setext
// heading. Same rules as @slidev/parser (see ../slides.ts):
//   "---" + non-blank next line  -> Frontmatter block up to the next "---"
//   any other line starting "---" -> SlideSeparator
// Styling is applied by decorations (./decorations.ts) from these node names.
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";

type MarkdownConfig = Exclude<NonNullable<Parameters<typeof markdown>[0]>["extensions"], undefined>;

const RE_KEY = /^(\s*(?:-\s+)?)([A-Za-z_$][\w$.-]*)\s*:(?=\s|$)/;

function atTop(cx: { parentType(): { name: string } }) {
	return cx.parentType().name === "Document";
}

export const slidevMarkdownSyntax: MarkdownConfig = {
	defineNodes: [
		{ name: "Frontmatter", block: true },
		{ name: "SlideSeparator", block: true },
		"FrontmatterMark",
		"FrontmatterKey",
		"FrontmatterComment",
	],
	parseBlock: [
		{
			name: "SlidevFrontmatter",
			before: "HorizontalRule",
			parse(cx, line) {
				if (!atTop(cx) || line.basePos !== 0 || !line.text.startsWith("---")) return false;
				const text = line.text.trimEnd();
				const from = cx.lineStart;
				const children = [cx.elt("FrontmatterMark", from, from + text.length)];
				const next = cx.peekLine();
				if (text[3] === "-" || !next.trim()) {
					cx.nextLine();
					cx.addElement(cx.elt("SlideSeparator", from, from + text.length, children));
					return true;
				}
				let end = from + text.length;
				while (cx.nextLine()) {
					const start = cx.lineStart;
					const t = line.text;
					end = start + t.length;
					if (t.trimEnd() === "---") {
						children.push(cx.elt("FrontmatterMark", start, start + 3));
						cx.nextLine();
						break;
					}
					const comment = /^\s*#/.exec(t);
					if (comment) {
						children.push(cx.elt("FrontmatterComment", start + comment[0].length - 1, end));
						continue;
					}
					const key = RE_KEY.exec(t);
					if (key) {
						const k = start + key[1].length;
						children.push(cx.elt("FrontmatterKey", k, k + key[2].length));
					}
				}
				cx.addElement(cx.elt("Frontmatter", from, end, children));
				return true;
			},
			// "---" right under a paragraph ends the slide; it is not a setext underline.
			endLeaf(cx, line) {
				return atTop(cx) && line.basePos === 0 && line.text.startsWith("---");
			},
		},
	],
};

export function slidevMarkdown() {
	return markdown({ base: markdownLanguage, extensions: [slidevMarkdownSyntax] });
}
