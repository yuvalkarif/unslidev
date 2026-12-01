<script setup lang="ts">
// The live Slidev preview. Navigation strategy, in order of preference:
//   1. same-origin global  iframe.contentWindow.__slidev__.nav.go(n)
//   2. Slidev's embed protocol  postMessage({target:"slidev", type:"navigate", no})
//      (the page is loaded with ?embedded=true, which also makes Slidev post
//      {target:"slidev", navState:{no,…}} back, so we follow in-preview navigation)
//   3. set the iframe src to previewUrl("/<n>?embedded=true")
// The src is never changed while the page is still loading: under emulation
// Slidev's first load is slow, and reloading would start it over. Requests made
// meanwhile, or for a slide the dev server doesn't have yet (the cursor moved
// into a slide that was just typed and HMR hasn't delivered it), stay pending
// and are retried until they land or PENDING_MS passes.
// A load that comes back as an error (the relay's 502 while Slidev restarts
// its server, say) mounts the iframe again, a few times, a little later each.
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { SlidevGuest } from "../../guest/types.ts";
import { layoutNamesFromModule, layoutsModuleUrl } from "../layouts.ts";

const props = defineProps<{ guest: SlidevGuest | null; ready: boolean }>();
const emit = defineEmits<{ slide: [no: number]; clicks: [state: ClickState]; load: [] }>();

export interface ClickState {
	clicks: number;
	/** Clicks on the current slide, when the deck reports them. */
	total: number | null;
	dark: boolean | null;
	/** Slidev's resolved `configs.colorSchema` ("auto", "light" or "dark"), or null when the preview doesn't expose it. */
	scheme?: string | null;
}

const PENDING_MS = 15_000;
const RETRY_MS = 400;
// The load event fires long before Slidev mounts under emulation; only after
// this long without an answer do we treat the page as "not a Slidev app".
const MOUNT_GRACE_MS = 45_000;
/** Loads that failed (an error status, or the relay's plain-text answer) are tried again this many times, this far apart. */
const ERROR_RETRIES = 6;
const errorDelay = (n: number) => Math.min(8000, 1000 * 2 ** n);

const frame = ref<HTMLIFrameElement>();
const src = ref("");
const loaded = ref(false); // iframe load event fired for the current src
const live = ref(false); // Slidev answered with a navState
const graceOver = ref(false); // loaded, and Slidev never answered within MOUNT_GRACE_MS
let graceTimer: ReturnType<typeof setTimeout> | undefined;
let target = 1;
let pending: { no: number; until: number } | null = null;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
/** A new iframe element for the same URL: setting `src` to the URL it has already reloads nothing. */
const mount = ref(0);
let errors = 0;
let errorTimer: ReturnType<typeof setTimeout> | undefined;

function urlFor(no: number) {
	return props.guest!.previewUrl(`/${no}?embedded=true`);
}
function setSrc(url: string) {
	loaded.value = false;
	live.value = false;
	graceOver.value = false;
	if (graceTimer) clearTimeout(graceTimer);
	if (errorTimer) clearTimeout(errorTimer);
	if (url && url === src.value) mount.value++;
	src.value = url;
}
/** A fresh start (ready again, or the user's reload): failed loads get their retries back. */
function resetErrors() {
	errors = 0;
	if (errorTimer) clearTimeout(errorTimer);
}

/** Whether the document the iframe loaded is an error: a 5xx status, or the relay's text/plain answer. */
function loadFailed(): boolean {
	try {
		const w = frame.value?.contentWindow;
		const doc = frame.value?.contentDocument;
		if (!w || !doc) return false;
		const entry = w.performance?.getEntriesByType?.("navigation")[0] as (PerformanceNavigationTiming & { responseStatus?: number }) | undefined;
		if (typeof entry?.responseStatus === "number" && entry.responseStatus >= 500) return true;
		return doc.contentType === "text/plain";
	} catch {
		return false; // not same-origin: nothing to tell
	}
}

