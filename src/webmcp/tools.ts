// The deck's tools: what an agent uses to read and edit the project, through
// WebMCP (register.ts) or the local relay (link.ts, mcp/). Each tool works on a
// DeckHost, which App.vue backs with the editor, the project and the preview.
// slides.md changes go through the editor as one undoable change each.
import { ENTRY, PROTECTED, projectPath } from "../project/paths.ts";
import { deleteSlide, getNotes, insertSlide, moveSlide, setFrontmatterMany, setNotes } from "../ui/slideOps.ts";
import { parseSlides, type SlideInfo } from "../ui/slides.ts";
import { TOOL_DEFS, type ToolDef, type ToolName } from "./defs.ts";
import { readSkill } from "./skill.ts";

export interface DeckTool extends ToolDef {
	execute(input: Record<string, unknown>): Promise<unknown>;
}

export interface DeckHost {
	paths(): string[];
	/** A file's text (slides.md as the editor holds it), or null when it's missing or not text. */
	text(path: string): string | null;
	/** Replace slides.md through the editor; `line` (0-based) is where to put the cursor. */
	writeDeck(next: string, line: number): void;
	/** Create or overwrite a file other than slides.md. */
	writeFile(path: string, text: string): Promise<void>;
	removeFile(path: string): Promise<void>;
	/** Show a route number (Slidev's /<no>) in the preview. */
	goTo(no: number): void;
	/** The route number the preview shows. */
	current(): number;
	status(): { vm: string; ready: boolean; sync: string };
	/** A PNG of the preview, at route `no` (and `clicks`) when given. */
	capture(no?: number, clicks?: number): Promise<{ png: string; width: number; height: number; no: number; clicks: number; clicksTotal: number | null }>;
	log(): string[];
	/** Ask the person; resolves false when they refuse. */
	confirm(title: string, description: string): Promise<boolean>;
}

function str(input: Record<string, unknown>, key: string, fallback?: string): string {
	const v = input[key] ?? fallback;
	if (typeof v !== "string") throw new Error(`${key} must be a string`);
	return v;
}

function path(input: Record<string, unknown>): string {
	return projectPath(str(input, "path", ENTRY));
}

/** The slide at 1-based position `n`, by `input[key]`. */
function slideAt(slides: SlideInfo[], input: Record<string, unknown>, key = "slide"): SlideInfo {
	const n = input[key];
	if (typeof n !== "number" || !Number.isInteger(n)) throw new Error(`${key} must be a slide position (an integer)`);
	const s = slides[n - 1];
	if (!s) throw new Error(`There's no slide ${n}: slides.md has ${slides.length} slide${slides.length === 1 ? "" : "s"}.`);
	return s;
}

function summary(s: SlideInfo) {
	return {
		slide: s.index + 1,
		route: s.no,
		title: s.title || null,
		layout: s.layout ?? null,
		...(s.hidden ? { hidden: true } : {}),
		lines: [s.startLine + 1, s.endLine],
	};
}

/** The first line of slide `index`'s body: after its frontmatter, or after its ```yaml block. */
function bodyStart(s: SlideInfo): number {
	return s.fencedFrontmatter ? s.fencedFrontmatter[1] + 1 : s.contentLine;
}

/** Replace everything after slide `index`'s frontmatter with `content`. */
export function setSlideContent(text: string, index: number, content: string): string {
	const slides = parseSlides(text);
	const s = slides[index];
	if (!s) throw new RangeError(`no slide at ${index}`);
	const lines = text.split("\n");
	const from = bodyStart(s);
	const body = content.replace(/\r\n/g, "\n").replace(/^\n+/, "").replace(/\s+$/, "");
	const last = index === slides.length - 1;
	// A blank line after the frontmatter, and one before the next slide's "---" (or the file's last newline).
	const insert = [...(from === 0 ? [] : [""]), ...(body ? body.split("\n") : []), ...(last && !text.endsWith("\n") ? [] : [""])];
	const next = [...lines.slice(0, from), ...insert, ...lines.slice(s.endLine)].join("\n");
	const after = parseSlides(next);
	if (after.length !== slides.length)
		throw new Error("The content splits into more slides (a line starting with --- is a slide separator). Use insert_slide to add slides, or edit_file for edits across slides.");
	return next;
}

