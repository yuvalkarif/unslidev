import { Unzip, UnzipInflate } from "fflate";
import { describe, expect, it } from "vitest";
import { cleanImport, zipProject } from "./archive.ts";
import { reservedFolder, SLIDEV_DIRS } from "./paths.ts";

const enc = (t: string) => new TextEncoder().encode(t);

describe("zipProject", () => {
	it("zips a root file named __proto__ like any other", () => {
		const zip = zipProject([
			{ path: "slides.md", bytes: enc("# A\n") },
			{ path: "__proto__", bytes: enc("proto") },
			{ path: "public/logo.png", bytes: new Uint8Array([1, 2, 3]) },
		]);
		// Read back entry by entry: unzipSync's result object has the same problem.
		const out = new Map<string, Uint8Array>();
		const unzip = new Unzip((f) => {
			const parts: number[] = [];
			f.ondata = (_err, chunk, final) => {
				parts.push(...chunk);
				if (final) out.set(f.name, new Uint8Array(parts));
			};
			f.start();
		});
		unzip.register(UnzipInflate);
		unzip.push(zip, true);
		expect([...out.keys()].sort()).toEqual(["__proto__", "public/logo.png", "slides.md"]);
		expect(new TextDecoder().decode(out.get("__proto__"))).toBe("proto");
		expect([...out.get("public/logo.png")!]).toEqual([1, 2, 3]);
	});
});

describe("reserved folders", () => {
	it.each(SLIDEV_DIRS)("an import with a root file named %s fails", (name) => {
		expect(() => cleanImport([{ path: "slides.md", bytes: enc("# A\n") }, { path: name, bytes: enc("x") }])).toThrow(`${name} is a folder Slidev uses`);
	});
	it("only the root names are reserved", () => {
		expect(reservedFolder("pages/components")).toBeNull();
		expect(reservedFolder("components/x.vue")).toBeNull();
		expect(cleanImport([{ path: "slides.md", bytes: enc("# A\n") }, { path: "pages/components", bytes: enc("x") }])).toHaveLength(2);
	});
});