interface SlidevNav {
	go(no: number, clicks?: number): unknown;
	next?(): unknown;
	prev?(): unknown;
	currentSlideNo?: number;
	total?: number;
	clicks?: number;
	clicksTotal?: number;
}
function slidevNav(): SlidevNav | null {
	try {
		const nav = (frame.value?.contentWindow as (Window & { __slidev__?: { nav?: SlidevNav } }) | null)?.__slidev__?.nav;
		return nav && typeof nav.go === "function" ? nav : null;
	} catch {
		return null; // cross-origin: fall through to postMessage
	}
}

function retryLater() {
	if (retryTimer) clearTimeout(retryTimer);
	retryTimer = setTimeout(() => {
		// While the app is still mounting, a request doesn't expire.
		if (pending && (performance.now() < pending.until || !live.value)) navigate(pending.no, true);
	}, RETRY_MS);
}

function navigate(no: number, retry = false) {
	target = no;
	if (!retry) pending = { no, until: performance.now() + PENDING_MS };
	if (!props.ready || !props.guest) return;
	if (!src.value) return setSrc(urlFor(no));
	if (!loaded.value && !live.value) return; // still loading; onLoad/onMessage apply `pending`
	const nav = slidevNav();
	if (nav) {
		if (typeof nav.total === "number" && no > nav.total) return retryLater(); // not delivered by HMR yet
		if (nav.currentSlideNo !== no) void nav.go(no);
		else settle(no);
		return;
	}
	const w = frame.value?.contentWindow;
	if (live.value && w) {
		w.postMessage({ target: "slidev", type: "navigate", no }, "*");
		return;
	}
	if (!graceOver.value) return retryLater(); // Slidev is still mounting
	setSrc(urlFor(no)); // no Slidev app answering: load the slide directly
}

function settle(no: number) {
	pending = null;
	target = no;
	emit("slide", no);
}

function reload() {
	resetErrors();
	if (props.ready && props.guest) setSrc(urlFor(target));
}

watch(
	() => [props.ready, props.guest] as const,
	([ready]) => {
		resetErrors();
		setSrc(ready && props.guest ? urlFor(target) : "");
	},
);

function onLoad() {
	if (!src.value) return;
	if (loadFailed()) {
		if (errors < ERROR_RETRIES) {
			const url = src.value;
			if (errorTimer) clearTimeout(errorTimer);
			errorTimer = setTimeout(() => {
				if (props.ready && props.guest && src.value === url) setSrc(urlFor(target));
			}, errorDelay(errors++));
		} else {
			loaded.value = true;
			graceOver.value = true; // out of retries: show the error page itself
		}
		return;
	}
	loaded.value = true;
	unblackLetterbox();
	if (graceTimer) clearTimeout(graceTimer);
	graceTimer = setTimeout(() => (graceOver.value = !live.value && !slidevNav()), MOUNT_GRACE_MS);
	if (pending) navigate(pending.no, true);
	emit("load");
}

/**
 * Slidev rounds its canvas to whole pixels (980×552 for 16:9), so the slide never fills the 16:9
 * stage exactly, and the leftover sub-pixel strip shows #slide-container's black letterbox as a
 * dark line on the slide's edge. With the container transparent, the strip shows the page's own
 * background, which matches the slide.
 */
function unblackLetterbox() {
	try {
		const doc = frame.value?.contentDocument;
		if (!doc || doc.getElementById("unslidev-letterbox")) return;
		const style = doc.createElement("style");
		style.id = "unslidev-letterbox";
		style.textContent = "#slide-container { background: transparent !important; }";
		doc.head.append(style);
	} catch {
		// Not same-origin yet (an error page); the next load tries again.
	}
}