function slideDetail(text: string, s: SlideInfo) {
	const lines = text.split("\n");
	return {
		...summary(s),
		frontmatter: s.frontmatter,
		content: lines.slice(bodyStart(s), s.endLine).join("\n").trim(),
		notes: getNotes(text, s.index) || null,
	};
}

function count(haystack: string, needle: string): number {
	let n = 0;
	for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + needle.length)) n++;
	return n;
}

const lineAt = (text: string, offset: number) => text.slice(0, offset).split("\n").length - 1;

export function deckTools(host: DeckHost): DeckTool[] {
	const deck = () => {
		const t = host.text(ENTRY);
		if (t === null) throw new Error("slides.md isn't UTF-8 text, so it can't be edited here.");
		return t;
	};
	/** Apply a slides.md rewrite and say where it landed. */
	const writeDeck = (next: string, line: number, index?: number) => {
		const before = deck();
		if (next === before) return { changed: false };
		host.writeDeck(next, line);
		const slides = parseSlides(next);
		return { changed: true, ...(index === undefined ? { slides: slides.length } : { slide: summary(slides[index]!), slides: slides.length }) };
	};

	const run: Record<ToolName, (input: Record<string, unknown>) => Promise<unknown>> = {
		get_slidev_skill: async (input) => readSkill(typeof input.reference === "string" && input.reference ? input.reference : undefined),
		get_deck: async () => {
			const slides = parseSlides(deck());
			const shown = host.current();
			return {
				headmatter: slides[0]?.frontmatter ?? {},
				slides: slides.map(summary),
				currentSlide: (slides.find((s) => s.no === shown)?.index ?? 0) + 1,
				files: host.paths(),
				...host.status(),
			};
		},
		get_slide: async (input) => {
			const text = deck();
			return slideDetail(text, slideAt(parseSlides(text), input));
		},
		update_slide: async (input) => {
			let text = deck();
			const { index } = slideAt(parseSlides(text), input);
			if (input.content === undefined && input.notes === undefined && input.frontmatter === undefined) throw new Error("Give content, notes or frontmatter.");
			if (input.content !== undefined) text = setSlideContent(text, index, str(input, "content"));
			if (input.notes !== undefined) text = setNotes(text, index, str(input, "notes")).text;
			if (input.frontmatter !== undefined) {
				if (typeof input.frontmatter !== "object" || input.frontmatter === null || Array.isArray(input.frontmatter)) throw new Error("frontmatter must be an object");
				text = setFrontmatterMany(text, index, input.frontmatter as Record<string, unknown>).text;
			}
			const s = parseSlides(text)[index]!;
			return writeDeck(text, s.bodyLine, index);
		},
		insert_slide: async (input) => {
			let text = deck();
			const before = parseSlides(text).length;
			const after = input.after;
			if (typeof after !== "number" || !Number.isInteger(after) || after < 0 || after > before) throw new Error(`after must be between 0 and ${before}`);
			const fm = input.frontmatter;
			if (fm !== undefined && (typeof fm !== "object" || fm === null || Array.isArray(fm))) throw new Error("frontmatter must be an object");
			const r = insertSlide(text, after - 1, { content: str(input, "content"), frontmatter: fm as Record<string, unknown> | undefined });
			text = r.text;
			if (parseSlides(text).length !== before + 1)
				throw new Error("The content splits into more slides (a line starting with --- is a slide separator). Insert one slide at a time.");
			if (typeof input.notes === "string" && input.notes) text = setNotes(text, r.index, input.notes).text;
			return writeDeck(text, parseSlides(text)[r.index]!.bodyLine, r.index);
		},
		move_slide: async (input) => {
			const text = deck();
			const { index } = slideAt(parseSlides(text), input);
			const to = input.to;
			if (typeof to !== "number" || !Number.isInteger(to)) throw new Error("to must be a slide position");
			const r = moveSlide(text, index, to - 1);
			return writeDeck(r.text, r.line, r.index);
		},
		remove_slide: async (input) => {
			const text = deck();
			const { index } = slideAt(parseSlides(text), input);
			const r = deleteSlide(text, index);
			return writeDeck(r.text, r.line);
		},
		goto_slide: async (input) => {
			const s = slideAt(parseSlides(deck()), input);
			if (s.no === null) throw new Error(`Slide ${s.index + 1} is hidden, so the preview can't show it.`);
			host.goTo(s.no);
			return { route: s.no };
		},
		screenshot_slide: async (input) => {
			const slides = parseSlides(deck());
			let no: number | undefined;
			if (input.slide !== undefined) {
				const s = slideAt(slides, input);
				if (s.no === null) throw new Error(`Slide ${s.index + 1} is hidden, so the preview can't show it.`);
				no = s.no;
			}
			const clicks = typeof input.clicks === "number" ? Math.max(0, Math.floor(input.clicks)) : undefined;
			const shot = await host.capture(no, clicks);
			const s = slides.find((x) => x.no === shot.no);
			return {
				image: { mimeType: "image/png", data: shot.png },
				slide: s ? s.index + 1 : null,
				route: shot.no,
				title: s?.title || null,
				clicks: shot.clicks,
				clicksTotal: shot.clicksTotal,
				size: [shot.width, shot.height],
			};
		},
		read_file: async (input) => {
			const p = path(input);
			const t = host.text(p);
			if (t !== null) return t;
			throw new Error(host.paths().includes(p) ? `${p} isn't a text file.` : `There's no ${p}. Files: ${host.paths().join(", ")}`);
		},
		edit_file: async (input) => {
			const p = path(input);
			const before = host.text(p);
			if (before === null) throw new Error(host.paths().includes(p) ? `${p} isn't a text file.` : `There's no ${p}: create it with write_file.`);
			const from = str(input, "old_string").replace(/\r\n/g, "\n");
			const to = str(input, "new_string").replace(/\r\n/g, "\n");
			if (!from) throw new Error("old_string is empty");
			const n = count(before, from);
			if (n === 0) throw new Error(`old_string isn't in ${p}. Read it again with read_file: it may have changed.`);
			if (n > 1 && input.replace_all !== true) throw new Error(`old_string appears ${n} times in ${p}. Add lines around it to pick one, or set replace_all.`);
			const next = input.replace_all === true ? before.split(from).join(to) : before.replace(from, () => to);
			if (p === ENTRY) return writeDeck(next, lineAt(next, before.indexOf(from)));
			await host.writeFile(p, next);
			return { changed: next !== before, replaced: input.replace_all === true ? n : 1 };
		},
		write_file: async (input) => {
			const p = path(input);
			const content = str(input, "content").replace(/\r\n/g, "\n");
			if (p === ENTRY) {
				deck();
				return writeDeck(content, 0);
			}
			if (host.paths().includes(p) && host.text(p) === null) throw new Error(`${p} isn't a text file, so it can't be replaced here.`);
			const existed = host.paths().includes(p);
			await host.writeFile(p, content);
			return { path: p, created: !existed };
		},
		delete_file: async (input) => {
			const p = path(input);
			if (PROTECTED.has(p)) throw new Error(`${p} can't be deleted.`);
			const gone = host.paths().filter((k) => k === p || k.startsWith(`${p}/`));
			if (!gone.length) throw new Error(`There's no ${p}.`);
			const what = gone.length === 1 && gone[0] === p ? p : `${p}/ and the ${gone.length} files in it`;
			if (!(await host.confirm(`Let the agent delete ${p}?`, `It asks to delete ${what}. This can't be undone.`))) throw new Error("The person declined.");
			await host.removeFile(p);
			return { deleted: gone };
		},
		read_console: async (input) => {
			const n = typeof input.lines === "number" ? Math.max(1, Math.min(1000, Math.floor(input.lines))) : 80;
			return { ...host.status(), log: host.log().slice(-n).join("\n") };
		},
	};
	return TOOL_DEFS.map((def) => ({ ...def, execute: run[def.name] }));
}
