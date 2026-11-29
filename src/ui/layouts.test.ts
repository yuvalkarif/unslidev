import { afterEach, describe, expect, it, vi } from "vitest";
import { colorSchemaValue, deckColorSchema, FALLBACK_THEMES, forcedColorSchema, layoutNamesFromModule, loadThemes } from "./layouts.ts";

describe("layoutNamesFromModule", () => {
	it("reads names from the module Slidev 53.1.0 generates, invalid identifiers included", () => {
		// The shape of templateLayouts in @slidev/cli 53.1.0, after Vite rewrote the import paths.
		const source = [
			'import __layout_cover from "/@fs/opt/slidev/app/node_modules/@slidev/client/layouts/cover.vue"',
			'import __layout_iframe-left from "/@fs/opt/slidev/app/node_modules/@slidev/client/layouts/iframe-left.vue"',
			'import __layout_my-layout from "/@fs/work/layouts/my-layout.vue?t=1"',
			"",
			"export default {",
			'"cover": __layout_cover,',
			'"iframe-left": __layout_iframe-left,',
			'"my-layout": __layout_my-layout',
			"}",
		].join("\n");
		expect(layoutNamesFromModule(source)).toEqual(["cover", "iframe-left", "my-layout"]);
		expect(layoutNamesFromModule("<!doctype html><title>404</title>")).toEqual([]);
	});
});

describe("forcedColorSchema", () => {
	it("follows the scheme the preview resolved", () => {
		expect(forcedColorSchema({}, "dark")).toBe("dark");
		expect(forcedColorSchema({ colorSchema: "dark" }, "auto")).toBeNull();
	});

	it("falls back to colorSchema, then config.colorSchema, as Slidev resolves them", () => {
		expect(forcedColorSchema({ config: { colorSchema: "dark" } })).toBe("dark");
		expect(forcedColorSchema({ colorSchema: "light", config: { colorSchema: "dark" } })).toBe("light");
		expect(forcedColorSchema({ colorSchema: "auto", config: { colorSchema: "dark" } })).toBeNull();
		expect(forcedColorSchema({}, null)).toBeNull();
	});
});

describe("loadThemes", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("offers only the default theme until the manifest lists the image's themes", async () => {
		expect(FALLBACK_THEMES).toEqual(["default"]);
		vi.stubGlobal("location", { href: "http://localhost/" });
		vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ themes: ["@slidev/theme-seriph", "apple-basic", "default"] })));
		expect(await loadThemes()).toEqual(["default", "seriph", "apple-basic"]);
	});
});

describe("deckColorSchema", () => {
	it("reads config.colorSchema when the top level doesn't set one", () => {
		expect(deckColorSchema({ config: { colorSchema: "dark" } })).toBe("dark");
		expect(deckColorSchema({ colorSchema: "light", config: { colorSchema: "dark" } })).toBe("light");
		expect(deckColorSchema({ colorSchema: "auto", config: { colorSchema: "dark" } })).toBe("auto");
		expect(deckColorSchema({})).toBe("auto");
	});
});

describe("colorSchemaValue", () => {
	it("writes auto explicitly when removing the key would expose a forced config.colorSchema", () => {
		expect(colorSchemaValue({ colorSchema: "light", config: { colorSchema: "dark" } }, "auto")).toBe("auto");
		expect(colorSchemaValue({ colorSchema: "light" }, "auto")).toBeNull();
		expect(colorSchemaValue({ config: { colorSchema: "auto" } }, "auto")).toBeNull();
		expect(colorSchemaValue({}, "dark")).toBe("dark");
	});
});
