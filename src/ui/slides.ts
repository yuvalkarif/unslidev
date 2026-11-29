// Client-side slide outline. Mirrors the splitting rules of @slidev/parser
// (parseSync in @slidev/parser/core) so slide numbers here match the routes of
// the Slidev dev server running in the guest:
//   - a line starting with "---" ends the current slide;
//   - if that line is not "----…" and the next line is non-blank, the block up
//     to the next exact "---" line is the slide's frontmatter (for the first
//     slide: the deck's headmatter);
//   - "---" inside ``` fences or HTML comments is ignored;
//   - a slide without a "---" frontmatter block whose text starts with a
//     ```yaml fence takes that block as its frontmatter (block frontmatter,
//     RE_YAML_CODEBLOCK in @slidev/parser core);
//   - slides whose `hide` or `disabled` is truthy once parsed as YAML get no
//     route number (@slidev/parser fs.ts: `if (fm.disabled || fm.hide) return`).
import { parseDocument } from "yaml";

export interface SlideInfo {
	/** 0-based index among all parsed slides. */
	index: number;
	/** 1-based route number (Slidev's "/<no>"), or null for hidden slides. */
	no: number | null;
	/** 0-based line of the slide's first line (its "---" when it has one). */
	startLine: number;
	/** 0-based first line of the slide's markdown content. */
	contentLine: number;
	/** 0-based first non-blank content line (contentLine when the slide is empty). */
	bodyLine: number;
	/** 0-based exclusive end line. */
	endLine: number;
	title: string;
	layout?: string;
	/** The frontmatter as Slidev reads it: YAML 1.2, so `hide: "false"` is the string "false". */
	frontmatter: Record<string, unknown>;
	/** Skipped by Slidev: no route, no number. */
	hidden: boolean;
	/** Line ranges [from, to] (0-based, inclusive) of the frontmatter block incl. both "---". */
	frontmatterLines?: [number, number];
	/** For block frontmatter: the 0-based lines [from, to] of its ```yaml fence, both fence lines included. */
	fencedFrontmatter?: [number, number];
}

const RE_FENCE = /^\s*`{3,}/;
// @slidev/parser's RE_YAML_CODEBLOCK, matched against a slide's text.
const RE_YAML_BLOCK = /^\s*```ya?ml([\s\S]*?)```/;

const newlines = (s: string) => s.split("\n").length - 1;

/**
 * A slide's block frontmatter: its text (the lines after any separator) starts
 * with a ```yaml fence. `open` and `close` index `lines`; `yaml` is what
 * Slidev parses, everything between "```yaml" and the next "```".
 */
export function yamlFence(lines: string[]): { open: number; close: number; yaml: string } | null {
	const text = lines.join("\n");
	const m = RE_YAML_BLOCK.exec(text);
	if (!m) return null;
	return { open: newlines(m[0].slice(0, m[0].indexOf("`"))), close: newlines(m[0]), yaml: m[1] };
}

function htmlCommentState(line: string, inComment: boolean): boolean {
	let cursor = 0;
	while (cursor < line.length) {
		if (inComment) {
			const end = line.indexOf("-->", cursor);
			if (end < 0) return true;
			inComment = false;
			cursor = end + 3;
		} else {
			const start = line.indexOf("<!--", cursor);
			if (start < 0) return false;
			const end = line.indexOf("-->", start + 4);
			if (end < 0) return true;
			cursor = end + 3;
		}
	}
	return inComment;
}

/** A frontmatter block's YAML as @slidev/parser reads it (`parseDocument(raw).toJSON()`), or {} when it isn't a map. */
export function parseFrontmatter(yaml: string): Record<string, unknown> {
	if (!yaml.trim()) return {};
	try {
		const data: unknown = parseDocument(yaml).toJSON();
		return data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
	} catch {
		return {};
	}
}

/** Slidev's rule: a slide whose `hide` or `disabled` is truthy is left out of the deck. */
export function isHidden(slide: Pick<SlideInfo, "frontmatter">): boolean {
	return !!(slide.frontmatter.disabled || slide.frontmatter.hide);
}

const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : undefined);

