// The deck tools' names, descriptions and input schemas, as plain data: the
// page (tools.ts) runs them, and the local relay (mcp/) lists them to an agent
// before any page has connected.

export interface ToolDef {
	name: string;
	description: string;
	inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[] };
	annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; untrustedContentHint?: boolean };
}

/** What an agent needs to know about this deck before it edits: in the skill, and the relay's MCP instructions. */
export const AGENT_NOTES = `# Working on this deck (unslidev)

This deck runs in unslidev: the real Slidev dev server (@slidev/cli 53.1.0) in a Linux VM compiled to WebAssembly, inside the person's browser tab. These tools are your only access to it.

- Your own shell and file tools can't reach this project: its files live in the browser and the VM. Nothing can be installed, and the VM has no network. Skip the skill's Prerequisites, Quick Start, CLI, export and hosting steps: the dev server is already running, and the person exports from the page.
- Edit the project with the page's tools: get_deck, get_slide, update_slide, insert_slide, move_slide, remove_slide for whole slides, and read_file, edit_file, write_file for any file (slides.md, components/*.vue, layouts/*.vue, styles/*.css, setup/*.ts, uno.config.ts). Slidev hot-reloads the preview after each edit.
- Slides are addressed by their position in slides.md (1-based, hidden slides included), as get_deck lists them. Slide 1's frontmatter is the deck's headmatter.
- Installed themes: default, seriph, apple-basic, bricks, shibainu. Other themes and addons aren't available. An image from another site shows only if that site sends CORS or Cross-Origin-Resource-Policy headers (the preview is cross-origin isolated). Put images in public/ with write_file when you have their text (SVG), or ask the person to upload them.
- After an edit, look at it: screenshot_slide returns a picture of the slide as the preview renders it (pass clicks to see v-click steps), and read_console shows the dev server's output, where a Vue or markdown compile error shows up. Slidev in the VM can take several seconds to recompile, so a picture that still shows the old slide may just be early.
- Edits to slides.md go through the page's editor, so the person can undo each one with Ctrl+Z.

`;

const SLIDE = { type: "integer", minimum: 1, description: "The slide's position in slides.md, 1-based, hidden slides included (as get_deck lists them)." };
const PATH = { type: "string", description: 'A path in the project, like "slides.md" or "components/Counter.vue".' };
const FRONTMATTER = {
	type: "object",
	description: 'Frontmatter keys to set, like { "layout": "two-cols", "class": "text-center" }. Dotted keys reach into maps ("fonts.sans"); null removes a key. Keys not named stay as they are. On slide 1 this is the deck\'s headmatter.',
	additionalProperties: true,
};

