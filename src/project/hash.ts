const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");

/** SHA-256 of the bytes, hex: what `sha256sum` prints in the guest. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
	return hex(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
}

export const utf8 = new TextEncoder();
// A UTF-8 BOM stays in the text, so the editor writes it back.
export const fromUtf8 = (b: Uint8Array) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(b);
export const toBytes = (data: Uint8Array | string) => (typeof data === "string" ? utf8.encode(data) : data);
