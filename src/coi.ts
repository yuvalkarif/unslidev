// Register public/coi-sw.js, the app's own service worker. It serves the
// disk images from the Cache API (src/guest/diskcache.ts) everywhere, and it
// makes the page cross-origin isolated where the host cannot send the
// headers (GitHub Pages): there the page reloads once so that it loads
// through the worker. Resolves false while that reload is under way (the app
// must not start), true otherwise.

const KEY = "unslidev:coi-reload";

export async function ensureIsolated(): Promise<boolean> {
	if (!isSecureContext || !("serviceWorker" in navigator)) return true;
	const base = import.meta.env.BASE_URL;
	try {
		const reg = navigator.serviceWorker.register(`${base}coi-sw.js`, { scope: base, updateViaCache: "none" });
		// Isolated already (the dev server and `vite preview` send the headers): the worker only
		// serves the disk cache, which the page uses once the worker controls it.
		if (crossOriginIsolated) { reg.catch((e) => console.warn("[unslidev] the app's service worker failed:", e)); return true; }
		const r = await reg;
		// Controlled yet not isolated: the browser will not isolate this page. Run on one CPU.
		if (navigator.serviceWorker.controller) return true;
		// One reload per minute at most: a hard reload bypasses the worker, and a loop must not happen.
		const last = Number(sessionStorage.getItem(KEY) ?? 0);
		if (Date.now() - last < 60_000) return true;
		const w = r.installing ?? r.waiting ?? r.active;
		if (w && w.state !== "activated") {
			await new Promise<void>((resolve) => {
				const check = () => { if (w.state === "activated" || w.state === "redundant") resolve(); };
				w.addEventListener("statechange", check);
				check();
			});
		}
		sessionStorage.setItem(KEY, String(Date.now()));
		location.reload();
		return false;
	} catch (e) {
		console.warn("[unslidev] cross-origin isolation is unavailable:", e);
		return true;
	}
}
