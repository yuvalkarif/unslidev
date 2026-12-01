// Writes public/images/manifest.json: size, MD5 and SHA-256 of each disk
// image there. The guest checks the bytes it got against it (md5sum of
// /dev/wdX in the VM) before trusting them: a damaged copy (a bad HTTP cache
// entry, a half-written rebuild) otherwise shows up as Node crashing.
// `themes` lists the Slidev themes baked into slidev.erofs (image/app/package.json),
// by the name a deck's headmatter gives them (`theme: seriph`), default first.
// `snapshots` lists the prebuilt warm guests (image/snapshot.mjs), one per app
// base, from their slidev-<slug>.snap.json: only those taken on these very
// images, with this SNAP_FORMAT (src/guest/index.ts) and this unkernel. Any
// other is stale (the page could not restore it): its files are deleted.
//   node image/manifest.mjs [dir]      (image/build.sh runs it; default public/images)
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";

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

const format = Number(/^const SNAP_FORMAT = (\d+);$/m.exec(readFileSync(new URL("../src/guest/index.ts", import.meta.url), "utf8"))?.[1]);
const unkernel = JSON.parse(readFileSync(new URL("../node_modules/unkernel/package.json", import.meta.url), "utf8")).version;
const disks = ["alpine.erofs", "slidev.erofs"].map((n) => `${n}#sha256:${out[n]?.sha256}`);
const SNAP_FILE = /^slidev-[A-Za-z0-9-]+\.(?:snap\.zst|preview\.pack)$/;
const snapshots = [], stale = [];
for (const name of readdirSync(dir).filter((n) => /^slidev-[A-Za-z0-9-]+\.snap\.json$/.test(n)).sort()) {
	const { build, ...e } = JSON.parse(readFileSync(new URL(name, dir), "utf8"));
	const why = e.disks?.join("\n") !== disks.join("\n") ? "other images"
		: e.format !== format ? `format ${e.format}, not ${format}`
		: build?.unkernel !== unkernel ? `unkernel ${build?.unkernel}, not ${unkernel}`
		: [e, e.preview].filter(Boolean).some((f) => !existsSync(new URL(f.file, dir)) || statSync(new URL(f.file, dir)).size !== f.size) ? "its files are missing or another size"
		: null;
	if (why) {
		stale.push(`${name} (${why})`);
		rmSync(new URL(name, dir));
		for (const f of [e.file, e.preview?.file]) if (SNAP_FILE.test(f ?? "")) rmSync(new URL(f, dir), { force: true });
	} else snapshots.push(e);
}
// Snapshot files no entry lists (a run that failed half-way, a hand-made test file).
for (const name of readdirSync(dir).filter((n) => SNAP_FILE.test(n))) {
	if (!snapshots.some((e) => e.file === name || e.preview?.file === name)) { rmSync(new URL(name, dir)); stale.push(name); }
}
out.snapshots = snapshots.sort((a, b) => a.appBase.localeCompare(b.appBase));
writeFileSync(new URL("manifest.json", dir), `${JSON.stringify(out, null, "\t")}\n`);
console.error(`manifest: ${Object.keys(out).filter((k) => k !== "themes" && k !== "snapshots").join(", ")}; themes ${out.themes.join(", ")}; ` +
	`snapshots ${snapshots.map((e) => e.appBase).join(", ") || "none"}${stale.length ? `; dropped ${stale.join(", ")}` : ""}`);
