// The warm-up run of image/build.sh: boots the staged Slidev image in unkernel
// under Node exactly as the browser guest does (src/guest/index.ts: the same
// mounts, /work overlay, flags and environment), lets Slidev serve a deck,
// crawls the page's whole module graph (crawl.mjs: as a browser would load it,
// dynamic imports included), then switches the deck to each other baked-in theme
// (Slidev restarts its server on a theme change) and crawls again, and takes
// out of the overlay's upper layer what that
// run wrote that the next one can reuse:
//   /work/node_modules/.vite   Vite's optimized dependencies (esbuild bundles
//                              and _metadata.json; its hash covers root,
//                              resolve, plugins, NODE_ENV and the lockfile,
//                              not the base, so it holds for every vmId)
//   /work/.cache/node          Node's compile cache (V8 code cache by path and
//                              content), NODE_COMPILE_CACHE at runtime
//   /work/node_modules/.cache  jiti's cache: Slidev's TypeScript setup and
//                              config files, transpiled (babel), by content
// as a tar (paths relative to /work), which build.sh unpacks into /app.
//
//   node image/warm.mjs <slidev.erofs> <alpine.erofs> <deck.md> <out.tar>
import { readFileSync, writeFileSync } from "node:fs";
import { createKernel } from "unkernel";
import { guestGet, settle as settleCrawl } from "./crawl.mjs";

const [image, distro, deckPath, outTar] = process.argv.slice(2);
if (!outTar) throw new Error("usage: warm.mjs <slidev.erofs> <alpine.erofs> <deck.md> <out.tar>");
const deck = readFileSync(deckPath, "utf8");
if (!/^theme: default$/m.test(deck)) throw new Error(`${deckPath} must say "theme: default" in its headmatter`);
// The themes image/app/package.json installs (manifest.mjs lists the same ones).
const themes = Object.keys(JSON.parse(readFileSync(new URL("app/package.json", import.meta.url), "utf8")).dependencies)
	.filter((d) => d.startsWith("@slidev/theme-")).map((d) => d.slice("@slidev/theme-".length)).filter((t) => t !== "default");
const PORT = 3030;
const BASE = `/vm/warmup/${PORT}/`;
const t0 = Date.now();
const say = (m) => console.error(`[warm ${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);

const vm = await createKernel({
	distro, disks: [{ kind: "file", path: image, readOnly: true }],
	worker: true, cpus: 4, memoryMiB: 2048, log: () => {},
});
const sh = async (cmd, opts = {}) => {
	const r = await vm.exec("sh", ["-c", cmd], { user: "root", ...opts });
	if (r.exitCode !== 0) throw new Error(`${cmd.slice(0, 80)}: exit ${r.exitCode}: ${opts.encoding === "buffer" ? "" : r.stderr}`);
	return r;
};
try {
	say("booted; mounting");
	// Keep in step with src/guest/index.ts (mount, env, flags).
	await sh([
		"set -e",
		"mkdir -p /opt/slidev /tmp/ov/up /tmp/ov/wk /work",
		"mount -t erofs -o ro /dev/wdb /opt/slidev",
		"mount -t overlay overlay -o lowerdir=/opt/slidev/app,upperdir=/tmp/ov/up,workdir=/tmp/ov/wk /work",
		"cat > /work/slides.md",
		// Node writes its compile cache at exit: SIGTERM ends Slidev by process.exit() so that it does.
		"echo 'process.on(\"SIGTERM\", () => process.exit(0));' > /tmp/exit-on-term.cjs",
	].join("\n"), { input: readFileSync(deckPath) });
	const args = ["node_modules/@slidev/cli/bin/slidev.mjs", "slides.md", "--port", String(PORT), "--bind", "127.0.0.1", "--base", BASE, "--log", "info"];
	await sh([
		"cd /work",
		"export LD_LIBRARY_PATH=/opt/slidev/lib PATH=/opt/slidev/node/bin:/usr/sbin:/usr/bin:/sbin:/bin NODE_ENV=development NO_COLOR=1 HOME=/root",
		"export NODE_COMPILE_CACHE=/work/.cache/node",
		`setsid sh -c 'node --require /tmp/exit-on-term.cjs ${args.join(" ")} > /tmp/slidev.log 2>&1; echo "exit $?" >> /tmp/slidev.log' </dev/null >/dev/null 2>&1 &`,
	].join("\n"));

	const get = guestGet(vm, PORT, BASE);
	const first = await get(BASE);
	say(`Slidev answers (${first.status})`);
	const slidevLog = async () => (await sh("cat /tmp/slidev.log")).stdout;
	const settle = (label) => settleCrawl(label, { get, base: BASE, log: slidevLog, say });
	await settle("default");

	// Each other theme: Slidev restarts in the same process (theme change), loads the theme's
	// setup and UnoCSS config (jiti's cache, Node's compile cache), and its page may import
	// deps the default theme's does not (Vite's cache). The deps hash does not cover the theme.
	for (const theme of themes) {
		const restarts = (await sh(`grep -c 'theme .*@slidev/theme-' /tmp/slidev.log || true`)).stdout.trim();
		await sh("cat > /work/.slides.md.tmp && mv -f /work/.slides.md.tmp /work/slides.md", { input: deck.replace(/^theme: default$/m, `theme: ${theme}`) });
		for (let i = 0; ; i++) {
			const log = (await sh("cat /tmp/slidev.log")).stdout;
			if ((log.match(/theme .*@slidev\/theme-/g) ?? []).length > Number(restarts)) break; // the banner: the new server listens
			if (/^exit \d+$/m.test(log)) throw new Error(`Slidev exited on the switch to ${theme}:\n${log.slice(-2000)}`);
			if (i > 600) throw new Error(`Slidev did not restart with ${theme}`);
			await new Promise((r) => setTimeout(r, 500));
		}
		await settle(`theme ${theme}`);
	}
	const log = (await sh("cat /tmp/slidev.log")).stdout;
	console.error(log.split("\n").filter((l) => /optimiz|error|warn/i.test(l)).slice(-15).join("\n"));

	await sh("kill -TERM $(pidof node); for i in $(seq 120); do pidof node >/dev/null || exit 0; sleep 0.5; done; exit 1");
	say(`Slidev stopped: ${(await sh("tail -n 1 /tmp/slidev.log")).stdout.trim()}`);
	// Everything the run wrote but the deck: caches by content (Vite's deps, Node's code cache,
	// jiti's transpiled config and setup files in node_modules/.cache) and Slidev's generated files.
	// Regular files and links only: no whiteouts (character devices), and not the deck.
	const list = "find . -mindepth 1 \\( -type f -o -type l \\) ! -path ./slides.md ! -path ./.slides.md.tmp";
	const du = (await sh(`cd /tmp/ov/up && ${list} | cut -d/ -f2-3 | sort | uniq -c | sort -rn | head -12; du -sh .`)).stdout;
	say(`kept (files per directory):\n${du}`);
	const tar = await sh(`cd /tmp/ov/up && ${list} > /tmp/keep.list && tar -cf - -T /tmp/keep.list`, { encoding: "buffer", maxBuffer: 512 * 2 ** 20 });
	writeFileSync(outTar, tar.stdout);
	say(`wrote ${outTar} (${(tar.stdout.length / 2 ** 20).toFixed(1)} MiB)`);
} finally {
	await vm.stop();
}
process.exit(0);
