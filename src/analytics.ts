// Google Analytics 4: a page view and a few boot events, so we can see how
// many visitors get the editor running. Nothing about a deck is sent: no
// text, file names or error details, only fixed event names and numbers.
//
// On only when the build has VITE_GA_ID (pages.yml), so dev servers, tests
// and PR previews send nothing.
//
// gtag.js directly rather than through Tag Manager: GTM would load gtag.js
// itself, without the crossorigin attribute this page needs. The page is
// cross-origin isolated (COEP require-corp), so the script loads with
// crossorigin="anonymous": Google serves it with CORS. Its hits go out as
// beacons, which COEP does not stop.

type Params = Record<string, string | number | boolean>;

const id = import.meta.env.VITE_GA_ID;
let started = false;

function gtag(..._args: unknown[]) {
	// gtag.js reads the arguments object, not an array, from dataLayer.
	// eslint-disable-next-line prefer-rest-params
	(window as unknown as { dataLayer: unknown[] }).dataLayer.push(arguments);
}

export function startAnalytics() {
	if (!id || started) return;
	started = true;
	const w = window as unknown as { dataLayer?: unknown[] };
	w.dataLayer ??= [];
	gtag("js", new Date());
	gtag("config", id);
	const s = document.createElement("script");
	s.async = true;
	s.crossOrigin = "anonymous";
	s.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`;
	document.head.append(s);
}

export function track(event: string, params: Params = {}) {
	if (started) gtag("event", event, params);
}
