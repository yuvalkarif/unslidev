// Slide-level edits to slides.md, as pure functions from one document to the
// next. Each op parses the document with parseSlides (the same splitting rules
// as Slidev), works on whole slide blocks and frontmatter entries, and returns
// the new text plus the 0-based line to put the cursor on. `toChange` turns the
// result into one minimal replacement, so the editor applies it as a single
// undoable transaction and unchanged text keeps its position.
import { isMap, isScalar, parseDocument, type Document } from "yaml";
import { isHidden, parseFrontmatter, parseSlides } from "./slides.ts";

export { isHidden };

export interface OpResult {
	text: string;
	/** 0-based line to reveal after the edit. */
	line: number;
	/** Index of the slide the edit is about, in the new document. */
	index: number;
	/**
	 * For ops that add, remove or reorder slides: `from[i]` is the old index of
	 * the slide now at i, or null for a new one. Absent when every slide stays put.
	 */
	from?: (number | null)[];
}

export interface TextChange {
	from: number;
	to: number;
	insert: string;
}

/**
 * Headmatter keys that configure the deck (HeadmatterConfig in @slidev/types
 * 53.1.0, plus `defaults` and `config`). They stay on whichever slide is first.
 * Every other key, like `layout`, `class` or a layout's `image` and `url`, is
 * the first slide's own and moves with it.
 */
export const DECK_KEYS = [
	"title",
	"titleTemplate",
	"theme",
	"addons",
	"remoteAssets",
	"download",
	"export",
	"exportFilename",
	"codeCopy",
	"magicMoveCopy",
	"author",
	"info",
	"keywords",
	"highlighter",
	"twoslash",
	"lineNumbers",
	"colorSchema",
	"routerMode",
	"aspectRatio",
	"canvasWidth",
	"selectable",
	"themeConfig",
	"fonts",
	"favicon",
	"drawings",
	"plantUmlServer",
	"record",
	"remote",
	"css",
	"presenter",
	"browserExporter",
	"htmlAttrs",
	"comark",
	"mdc",
	"editor",
	"mcp",
	"contextMenu",
	"wakeLock",
	"pwa",
	"monaco",
	"monacoTypesSource",
	"monacoTypesAdditionalPackages",
	"monacoTypesIgnorePackages",
	"monacoRunAdditionalDeps",
	"monacoRunUseStrict",
	"seoMeta",
	"notesAutoRuby",
	"duration",
	"timer",
	"magicMoveDuration",
	"shiki",
	"clickAnimation",
	"preloadImages",
	"transition",
	"defaults",
	"config",
] as const;
const DECK_KEY_SET = new Set<string>(DECK_KEYS);

// ------------------------------------------------------------------ the model

/** One top-level YAML entry: `key: …` and the indented or continuation lines under it. */
interface Entry {
	key: string | null;
	lines: string[];
}

interface Block {
	/** The raw line that opens the slide ("---", "----", …), or null for a first slide without headmatter. */
	sep: string | null;
	/** Frontmatter entries, or null when the slide has no frontmatter block. */
	fm: Entry[] | null;
	/** The raw closing "---" of the frontmatter, or null when it was never closed. */
	close: string | null;
	content: string[];
	/** Blank lines above a headmatter. */
	lead?: string[];
	/** Created, moved or newly first/last: its surroundings may be tidied. */
	touched?: boolean;
}

interface Doc {
	blocks: Block[];
	eol: string;
	bom: string;
	trailing: boolean;
}

const RE_KEY = /^([A-Za-z_][\w-]*)\s*:/;

function entriesOf(lines: string[]): Entry[] {
	const out: Entry[] = [];
	for (const line of lines) {
		const m = RE_KEY.exec(line);
		if (m) out.push({ key: m[1], lines: [line] });
		else if (out.length) out.at(-1)!.lines.push(line);
		else out.push({ key: null, lines: [line] });
	}
	return out;
}

