// Build-time patches to the Slidev install in the image (image/build.sh runs
// this after npm install). They cut what `slidev dev` does on every start in
// the emulated guest, and what the first page load has to fetch through the
// relay. Users' decks are not touched: a deck can still turn each feature on.
//
//   node image/patch.mjs <app dir>      (the dir holding node_modules)
//
// Each patch replaces exact text and fails the build if it is not found, so a
// Slidev or plugin upgrade that moves the code shows up here, not as a slow or
// broken guest.
//
// 1. twoslash defaults to false (Slidev's default is true). Its transformer
//    loads TypeScript and @shikijs/vitepress-twoslash on start (7.6 s in the
//    guest). A deck with `twoslash: true` in its headmatter still gets it,
//    and `twoslash` joins the config fields Slidev restarts its server on
//    (upstream it never needs to: it is always on), so turning it on in a
//    running deck takes effect.
// 2. The MCP server (@modelcontextprotocol/*, zod) is imported when /__mcp is
//    first requested instead of statically (2.5 s in the guest).
// 3. @vitejs/plugin-vue-jsx loads Babel when it first transforms a .jsx/.tsx
//    file instead of at startup.
// 4. @vue/devtools-api is a no-op stub, so vue-router (the only importer)
//    does not pull @vue/devtools-kit (900 KB) into the page. Vue devtools
//    cannot attach to the guest's preview anyway. The stub's package.json
//    declares no dependencies: Monaco's type loader follows a package's
//    `dependencies` (vue-router -> devtools-api -> kit), and a declared
//    package that is gone answers 500.
// 5. Pre-bundling: Slidev excludes vue, vue-router, @vueuse/*, @unhead/vue,
//    floating-vue, fuse.js, shiki and a few more from optimizeDeps, so the
//    page fetches them (and their dependencies, like popmotion and unhead) as
//    hundreds of single files. They are moved to optimizeDeps.include, and
//    `vue` is aliased by bare name to its full build (Slidev's alias is an
//    absolute path, which Vite never maps to the pre-bundle, and that would
//    load a second Vue next to the one the pre-bundled deps share).
//    @shikijs/monaco moves with shiki: left out, it loads its own copy of
//    @shikijs/vscode-textmate next to the pre-bundled one, and Monaco's
//    highlighting throws ("reading 'compileAG'").
// 6. server.warmup transforms Slidev's client entry and its static imports
//    as soon as the server listens, while the page is still on its way.
// 7. jiti (Slidev loads the client's and theme's setup files with it) keeps
//    its transpile cache in node_modules/.cache/jiti next to the importing
//    file, else in /tmp/jiti. For Slidev's dist chunk that is /tmp, which
//    the warm-up does not keep: Slidev's createJiti call gets fsCache in the
//    working directory's node_modules (/work/node_modules) instead. (4.2 s
//    of Slidev's start in the guest goes to jiti without it.)
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const app = process.argv[2];
if (!app) throw new Error("usage: patch.mjs <app dir>");
const nm = join(app, "node_modules");

/** Apply [from, to] replacements to a file; each `from` must occur exactly once. */
function patch(file, pairs) {
	let s = readFileSync(file, "utf8");
	for (const [from, to] of pairs) {
		const n = s.split(from).length - 1;
		if (n !== 1) throw new Error(`${file}: expected 1 occurrence of ${JSON.stringify(from.slice(0, 80))}, found ${n}`);
		s = s.replace(from, () => to);
	}
	writeFileSync(file, s);
	console.error(`patched ${file.slice(nm.length + 1)}`);
}
/** The one file in dir matching a hashed chunk name (serve-<hash>.mjs). */
function chunk(dir, prefix) {
	const m = readdirSync(dir).filter((f) => f.startsWith(prefix) && f.endsWith(".mjs"));
	if (m.length !== 1) throw new Error(`${dir}: expected one ${prefix}*.mjs, found ${m.join(", ") || "none"}`);
	return join(dir, m[0]);
}

