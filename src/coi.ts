// Cross-origin isolation where the host cannot send the headers (GitHub
// Pages): register public/coi-sw.js, which adds COOP/COEP to the document,
// and reload once so the page loads through it. Resolves false while that
// reload is under way (the app must not start), true otherwise.

const KEY = "unslidev:coi-reload";

export async function ensureIsolated(): Promise<boolean> {
	if (crossOriginIsolated || !isSecureContext || !("serviceWorker" in navigator)) return true;
	const base = import.meta.env.BASE_URL;
	try {
		const reg = await navigator.serviceWorker.register(`${base}coi-sw.js`, { scope: base, updateViaCache: "none" });
		// Controlled yet not isolated: the browser will not isolate this page. Run on one CPU.
		if (navigator.serviceWorker.controller) return true;
		// One reload per minute at most: a hard reload bypasses the worker, and a loop must not happen.
		const last = Number(sessionStorage.getItem(KEY) ?? 0);
		if (Date.now() - last < 60_000) return true;
		const w = reg.installing ?? reg.waiting ?? reg.active;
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
