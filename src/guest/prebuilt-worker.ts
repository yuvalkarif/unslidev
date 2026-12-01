// The prebuilt guest's download, off the page's thread (prebuilt.ts starts
// it): fetch the zstd-compressed snapshot and decode it as it arrives, into
// one buffer of the size the manifest gives, then check the compressed
// file's size and SHA-256 and the snapshot's digest (snapcache.digest(),
// each 8 MiB chunk hashed as soon as it is decoded). The buffer goes to the
// page (transferred) only when all of that matches.
//
// The decoder is zstd's own, compiled to wasm (the zstddec package's
// streaming build, ~60 KiB): about 4x faster than the pure-JS fzstd here
// (a 351 MiB snapshot in 0.85 s against 3.6 s), and Chrome's
// DecompressionStream has no zstd. zstddec's own decodeStreaming() wants
// all its input up front, so this drives ZSTD_decompressStream() itself on
// the module's exports, which zstddec hands to _init().
import { ZSTDDecoder } from "zstddec/stream";
import { digestAsFilled } from "./snapcache.ts";

export interface PrebuiltJob { url: string; size: number; sha256: string; bytes: number; digest: string }
export type PrebuiltReply =
	| { t: "progress"; loaded: number }
	| { t: "done"; data: ArrayBuffer; ms: { download: number; check: number } }
	| { t: "error"; message: string; network: boolean };

interface ZstdExports {
	memory: WebAssembly.Memory;
	malloc(n: number): number;
	free(p: number): void;
	ZSTD_createDCtx(): number;
	ZSTD_freeDCtx(d: number): number;
	ZSTD_decompressStream(d: number, out: number, input: number): number;
}

/** A failure of the fetch itself (not of the bytes): another visit may well succeed. */
class NetworkError extends Error {}

let zstd: Promise<ZstdExports> | null = null;
function exportsOf(): Promise<ZstdExports> {
	zstd ??= new Promise<ZstdExports>((resolve, reject) => {
		const d = new ZSTDDecoder();
		d._init = (r: WebAssembly.WebAssemblyInstantiatedSource) => {
			ZSTDDecoder.prototype._init.call(d, r);
			resolve(r.instance.exports as unknown as ZstdExports);
		};
		d.init().catch(reject);
	});
	return zstd;
}

const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");
/** ZSTD_isError(): error codes are small negative numbers as a size_t. */
const isError = (r: number) => r >>> 0 > 0xffffff00;
const OUT = 4 << 20, IN = 1 << 20;

/** A zstd stream decoder writing into `out` front to back; onOut(n) after each write. */
async function decoder(out: Uint8Array, onOut: (filled: number) => void) {
	const e = await exportsOf();
	const outP = e.malloc(OUT), inP = e.malloc(IN), ib = e.malloc(12), ob = e.malloc(12);
	const dctx = e.ZSTD_createDCtx();
	let pos = 0, last = -1;
	return {
		push(chunk: Uint8Array) {
			for (let off = 0; off < chunk.length; off += IN) {
				const piece = chunk.subarray(off, off + IN);
				new Uint8Array(e.memory.buffer).set(piece, inP);
				let v = new DataView(e.memory.buffer);
				v.setUint32(ib, inP, true); v.setUint32(ib + 4, piece.length, true); v.setUint32(ib + 8, 0, true);
				for (;;) {
					v.setUint32(ob, outP, true); v.setUint32(ob + 4, OUT, true); v.setUint32(ob + 8, 0, true);
					last = e.ZSTD_decompressStream(dctx, ob, ib);
					if (isError(last)) throw new Error(`the snapshot does not decode (zstd error ${-(last | 0)})`);
					v = new DataView(e.memory.buffer); // the heap may have grown
					const n = v.getUint32(ob + 8, true);
					if (pos + n > out.length) throw new Error(`the snapshot decodes to more than ${out.length} bytes`);
					out.set(new Uint8Array(e.memory.buffer, outP, n), pos);
					pos += n;
					if (n) onOut(pos);
					if (v.getUint32(ib + 8, true) >= piece.length && n < OUT) break;
				}
			}
		},
		/** The bytes written; throws unless the frame ended exactly at the end of `out`. */
		end() {
			for (const p of [outP, inP, ib, ob]) e.free(p);
			e.ZSTD_freeDCtx(dctx);
			if (last !== 0) throw new Error("the snapshot ends early (a truncated zstd frame)");
			if (pos !== out.length) throw new Error(`the snapshot decodes to ${pos} bytes, not ${out.length}`);
			return pos;
		},
	};
}

async function run(job: PrebuiltJob): Promise<void> {
	const t0 = performance.now();
	let res: Response;
	try {
		res = await fetch(job.url);
	} catch (e) {
		throw new NetworkError(`fetching it failed (${(e as Error)?.message ?? e})`);
	}
	if (!res.ok || !res.body) throw new NetworkError(`HTTP ${res.status}`);
	const out = new Uint8Array(job.bytes);
	const digest = digestAsFilled(out);
	const dec = await decoder(out, digest.filled);
	// The compressed bytes, kept for their SHA-256 (WebCrypto hashes whole buffers only).
	const packed = new Uint8Array(job.size);
	let loaded = 0, told = 0;
	const reader = res.body.getReader();
	for (;;) {
		let r: ReadableStreamReadResult<Uint8Array>;
		try { r = await reader.read(); } catch (e) { throw new NetworkError(`the download broke off (${(e as Error)?.message ?? e})`); }
		if (r.done) break;
		const c = r.value;
		if (loaded + c.length > job.size) throw new Error(`the file has more than the manifest's ${job.size} bytes`);
		packed.set(c, loaded);
		loaded += c.length;
		dec.push(c);
		if (loaded - told >= 1 << 20) { told = loaded; self.postMessage({ t: "progress", loaded } satisfies PrebuiltReply); }
	}
	if (loaded !== job.size) throw new Error(`the file has ${loaded} bytes, not ${job.size}`);
	dec.end();
	const download = performance.now() - t0;
	const [sha, got] = await Promise.all([crypto.subtle.digest("SHA-256", packed).then(hex), digest.done()]);
	if (sha !== job.sha256) throw new Error(`its SHA-256 is ${sha}, not ${job.sha256}`);
	if (got !== job.digest) throw new Error("the decoded snapshot does not match its digest");
	const msg: PrebuiltReply = { t: "done", data: out.buffer, ms: { download: Math.round(download), check: Math.round(performance.now() - t0 - download) } };
	self.postMessage(msg, { transfer: [out.buffer] });
}

self.onmessage = (e: MessageEvent<PrebuiltJob>) => {
	run(e.data).catch((err: unknown) => {
		self.postMessage({ t: "error", message: (err as Error)?.message ?? String(err), network: err instanceof NetworkError } satisfies PrebuiltReply);
	});
};
