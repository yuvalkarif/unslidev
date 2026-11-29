// Slidev's built-in layouts (@slidev/client/layouts) and starter content for
// a new slide in each, plus the values the property panels offer.
import type { NewSlide } from "./slideOps.ts";

export const BUILTIN_LAYOUTS = [
	"default",
	"center",
	"cover",
	"intro",
	"section",
	"statement",
	"fact",
	"quote",
	"end",
	"full",
	"none",
	"two-cols",
	"two-cols-header",
	"image",
	"image-left",
	"image-right",
	"iframe",
	"iframe-left",
	"iframe-right",
	"error",
	"404",
] as const;

/** Layouts worth offering for a new slide (not the error pages). */
export const NEW_SLIDE_LAYOUTS = BUILTIN_LAYOUTS.filter((l) => l !== "error" && l !== "404");

const IMAGE = "https://cover.sli.dev";
const URL = "https://sli.dev";

export function newSlideFor(layout: string): NewSlide {
	switch (layout) {
		case "default":
			return {};
		case "cover":
		case "intro":
			return { layout, content: "# Title\n\nA subtitle" };
		case "section":
			return { layout, content: "# Section" };
		case "statement":
			return { layout, content: "# A statement" };
		case "fact":
			return { layout, content: "# 100%\n\nA fact worth stating" };
		case "quote":
			return { layout, content: '# "A quote"\n\nSomeone' };
		case "end":
			return { layout, content: "# Thank you" };
		case "two-cols":
			return { layout, content: "# Left\n\n::right::\n\n# Right" };
		case "two-cols-header":
			return { layout, content: "# Header\n\n::left::\n\nLeft\n\n::right::\n\nRight" };
		case "image":
			return { layout, frontmatter: { image: IMAGE }, content: "" };
		case "image-left":
		case "image-right":
			return { layout, frontmatter: { image: IMAGE }, content: "# Title\n\nText beside the image" };
		case "iframe":
			return { layout, frontmatter: { url: URL }, content: "" };
		case "iframe-left":
		case "iframe-right":
			return { layout, frontmatter: { url: URL }, content: "# Title\n\nText beside the page" };
		default:
			return { layout, content: "# New slide" };
	}
}

export const TRANSITIONS = ["fade", "fade-out", "slide-left", "slide-right", "slide-up", "slide-down", "view-transition", "none"] as const;

/** Themes the image may carry; public/images/manifest.json `themes` overrides this. */
export const FALLBACK_THEMES = ["default", "seriph", "apricot", "bricks", "shibainu"];

let themes: Promise<string[]> | undefined;
/** The themes baked into the Slidev image, from its manifest when it lists them. */
export function loadThemes(): Promise<string[]> {
	themes ??= (async () => {
		try {
			const base = import.meta.env.VITE_IMAGES_BASE ?? `${import.meta.env.BASE_URL}images/`;
			const r = await fetch(new globalThis.URL("manifest.json", new globalThis.URL(base, location.href)), { cache: "no-cache" });
			const m = (await r.json()) as { themes?: unknown };
			const list = Array.isArray(m.themes) ? m.themes.filter((t): t is string => typeof t === "string") : [];
			if (list.length) return [...new Set(["default", ...list.map((t) => t.replace(/^(@slidev\/)?theme-/, ""))])];
		} catch {
			/* no manifest (mock, dev without an image): use the known list */
		}
		return FALLBACK_THEMES;
	})();
	return themes;
}

/**
 * The URL of Slidev's `@slidev/layouts` module on the dev server. The guest's
 * previewUrl is root-relative ("/unslidev/vm/<id>/3030/"), so it's resolved
 * against the page first.
 */
export function layoutsModuleUrl(previewUrl: string, pageHref: string): string {
	return new globalThis.URL("@slidev/layouts", new globalThis.URL(previewUrl, pageHref)).href;
}
