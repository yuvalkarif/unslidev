// Slide-level edits to slides.md, as pure functions from one document to the
// next. Each op parses the document with parseSlides (the same splitting rules
// as Slidev), works on whole slide blocks and frontmatter entries, and returns
// the new text plus the 0-based line to put the cursor on. `toChange` turns the
// result into one minimal replacement, so the editor applies it as a single
// undoable transaction and unchanged text keeps its position.
import { isAlias, isCollection, isMap, isNode, isPair, isScalar, parseDocument, type Document, type Pair, type YAMLMap } from "yaml";
import { resolveDeckConfig } from "./deckConfig.ts";
import { isHidden, parseSlides, yamlFence } from "./slides.ts";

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

interface Block {
	/** The raw line that opens the slide ("---", "----", …), or null for a first slide without headmatter. */
	sep: string | null;
	/** The YAML lines between the frontmatter's "---" lines, or null when the slide has no "---" frontmatter block. */
	fm: string[] | null;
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

function parse(text: string): Doc {
	const bom = text.startsWith("﻿") ? "﻿" : "";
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
				fm: lines.slice(a + 1, fmEnd),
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
		return [...lead, b.sep ?? "---", ...b.fm, ...(b.close !== null ? [b.close] : []), ...b.content];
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
	return { ...b, fm: b.fm ? [...b.fm] : null, content: [...b.content] };
}

function check(doc: Doc, index: number) {
	if (!Number.isInteger(index) || index < 0 || index >= doc.blocks.length) throw new RangeError(`no slide ${index}`);
}

/**
 * A "---" with no closing "---" makes Slidev read the rest of slides.md as
 * YAML. Adding a slide after it would close it in the wrong place and swallow
 * the slide's text, so slide ops wait until it's closed.
 */
function assertClosed(doc: Doc, index?: number) {
	const i = index ?? doc.blocks.findIndex((b) => b.fm && b.close === null);
	if (i >= 0 && doc.blocks[i].fm && doc.blocks[i].close === null)
		throw new Error(`Slide ${i + 1}'s frontmatter has no closing "---", so Slidev reads the rest of slides.md as its YAML. Close it first.`);
}

// ------------------------------------------------------------------ YAML

function parseYaml(lines: string[], what: string): Document {
	const doc: Document = parseDocument(lines.join("\n"));
	if (doc.errors.length) throw new Error(`${what} isn't valid YAML: ${doc.errors[0].message.split("\n")[0]}`);
	if (doc.contents === null) doc.contents = doc.createNode({});
	if (!isMap(doc.contents)) throw new Error(`${what} isn't a YAML map`);
	return doc;
}

function yamlLines(doc: Document): string[] {
	if (!isMap(doc.contents) || !doc.contents.items.length) return [];
	return doc.toString({ lineWidth: 0 }).replace(/\n$/, "").split("\n");
}

const itemsOf = (doc: Document) => (doc.contents as YAMLMap<unknown, unknown>).items as Pair<unknown, unknown>[];

/** A top-level key's name from its parsed node, so `"theme"` and `theme` are the same key. */
function keyName(p: Pair<unknown, unknown>): string | null {
	return isScalar(p.key) && (typeof p.key.value === "string" || typeof p.key.value === "number") ? String(p.key.value) : null;
}

/** Anchors defined and aliases used under a node. */
function refs(node: unknown, out: { anchors: Set<string>; aliases: Set<string> }) {
	if (!node || typeof node !== "object") return;
	if (isAlias(node)) {
		out.aliases.add(node.source);
		return;
	}
	if (isPair(node)) {
		refs(node.key, out);
		refs(node.value, out);
		return;
	}
	if (isNode(node) && node.anchor) out.anchors.add(node.anchor);
	if (isCollection(node)) for (const item of node.items) refs(item, out);
}

function refsOf(pairs: Pair<unknown, unknown>[]) {
	const out = { anchors: new Set<string>(), aliases: new Set<string>() };
	for (const p of pairs) refs(p, out);
	return out;
}

const ALIAS_SPLIT = "The deck's headmatter uses a YAML alias across deck settings and the first slide's own keys, so it can't be split. Write the value out in place of the alias first.";

/**
 * Split the headmatter into the deck's settings and the first slide's own keys,
 * classifying each key by its parsed name and rebuilding both halves from the
 * Document, so flow maps, quoted keys and comments survive.
 */
function splitYaml(lines: string[]): { deck: string[]; own: string[] } {
	const doc = parseYaml(lines, "The deck's headmatter");
	const isDeck = (p: Pair<unknown, unknown>) => {
		const k = keyName(p);
		return k === null || DECK_KEY_SET.has(k);
	};
	const items = itemsOf(doc);
	const deck = refsOf(items.filter(isDeck));
	const own = refsOf(items.filter((p) => !isDeck(p)));
	if ([...deck.aliases].some((a) => !deck.anchors.has(a)) || [...own.aliases].some((a) => !own.anchors.has(a))) throw new Error(ALIAS_SPLIT);
	const part = (keep: boolean) => {
		const c = doc.clone();
		(c.contents as YAMLMap).items = itemsOf(c).filter((p) => isDeck(p) === keep);
		if (!keep) c.commentBefore = c.comment = null;
		return yamlLines(c);
	};
	return { deck: part(true), own: part(false) };
}

const asMap = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

const show = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));

