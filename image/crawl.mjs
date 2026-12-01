// What image/warm.mjs and image/snapshot.mjs do to a Slidev that runs in an
// unkernel VM under Node: fetch its pages, and crawl the page's whole module
// graph as a browser would load it (dynamic imports included), until Vite has
// transformed every module and optimized every dependency.

/** get(path): GET http://localhost:<port><path> in the guest, retried while nothing listens (`tries` × 0.5 s). */
export function guestGet(vm, port, base, tries = 600) {
	return async (path) => {
		for (let i = 0; ; i++) {
			try {
				const r = await vm.fetch(`http://localhost:${port}${path}`, { headers: { accept: path === base ? "text/html" : "*/*" } });
				return { status: r.status, type: r.headers.get("content-type") ?? "", text: await r.text() };
			} catch (e) {
				if (i > tries) throw e;
				await new Promise((r) => setTimeout(r, 500));
			}
		}
	};
}

/** Fetch the page and every module it imports, statically or dynamically, as a browser would, and the editor's layouts module. */
export async function crawl(get, base) {
	const page = await get(base);
	const entries = [...page.text.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]);
	if (page.status !== 200 || !entries.some((u) => u.endsWith("/main.ts"))) throw new Error(`the page (${page.status}) has no client entry (main.ts):\n${page.text.slice(0, 2000)}`);
	// And what the editor fetches beside the preview (src/ui/components/SlidePreview.vue layouts()): Slidev's
	// layouts module, which imports every layout (most of them no deck of the crawl uses).
	const seen = new Set([...entries, `${base}@slidev/layouts`]);
	const queue = [...seen];
	const failed = [];
	const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g;
	const next = async () => {
		for (;;) {
			const u = queue.shift();
			if (u === undefined) return;
			const r = await get(u);
			if (r.status >= 400) { failed.push(`${r.status} ${u}`); continue; }
			// Pre-bundled deps (shiki's hundreds of language chunks among them) import only each other.
			if (u.includes("/node_modules/.vite/deps/")) continue;
			if (!/javascript/.test(r.type)) continue;
			for (const m of r.text.matchAll(IMPORT)) {
				const spec = m[1];
				if (!spec.startsWith("/") && !spec.startsWith(".")) continue;
				const abs = new URL(spec, `http://x${u}`);
				const p = abs.pathname + abs.search;
				if (!p.startsWith(base) || seen.has(p)) continue;
				seen.add(p);
				queue.push(p);
			}
		}
	};
	// Several at a time, as a browser asks; new entries arrive while workers run.
	while (queue.length) await Promise.all(Array.from({ length: 8 }, next));
	return { modules: seen.size, failed };
}

/**
 * Crawl until a crawl loads every module (the client entry among them) and sets off no
 * re-optimization of Vite's deps. A module that fails while the deps are re-optimized
 * (504 Outdated Optimize Dep) loads on a later crawl; one that still fails after a few
 * fails the build, so a broken image is not packed. log(): Slidev's log so far.
 */
export async function settle(label, { get, base, log, say }) {
	const optimizations = async () => ((await log()).match(/optimiz/gi) ?? []).length;
	for (let attempt = 1; ; attempt++) {
		const before = await optimizations();
		const c = await crawl(get, base);
		const reoptimized = (await optimizations()) > before;
		say(`${label}: crawled ${c.modules} modules (${c.failed.length} failed${reoptimized ? ", deps re-optimized" : ""})`);
		if (!c.failed.length && !reoptimized) return c;
		if (attempt === 5) {
			const tail = (await log()).split("\n").slice(-40).join("\n");
			throw new Error(`${label}: modules still fail after ${attempt} crawls:\n${c.failed.slice(0, 20).join("\n")}\n--- slidev.log\n${tail}`);
		}
		await new Promise((r) => setTimeout(r, 5000)); // let the optimizer finish and the page reload
	}
}
