// Snippets the command palette inserts at the cursor. `‸` marks where the
// cursor lands; slide snippets are added as a new slide after the current one.
import type { NewSlide } from "./slideOps.ts";

export interface Snippet {
	id: string;
	label: string;
	keywords: string[];
	/** Text inserted at the cursor, with one "‸" for the caret. */
	text?: string;
	/** Or a whole slide inserted after the current one. */
	slide?: NewSlide;
}

const fence = "```";
const CARET = "‸";

export const SNIPPETS: Snippet[] = [
	{
		id: "mermaid",
		label: "Insert a Mermaid diagram",
		keywords: ["diagram", "flowchart", "chart", "graph"],
		text: `${fence}mermaid\ngraph LR\n  A[‸Idea] --> B[Draft]\n  B --> C{Review}\n  C -->|ok| D[Ship]\n  C -->|changes| B\n${fence}\n`,
	},
	{
		id: "katex",
		label: "Insert a KaTeX formula",
		keywords: ["math", "latex", "equation", "tex"],
		text: "$$\n‸\\int_0^1 x^2 \\, dx = \\frac{1}{3}\n$$\n",
	},
	{
		id: "katex-inline",
		label: "Insert an inline formula",
		keywords: ["math", "latex", "katex", "equation"],
		text: "$‸E = mc^2$",
	},
	{
		id: "monaco",
		label: "Insert a {monaco} code block",
		keywords: ["editor", "code", "live", "typescript", "runnable"],
		text: `${fence}ts {monaco}\n‸const greet = (name: string) => \`Hello, \${name}!\`\nconsole.log(greet("Slidev"))\n${fence}\n`,
	},
	{
		id: "monaco-run",
		label: "Insert a {monaco-run} code block",
		keywords: ["editor", "code", "run", "live"],
		text: `${fence}ts {monaco-run}\n‸console.log([1, 2, 3].map((n) => n * 2))\n${fence}\n`,
	},
	{
		id: "highlight",
		label: "Insert code with line highlights",
		keywords: ["code", "lines", "shiki", "steps"],
		text: `${fence}ts {1|2-3|all}\n‸const a = 1\nconst b = 2\nconst sum = a + b\n${fence}\n`,
	},
	{
		id: "v-click",
		label: "Insert a v-click list",
		keywords: ["click", "animation", "reveal", "step", "list"],
		text: "<v-clicks>\n\n- ‸First point\n- Second point\n- Third point\n\n</v-clicks>\n",
	},
	{
		id: "v-click-one",
		label: "Insert a v-click block",
		keywords: ["click", "animation", "reveal", "step"],
		text: "<div v-click>\n\n‸Shown on the next click\n\n</div>\n",
	},
	{
		id: "two-cols",
		label: "Add a two-columns slide",
		keywords: ["layout", "columns", "split", "two-cols"],
		slide: { layout: "two-cols", content: "# Left\n\nOn the left\n\n::right::\n\n# Right\n\nOn the right" },
	},
	{
		id: "notes",
		label: "Insert presenter notes",
		keywords: ["notes", "speaker", "comment", "presenter"],
		text: "\n<!--\n‸Presenter notes\n-->\n",
	},
];

/** The snippet's text without the caret marker, and the caret's offset in it. */
export function expand(text: string): { text: string; cursor: number } {
	const at = text.indexOf(CARET);
	return at < 0 ? { text, cursor: text.length } : { text: text.slice(0, at) + text.slice(at + 1), cursor: at };
}
