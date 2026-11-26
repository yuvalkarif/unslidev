<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import BootPanel from "./ui/components/BootPanel.vue";
import CodeEditor from "./ui/components/CodeEditor.vue";
import GuestConsole from "./ui/components/GuestConsole.vue";
import Icon from "./ui/components/Icon.vue";
import SlideOutline from "./ui/components/SlideOutline.vue";
import SlidePreview from "./ui/components/SlidePreview.vue";
import TopBar from "./ui/components/TopBar.vue";
import { useGuestSession, type SyncState } from "./ui/composables/useGuestSession.ts";
import { useSplit } from "./ui/composables/useSplit.ts";
import { useToast } from "./ui/composables/useToast.ts";
import sample from "./ui/sample.md?raw";
import { parseSlides, slideAtLine, type SlideInfo } from "./ui/slides.ts";

const mock = new URLSearchParams(location.search).has("mock");
const STORE_KEY = "unslidev:slides.md";
const CONSOLE_KEY = "unslidev:console-open";

function load(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}
function store(key: string, value: string) {
	try {
		localStorage.setItem(key, value);
	} catch {
		/* storage full or blocked: editing still works */
	}
}

const initial = load(STORE_KEY) ?? sample;
const doc = ref(initial);
const slides = computed(() => parseSlides(doc.value));
const numbered = computed(() => slides.value.filter((s) => s.no !== null));
const total = computed(() => numbered.value.length);

const session = useGuestSession({ mock });
const { status, ready, busy, elapsedMs, sync } = session;
const { toast, show: showToast } = useToast();

const editor = ref<InstanceType<typeof CodeEditor>>();
const preview = ref<InstanceType<typeof SlidePreview>>();
const main = ref<HTMLElement>();
const { ratio, dragging, startDrag } = useSplit(main, { key: "unslidev:split", initial: 0.44, min: 0.22, max: 0.75 });

const currentNo = ref(1); // what the preview shows
const editingNo = ref(1); // slide under the editor cursor
const consoleOpen = ref(load(CONSOLE_KEY) === "1");
watch(consoleOpen, (o) => store(CONSOLE_KEY, o ? "1" : "0"));

const currentSlide = computed(() => numbered.value.find((s) => s.no === currentNo.value));
const deckTitle = computed(() => slides.value[0]?.frontmatter.title || slides.value[0]?.title || "slides");
watch(deckTitle, (t) => (document.title = `${t} · unslidev`), { immediate: true });

// --- editor -> guest ------------------------------------------------------
function onChange(text: string) {
	doc.value = text;
	store(STORE_KEY, text);
	session.schedule(text);
}

let cursorTimer: ReturnType<typeof setTimeout> | undefined;
function onCursorLine(line: number) {
	const s = slideAtLine(slides.value, line);
	if (!s || s.no === null) return;
	editingNo.value = s.no;
	if (cursorTimer) clearTimeout(cursorTimer);
	const no = s.no;
	cursorTimer = setTimeout(() => {
		if (no !== currentNo.value) goTo(no);
	}, 220);
}

// --- navigation -------------------------------------------------------------
function goTo(no: number) {
	const n = Math.max(1, Math.min(no, total.value || 1));
	currentNo.value = n;
	preview.value?.navigate(n);
}
const saveKey = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘S" : "Ctrl+S";
const coarse = matchMedia("(pointer: coarse)").matches;
function selectSlide(s: SlideInfo) {
	if (s.no !== null) goTo(s.no);
	editor.value?.revealLine(s.bodyLine < s.endLine ? s.bodyLine : s.startLine, !coarse);
}
function onPreviewSlide(no: number) {
	currentNo.value = no;
}

// --- actions ------------------------------------------------------------------
function openGuest(path: string) {
	const g = session.guest.value;
	if (g && ready.value) window.open(g.previewUrl(path), "_blank");
}
function download() {
	const url = URL.createObjectURL(new Blob([doc.value], { type: "text/markdown;charset=utf-8" }));
	const a = Object.assign(document.createElement("a"), { href: url, download: "slides.md" });
	document.body.append(a);
	a.click();
	a.remove();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function reset() {
	if (doc.value === sample) return showToast("Already showing the sample deck");
	editor.value?.replaceAll(sample);
	showToast("Reset to the sample deck. Undo with Ctrl+Z", 4000);
	goTo(1);
}
async function save() {
	store(STORE_KEY, doc.value);
	await session.flush();
	showToast(ready.value ? "Saved and synced to the VM" : "Saved. Syncs when the VM is ready");
}
function onKey(e: KeyboardEvent) {
	if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "s") {
		e.preventDefault();
		void save();
	}
}
function retry() {
	void session.boot(doc.value);
}