function parse(text: string): Doc {
	const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
	const body = text.slice(bom.length);
	const eol = body.includes("\r\n") ? "\r\n" : "\n";
	const lines = body.split(/\r?\n/);
	const trailing = lines.length > 1 && lines.at(-1) === "";
	const n = trailing ? lines.length - 1 : lines.length;
	const slides = parseSlides(body);
	if (!slides.length) return { blocks: [{ sep: null, fm: null, close: null, content: lines.slice(0, n) }], eol, bom, trailing };
	// Blocks tile the document: each runs to the next slide's first line.
	const blocks = slides.map<Block>((s, i) => {
		const start = i === 0 ? 0 : s.startLine;
		const end = i + 1 < slides.length ? slides[i + 1].startLine : n;
		if (s.frontmatterLines) {
			const [a, b] = s.frontmatterLines;
			const closed = b < n && lines[b].trimEnd() === "---" && b > a;
			const fmEnd = closed ? b : Math.min(b + 1, n);
			return {
				sep: lines[a],
				fm: entriesOf(lines.slice(a + 1, fmEnd)),
				close: closed ? lines[b] : null,
				lead: a > start ? lines.slice(start, a) : undefined,
				content: lines.slice(closed ? b + 1 : fmEnd, Math.max(end, fmEnd)),
			};
		}
		if (i > 0) return { sep: lines[start], fm: null, close: null, content: lines.slice(start + 1, Math.max(end, start + 1)) };
		return { sep: null, fm: null, close: null, content: lines.slice(start, end) };
	});
	return { blocks, eol, bom, trailing };
}

function blockLines(b: Block, first: boolean): string[] {
	if (b.fm) {
		const lead = first ? (b.lead ?? []) : [];
		return [...lead, b.sep ?? "---", ...b.fm.flatMap((e) => e.lines), ...(b.close !== null ? [b.close] : []), ...b.content];
	}
	if (b.sep === null) return b.content;
	// "---" followed by a non-blank line would open a frontmatter block.
	const gap = b.sep[3] !== "-" && b.content[0]?.trim() ? [""] : [];
	return [b.sep, ...gap, ...b.content];
}

function serialize(doc: Doc): { text: string; starts: number[] } {
	const lines: string[] = [];
	const starts: number[] = [];
	const blocks = doc.blocks;
	const last = blocks.at(-1)!;
	if (last.touched && blocks.length > 1) while (last.content.length && last.content.at(-1)!.trim() === "") last.content.pop();
	blocks.forEach((b, i) => {
		// A blank line between a slide's text and the separator after it, where an op moved things.
		if (i > 0 && (b.touched || blocks[i - 1].touched) && lines.length && lines.at(-1)!.trim() !== "") lines.push("");
		starts.push(lines.length);
		lines.push(...blockLines(b, i === 0));
	});
	return { text: doc.bom + lines.join(doc.eol) + (doc.trailing ? doc.eol : ""), starts };
}

/** The new text, with the cursor on the first non-blank content line of block `index`. */
function result(doc: Doc, index: number): OpResult {
	const { text, starts } = serialize(doc);
	const b = doc.blocks[index];
	const own = blockLines(b, index === 0);
	const contentAt = own.length - b.content.length;
	const firstText = b.content.findIndex((l) => l.trim() !== "");
	const line = starts[index] + (firstText < 0 ? Math.max(0, own.length - 1) : contentAt + firstText);
	return { text, line, index };
}

function clone(b: Block): Block {
	return { ...b, fm: b.fm?.map((e) => ({ ...e, lines: [...e.lines] })) ?? null, content: [...b.content] };
}

/**
 * The first block's headmatter holds both deck settings and the first slide's
 * own keys. Split it so a slide can move without taking the deck with it.
 */
function splitHead(doc: Doc): { deck: Entry[]; slides: Block[] } {
	const slides = doc.blocks.map(clone);
	const head = slides[0];
	if (!head.fm) return { deck: [], slides };
	const deck = head.fm.filter((e) => !e.key || DECK_KEY_SET.has(e.key));
	const own = head.fm.filter((e) => e.key && !DECK_KEY_SET.has(e.key));
	head.fm = own.length ? own : null;
	head.sep = "---";
	head.close = "---";
	return { deck, slides };
}