/**
 * The headmatter of a slide that becomes first: the deck's settings followed by
 * its own keys. Its keys that Slidev reads as deck settings there, like
 * `transition` or `title`, would change the whole deck, so the op is refused
 * when any setting Slidev resolves (defaults included) would come out different.
 */
function mergeYaml(deck: string[], own: string[]): string[] {
	if (!own.length) return deck;
	const d = parseYaml(deck, "The deck's headmatter");
	const o = parseYaml(own, "The new first slide's frontmatter");
	const dj = (d.toJS() ?? {}) as Record<string, unknown>;
	const oj = (o.toJS() ?? {}) as Record<string, unknown>;
	const kept: Pair<unknown, unknown>[] = [];
	for (const p of itemsOf(o)) {
		const k = keyName(p);
		if (k !== null && k in dj) {
			if (JSON.stringify(dj[k]) === JSON.stringify(oj[k])) continue;
			throw new Error(
				`The deck sets ${k}: ${show(dj[k])} and the slide that would become first sets ${k}: ${show(oj[k])}. ` +
					"Both live in the first slide's headmatter, so one would be lost. Change or remove one of them first.",
			);
		}
		kept.push(p);
	}
	const before = resolveDeckConfig(dj);
	const after = resolveDeckConfig({ ...dj, ...oj });
	for (const k of DECK_KEYS) {
		if (k === "config" || JSON.stringify(before[k]) === JSON.stringify(after[k])) continue;
		// Without a top-level title, Slidev takes the deck's title from the first
		// slide's title, name or first heading (loadMarkdown in @slidev/parser
		// fs.ts), so putting another slide first changes the title by design, the
		// same whether that slide sets `title:` or only has a heading. A top-level
		// title on both sides is caught above.
		if (k === "title" && !("title" in dj)) continue;
		const ownKey = k in oj ? k : `config.${k}`;
		const ownValue = k in oj ? oj[k] : (asMap(oj.config)[k] ?? after[k]);
		const deckSide =
			k in dj
				? `The deck sets ${k}: ${show(dj[k])}`
				: k in asMap(dj.config)
					? `The deck sets config.${k}: ${show(asMap(dj.config)[k])}`
					: `The deck leaves ${k} at Slidev's default${before[k] === undefined ? "" : ` (${show(before[k])})`}`;
		throw new Error(
			`${deckSide} and the slide that would become first sets ${ownKey}: ${show(ownValue)}. ` +
				"In the first slide's headmatter it would apply to the whole deck. Change or remove one of them first.",
		);
	}
	if (!deck.length) return own;
	const da = refsOf(itemsOf(d)).anchors;
	const or = refsOf(kept);
	if ([...or.anchors].some((a) => da.has(a)) || [...or.aliases].some((a) => !or.anchors.has(a))) throw new Error(ALIAS_SPLIT);
	itemsOf(d).push(...kept);
	return yamlLines(d);
}

