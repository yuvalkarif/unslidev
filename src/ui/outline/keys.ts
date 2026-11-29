import type { SlideInfo } from "../slides.ts";

/**
 * Keys for the outline's items that survive a reorder: a hash of the slide's
 * content, plus how many identical slides came before it.
 */
export function slideKeys(doc: string, slides: SlideInfo[]): string[] {
	const lines = doc.replace(/^﻿/, "").split(/\r?\n/);
	const seen = new Map<string, number>();
	return slides.map((s) => {
		let h = 5381;
		const text = lines.slice(s.contentLine, s.endLine).join("\n").trim();
		for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
		const base = (h >>> 0).toString(36);
		const n = seen.get(base) ?? 0;
		seen.set(base, n + 1);
		return `${base}-${n}`;
	});
}