/** Slidev's resolved colour scheme, from the dev build's `window.__slidev__.configs`. */
function frameScheme(): string | null {
	try {
		const v = (frame.value?.contentWindow as (Window & { __slidev__?: { configs?: { colorSchema?: unknown } } }) | null)?.__slidev__?.configs?.colorSchema;
		return typeof v === "string" ? v : null;
	} catch {
		return null;
	}
}
function frameDark(): boolean | null {
	try {
		const el = frame.value?.contentDocument?.documentElement;
		return el ? el.classList.contains("dark") : null;
	} catch {
		return null;
	}
}
let lastClicks = 0;
function reportClicks(fromMessage?: number) {
	const nav = slidevNav();
	const clicks = typeof nav?.clicks === "number" ? nav.clicks : (fromMessage ?? lastClicks);
	lastClicks = clicks;
	emit("clicks", { clicks, total: typeof nav?.clicksTotal === "number" ? nav.clicksTotal : null, dark: frameDark(), scheme: frameScheme() });
}

function step(dir: "next" | "prev") {
	const nav = slidevNav();
	if (nav && typeof nav[dir] === "function") void nav[dir]!();
	else frame.value?.contentWindow?.postMessage({ target: "slidev", type: "navigate", operation: dir }, "*");
	setTimeout(() => reportClicks(), 80);
}

/**
 * Layout names the deck's dev server knows (built-in, theme and local), read
 * from the source of Slidev's own layouts module. Importing it fails on
 * generated names like `__layout_iframe-left`, so it's fetched as text.
 */
async function layouts(): Promise<string[]> {
	const w = frame.value?.contentWindow;
	if (!w || !props.guest) return [];
	try {
		const url = layoutsModuleUrl(props.guest.previewUrl("/"), location.href);
		// Fetch from the preview's realm, so the request goes where the preview's own requests go.
		const ctrl = new AbortController();
		const timer = setTimeout(() => ctrl.abort(), 5000);
		const r = await w.fetch(url, { signal: ctrl.signal }).finally(() => clearTimeout(timer));
		return r.ok ? layoutNamesFromModule(await r.text()) : [];
	} catch {
		return [];
	}
}

/** Switch the deck between dark and light, as Slidev's own toggle does. */
function setDark(dark: boolean) {
	const w = frame.value?.contentWindow;
	if (!w) return;
	w.postMessage({ target: "slidev", type: "color-schema", color: dark ? "dark" : "light" }, "*");
	setTimeout(() => reportClicks(), 120);
}

function onMessage(e: MessageEvent) {
	if (!frame.value || e.source !== frame.value.contentWindow) return;
	const d = e.data as { target?: string; navState?: { no?: number; hasNext?: boolean; clicks?: number } } | null;
	if (d?.target !== "slidev" || !d.navState) return;
	reportClicks(d.navState.clicks);
	if (!live.value && pending) pending.until = performance.now() + PENDING_MS; // requests made while loading still count
	live.value = true;
	errors = 0;
	const no = d.navState.no;
	if (typeof no !== "number") return;
	if (pending && performance.now() < pending.until && pending.no !== no) {
		// Not there yet: keep the UI on the target and retry when it can be reached.
		if (slidevNav() || pending.no < no || d.navState.hasNext) navigate(pending.no, true);
		return;
	}
	settle(no);
}
onMounted(() => window.addEventListener("message", onMessage));
onBeforeUnmount(() => {
	window.removeEventListener("message", onMessage);
	if (retryTimer) clearTimeout(retryTimer);
	if (graceTimer) clearTimeout(graceTimer);
	if (errorTimer) clearTimeout(errorTimer);
});

export interface Capture {
	/** PNG, base64. */
	png: string;
	width: number;
	height: number;
	no: number;
	clicks: number;
	clicksTotal: number | null;
}

const CAPTURE_WIDTH = 1280;

/**
 * A picture of the slide the preview shows, drawn from its DOM (the preview is
 * same-origin, so no screen-capture prompt). With `no`, it goes there first, at
 * `clicks`, and waits until Slidev has rendered it.
 */