/**
 * Refuse a result Slidev would read differently: a different number of slides,
 * or a frontmatter block, new or rebuilt, that isn't valid YAML any more
 * (including an alias whose anchor was left behind). Blocks the document
 * already had, byte for byte, are left to the user.
 */
function validate(before: Doc, r: OpResult): OpResult {
	const known = new Set(before.blocks.flatMap((b) => (b.fm ? [b.fm.join("\n")] : [])));
	const body = r.text.replace(/^﻿/, "");
	const lines = body.split(/\r?\n/);
	const slides = parseSlides(body);
	if (slides.length !== (r.from ?? before.blocks).length) throw new Error("The edit would change where slides.md splits into slides, so slides.md was left as it was.");
	for (const s of slides) {
		if (!s.frontmatterLines) continue;
		const [a, b] = s.frontmatterLines;
		const raw = lines.slice(a + 1, b).join("\n");
		if (known.has(raw)) continue;
		const doc = parseDocument(raw);
		let ok = !doc.errors.length;
		if (ok)
			try {
				doc.toJS();
			} catch {
				ok = false;
			}
		if (!ok) throw new Error(`The edit would leave slide ${s.index + 1}'s frontmatter as invalid YAML, so slides.md was left as it was.`);
	}
	return r;
}

// ------------------------------------------------------------------ the deck's headmatter

interface Split {
	slides: Block[];
	/** The first slide as it was, in `slides`. */
	head: Block;
	/** The headmatter split into deck settings and the first slide's own keys, worked out on first use. */
	parts(): { deck: string[]; own: string[] };
}

/**
 * The first block's headmatter holds both deck settings and the first slide's
 * own keys. While that slide stays first its block is kept as written; once it
 * moves, is copied or removed, the headmatter is split so the deck's settings
 * stay first.
 */
function splitHead(doc: Doc): Split {
	assertClosed(doc);
	const slides = doc.blocks.map(clone);
	const head = slides[0];
	let parts: { deck: string[]; own: string[] } | undefined;
	return { slides, head, parts: () => (parts ??= head.fm ? splitYaml(head.fm) : { deck: [], own: [] }) };
}

const RE_FENCE_OPEN = /^\s*```ya?ml\s*$/;
const RE_FENCE_CLOSE = /^\s*```\s*$/;

const FENCED_HEAD =
	"The deck's headmatter is a ```yaml block on the first slide, which Slidev only reads there. Move it into a --- block first.";

/**
 * An emptied "---" block is normally dropped, but then Slidev would read a
 * ```yaml block opening the slide's body as its frontmatter. Keep the block,
 * empty, when that would happen.
 */
function keepEmptyBlock(content: string[]): [] | null {
	return yamlFence(content) ? [] : null;
}

