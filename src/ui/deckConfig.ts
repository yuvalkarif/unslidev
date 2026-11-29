// The deck's settings as Slidev 53.1.0 resolves them from the headmatter
// (resolveConfig and getDefaultConfig in @slidev/parser's core): Slidev's
// defaults, then `config:`, then the top-level keys, with fonts, drawings,
// htmlAttrs and themeConfig merged key by key. Theme defaults are left out:
// only the preview knows the theme's package.json.

const asMap = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** getDefaultConfig() in @slidev/parser 53.1.0. */
export const SLIDEV_DEFAULTS: Readonly<Record<string, unknown>> = Object.freeze({
	theme: "default",
	title: "Slidev",
	titleTemplate: "%s - Slidev",
	addons: [],
	remoteAssets: false,
	monaco: true,
	monacoTypesSource: "local",
	monacoTypesAdditionalPackages: [],
	monacoTypesIgnorePackages: [],
	monacoRunAdditionalDeps: [],
	monacoRunUseStrict: true,
	download: false,
	export: {},
	info: false,
	highlighter: "shiki",
	twoslash: true,
	lineNumbers: false,
	colorSchema: "auto",
	routerMode: "history",
	aspectRatio: 16 / 9,
	canvasWidth: 980,
	exportFilename: "",
	selectable: false,
	themeConfig: {},
	fonts: {},
	favicon: "https://cdn.jsdelivr.net/gh/slidevjs/slidev/assets/favicon.png",
	drawings: {},
	plantUmlServer: "https://www.plantuml.com/plantuml",
	codeCopy: true,
	magicMoveCopy: true,
	author: "",
	record: "dev",
	css: "unocss",
	presenter: true,
	browserExporter: "dev",
	htmlAttrs: {},
	transition: null,
	editor: true,
	mcp: true,
	contextMenu: null,
	wakeLock: true,
	pwa: false,
	remote: false,
	mdc: false,
	comark: false,
	seoMeta: {},
	notesAutoRuby: {},
	duration: "30min",
	timer: "stopwatch",
	magicMoveDuration: 800,
	shiki: {},
	preloadImages: true,
	clickAnimation: "",
});

/** Settings whose maps Slidev merges key by key across `config:` and the top level. */
export const MERGED_KEYS = ["fonts", "drawings", "htmlAttrs", "themeConfig"] as const;

/** resolveDrawings' defaults, so `drawings: { enabled: true }` reads the same as no drawings at all. */
const DRAWINGS_DEFAULTS = { enabled: true, persist: false, presenterOnly: false, syncAll: true };

/**
 * The settings the headmatter itself makes: `{ ...config, ...headmatter }`,
 * with the merged maps merged. No defaults, so an unset key stays unset.
 */
export function explicitConfig(headmatter: Record<string, unknown>): Record<string, unknown> {
	const config = asMap(headmatter.config);
	const out: Record<string, unknown> = { ...config, ...headmatter };
	for (const k of MERGED_KEYS) if (k in config || k in headmatter) out[k] = { ...asMap(config[k]), ...asMap(headmatter[k]) };
	return out;
}

/** parseAspectRatio in @slidev/parser 53.1.0, but an invalid ratio is kept as written instead of throwing. */
function aspectRatio(v: unknown): unknown {
	if (typeof v === "number") return v;
	if (typeof v !== "string") return v;
	if (!Number.isNaN(+v)) return +v;
	const [w = "", h = ""] = v.split(/[:/x|]/);
	const r = Number.parseFloat(w.trim()) / Number.parseFloat(h.trim());
	return Number.isFinite(r) ? r : v;
}

/** Every deck setting as Slidev resolves it, defaults included. */
export function resolveDeckConfig(headmatter: Record<string, unknown>): Record<string, unknown> {
	const explicit = explicitConfig(headmatter);
	const out: Record<string, unknown> = { ...SLIDEV_DEFAULTS, ...explicit };
	for (const k of MERGED_KEYS) out[k] = { ...asMap(SLIDEV_DEFAULTS[k]), ...asMap(explicit[k]) };
	out.drawings = { ...DRAWINGS_DEFAULTS, ...asMap(out.drawings) };
	if (out.highlighter === "shikiji") out.highlighter = "shiki";
	if (out.colorSchema !== "dark" && out.colorSchema !== "light") out.colorSchema = "auto";
	out.aspectRatio = aspectRatio(out.aspectRatio);
	return out;
}

/**
 * The value to write at a top-level path ("lineNumbers", "drawings.enabled")
 * of the headmatter. Removing the key (null) would expose a different value set
 * under `config:`; then `fallback`, the value removal means, is written instead.
 */