function stripInline(s: string): string {
	return s
		.replace(/<[^>]+>/g, "")
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/[*_`~]+/g, "")
		.replace(/\{[^}]*\}\s*$/, "")
		.trim();
}

function titleOf(content: string[], fm: Record<string, unknown>): string {
	let inFence = false;
	for (const line of content) {
		if (RE_FENCE.test(line)) {
			inFence = !inFence;
			continue;
		}
		if (inFence) continue;
		const m = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
		if (m) return stripInline(m[1]);
	}
	const t = str(fm.title);
	if (t) return t;
	// No heading: first meaningful text line.
	inFence = false;
	for (const line of content) {
		if (RE_FENCE.test(line)) {
			inFence = !inFence;
			continue;
		}
		if (inFence) continue;
		const t = stripInline(line.replace(/^\s*([-*+>]|\d+\.)\s+/, ""));
		if (t && !/^::\w+::$/.test(t) && !t.startsWith("<!--")) return t;
	}
	return "";
}

export function parseSlides(markdown: string): SlideInfo[] {
	const lines = markdown.replace(/^﻿/, "").split(/\r?\n/);
	const slides: SlideInfo[] = [];
	let start = 0;
	let contentStart = 0;
	let fmRange: [number, number] | undefined;
	let inHtmlComment = false;

	const slice = (end: number) => {
		if (start === end) return;
		const fmLines = fmRange ? lines.slice(fmRange[0] + 1, fmRange[1]) : [];
		let frontmatter = parseFrontmatter(fmLines.join("\n"));
		let content = lines.slice(contentStart, end);
		let fenced: [number, number] | undefined;
		const fence = fmRange ? null : yamlFence(content);
		if (fence) {
			frontmatter = parseFrontmatter(fence.yaml);
			fenced = [contentStart + fence.open, contentStart + fence.close];
			content = content.slice(fence.close + 1);
		}
		const textStart = fenced ? fenced[1] + 1 : contentStart;
		const firstText = content.findIndex((l) => l.trim() !== "");
		// Let the "---" separator line belong to the slide it opens.
		const startLine = !fmRange && start > 0 && lines[start - 1].startsWith("---") ? start - 1 : start;
		slides.push({
			index: slides.length,
			no: null,
			startLine,
			contentLine: Math.min(contentStart, end),
			bodyLine: firstText < 0 ? Math.min(textStart, end) : textStart + firstText,
			endLine: end,
			title: titleOf(content, frontmatter),
			layout: str(frontmatter.layout),
			frontmatter,
			hidden: isHidden({ frontmatter }),
			frontmatterLines: fmRange,
			...(fenced ? { fencedFrontmatter: fenced } : {}),
		});
		start = end + 1;
		contentStart = end + 1;
		fmRange = undefined;
	};

	for (let i = 0; i < lines.length; i++) {
		const raw = lines[i];
		const line = raw.trimEnd();
		if (inHtmlComment) {
			inHtmlComment = htmlCommentState(raw, true);
			continue;
		}
		if (line.startsWith("---")) {
			slice(i);
			const next = lines[i + 1];
			if (line[3] !== "-" && next?.trim()) {
				const fmStart = i;
				start = i;
				for (i += 1; i < lines.length; i++) if (lines[i].trimEnd() === "---") break;
				contentStart = i + 1;
				fmRange = [fmStart, Math.min(i, lines.length - 1)];
			}
		} else if (RE_FENCE.test(line)) {
			const level = line.match(RE_FENCE)![0];
			let j = i + 1;
			for (; j < lines.length; j++) if (lines[j].startsWith(level)) break;
			if (j !== lines.length) i = j;
		} else {
			inHtmlComment = htmlCommentState(raw, false);
		}
	}
	if (start <= lines.length - 1) slice(lines.length);

	let no = 0;
	for (const s of slides) {
		s.no = s.hidden ? null : ++no;
	}
	return slides;
}

const RE_SLIDEV_HEADING = /^(#+) (.*)$/m;
const RE_SLIDEV_CODE_BLOCK = /^```[\s\S]+?^```/gm;

/**
 * The deck's title when its headmatter sets none: the first slide's title as
 * @slidev/parser 53.1.0 reads it (parseSlide in core.ts), from its `title` or
 * `name`, else its first heading outside code blocks and presenter notes.
 * loadMarkdown (fs.ts) then sets `headmatter.title ??= slides[0].title`, where
 * `slides` already leaves out hidden and disabled slides: the title comes from
 * the first visible slide, while an explicit headmatter title still wins.
 */
export function inferredTitle(markdown: string): unknown {
	const first = parseSlides(markdown).find((s) => !s.hidden);
	if (!first) return undefined;
	const fm = first.frontmatter;
	if (fm.title || fm.name) return fm.title || fm.name;
	const lines = markdown.replace(/^\uFEFF/, "").split(/\r?\n/);
	const from = first.fencedFrontmatter ? first.fencedFrontmatter[1] + 1 : first.contentLine;
	let content = lines.slice(from, first.endLine).join("\n").trim();
	const comments = [...content.matchAll(/<!--([\s\S]*?)-->/g)];
	const last = comments.at(-1);
	if (last && last.index + last[0].length >= content.length) content = content.slice(0, last.index).trim();
	return content.replace(RE_SLIDEV_CODE_BLOCK, "").match(RE_SLIDEV_HEADING)?.[2]?.trim() || undefined;
}

/** The slide containing a 0-based line. */
export function slideAtLine(slides: SlideInfo[], line: number): SlideInfo | undefined {
	let found: SlideInfo | undefined;
	for (const s of slides) {
		if (s.startLine <= line) found = s;
		else break;
	}
	return found;
}

/** A slide number as the UI shows it, two digits: 1 → "01". */
export function slideNo(no: number | null | undefined): string {
	return no == null ? "––" : String(no).padStart(2, "0");
}