/** Put the deck settings on whichever slide is first now, and tidy the slides that moved. */
function joinHead(doc: Doc, split: Split, blocks: Block[]): Doc {
	const before = doc.blocks;
	const { head } = split;
	const first = blocks[0];
	if (first !== head) {
		if (!head.fm && yamlFence(head.content)) throw new Error(FENCED_HEAD);
		const { deck, own } = split.parts();
		if (blocks.includes(head) && head.fm) {
			head.fm = own.length ? own : keepEmptyBlock(head.content);
			head.sep = "---";
			head.close = "---";
			head.lead = undefined;
		}
		// Below a "---" headmatter, Slidev reads a ```yaml block as code: fold it into the headmatter.
		const fence = deck.length && !first.fm ? yamlFence(first.content) : null;
		if (fence) {
			if (!RE_FENCE_OPEN.test(first.content[fence.open]) || !RE_FENCE_CLOSE.test(first.content[fence.close]))
				throw new Error("The slide that would become first keeps its frontmatter in a ```yaml block that shares its lines with other text. Edit it in slides.md first.");
			first.fm = first.content.slice(fence.open + 1, fence.close);
			first.content = first.content.slice(fence.close + 1);
		}
		// With no deck settings to fold it into, the ```yaml block stays, and Slidev reads it as the headmatter.
		const kept = !deck.length && !first.fm ? yamlFence(first.content) : null;
		if (kept) mergeYaml([], kept.yaml.split("\n"));
		const fm = mergeYaml(deck, first.fm ?? []);
		if (fm.length) {
			first.fm = fm;
			first.sep = "---";
			first.close ??= "---";
		} else if (first.fm && keepEmptyBlock(first.content)) {
			first.fm = [];
			first.sep = "---";
			first.close ??= "---";
		} else {
			first.fm = null;
			first.sep = null;
		}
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
 * Apply a patch to frontmatter lines through yaml's Document, by key, so
 * comments, quoting and the keys around the edited ones stay as they were. A
 * scalar that keeps its type keeps its quoting style; one that changes type is
 * replaced. A nested edit under an alias is refused: it would either change the
 * anchor's other uses or replace the shared map.
 */
function patchYaml(lines: string[], patch: [string[], unknown][], what = "The frontmatter"): string[] {
	const doc = parseYaml(lines, what);
	for (const [path, value] of patch) {
		for (let n = 1; n < path.length; n++) {
			const parent = doc.getIn(path.slice(0, n), true);
			if (isAlias(parent))
				throw new Error(`${path.slice(0, n).join(".")} is a YAML alias (*${parent.source}), so ${path.join(".")} can't be changed here. Edit it in slides.md.`);
		}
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
	return yamlLines(doc);
}

function yamlFor(values: Record<string, unknown>): string[] {
	return patchYaml([], Object.entries(values).map(([k, v]) => [pathOf(k), v]));
}

/** Slide `index`'s frontmatter, parsed as YAML the way Slidev reads it, from a "---" block or a ```yaml block. */
export function getFrontmatter(text: string, index: number): Record<string, unknown> {
	check(parse(text), index);
	return parseSlides(text.replace(/^﻿/, ""))[index].frontmatter;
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
	const fm = yamlFor({ ...(spec.layout ? { layout: spec.layout } : {}), ...spec.frontmatter, ...(spec.layout ? { layout: spec.layout } : {}) });
	const content = (spec.content ?? DEFAULT_CONTENT).replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n");
	return { sep: "---", fm: fm.length ? fm : null, close: "---", content: ["", ...content, ""], touched: true };
}

/** Insert a new slide after slide `index` (-1 puts it first). */
export function insertSlide(text: string, index: number, spec: NewSlide = {}): OpResult {
	const doc = parse(text);
	if (index !== -1) check(doc, index);
	const split = splitHead(doc);
	const { slides } = split;
	const at = index + 1;
	slides.splice(at, 0, newBlock(spec));
	const from: (number | null)[] = doc.blocks.map((_, i) => i);
	from.splice(at, 0, null);
	return validate(doc, { ...result(joinHead(doc, split, slides), at), from });
}

/** Copy slide `index` right after itself. The first slide's deck settings stay with the deck. */
export function duplicateSlide(text: string, index: number): OpResult {
	const doc = parse(text);
	check(doc, index);
	const split = splitHead(doc);
	const { slides } = split;
	const copy: Block = { ...clone(slides[index]), lead: undefined, touched: true };
	if (index === 0) {
		if (!copy.fm && yamlFence(copy.content)) throw new Error(FENCED_HEAD);
		const own = split.parts().own;
		copy.fm = own.length ? own : keepEmptyBlock(copy.content);
		copy.close = "---";
		copy.sep = "---";
	}
	if (copy.sep === null) copy.sep = "---";
	slides.splice(index + 1, 0, copy);
	const from: (number | null)[] = doc.blocks.map((_, i) => i);
	from.splice(index + 1, 0, null);
	return validate(doc, { ...result(joinHead(doc, split, slides), index + 1), from });
}

/** Remove slide `index`. Removing the first slide keeps the deck's headmatter on the new first slide. */
export function deleteSlide(text: string, index: number): OpResult {
	const doc = parse(text);
	check(doc, index);
	const split = splitHead(doc);
	const { slides } = split;
	if (slides.length === 1)
		return validate(doc, { ...result(joinHead(doc, split, [{ sep: null, fm: null, close: null, content: [""] }]), 0), from: [null] });
	slides.splice(index, 1);
	if (index === 0) slides[0].touched = true;
	const from = doc.blocks.map((_, i) => i).filter((i) => i !== index);
	return validate(doc, { ...result(joinHead(doc, split, slides), Math.min(index, slides.length - 1)), from });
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
	const split = splitHead(doc);
	const { slides } = split;
	const next = order.map((old, i) => {
		if (old === i) return slides[old];
		// Keep the object, so joinHead still knows the old first slide.
		const b = slides[old];
		b.lead = undefined;
		b.touched = true;
		return b;
	});
	return validate(doc, { ...result(joinHead(doc, split, next), Math.max(0, order.indexOf(focus))), from: [...order] });
}

/**
 * Set a frontmatter key of slide `index`, or remove it with `null`. Creates the
 * frontmatter block when the slide has none; for the first slide that block is
 * the deck's headmatter. An emptied block is removed.
 */
export function setFrontmatter(text: string, index: number, key: string, value: unknown): OpResult {
	return setFrontmatterMany(text, index, { [key]: value });
}

/**
 * Apply a patch to slide `index`'s frontmatter, key by key through yaml's
 * Document. A slide whose frontmatter is a ```yaml block gets that block
 * edited in place.
 */
export function setFrontmatterMany(text: string, index: number, values: FmPatch): OpResult {
	const patch = Object.entries(values).map(([k, v]) => [pathOf(k), v] as [string[], unknown]);
	const doc = parse(text);
	check(doc, index);
	assertClosed(doc, index);
	const b = clone(doc.blocks[index]);
	const what = index === 0 ? "The deck's headmatter" : `Slide ${index + 1}'s frontmatter`;
	const fence = b.fm ? null : yamlFence(b.content);
	if (fence) {
		if (!RE_FENCE_OPEN.test(b.content[fence.open]) || !RE_FENCE_CLOSE.test(b.content[fence.close]))
			throw new Error(`${what} is a \`\`\`yaml block that shares its lines with other text. Edit it in slides.md.`);
		const lines = patchYaml(b.content.slice(fence.open + 1, fence.close), patch, what);
		const rest = b.content.slice(fence.close + 1);
		// Emptied, the block goes, unless a ```yaml example right after it would then be read as the frontmatter.
		if (lines.length || keepEmptyBlock(rest)) b.content.splice(fence.open + 1, fence.close - fence.open - 1, ...lines);
		else b.content.splice(fence.open, fence.close - fence.open + 1 + (rest[0]?.trim() === "" ? 1 : 0));
	} else {
		const fm = patchYaml(b.fm ?? [], patch, what);
		if (fm.length) {
			if (!b.fm) b.close = "---";
			b.fm = fm;
			if (b.sep === null || b.sep.trimEnd() !== "---") b.sep = "---";
		} else if (b.fm && (keepEmptyBlock(b.content) || (!b.content.some((l) => l.trim()) && (index === 0 || index === doc.blocks.length - 1)))) {
			// Also kept on a bodyless first or last slide: without the block there, the slide would vanish
			// (at the end of the file, or merged into the next slide's frontmatter).

			b.fm = [];
			b.sep = "---";
			b.close ??= "---";
		} else if (b.fm) {
			b.fm = null;
			b.close = null;
			b.sep = index === 0 ? null : "---";
			if (index === 0) b.lead = undefined;
			// A bare "---" right above the next slide's "---" would open a frontmatter block there.
			else if (!b.content.length && index < doc.blocks.length - 1) b.content = [""];
		}
	}
	const blocks = [...doc.blocks];
	blocks[index] = b;
	return validate(doc, result({ ...doc, blocks }, index));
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
