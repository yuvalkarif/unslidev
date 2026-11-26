// Downloads the unkernel release assets the browser needs that are not in the
// npm tarball: the Alpine distro image (alpine.erofs). Writes public/images/.
import { createWriteStream, existsSync, mkdirSync, readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)));
const tag = pkg.dependencies.unkernel.match(/download\/([^/]+)\//)[1];
const out = new URL("../public/images/", import.meta.url);
mkdirSync(out, { recursive: true });
for (const name of ["alpine.erofs", "distros.json"]) {
	const dest = new URL(name, out);
	if (existsSync(dest) && !process.argv.includes("--force")) { console.log(`have ${name}`); continue; }
	const url = `https://github.com/pithings/unkernel/releases/download/${tag}/${name}`;
	console.log(`fetch ${url}`);
	const res = await fetch(url);
	if (!res.ok) throw new Error(`${url}: ${res.status}`);
	await pipeline(Readable.fromWeb(res.body), createWriteStream(dest));
}