/** Put the deck settings back on whichever slide is first now, and tidy the slides that moved. */
function joinHead(doc: Doc, deck: Entry[], slides: Block[]): Doc {
	const before = doc.blocks;
	const blocks = slides;
	const first = blocks[0];
	const own = first.fm ?? [];
	const keys = new Set(own.map((e) => e.key));
	const fm = [...deck.filter((e) => !e.key || !keys.has(e.key)), ...own];
	if (fm.length) {
		first.fm = fm;
		first.sep = "---";
		first.close ??= "---";
	} else {
		first.fm = null;
		first.sep = null;
	}
	if (first.touched || blocks.length !== before.length || first.content.join("\n") !== before[0].content.join("\n")) {
		// A first slide without headmatter starts with its text.
		if (!first.fm) while (first.content.length > 1 && first.content[0].trim() === "") first.content.shift();
	}
	for (const b of blocks.slice(1)) {
		if (b.sep === null) {
			b.sep = "---";
			b.touched = true;
		}
	}
	const last = blocks.at(-1)!;
	if (last.content.join("\n") !== before.at(-1)!.content.join("\n")) last.touched = true;
	return { ...doc, blocks };
}

function check(doc: Doc, index: number) {
	if (!Number.isInteger(index) || index < 0 || index >= doc.blocks.length) throw new RangeError(`no slide ${index}`);
}

// ------------------------------------------------------------------ values

/**
 * Frontmatter edits: each key is a dotted path ("fonts.sans") and each value a
 * typed YAML value (a string stays a string, even "123"), or null to remove it.
 */
export type FmPatch = Record<string, unknown>;

const RE_PATH_PART = /^[A-Za-z_][\w-]*$/;

function pathOf(key: string): string[] {
	const path = key.split(".");
	if (!path.every((p) => RE_PATH_PART.test(p))) throw new Error(`invalid frontmatter key: ${key}`);
	return path;
}

/** Drop maps a removal left empty, from the deepest up. */
function prune(doc: Document, path: string[]) {
	for (let n = path.length - 1; n > 0; n--) {
		const node = doc.getIn(path.slice(0, n), true);
		if (!isMap(node) || node.items.length) return;
		doc.deleteIn(path.slice(0, n));
	}
}

/**
 * Apply a patch to frontmatter lines through yaml's Document, so comments,
 * quoting and the keys around the edited ones stay as they were. A scalar that
 * keeps its type keeps its quoting style; one that changes type is replaced.
 */
function patchYaml(lines: string[], patch: [string[], unknown][]): string[] {
	const doc: Document = parseDocument(lines.join("\n"));
	if (doc.errors.length) throw new Error(`The frontmatter isn't valid YAML: ${doc.errors[0].message.split("\n")[0]}`);
	if (doc.contents === null) doc.contents = doc.createNode({});
	if (!isMap(doc.contents)) throw new Error("The frontmatter isn't a YAML map");
	for (const [path, value] of patch) {
		if (value === null || value === undefined) {
			if (doc.hasIn(path)) doc.deleteIn(path);
			prune(doc, path);
			continue;
		}
		for (let n = 1; n < path.length; n++) {
			const parent = doc.getIn(path.slice(0, n), true);
			if (parent !== undefined && !isMap(parent)) doc.setIn(path.slice(0, n), doc.createNode({}));
		}
		const node = doc.getIn(path, true);
		if (isScalar(node) && typeof value !== "object" && typeof node.value === typeof value) node.value = value;
		else doc.setIn(path, doc.createNode(value));
	}
	if (!isMap(doc.contents) || !doc.contents.items.length) return [];
	return doc.toString({ lineWidth: 0 }).replace(/\n$/, "").split("\n");
}

function entriesFor(values: Record<string, unknown>): Entry[] {
	return entriesOf(patchYaml([], Object.entries(values).map(([k, v]) => [pathOf(k), v])));
}

/** Slide `index`'s frontmatter, parsed as YAML the way Slidev reads it. */
export function getFrontmatter(text: string, index: number): Record<string, unknown> {
	const doc = parse(text);
	check(doc, index);
	return parseFrontmatter((doc.blocks[index].fm ?? []).flatMap((e) => e.lines).join("\n"));
}

// ------------------------------------------------------------------ ops

export interface NewSlide {
	layout?: string;
	/** Markdown for the slide's body. */
	content?: string;
	/** Frontmatter entries, in order. */
	frontmatter?: Record<string, unknown>;
}

const DEFAULT_CONTENT = "# New slide";

function newBlock(spec: NewSlide = {}): Block {
	const fm = entriesFor({ ...(spec.layout ? { layout: spec.layout } : {}), ...spec.frontmatter, ...(spec.layout ? { layout: spec.layout } : {}) });
	const content = (spec.content ?? DEFAULT_CONTENT).replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n");
	return { sep: "---", fm: fm.length ? fm : null, close: "---", content: ["", ...content, ""], touched: true };
}