// 1. twoslash off by default.
patch(join(nm, "@slidev/parser/dist/core.mjs"), [["\t\ttwoslash: true,\n", "\t\ttwoslash: false,\n"]]);
patch(join(nm, "@slidev/cli/dist/cli.mjs"), [["\t\"seoMeta\"\n];\nconst FILES_CHANGE_RESTART", "\t\"seoMeta\",\n\t\"twoslash\"\n];\nconst FILES_CHANGE_RESTART"]]);

// 2 and 5: Slidev's server chunk.
const dist = join(nm, "@slidev/cli/dist");
const serve = chunk(dist, "serve-");
const MOVE = [
	"@antfu/utils", "@shikijs/magic-move/vue", "@shikijs/monaco", "@slidev/rough-notation", "@unhead/vue",
	"@vueuse/core", "@vueuse/math", "@vueuse/motion", "@vueuse/shared",
	"drauu", "floating-vue", "fuse.js", "shiki", "shiki/core", "vue-router", "vue",
];
const EXCLUDE = (() => {
	const text = readFileSync(serve, "utf8").match(/const EXCLUDE_GLOBAL = \[[^\]]*\];\n/)?.[0];
	if (!text) throw new Error(`${serve}: EXCLUDE_GLOBAL not found`);
	const list = JSON.parse(text.slice(text.indexOf("["), text.lastIndexOf("]") + 1));
	for (const d of MOVE) if (!list.includes(d)) throw new Error(`${serve}: ${d} is no longer in EXCLUDE_GLOBAL`);
	return { text, list };
})();
patch(serve, [
	// 2. MCP: lazy.
	[
		`import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";\nimport { McpServer } from "@modelcontextprotocol/server";\nimport { z } from "zod";\n`,
		`let NodeStreamableHTTPServerTransport, McpServer, z, noSchema, frontmatterSchema;\n` +
		`// unslidev (image/patch.mjs): the MCP server's modules load on the first /__mcp request.\n` +
		`async function loadMcp() {\n` +
		`\tif (z) return;\n` +
		`\t[{ NodeStreamableHTTPServerTransport }, { McpServer }, { z }] = await Promise.all([import("@modelcontextprotocol/node"), import("@modelcontextprotocol/server"), import("zod")]);\n` +
		`\tnoSchema = z.number().int().min(1).describe("Slide number (1-based, as displayed in the presentation)");\n` +
		`\tfrontmatterSchema = z.record(z.string(), z.any()).optional().describe("Slide frontmatter (YAML headmatter of the slide) as an object, e.g. { \\"layout\\": \\"two-cols\\" }");\n` +
		`}\n`,
	],
	[`const noSchema = z.number().int().min(1).describe("Slide number (1-based, as displayed in the presentation)");\n`, ""],
	[`const frontmatterSchema = z.record(z.string(), z.any()).optional().describe("Slide frontmatter (YAML headmatter of the slide) as an object, e.g. { \\"layout\\": \\"two-cols\\" }");\n`, ""],
	[`function createSlidevMcpServer(ctx) {\n`, `async function createSlidevMcpServer(ctx) {\n\tawait loadMcp();\n`],
	[`const mcp = createSlidevMcpServer(ctx);\n\t\t\t\t\tconst transport = new NodeStreamableHTTPServerTransport(`, `const mcp = await createSlidevMcpServer(ctx);\n\t\t\t\t\tconst transport = new NodeStreamableHTTPServerTransport(`],
	// 5. Pre-bundle the client's dependencies.
	[EXCLUDE.text, `const EXCLUDE_GLOBAL = ${JSON.stringify(EXCLUDE.list.filter((d) => !MOVE.includes(d)), null, "\t")};\n`],
	[`const INCLUDE_GLOBAL = [\n`, `const INCLUDE_GLOBAL = [\n${MOVE.map((d) => `\t"${d}",\n`).join("")}`],
	// 6. Warm up: transform the client's entry and its static imports as soon as the server
	//    listens, before the preview's first request asks for them.
	[
		`resolveViteConfigs(options, { optimizeDeps: { entries: [join(options.clientRoot, "main.ts")] } }, viteConfig`,
		`resolveViteConfigs(options, { optimizeDeps: { entries: [join(options.clientRoot, "main.ts")] }, server: { warmup: { clientFiles: [join(options.clientRoot, "main.ts")] } } }, viteConfig`,
	],
	// 7. jiti's cache in /work, so the warm-up bakes it.
	[
		`createJiti(fileURLToPath(import.meta.url), { moduleCache: false })`,
		`createJiti(fileURLToPath(import.meta.url), { moduleCache: false, fsCache: join(process.cwd(), "node_modules/.cache/jiti") })`,
	],
	[
		`find: "vue",\n\t\t\t\t\t\t\treplacement: await resolveImportPath("vue/dist/vue.esm-bundler.js", true)`,
		`find: /^vue$/,\n\t\t\t\t\t\t\treplacement: "vue/dist/vue.esm-bundler.js"`,
	],
]);
const stdio = chunk(dist, "stdio-");
patch(stdio, [["await createSlidevMcpServer({", "await (await createSlidevMcpServer({"], ["}).connect(new StdioServerTransport());", "})).connect(new StdioServerTransport());"]]);