export const TOOL_DEFS = [
	{
		name: "get_slidev_skill",
		description:
			"Slidev's own skill for writing decks: markdown syntax, layouts, frontmatter, animations, components, code features, with notes on what's different here. Read it before editing a deck. Without a reference, returns the overview and the list of references; with one, returns that reference page.",
		inputSchema: {
			type: "object",
			properties: { reference: { type: "string", description: 'A reference name from the overview, like "core-layouts" or "core-animations".' } },
		},
		annotations: { readOnlyHint: true },
	},
	{
		name: "get_deck",
		description:
			"The deck's overview: its headmatter, every slide (position, route number in the preview, title, layout, hidden, lines in slides.md), the slide the preview shows, the project's files, and whether the Slidev VM is up.",
		inputSchema: { type: "object", properties: {} },
		annotations: { readOnlyHint: true, untrustedContentHint: true },
	},
	{
		name: "get_slide",
		description:
			"One slide of slides.md: its frontmatter (parsed), its content (the markdown after the frontmatter, presenter notes included) and its presenter notes on their own.",
		inputSchema: { type: "object", properties: { slide: SLIDE }, required: ["slide"] },
		annotations: { readOnlyHint: true, untrustedContentHint: true },
	},
	{
		name: "update_slide",
		description:
			"Change one slide. `content` replaces everything after its frontmatter, presenter notes included (get_slide shows what's there); it can't hold a slide separator. `notes` replaces its presenter notes (\"\" removes them). `frontmatter` sets or removes keys and keeps the others. Give any of the three.",
		inputSchema: {
			type: "object",
			properties: {
				slide: SLIDE,
				content: { type: "string", description: "The slide's markdown, without its frontmatter." },
				notes: { type: "string", description: "Presenter notes, as plain text or markdown." },
				frontmatter: FRONTMATTER,
			},
			required: ["slide"],
		},
	},
	{
		name: "insert_slide",
		description: "Add a slide after slide `after` (0 puts it first). `content` is its markdown, without frontmatter or a separator.",
		inputSchema: {
			type: "object",
			properties: {
				after: { type: "integer", minimum: 0, description: "The position of the slide to insert after; 0 for the start." },
				content: { type: "string", description: "The new slide's markdown." },
				frontmatter: FRONTMATTER,
				notes: { type: "string", description: "Presenter notes." },
			},
			required: ["after", "content"],
		},
	},
	{
		name: "move_slide",
		description: "Move a slide to another position. The deck's headmatter stays on whichever slide ends up first.",
		inputSchema: {
			type: "object",
			properties: { slide: SLIDE, to: { type: "integer", minimum: 1, description: "Its new position, counted in the final order." } },
			required: ["slide", "to"],
		},
	},
	{
		name: "remove_slide",
		description: "Delete a slide. The person can undo it in the editor.",
		inputSchema: { type: "object", properties: { slide: SLIDE }, required: ["slide"] },
		annotations: { destructiveHint: true },
	},
	{
		name: "goto_slide",
		description: "Show a slide in the page's preview.",
		inputSchema: { type: "object", properties: { slide: SLIDE }, required: ["slide"] },
	},
	{
		name: "screenshot_slide",
		description:
			"A picture of a slide as the preview renders it now: check layout, overflow, colors and components after an edit. Without `slide`, the slide the preview shows; with it, the preview goes there first. `clicks` shows it after that many clicks (v-click steps), and the result says how many it has. Right after an edit Slidev can take a few seconds to recompile, so a picture that looks like the old slide may just be early: wait and take it again.",
		inputSchema: {
			type: "object",
			properties: {
				slide: SLIDE,
				clicks: { type: "integer", minimum: 0, description: "Clicks to apply on that slide (0 by default)." },
			},
		},
		annotations: { untrustedContentHint: true },
	},
	{
		name: "read_file",
		description: "A project file's text. Defaults to slides.md.",
		inputSchema: { type: "object", properties: { path: PATH } },
		annotations: { readOnlyHint: true, untrustedContentHint: true },
	},
	{
		name: "edit_file",
		description:
			"Replace exact text in a project file. `old_string` must appear once (copy it from read_file, whitespace included), unless `replace_all` is true. Prefer the slide tools for whole slides.",
		inputSchema: {
			type: "object",
			properties: {
				path: PATH,
				old_string: { type: "string", description: "The text to replace." },
				new_string: { type: "string", description: "What replaces it." },
				replace_all: { type: "boolean", description: "Replace every occurrence." },
			},
			required: ["path", "old_string", "new_string"],
		},
	},
	{
		name: "write_file",
		description:
			"Create a project file or replace all of its text, like components/Chart.vue, layouts/my-layout.vue, styles/index.css or setup/main.ts. For slides.md, prefer edit_file or the slide tools: this replaces the whole deck.",
		inputSchema: { type: "object", properties: { path: PATH, content: { type: "string" } }, required: ["path", "content"] },
	},
	{
		name: "delete_file",
		description: "Delete a project file or folder. The person is asked first; slides.md and package files can't be deleted.",
		inputSchema: { type: "object", properties: { path: PATH }, required: ["path"] },
		annotations: { destructiveHint: true },
	},
	{
		name: "read_console",
		description: "The last lines of the Slidev dev server's output in the VM: compile errors, warnings and restarts show up here after an edit.",
		inputSchema: { type: "object", properties: { lines: { type: "integer", minimum: 1, maximum: 1000, description: "How many lines, from the end. Default 80." } } },
		annotations: { readOnlyHint: true, untrustedContentHint: true },
	},
] as const satisfies readonly ToolDef[];

export type ToolName = (typeof TOOL_DEFS)[number]["name"];
