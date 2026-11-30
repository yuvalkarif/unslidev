// Writes public/images/manifest.json: size, MD5 and SHA-256 of each disk
// image there. The guest checks the bytes it got against it (md5sum of
// /dev/wdX in the VM) before trusting them: a damaged copy (a bad HTTP cache
// entry, a half-written rebuild) otherwise shows up as Node crashing.
// `themes` lists the Slidev themes baked into slidev.erofs (image/app/package.json),
// by the name a deck's headmatter gives them (`theme: seriph`), default first.
//   node image/manifest.mjs [dir]      (image/build.sh runs it; default public/images)
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";

import { pathToFileURL } from "node:url";

const dir = process.argv[2] ? pathToFileURL(`${process.argv[2].replace(/\/$/, "")}/`) : new URL("../public/images/", import.meta.url);
const out = {};
for (const name of ["alpine.erofs", "slidev.erofs"]) {
	const file = new URL(name, dir);
	if (!existsSync(file)) continue;
	const md5 = createHash("md5"), sha = createHash("sha256");
	for await (const b of createReadStream(file)) { md5.update(b); sha.update(b); }
	out[name] = { size: statSync(file).size, md5: md5.digest("hex"), sha256: sha.digest("hex") };
}
const deps = Object.keys(JSON.parse(readFileSync(new URL("app/package.json", import.meta.url), "utf8")).dependencies);
out.themes = deps.filter((d) => d.startsWith("@slidev/theme-")).map((d) => d.slice("@slidev/theme-".length))
	.sort((a, b) => (b === "default") - (a === "default") || a.localeCompare(b));
writeFileSync(new URL("manifest.json", dir), `${JSON.stringify(out, null, "\t")}\n`);
console.error(`manifest: ${Object.keys(out).filter((k) => k !== "themes").join(", ")}; themes ${out.themes.join(", ")}`);