/** Insert a new slide after slide `index` (-1 puts it first). */
export function insertSlide(text: string, index: number, spec: NewSlide = {}): OpResult {
	const doc = parse(text);
	if (index !== -1) check(doc, index);
	const { deck, slides } = splitHead(doc);
	const at = index + 1;
	slides.splice(at, 0, newBlock(spec));
	const from: (number | null)[] = doc.blocks.map((_, i) => i);
	from.splice(at, 0, null);
	return { ...result(joinHead(doc, deck, slides), at), from };
}

/** Copy slide `index` right after itself. The first slide's deck settings stay with the deck. */
export function duplicateSlide(text: string, index: number): OpResult {
	const doc = parse(text);
	check(doc, index);
	const { deck, slides } = splitHead(doc);
	const copy = { ...clone(slides[index]), lead: undefined, touched: true };
	if (copy.sep === null) copy.sep = "---";
	slides.splice(index + 1, 0, copy);
	const from: (number | null)[] = doc.blocks.map((_, i) => i);
	from.splice(index + 1, 0, null);
	return { ...result(joinHead(doc, deck, slides), index + 1), from };
}

/** Remove slide `index`. Removing the first slide keeps the deck's headmatter on the new first slide. */
export function deleteSlide(text: string, index: number): OpResult {
	const doc = parse(text);
	check(doc, index);
	const { deck, slides } = splitHead(doc);
	if (slides.length === 1) return { ...result(joinHead(doc, deck, [{ sep: null, fm: null, close: null, content: [""] }]), 0), from: [null] };
	slides.splice(index, 1);
	if (index === 0) slides[0].touched = true;
	const from = doc.blocks.map((_, i) => i).filter((i) => i !== index);
	return { ...result(joinHead(doc, deck, slides), Math.min(index, slides.length - 1)), from };
}

/** Move slide `from` to position `to` (both 0-based, `to` counted in the final order). */
export function moveSlide(text: string, from: number, to: number): OpResult {
	const doc = parse(text);
	check(doc, from);
	const target = Math.max(0, Math.min(to, doc.blocks.length - 1));
	if (target === from) return result(doc, from);
	const order = doc.blocks.map((_, i) => i);
	order.splice(from, 1);
	order.splice(target, 0, from);
	return reorderSlides(text, order, from);
}

/** Reorder every slide at once: `order[i]` is the old index of the slide that ends up at i. `focus` is an old index. */
export function reorderSlides(text: string, order: number[], focus = order[0]): OpResult {
	const doc = parse(text);
	if (order.length !== doc.blocks.length || new Set(order).size !== order.length || order.some((i) => doc.blocks[i] === undefined))
		throw new RangeError("order must list every slide once");
	const { deck, slides } = splitHead(doc);
	const next = order.map((old, i) => (old === i ? slides[old] : { ...slides[old], lead: undefined, touched: true }));
	return { ...result(joinHead(doc, deck, next), Math.max(0, order.indexOf(focus))), from: [...order] };
}

/**
 * Set a frontmatter key of slide `index`, or remove it with `null`. Creates the
 * frontmatter block when the slide has none; for the first slide that block is
 * the deck's headmatter. An emptied block is removed.
 */
export function setFrontmatter(text: string, index: number, key: string, value: unknown): OpResult {
	return setFrontmatterMany(text, index, { [key]: value });
}

/** Apply a patch to slide `index`'s frontmatter. Entries the patch doesn't touch keep their lines. */
export function setFrontmatterMany(text: string, index: number, values: FmPatch): OpResult {
	const patch = Object.entries(values).map(([k, v]) => [pathOf(k), v] as [string[], unknown]);
	const doc = parse(text);
	check(doc, index);
	const b = clone(doc.blocks[index]);
	const old = b.fm ?? [];
	const touched = new Set(patch.map(([path]) => path[0]));
	const kept = new Map(old.filter((e) => e.key && !touched.has(e.key)).map((e) => [e.key, e]));
	// yaml reprints the whole map; keep the original lines of every entry the patch left alone.
	const fm = entriesOf(patchYaml(old.flatMap((e) => e.lines), patch)).map((e) => (e.key && kept.get(e.key)) || e);
	if (fm.length) {
		if (!b.fm) b.close = "---";
		b.fm = fm;
		if (b.sep === null || b.sep.trimEnd() !== "---") b.sep = "---";
	} else if (b.fm) {
		b.fm = null;
		b.close = null;
		b.sep = index === 0 ? null : "---";
		if (index === 0) b.lead = undefined;
	}
	const blocks = [...doc.blocks];
	blocks[index] = b;
	return result({ ...doc, blocks }, index);
}