async function capture(no?: number, clicks?: number): Promise<Capture> {
	const nav = slidevNav();
	const doc = frame.value?.contentDocument;
	if (!nav || !doc) throw new Error("The preview isn't showing the deck yet.");
	if (no !== undefined) {
		if (typeof nav.total === "number" && no > nav.total) throw new Error(`The preview has ${nav.total} slides so far: Slidev may still be applying the last edit.`);
		await nav.go(no, clicks ?? 0);
		pending = null;
		target = no;
		emit("slide", no);
	}
	const shown = nav.currentSlideNo ?? no ?? target;
	// Under emulation a slide can take a while to compile: Slidev shows its SlideLoading meanwhile.
	const page = () => [...doc.querySelectorAll<HTMLElement>(".slidev-page")].find((e) => e.checkVisibility() && e.classList.contains(`slidev-page-${shown}`));
	const loading = () => !!page()?.querySelector(".slidev-slide-loading");
	const until = performance.now() + 90_000;
	while (!page() || loading()) {
		if (performance.now() > until) throw new Error(`Slide ${shown} didn't finish rendering in 90 s: Slidev may still be compiling it. Try again.`);
		await new Promise((r) => setTimeout(r, 250));
	}
	// A slide that wasn't mounted yet takes the clicks only once it is: Slidev clamps them to the slide's steps.
	if (no !== undefined && clicks && nav.clicks !== clicks) await nav.go(no, clicks);
	await new Promise((r) => setTimeout(r, 700)); // the slide transition
	// The visible page, not #slide-content: Slidev keeps other #slide-content elements around (slides it preloads).
	const el = page()!;
	const [{ domToPng }, { previewFontCss, usedFamilies }] = await Promise.all([import("modern-screenshot"), import("../previewFonts.ts")]);
	const cssText = await previewFontCss(doc, usedFamilies(el)).catch(() => "");
	const rect = el.getBoundingClientRect();
	const width = el.offsetWidth || rect.width;
	const height = el.offsetHeight || rect.height;
	const url = await domToPng(el, { scale: CAPTURE_WIDTH / width, width, height, style: { transform: "none", left: "0", top: "0" }, ...(cssText ? { font: { cssText } } : {}) });
	reportClicks();
	return {
		png: url.slice(url.indexOf(",") + 1),
		width: Math.round(width * (CAPTURE_WIDTH / width)),
		height: Math.round(height * (CAPTURE_WIDTH / width)),
		no: shown,
		clicks: typeof nav.clicks === "number" ? nav.clicks : 0,
		clicksTotal: typeof nav.clicksTotal === "number" ? nav.clicksTotal : null,
	};
}

defineExpose({ navigate: (no: number) => navigate(no), reload, report: () => reportClicks(), next: () => step("next"), prev: () => step("prev"), setDark, layouts, capture });
</script>

<template>
	<iframe
		v-if="src"
		:key="mount"
		ref="frame"
		class="preview-frame"
		:src="src"
		title="Slidev preview"
		data-testid="preview-frame"
		allow="camera; microphone; display-capture; fullscreen; clipboard-write"
		@load="onLoad"
	/>
	<div v-if="src && !live && !graceOver" class="loading" data-testid="preview-loading">
		<span class="spinner" />
		<span class="loading-text">
			<strong>Loading the deck from the VM</strong>
			<span>The first load after a fresh boot compiles every slide inside the guest, which can take a minute.</span>
		</span>
	</div>
</template>

<style scoped>
.preview-frame {
	position: absolute;
	inset: 0;
	width: 100%;
	height: 100%;
	border: 0;
	background: var(--slide-bg);
	display: block;
}
.loading {
	position: absolute;
	inset: 0;
	display: flex;
	align-items: center;
	justify-content: center;
	gap: 12px;
	padding: 16px;
	background: var(--bg-1);
	color: var(--fg-muted);
	font-size: 13px;
}
.loading-text {
	display: flex;
	flex-direction: column;
	gap: 4px;
	max-width: 344px;
}
.loading-text strong {
	color: var(--fg-strong);
	font-weight: 500;
	font-size: 13px;
}
.spinner {
	flex: none;
	width: 16px;
	height: 16px;
	border-radius: 50%;
	border: 1.5px solid var(--accent-soft);
	border-top-color: var(--accent);
	animation: spin 0.8s linear infinite;
}
@keyframes spin {
	to {
		transform: rotate(360deg);
	}
}
</style>