const SYNC_LABEL: Record<SyncState, string> = {
	synced: "Synced",
	pending: "Editing",
	queued: "Queued for the VM",
	writing: "Syncing",
	error: "Sync failed",
};
const syncLabel = computed(() => (ready.value || sync.value !== "synced" ? SYNC_LABEL[sync.value] : "Saved locally"));

onMounted(() => {
	window.addEventListener("keydown", onKey);
	void session.boot(doc.value);
});
onBeforeUnmount(() => window.removeEventListener("keydown", onKey));
</script>

<template>
	<div class="app" :class="{ dragging }">
		<TopBar
			:status="status"
			:elapsed-ms="elapsedMs"
			:busy="busy"
			:unsupported="session.unsupported.value.length > 0"
			:mock="mock"
			@present="openGuest('/')"
			@presenter="openGuest(`/presenter/${currentNo}`)"
			@overview="openGuest('/overview')"
			@download="download"
			@reset="reset"
		/>

		<main ref="main" class="main" :style="{ '--split': ratio }">
			<section class="pane editor-pane" aria-label="Editor">
				<header class="pane-head">
					<div class="tab"><Icon name="file" :size="14" /><span>slides.md</span></div>
					<span class="sync" :class="`sync-${sync}`" :title="session.syncError.value || undefined" data-testid="sync-state">
						<span class="sync-dot" />{{ syncLabel }}
					</span>
					<span class="spacer" />
					<span class="head-meta">{{ total }} {{ total === 1 ? "slide" : "slides" }}</span>
					<kbd class="hide-sm" title="Save and sync now">{{ saveKey }}</kbd>
				</header>
				<CodeEditor ref="editor" class="editor" :initial="initial" @change="onChange" @cursor-line="onCursorLine" />
			</section>

			<div class="gutter" role="separator" aria-orientation="vertical" aria-label="Resize editor and preview" @pointerdown="startDrag" />

			<section class="pane preview-pane" aria-label="Preview">
				<header class="pane-head">
					<span class="pane-title">Preview</span>
					<div class="nav">
						<button class="btn ghost small" :disabled="currentNo <= 1" title="Previous slide" @click="goTo(currentNo - 1)">
							<Icon name="chevronLeft" :size="15" />
						</button>
						<span class="counter" data-testid="slide-counter">{{ currentNo }} / {{ total }}</span>
						<button class="btn ghost small" :disabled="currentNo >= total" title="Next slide" @click="goTo(currentNo + 1)">
							<Icon name="chevronRight" :size="15" />
						</button>
					</div>
					<span class="slide-title">{{ currentSlide?.title }}</span>
					<span class="spacer" />
					<button class="btn ghost small" :disabled="!ready" title="Reload preview" @click="preview?.reload()">
						<Icon name="reset" :size="14" />
					</button>
					<button class="btn ghost small" :disabled="!ready" title="Open this slide in a new tab" @click="openGuest(`/${currentNo}`)">
						<Icon name="external" :size="14" />
					</button>
				</header>
				<div class="stage-wrap" :class="{ booting: !ready }">
					<div class="stage">
						<SlidePreview ref="preview" :guest="session.guest.value" :ready="ready" :dragging="dragging" @slide="onPreviewSlide" />
						<BootPanel
							v-if="!ready"
							:status="status"
							:phase-at="session.phaseAt"
							:elapsed-ms="elapsedMs"
							:log-lines="session.logLines.value"
							:unsupported="session.unsupported.value"
							@retry="retry"
						/>
					</div>
				</div>
				<SlideOutline :slides="slides" :current="currentNo" :editing="editingNo" @select="selectSlide" />
			</section>
		</main>

		<GuestConsole
			:lines="session.logLines.value"
			:open="consoleOpen"
			:can-exec="ready"
			@toggle="consoleOpen = !consoleOpen"
			@clear="session.clearLog()"
			@exec="session.exec"
		/>

		<Transition name="toast">
			<div v-if="toast" class="toast" role="status">{{ toast }}</div>
		</Transition>
	</div>
</template>

<style scoped>
.app {
	height: 100dvh;
	display: flex;
	flex-direction: column;
	min-width: 0;
}
.app.dragging {
	cursor: col-resize;
	user-select: none;
}
.main {
	flex: 1;
	min-height: 0;
	display: flex;
}
.pane {
	display: flex;
	flex-direction: column;
	min-width: 0;
	min-height: 0;
}
.editor-pane {
	flex: 0 0 calc(var(--split) * 100%);
	background: var(--ed-bg);
}
.preview-pane {
	flex: 1 1 0;
	background: var(--bg-0);
}
.editor {
	flex: 1;
}
.gutter {
	flex: none;
	width: 5px;
	margin: 0 -2px;
	position: relative;
	z-index: 2;
	cursor: col-resize;
	touch-action: none;
}
.gutter::after {
	content: "";
	position: absolute;
	inset: 0 2px;
	background: var(--border);
	transition: background 0.12s;
}
.gutter:hover::after,
.dragging .gutter::after {
	background: var(--accent);
	inset: 0 1px;
}

