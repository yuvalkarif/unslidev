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
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { SlidevGuest } from "../../guest/types.ts";

const props = defineProps<{ guest: SlidevGuest | null; ready: boolean; dragging: boolean }>();
const emit = defineEmits<{ slide: [no: number] }>();

const PENDING_MS = 15_000;
const RETRY_MS = 400;
// The load event fires long before Slidev mounts under emulation; only after
// this long without an answer do we treat the page as "not a Slidev app".
const MOUNT_GRACE_MS = 45_000;

const frame = ref<HTMLIFrameElement>();
const src = ref("");
const loaded = ref(false); // iframe load event fired for the current src
const live = ref(false); // Slidev answered with a navState
const graceOver = ref(false); // loaded, and Slidev never answered within MOUNT_GRACE_MS
let graceTimer: ReturnType<typeof setTimeout> | undefined;
let target = 1;
let pending: { no: number; until: number } | null = null;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

function urlFor(no: number) {
	return props.guest!.previewUrl(`/${no}?embedded=true`);
}
function setSrc(url: string) {
	loaded.value = false;
	live.value = false;
	graceOver.value = false;
	if (graceTimer) clearTimeout(graceTimer);
	src.value = url;
}

interface SlidevNav {
	go(no: number, clicks?: number): unknown;
	currentSlideNo?: number;
	total?: number;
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
	if (props.ready && props.guest) setSrc(urlFor(target));
}

watch(
	() => [props.ready, props.guest] as const,
	([ready]) => setSrc(ready && props.guest ? urlFor(target) : ""),
);

function onLoad() {
	if (!src.value) return;
	loaded.value = true;
	if (graceTimer) clearTimeout(graceTimer);
	graceTimer = setTimeout(() => (graceOver.value = !live.value && !slidevNav()), MOUNT_GRACE_MS);
	if (pending) navigate(pending.no, true);
}

function onMessage(e: MessageEvent) {
	if (!frame.value || e.source !== frame.value.contentWindow) return;
	const d = e.data as { target?: string; navState?: { no?: number; hasNext?: boolean } } | null;
	if (d?.target !== "slidev" || !d.navState) return;
	if (!live.value && pending) pending.until = performance.now() + PENDING_MS; // requests made while loading still count
	live.value = true;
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
});

defineExpose({ navigate: (no: number) => navigate(no), reload });
</script>

<template>
	<iframe
		v-if="src"
		ref="frame"
		class="preview-frame"
		:class="{ dragging }"
		:src="src"
		title="Slidev preview"
		data-testid="preview-frame"
		allow="fullscreen; clipboard-write"
		@load="onLoad"
	/>
	<div v-if="src && !live && !graceOver" class="loading" data-testid="preview-loading">
		<span class="spinner" />
		<span class="loading-text">
			<strong>Loading the deck from the VM</strong>
			<span>The first load compiles every slide inside the guest, which can take a minute.</span>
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
	background: #121212;
	display: block;
}
.preview-frame.dragging {
	pointer-events: none;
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
	font-size: 12.5px;
}
.loading-text {
	display: flex;
	flex-direction: column;
	gap: 2px;
	max-width: 340px;
}
.loading-text strong {
	color: var(--fg);
	font-weight: 600;
	font-size: 13px;
}
.spinner {
	flex: none;
	width: 16px;
	height: 16px;
	border-radius: 50%;
	border: 2px solid var(--accent-soft);
	border-top-color: var(--accent);
	animation: spin 0.8s linear infinite;
}
@keyframes spin {
	to {
		transform: rotate(360deg);
	}
}
</style>
