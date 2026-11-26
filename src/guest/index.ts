// The real guest runtime: Slidev inside unkernel. (Implementation pending.)
import type { SlidevGuest } from "./types.ts";
export type * from "./types.ts";

export function createSlidevGuest(): SlidevGuest {
	throw new Error("createSlidevGuest: not implemented yet");
}