// 3. Babel for JSX on demand.
const jsx = join(nm, "@vitejs/plugin-vue-jsx/dist/index.mjs");
patch(jsx, [
	[
		`import * as babel from "@babel/core";\nimport { types } from "@babel/core";\nimport jsx from "@vue/babel-plugin-jsx";\n`,
		`let babel, types, jsx;\n// unslidev (image/patch.mjs): Babel loads on the first .jsx/.tsx transform.\n` +
		`async function loadBabel() {\n\tif (babel) return;\n\tconst [b, j] = await Promise.all([import("@babel/core"), import("@vue/babel-plugin-jsx")]);\n\tbabel = b; types = b.types; jsx = j.default;\n}\n`,
	],
	[`if (filter(id) || filter(filepath)) {\n`, `if (filter(id) || filter(filepath)) {\n\t\t\t\t\tawait loadBabel();\n`],
]);

// 4. Vue devtools: a stub API, and no kit.
const STUB = "addCustomCommand addCustomTab onDevToolsClientConnected onDevToolsConnected removeCustomCommand setupDevToolsPlugin setupDevtoolsPlugin".split(" ");
const api = join(nm, "@vue/devtools-api/dist");
if (!existsSync(api)) throw new Error(`${api} is missing`);
const esm = `// unslidev (image/patch.mjs): Vue devtools are off in the guest.\n${STUB.map((n) => `export function ${n}() {}`).join("\n")}\n`;
const cjs = `"use strict";\n// unslidev (image/patch.mjs): Vue devtools are off in the guest.\n${STUB.map((n) => `exports.${n} = function ${n}() {};`).join("\n")}\n`;
for (const f of readdirSync(api)) rmSync(join(api, f));
for (const f of ["index.js", "index-node.js"]) writeFileSync(join(api, f), esm);
for (const f of ["index.cjs", "index-node.cjs"]) writeFileSync(join(api, f), cjs);
writeFileSync(join(api, "index.d.ts"), STUB.map((n) => `export declare function ${n}(...args: any[]): void;`).join("\n") + "\n");
// Its package.json says what the stub is: no dependencies (the kit is gone), and types.
const apiPkg = join(api, "../package.json");
const { name, version, type, license } = JSON.parse(readFileSync(apiPkg, "utf8"));
const exports = { ".": { types: "./dist/index.d.ts", node: { import: "./dist/index-node.js", require: "./dist/index-node.cjs" }, import: "./dist/index.js", require: "./dist/index.cjs" } };
writeFileSync(apiPkg, JSON.stringify({ name, version, type, license, sideEffects: false, exports, main: "./dist/index.cjs", module: "./dist/index.js", types: "./dist/index.d.ts" }, null, 2) + "\n");
rmSync(join(nm, "@vue/devtools-kit"), { recursive: true, force: true });
console.error("stubbed @vue/devtools-api, removed @vue/devtools-kit");

// Every patched module must still parse.
for (const f of [serve, stdio, jsx, join(nm, "@slidev/parser/dist/core.mjs"), join(nm, "@slidev/cli/dist/cli.mjs")]) {
	const { status, stderr } = (await import("node:child_process")).spawnSync(process.execPath, ["--check", f], { encoding: "utf8" });
	if (status !== 0) throw new Error(`${f} does not parse after patching:\n${stderr}`);
}
