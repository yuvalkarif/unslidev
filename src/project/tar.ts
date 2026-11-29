// A minimal tar writer (ustar, with GNU long names) for pushing many files
// into the guest in one exec: `tar -x` in busybox reads it from stdin.
import { utf8 } from "./hash.ts";

const BLOCK = 512;

function header(name: string, size: number, type: "0" | "L", mtime: number): Uint8Array {
	const h = new Uint8Array(BLOCK);
	const put = (s: string, at: number, len: number) => h.set(utf8.encode(s).subarray(0, len), at);
	const oct = (n: number, len: number) => n.toString(8).padStart(len, "0");
	put(name, 0, 100);
	put(oct(0o644, 7), 100, 7);
	put(oct(0, 7), 108, 7);
	put(oct(0, 7), 116, 7);
	put(oct(size, 11), 124, 11);
	put(oct(Math.floor(mtime / 1000), 11), 136, 11);
	h.fill(0x20, 148, 156);
	put(type, 156, 1);
	put("ustar", 257, 5);
	put("00", 263, 2);
	let sum = 0;
	for (const b of h) sum += b;
	put(`${oct(sum, 6)}\0 `, 148, 8);
	return h;
}

const pad = (n: number) => (BLOCK - (n % BLOCK)) % BLOCK;

/** A tar of these files (paths relative to the archive root). */
export function makeTar(files: Iterable<{ path: string; bytes: Uint8Array; mtime?: number }>): Uint8Array {
	const parts: Uint8Array[] = [];
	for (const f of files) {
		const name = utf8.encode(f.path);
		const mtime = f.mtime ?? Date.now();
		if (name.length > 100) {
			const long = new Uint8Array(name.length + 1);
			long.set(name);
			parts.push(header("././@LongLink", long.length, "L", mtime), long, new Uint8Array(pad(long.length)));
		}
		parts.push(header(f.path, f.bytes.length, "0", mtime), f.bytes, new Uint8Array(pad(f.bytes.length)));
	}
	parts.push(new Uint8Array(BLOCK * 2));
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}
