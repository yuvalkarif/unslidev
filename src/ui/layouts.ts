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

/**
 * Before the manifest answers, or without one: only the theme every Slidev
 * install has. The others come from public/images/manifest.json `themes`, the
 * list the image was built with.
 */
export const FALLBACK_THEMES = ["default"];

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
			/* no manifest (mock, dev without an image): only the default theme */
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

/**
 * Layout names from the source of Slidev's `/@slidev/layouts` module. Slidev
 * 53.1.0 generates it as `import __layout_<name> from "…"` lines and
 * `export default { "<name>": __layout_<name>, … }`. Names like `iframe-left`
 * make `__layout_iframe-left` an invalid identifier, so the module can't be
 * imported (SyntaxError); its text still lists every layout.
 */
export function layoutNamesFromModule(source: string): string[] {
	const names = [...source.matchAll(/^\s*"((?:[^"\\\n]|\\.)+)"\s*:\s*__layout_/gm)].map((m) => m[1]);
	return [...new Set(names)];
}

/**
 * The colour scheme the deck forces, or null when it follows the viewer.
 * `reported` is Slidev's resolved `configs.colorSchema` from the preview, when
 * it can be read; otherwise the headmatter is resolved as Slidev does
 * (resolveConfig in @slidev/parser: `{ ...headmatter.config, ...headmatter }`).
 * A theme can force a scheme too, which only the preview knows.
 */
export function forcedColorSchema(headmatter: Record<string, unknown>, reported?: unknown): "light" | "dark" | null {
	const pick = (v: unknown) => (v === "light" || v === "dark" ? v : null);
	if (typeof reported === "string") return pick(reported);
	const config = headmatter.config && typeof headmatter.config === "object" ? (headmatter.config as Record<string, unknown>) : {};
	return pick(headmatter.colorSchema ?? config.colorSchema);
}

const configOf = (headmatter: Record<string, unknown>) =>
	headmatter.config && typeof headmatter.config === "object" ? (headmatter.config as Record<string, unknown>) : {};

/**
 * The deck's colorSchema setting as Slidev resolves it: a top-level
 * `colorSchema` over `config.colorSchema`, and anything but light or dark is auto.
 */
export function deckColorSchema(headmatter: Record<string, unknown>): "auto" | "light" | "dark" {
	const v = "colorSchema" in headmatter ? headmatter.colorSchema : configOf(headmatter).colorSchema;
	return v === "light" || v === "dark" ? v : "auto";
}

/**
 * The top-level `colorSchema` to write for a choice. Auto removes the key,
 * unless `config.colorSchema` forces a scheme that would then take over:
 * then it's written as `auto`.
 */
export function colorSchemaValue(headmatter: Record<string, unknown>, choice: string): string | null {
	if (choice !== "auto") return choice;
	const nested = configOf(headmatter).colorSchema;
	return nested === "light" || nested === "dark" ? "auto" : null;
}