export function deckWriteValue(headmatter: Record<string, unknown>, path: string, value: unknown, fallback: unknown): unknown {
	if (value !== null && value !== undefined) return value;
	let nested: unknown = asMap(headmatter.config);
	for (const p of path.split(".")) nested = asMap(nested)[p];
	if (nested === undefined || JSON.stringify(nested) === JSON.stringify(fallback)) return null;
	return fallback;
}

// ------------------------------------------------------------------ the Deck settings form

export interface DeckForm {
	theme: string;
	title: string;
	sans: string;
	serif: string;
	mono: string;
	aspectRatio: string;
	colorSchema: string;
	transition: string;
	drawingsEnabled: boolean;
	drawingsPersist: boolean;
	record: string;
	lineNumbers: boolean;
	mdc: boolean;
	canvasWidth: number | null;
}

export type FontKey = "sans" | "serif" | "mono";

const text = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "");

/**
 * The form for a headmatter, each field read from the setting Slidev uses: the
 * top level over `config:`. The title follows Slidev's precedence: the
 * headmatter's `title`, then `inferred` (the first slide's title, see
 * inferredTitle in slides.ts), then `config.title`.
 */
export function deckForm(headmatter: Record<string, unknown>, inferred?: unknown): { form: DeckForm; fontLists: Record<FontKey, boolean> } {
	const c = explicitConfig(headmatter);
	const fonts = asMap(c.fonts);
	const drawings = asMap(c.drawings);
	const font = (k: FontKey) => (Array.isArray(fonts[k]) ? (fonts[k] as unknown[]).map(text).join(", ") : text(fonts[k]));
	const scheme = c.colorSchema;
	return {
		form: {
			theme: text(c.theme),
			title: text(headmatter.title ?? (inferred || undefined) ?? asMap(headmatter.config).title),
			sans: font("sans"),
			serif: font("serif"),
			mono: font("mono"),
			aspectRatio: text(c.aspectRatio),
			colorSchema: scheme === "light" || scheme === "dark" ? scheme : "auto",
			transition: text(c.transition),
			drawingsEnabled: drawings.enabled !== false,
			drawingsPersist: !!drawings.persist,
			record: c.record === undefined || c.record === null ? "dev" : text(c.record),
			lineNumbers: !!c.lineNumbers,
			mdc: !!c.mdc,
			canvasWidth: typeof c.canvasWidth === "number" ? c.canvasWidth : null,
		},
		// Fonts written as YAML lists are shown joined and written back as lists.
		fontLists: { sans: Array.isArray(fonts.sans), serif: Array.isArray(fonts.serif), mono: Array.isArray(fonts.mono) },
	};
}

/**
 * The headmatter patch for the fields that changed, nested ones by path, so the
 * rest of `fonts` or `drawings` stays as written. Clearing a field removes its
 * top-level key, unless `config:` sets a different value that would then take
 * over: then the value Slidev uses when neither is set is written instead.
 */
export function deckPatch(headmatter: Record<string, unknown>, base: DeckForm, form: DeckForm, fontLists: Record<FontKey, boolean>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	const set = (k: keyof DeckForm, path: string, value: unknown, fallback: unknown) => {
		if (form[k] !== base[k]) out[path] = deckWriteValue(headmatter, path, value, fallback);
	};
	const str = (k: "theme" | "title" | "aspectRatio" | "transition") => form[k].trim() || null;
	set("theme", "theme", str("theme"), SLIDEV_DEFAULTS.theme);
	set("title", "title", str("title"), SLIDEV_DEFAULTS.title);
	set("aspectRatio", "aspectRatio", str("aspectRatio"), "16/9");
	// An empty transition is none, like Slidev's default null, which a patch can't write.
	set("transition", "transition", str("transition"), "");
	set("colorSchema", "colorSchema", form.colorSchema === "auto" ? null : form.colorSchema, "auto");
	set("record", "record", form.record === "dev" ? null : form.record === "true" ? true : form.record === "false" ? false : form.record, "dev");
	set("lineNumbers", "lineNumbers", form.lineNumbers || null, false);
	set("mdc", "mdc", form.mdc || null, false);
	set("canvasWidth", "canvasWidth", form.canvasWidth, SLIDEV_DEFAULTS.canvasWidth);
	for (const k of ["sans", "serif", "mono"] as const) {
		const v = form[k].trim();
		const value = !v
			? null
			: fontLists[k]
				? v
						.split(",")
						.map((f) => f.trim())
						.filter(Boolean)
				: v;
		// No font is an empty list: resolveFonts reads "" as a font named "".
		set(k, `fonts.${k}`, value, []);
	}
	set("drawingsEnabled", "drawings.enabled", form.drawingsEnabled ? null : false, true);
	set("drawingsPersist", "drawings.persist", form.drawingsPersist || null, false);
	return out;
}
