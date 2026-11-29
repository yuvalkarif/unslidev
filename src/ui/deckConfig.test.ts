import { describe, expect, it } from "vitest";
import { deckForm, deckPatch, resolveDeckConfig, type DeckForm } from "./deckConfig.ts";

/** The patch Deck settings saves after `edit` changes the form loaded from `headmatter`. */
function save(headmatter: Record<string, unknown>, edit: Partial<DeckForm>) {
	const { form, fontLists } = deckForm(headmatter);
	return deckPatch(headmatter, form, { ...form, ...edit }, fontLists);
}

const NESTED = {
	theme: "seriph",
	title: "Nested",
	aspectRatio: "4/3",
	canvasWidth: 1200,
	transition: "fade",
	colorSchema: "dark",
	lineNumbers: true,
	mdc: true,
	record: "build",
	fonts: { sans: "Inter", serif: ["Roboto Slab"], mono: "Fira Code" },
	drawings: { enabled: false, persist: true },
};

describe("deckForm", () => {
	it("shows the title Slidev uses: the headmatter's, then the first slide's, then config:", () => {
		expect(deckForm({ title: "Top", config: { title: "Nested" } }, "First").form.title).toBe("Top");
		expect(deckForm({ config: { title: "Nested" } }, "First").form.title).toBe("First");
		expect(deckForm({ config: { title: "Nested" } }).form.title).toBe("Nested");
	});

	it("reads every field from config: when the top level doesn't set it", () => {
		expect(deckForm({ config: NESTED }).form).toEqual({
			theme: "seriph",
			title: "Nested",
			sans: "Inter",
			serif: "Roboto Slab",
			mono: "Fira Code",
			aspectRatio: "4/3",
			colorSchema: "dark",
			transition: "fade",
			drawingsEnabled: false,
			drawingsPersist: true,
			record: "build",
			lineNumbers: true,
			mdc: true,
			canvasWidth: 1200,
		});
		expect(deckForm({ config: NESTED }).fontLists).toEqual({ sans: false, serif: true, mono: false });
	});

	it("prefers the top level, merging fonts and drawings key by key", () => {
		const { form } = deckForm({ theme: "default", colorSchema: "auto", fonts: { sans: "Lato" }, drawings: { enabled: true }, config: NESTED });
		expect(form).toMatchObject({ theme: "default", colorSchema: "auto", sans: "Lato", mono: "Fira Code", drawingsEnabled: true, drawingsPersist: true });
	});

	it("shows Slidev's defaults when nothing is set", () => {
		expect(deckForm({}).form).toMatchObject({ theme: "", colorSchema: "auto", record: "dev", drawingsEnabled: true, lineNumbers: false, canvasWidth: null });
	});
});

describe("deckPatch", () => {
	const cleared: Partial<DeckForm> = {
		theme: "",
		title: "",
		sans: "",
		serif: "",
		mono: "",
		aspectRatio: "",
		colorSchema: "auto",
		transition: "",
		drawingsEnabled: true,
		drawingsPersist: false,
		record: "dev",
		lineNumbers: false,
		mdc: false,
		canvasWidth: null,
	};

	it("writes an override where removing the top-level key would expose a config: value", () => {
		// Everything set at both levels, cleared in the form: the nested values must not come back.
		const patch = save({ ...NESTED, config: NESTED }, cleared);
		expect(patch).toEqual({
			theme: "default",
			title: "Slidev",
			aspectRatio: "16/9",
			transition: "",
			colorSchema: "auto",
			record: "dev",
			lineNumbers: false,
			mdc: false,
			canvasWidth: 980,
			"fonts.sans": [],
			"fonts.serif": [],
			"fonts.mono": [],
			"drawings.enabled": true,
			"drawings.persist": false,
		});
		// And the result resolves to Slidev's defaults.
		const after = resolveDeckConfig({ ...patch, config: NESTED, fonts: { sans: [], serif: [], mono: [] }, drawings: { enabled: true, persist: false } });
		const plain = resolveDeckConfig({});
		for (const k of ["theme", "title", "aspectRatio", "colorSchema", "record", "lineNumbers", "mdc", "canvasWidth", "drawings"]) expect(after[k]).toEqual(plain[k]);
		expect(after.transition).toBeFalsy();
	});

	it("removes the key when config: doesn't set a different value", () => {
		expect(save(NESTED, cleared)).toEqual(Object.fromEntries(Object.keys(save({ ...NESTED, config: NESTED }, cleared)).map((k) => [k, null])));
		expect(save({ colorSchema: "dark", config: { colorSchema: "auto" } }, { colorSchema: "auto" })).toEqual({ colorSchema: null });
	});

	it("writes changed values at the top level and leaves unchanged fields out", () => {
		expect(save({ config: NESTED }, { lineNumbers: false, sans: "Lato, Inter", serif: "A, B" })).toEqual({
			lineNumbers: false,
			"fonts.sans": "Lato, Inter",
			"fonts.serif": ["A", "B"],
		});
		expect(save({}, { colorSchema: "dark", record: "false" })).toEqual({ colorSchema: "dark", record: false });
	});
});

describe("resolveDeckConfig", () => {
	it("applies Slidev 53.1.0's defaults and normalisations", () => {
		const c = resolveDeckConfig({});
		expect(c).toMatchObject({ theme: "default", transition: null, colorSchema: "auto", aspectRatio: 16 / 9, canvasWidth: 980 });
		expect(resolveDeckConfig({ aspectRatio: "16/9", colorSchema: "weird", drawings: { enabled: true } })).toEqual(c);
		expect(resolveDeckConfig({ config: { transition: "fade" } }).transition).toBe("fade");
	});
});