.pane-head {
	display: flex;
	align-items: center;
	gap: 10px;
	height: var(--pane-head-h);
	padding: 0 8px 0 12px;
	border-bottom: 1px solid var(--border);
	background: var(--bg-1);
	flex: none;
	min-width: 0;
	white-space: nowrap;
}
.tab {
	display: flex;
	align-items: center;
	gap: 7px;
	height: 26px;
	padding: 0 10px 0 8px;
	border-radius: 6px;
	background: var(--bg-2);
	border: 1px solid var(--border);
	font-family: var(--font-mono);
	font-size: 12px;
	color: var(--fg-strong);
}
.tab :deep(.icon) {
	color: var(--accent);
}
.sync {
	display: flex;
	align-items: center;
	gap: 6px;
	font-size: 12px;
	color: var(--fg-muted);
	overflow: hidden;
	text-overflow: ellipsis;
}
.sync-dot {
	width: 6px;
	height: 6px;
	border-radius: 50%;
	background: var(--ok);
	flex: none;
}
.sync-pending .sync-dot,
.sync-writing .sync-dot {
	background: var(--accent);
	animation: blink 0.9s ease-in-out infinite;
}
.sync-queued .sync-dot {
	background: var(--warn);
}
.sync-error {
	color: var(--err);
}
.sync-error .sync-dot {
	background: var(--err);
}
@keyframes blink {
	50% {
		opacity: 0.3;
	}
}
.spacer {
	flex: 1;
}
.head-meta {
	font-size: 12px;
	color: var(--fg-muted);
}
.pane-title {
	font-weight: 600;
	color: var(--fg-strong);
	font-size: 12.5px;
}
.nav {
	display: flex;
	align-items: center;
	gap: 2px;
}
.counter {
	font: 12px var(--font-mono);
	color: var(--fg);
	min-width: 44px;
	text-align: center;
	font-variant-numeric: tabular-nums;
}
.slide-title {
	color: var(--fg-muted);
	font-size: 12.5px;
	overflow: hidden;
	text-overflow: ellipsis;
	min-width: 0;
}

.stage-wrap {
	flex: 1;
	min-height: 0;
	position: relative;
	padding: 20px;
	container-type: size;
	display: flex;
	align-items: center;
	justify-content: center;
	background-color: var(--bg-0);
	background-image: radial-gradient(circle at 1px 1px, rgba(255, 255, 255, 0.045) 1px, transparent 0);
	background-size: 18px 18px;
}
.stage {
	position: relative;
	width: min(100cqw - 40px, (100cqh - 40px) * 16 / 9);
	aspect-ratio: 16 / 9;
	border-radius: 8px;
	overflow: hidden;
	background: #121212;
	box-shadow:
		0 0 0 1px var(--border),
		0 30px 60px -24px rgba(0, 0, 0, 0.7);
}
.stage-wrap.booting {
	padding: 0;
	background-image: none;
}
.stage-wrap.booting .stage {
	width: 100%;
	height: 100%;
	aspect-ratio: auto;
	border-radius: 0;
	box-shadow: none;
	background: transparent;
	overflow: visible;
}

.toast {
	position: fixed;
	left: 50%;
	bottom: 48px;
	transform: translateX(-50%);
	padding: 8px 14px;
	border-radius: 8px;
	background: var(--bg-3);
	border: 1px solid var(--border-strong);
	color: var(--fg-strong);
	font-size: 12.5px;
	box-shadow: 0 12px 30px -10px rgba(0, 0, 0, 0.6);
	z-index: 20;
	white-space: nowrap;
	max-width: calc(100vw - 32px);
	overflow: hidden;
	text-overflow: ellipsis;
}
.toast-enter-active,
.toast-leave-active {
	transition:
		opacity 0.18s,
		transform 0.18s;
}
.toast-enter-from,
.toast-leave-to {
	opacity: 0;
	transform: translate(-50%, 6px);
}

/* Phones: preview on top, editor below, no split handle. */
@media (max-width: 760px) {
	.app {
		--topbar-h: 46px;
		--pane-head-h: 36px;
		--console-h: 200px;
	}
	.main {
		flex-direction: column;
	}
	.gutter,
	.hide-sm,
	.slide-title,
	.pane-title {
		display: none;
	}
	.preview-pane {
		order: -1;
		flex: none;
		border-bottom: 1px solid var(--border);
	}
	.editor-pane {
		flex: 1 1 auto;
		min-height: 160px;
	}
	.stage-wrap {
		flex: none;
		height: auto;
		padding: 10px;
		container-type: inline-size;
	}
	.stage {
		width: 100%;
	}
	.stage-wrap.booting {
		height: 360px;
	}
}
</style>
