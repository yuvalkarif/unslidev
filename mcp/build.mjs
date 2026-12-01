// Bundles the relay into one file with its dependencies: mcp/dist/unslidev-mcp.mjs,
// for npm or to copy to another machine (node unslidev-mcp.mjs, Node 18+).
import { build } from "esbuild";

await build({
	entryPoints: [new URL("server.ts", import.meta.url).pathname],
	outfile: new URL("dist/unslidev-mcp.mjs", import.meta.url).pathname,
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node18",
	// ws's optional native add-ons; it falls back to JavaScript without them.
	external: ["bufferutil", "utf-8-validate"],
	banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
	logLevel: "info",
});
