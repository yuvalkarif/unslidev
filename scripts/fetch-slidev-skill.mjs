// Vendors Slidev's agent skill (slidevjs/slidev skills/slidev, MIT) into
// src/webmcp/slidev-skill/ for the page's WebMCP tools to serve.
//   node scripts/fetch-slidev-skill.mjs [ref]     (default: the ref in REF below)
import { mkdir, rm, writeFile } from "node:fs/promises";

const REF = process.argv[2] ?? "dd05e1d93e4fd1aa23ff68714f25886abac92be2";
const OUT = new URL("../src/webmcp/slidev-skill/", import.meta.url);
const api = (path) => `https://api.github.com/repos/slidevjs/slidev/contents/${path}?ref=${REF}`;
const raw = (path) => `https://raw.githubusercontent.com/slidevjs/slidev/${REF}/${path}`;

async function get(url, as = "text") {
	const r = await fetch(url, { headers: { "User-Agent": "unslidev-fetch-slidev-skill" } });
	if (!r.ok) throw new Error(`${url}: ${r.status}`);
	return as === "json" ? r.json() : r.text();
}

const refs = (await get(api("skills/slidev/references"), "json")).filter((f) => f.type === "file" && f.name.endsWith(".md"));
await rm(OUT, { recursive: true, force: true });
await mkdir(new URL("references/", OUT), { recursive: true });
await writeFile(new URL("SKILL.md", OUT), await get(raw("skills/slidev/SKILL.md")));
for (const f of refs) await writeFile(new URL(`references/${f.name}`, OUT), await get(raw(f.path)));
await writeFile(new URL("LICENSE", OUT), await get(raw("LICENSE")));
await writeFile(new URL("SOURCE", OUT), `https://github.com/slidevjs/slidev/tree/${REF}/skills/slidev\n`);
console.log(`slidev skill @ ${REF}: SKILL.md and ${refs.length} references`);