/** Set or remove a key of the deck's headmatter (the first slide's frontmatter block). */
export function setHeadmatter(text: string, key: string, value: unknown): OpResult {
	return setFrontmatter(text, 0, key, value);
}

export function setHeadmatterMany(text: string, values: FmPatch): OpResult {
	return setFrontmatterMany(text, 0, values);
}

/** Hide a shown slide, or show a hidden one (clearing `disabled` too). */
export function toggleHidden(text: string, index: number): OpResult {
	const slide = parseSlides(text.replace(/^﻿/, ""))[index];
	if (!slide) throw new RangeError(`no slide ${index}`);
	return isHidden(slide)
		? setFrontmatterMany(text, index, { hide: null, ...(slide.frontmatter.disabled !== undefined ? { disabled: null } : {}) })
		: setFrontmatter(text, index, "hide", true);
}

// ------------------------------------------------------------------ notes

/**
 * The trailing HTML comment of a slide's content, as character offsets: the
 * last `<!-- … -->` that ends the trimmed content, which @slidev/parser
 * (parseSlide in core.ts) takes as presenter notes, even after a heading on the
 * same line.
 */
function notesRange(content: string): { from: number; to: number; body: string } | null {
	const end = content.trimEnd().length;
	let last: RegExpExecArray | undefined;
	for (const m of content.matchAll(/<!--([\s\S]*?)-->/g)) last = m;
	if (!last || last.index + last[0].length < end) return null;
	return { from: last.index, to: last.index + last[0].length, body: last[1] };
}

/** The presenter notes of slide `index`, or "" when it has none. */
export function getNotes(text: string, index: number): string {
	const doc = parse(text);
	check(doc, index);
	return notesRange(doc.blocks[index].content.join("\n"))?.body.trim() ?? "";
}

/** Replace slide `index`'s presenter notes; an empty string removes them. */
export function setNotes(text: string, index: number, notes: string): OpResult {
	const doc = parse(text);
	check(doc, index);
	const b = clone(doc.blocks[index]);
	const body = notes.replace(/\r\n/g, "\n").trim().replace(/-->/g, "-- >");
	const content = b.content.join("\n");
	const r = notesRange(content);
	let next: string;
	if (r) {
		const head = content.slice(0, r.from);
		const tail = content.slice(r.to);
		// A comment after text on its line, like `# One <!-- note -->`.
		const inline = head.slice(head.lastIndexOf("\n") + 1).trim() !== "";
		if (!body) next = (inline ? head.replace(/[ \t]+$/, "") : head.replace(/\s+$/, "")) + tail;
		else if (inline && !body.includes("\n")) next = `${head}<!-- ${body} -->${tail}`;
		else if (inline) next = `${head.replace(/[ \t]+$/, "")}\n\n<!--\n${body}\n-->${tail}`;
		else next = `${head}<!--\n${body}\n-->${tail}`;
	} else if (body) {
		const kept = content.replace(/\s+$/, "");
		next = `${kept}${kept ? "\n\n" : ""}<!--\n${body}\n-->${content.slice(kept.length)}`;
	} else next = content;
	b.content = next.split("\n");
	if (b.content.at(-1)?.trim() !== "" && doc.blocks.length > index + 1) b.content.push("");
	const blocks = [...doc.blocks];
	blocks[index] = b;
	return result({ ...doc, blocks }, index);
}

// ------------------------------------------------------------------ editor glue

/** The smallest single replacement that turns `before` into `after`. */
export function toChange(before: string, after: string): TextChange {
	let start = 0;
	const max = Math.min(before.length, after.length);
	while (start < max && before.charCodeAt(start) === after.charCodeAt(start)) start++;
	let endB = before.length;
	let endA = after.length;
	while (endB > start && endA > start && before.charCodeAt(endB - 1) === after.charCodeAt(endA - 1)) {
		endB--;
		endA--;
	}
	return { from: start, to: endB, insert: after.slice(start, endA) };
}

export function applyChange(text: string, c: TextChange): string {
	return text.slice(0, c.from) + c.insert + text.slice(c.to);
}
