// Register public/coi-sw.js, the app's own service worker. It serves the
// disk images from the Cache API (src/guest/diskcache.ts) everywhere, and it
// makes the page cross-origin isolated where the host cannot send the
// headers (GitHub Pages): there the page reloads once so that it loads
// through the worker. Resolves false while that reload is under way (the app
// must not start), true otherwise.
//
// A hard reload (Shift+Reload) bypasses the worker, so the page comes back
// not isolated and reloads once more. That reload carries PARAM in its URL,
// which every load strips: a load that has it and is still not controlled
// gives up, so a browser that never isolates does not loop, and any later
// hard reload works. Not sessionStorage: crossing COOP swaps the browsing
// context group, and each side keeps its own copy of it.

const PARAM = "coi-reload";

/** Whether this load is the reload below, and drops its mark from the URL. */
function reloaded(): boolean {
	const url = new URL(location.href);
	if (!url.searchParams.has(PARAM)) return false;
	url.searchParams.delete(PARAM);
	history.replaceState(history.state, "", url);
	return true;
}

export async function ensureIsolated(): Promise<boolean> {
	if (!isSecureContext || !("serviceWorker" in navigator)) return true;
	const base = import.meta.env.BASE_URL;
	try {
		const reg = navigator.serviceWorker.register(`${base}coi-sw.js`, { scope: base, updateViaCache: "none" });
		const justReloaded = reloaded();
		// Isolated already (the dev server and `vite preview` send the headers): the worker only
		// serves the disk cache, which the page uses once the worker controls it.
		if (crossOriginIsolated) { reg.catch((e) => console.warn("[unslidev] the app's service worker failed:", e)); return true; }
		const r = await reg;
		// Controlled yet not isolated: the browser will not isolate this page. Run on one CPU.
		if (navigator.serviceWorker.controller) return true;
		// This load is that reload and the worker still does not control it: stop, no loop.
		if (justReloaded) return true;
		const w = r.installing ?? r.waiting ?? r.active;
		if (w && w.state !== "activated") {
			await new Promise<void>((resolve) => {
				const check = () => { if (w.state === "activated" || w.state === "redundant") resolve(); };
				w.addEventListener("statechange", check);
				check();
			});
		}
		const url = new URL(location.href);
		url.searchParams.set(PARAM, "");
		location.replace(url);
		return false;
	} catch (e) {
		console.warn("[unslidev] cross-origin isolation is unavailable:", e);
		return true;
	}
}
