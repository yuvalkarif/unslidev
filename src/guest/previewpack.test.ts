import { describe, expect, it } from "vitest";
import { cacheable, parsePack, storedHeaders, type PackEntry } from "./previewpack.ts";

/** A pack as image/snapshot.mjs writes it (before gzip). */
function pack(entries: Array<Omit<PackEntry, "body"> & { body: string }>, json?: string): Uint8Array {
	const enc = new TextEncoder();
	let offset = 0;
	const bodies = entries.map((e) => enc.encode(e.body));
	const index = enc.encode(json ?? JSON.stringify({ entries: entries.map((e, i) => { const r = { path: e.path, status: e.status, headers: e.headers, offset, length: bodies[i]!.length }; offset += bodies[i]!.length; return r; }) }));
	const out = new Uint8Array(4 + index.length + offset);
	new DataView(out.buffer).setUint32(0, index.length, true);
	out.set(index, 4);
	let at = 4 + index.length;
	for (const b of bodies) { out.set(b, at); at += b.length; }
	return out;
}

const prefix = "/vm/prebuilt/3030";
const imm = { "cache-control": "max-age=31536000,immutable", "content-type": "text/javascript" };

describe("parsePack", () => {
	it("reads each entry's body", () => {
		const es = parsePack(pack([
			{ path: `${prefix}/node_modules/.vite/deps/vue.js?v=1`, status: 200, headers: imm, body: "export default 1" },
			{ path: `${prefix}/node_modules/.vite/deps/x.js?v=1`, status: 200, headers: { "Content-Type": "text/javascript" }, body: "x" },
		]));
		expect(es.map((e) => new TextDecoder().decode(e.body))).toEqual(["export default 1", "x"]);
		expect(es[1]!.headers).toEqual({ "content-type": "text/javascript" });
	});

	it("refuses a truncated or malformed pack", () => {
		const good = pack([{ path: "/a", status: 200, headers: {}, body: "abc" }]);
		expect(() => parsePack(good.subarray(0, 3))).toThrow();
		expect(() => parsePack(good.subarray(0, good.length - 1))).toThrow(/entry 0/);
		expect(() => parsePack(pack([], JSON.stringify({ entries: [{ path: "a", status: 200, headers: {}, offset: 0, length: 0 }] })))).toThrow();
		expect(() => parsePack(pack([], "{}"))).toThrow(/no entries/);
		const big = pack([{ path: "/a", status: 200, headers: {}, body: "" }]);
		new DataView(big.buffer).setUint32(0, 1e6, true);
		expect(() => parsePack(big)).toThrow(/index/);
	});
});

describe("what goes in the cache", () => {
	const e = (path: string, headers: Record<string, string> = imm, status = 200): PackEntry => ({ path, status, headers, body: new Uint8Array() });
	it("only what vm-sw.js caches: optimized deps under the prefix, 200, immutable", () => {
		expect(cacheable(e(`${prefix}/node_modules/.vite/deps/vue.js?v=1`), prefix)).toBe(true);
		expect(cacheable(e(`${prefix}/slides.md?v=1`), prefix)).toBe(false);
		expect(cacheable(e(`/vm/other/3030/node_modules/.vite/deps/vue.js?v=1`), prefix)).toBe(false);
		expect(cacheable(e(`${prefix}/node_modules/.vite/deps/vue.js?v=1`, imm, 304), prefix)).toBe(false);
		expect(cacheable(e(`${prefix}/node_modules/.vite/deps/vue.js?v=1`, { "cache-control": "no-cache" }), prefix)).toBe(false);
		expect(cacheable(e(`${prefix}/node_modules/.vite/deps/vue.js?v=1`, { ...imm, vary: "*" }), prefix)).toBe(false);
		expect(cacheable(e(`${prefix}/node_modules/.vite/deps/vue.js?v=1`, { ...imm, vary: "Origin" }), prefix)).toBe(true);
	});

	it("stores the headers as vm-sw.js does", () => {
		const h = storedHeaders({ ...imm, "set-cookie": "a=b", "cross-origin-embedder-policy": "unsafe-none", connection: "keep-alive" });
		expect(h.get("set-cookie")).toBeNull();
		expect(h.get("connection")).toBeNull();
		expect(h.get("cross-origin-embedder-policy")).toBe("require-corp");
		expect(h.get("cross-origin-resource-policy")).toBe("same-origin");
		expect(h.get("cache-control")).toBe(imm["cache-control"]);
	});
});
