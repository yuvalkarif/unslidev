// Client-side slide outline. Mirrors the splitting rules of @slidev/parser
// (parseSync in @slidev/parser/core) so slide numbers here match the routes of
// the Slidev dev server running in the guest:
//   - a line starting with "---" ends the current slide;
//   - if that line is not "----…" and the next line is non-blank, the block up
//     to the next exact "---" line is the slide's frontmatter (for the first
//     slide: the deck's headmatter);
//   - "---" inside ``` fences or HTML comments is ignored;
//   - slides with `hide: true` / `disabled: true` get no route number.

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
	frontmatter: Record<string, string>;
	/** Line ranges [from, to] (0-based, inclusive) of the frontmatter block incl. both "---". */
	frontmatterLines?: [number, number];
}

const RE_FENCE = /^\s*`{3,}/;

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

/** Shallow YAML: top-level `key: value` pairs only (enough for title/layout/hide). */
function parseShallowYaml(lines: string[]): Record<string, string> {
	const out: Record<string, string> = {};
	for (const line of lines) {
		const m = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
		if (!m) continue;
		let v = m[2].replace(/\s+#.*$/, "").trim();
		if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
		out[m[1]] = v;
	}
	return out;
}

function stripInline(s: string): string {
	return s
		.replace(/<[^>]+>/g, "")
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/[*_`~]+/g, "")
		.replace(/\{[^}]*\}\s*$/, "")
		.trim();
}

function titleOf(content: string[], fm: Record<string, string>): string {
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
	if (fm.title) return fm.title;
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
		const frontmatter = parseShallowYaml(fmLines);
		const content = lines.slice(contentStart, end);
		const firstText = content.findIndex((l) => l.trim() !== "");
		// Let the "---" separator line belong to the slide it opens.
		const startLine = !fmRange && start > 0 && lines[start - 1].startsWith("---") ? start - 1 : start;
		slides.push({
			index: slides.length,
			no: null,
			startLine,
			contentLine: Math.min(contentStart, end),
			bodyLine: firstText < 0 ? Math.min(contentStart, end) : contentStart + firstText,
			endLine: end,
			title: titleOf(content, frontmatter),
			layout: frontmatter.layout,
			frontmatter,
			frontmatterLines: fmRange,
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
		const hidden = /^(true|yes)$/i.test(s.frontmatter.hide ?? "") || /^(true|yes)$/i.test(s.frontmatter.disabled ?? "");
		s.no = hidden ? null : ++no;
	}
	return slides;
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
