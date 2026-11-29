// Web Locks held for as long as something lives (a guest, its use of a
// disk image), not just for one callback.

/** Release a held lock (idempotent). */
export type Release = () => void;

/**
 * Take the lock `name` and keep it until the returned function is called.
 * ifAvailable: null when another holder has it (else wait for it). Without
 * Web Locks: a no-op release, as if there were no other tab.
 */
export function hold(name: string, opts: { mode?: LockMode; ifAvailable?: boolean } = {}): Promise<Release | null> {
	if (typeof navigator === "undefined" || !navigator.locks) return Promise.resolve(() => {});
	return new Promise<Release | null>((resolve, reject) => {
		navigator.locks.request(name, { mode: opts.mode ?? "exclusive", ifAvailable: opts.ifAvailable ?? false }, (lock) => {
			if (!lock) { resolve(null); return; }
			return new Promise<void>((release) => { resolve(() => release()); });
		}).catch(reject);
	});
}
