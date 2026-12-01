import { describe, expect, it } from "vitest";
import { expectedDiskIds, fits, manifestKey, matchSnapshot, parseManifest } from "./manifest.ts";
import { findSnapshot } from "./prebuilt.ts";

const A = "a".repeat(64), B = "b".repeat(64), C = "c".repeat(64);
const snap = {
	file: "slidev-root.snap.zst", size: 100, sha256: C, bytes: 400, digest: "t1:x", format: 3, appBase: "/", vmId: "prebuilt",
	port: 3030, cpus: 4, memoryMiB: 2048, disks: [`alpine.erofs#sha256:${A}`, `slidev.erofs#sha256:${B}`],
};
const json = {
	"alpine.erofs": { size: 10, md5: "m1", sha256: A },
	"slidev.erofs": { size: 20, md5: "m2", sha256: B },
	themes: ["default", "seriph", 3],
	snapshots: [snap, { ...snap, appBase: "/unslidev/", file: "slidev-unslidev.snap.zst", preview: { file: "slidev-unslidev.preview.pack", size: 5, sha256: A } }],
};
const manifestUrl = "https://example.test/images/manifest.json";
const want = { format: 3, appBase: "/", port: 3030, memoryMiB: 2048, cpus: 4, disks: snap.disks };

describe("parseManifest", () => {
	it("keeps images, themes and snapshots apart", () => {
		const m = parseManifest(json)!;
		expect(Object.keys(m.images)).toEqual(["alpine.erofs", "slidev.erofs"]);
		expect(m.themes).toEqual(["default", "seriph"]);
		expect(m.snapshots.map((s) => s.appBase)).toEqual(["/", "/unslidev/"]);
		expect(m.snapshots[1]!.preview?.file).toBe("slidev-unslidev.preview.pack");
	});

	it("reads a manifest from before snapshots", () => {
		const m = parseManifest({ "alpine.erofs": json["alpine.erofs"] })!;
		expect(m.snapshots).toEqual([]);
		expect(m.themes).toEqual([]);
	});

	it("leaves out malformed snapshot entries", () => {
		const m = parseManifest({ snapshots: [{ ...snap, file: "../x.zst" }, { ...snap, sha256: "nothex" }, { ...snap, disks: "x" }, { ...snap, vmId: "a/b" }, null, snap] })!;
		expect(m.snapshots).toHaveLength(1);
	});

	it("is null for what is not an object", () => {
		expect(parseManifest(null)).toBeNull();
		expect(parseManifest([1])).toBeNull();
	});
});

describe("matching", () => {
	const m = parseManifest(json)!;
	it("picks the entry of this page's base", () => {
		expect(matchSnapshot(m.snapshots, want)?.file).toBe("slidev-root.snap.zst");
		expect(matchSnapshot(m.snapshots, { ...want, appBase: "/unslidev/" })?.file).toBe("slidev-unslidev.snap.zst");
		expect(matchSnapshot(m.snapshots, { ...want, appBase: "/unslidev/pr/3/" })).toBeNull();
	});

	it("needs the same format, CPUs, memory, port and disks", () => {
		for (const k of [{ format: 2 }, { cpus: 2 }, { memoryMiB: 1024 }, { port: 3031 }, { disks: [snap.disks[0]!, `slidev.erofs#sha256:${C}`] }, { disks: [...snap.disks].reverse() }])
			expect(matchSnapshot(m.snapshots, { ...want, ...k })).toBeNull();
	});

	it("matches without a format (the early download) on the entry's own", () => {
		expect(findSnapshot(m, { ...want, format: null })?.file).toBe("slidev-root.snap.zst");
		expect(findSnapshot(m, { ...want, format: 9 })).toBeNull();
	});

	it("fits() is what a saved guest's meta is checked with too", () => {
		expect(fits({ ...want, vmId: "x" } as typeof want, want)).toBe(true);
		expect(fits({ ...want, disks: [] }, want)).toBe(false);
	});
});

describe("disk ids", () => {
	const m = parseManifest(json)!;
	it("are the ids resolveDisks() gives images the manifest describes", () => {
		const urls = ["https://example.test/images/alpine.erofs", "https://example.test/images/slidev.erofs"];
		expect(expectedDiskIds(m, urls, manifestUrl)).toEqual(snap.disks);
	});

	it("are null for an image elsewhere or without a SHA-256", () => {
		expect(expectedDiskIds(m, ["https://example.test/other/alpine.erofs", "https://example.test/images/slidev.erofs"], manifestUrl)).toBeNull();
		const old = parseManifest({ "alpine.erofs": { size: 1, md5: "m" }, "slidev.erofs": json["slidev.erofs"] })!;
		expect(expectedDiskIds(old, ["https://example.test/images/alpine.erofs", "https://example.test/images/slidev.erofs"], manifestUrl)).toBeNull();
	});

	it("manifestKey() matches the whole URL", () => {
		expect(manifestKey("https://example.test/images/alpine.erofs#x", m.images, manifestUrl)).toBe("alpine.erofs");
		expect(manifestKey("https://example.test/images/alpine.erofs?v=1", m.images, manifestUrl)).toBeNull();
	});
});
