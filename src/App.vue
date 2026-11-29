<script setup lang="ts">
import { confirm } from "@ui-sdk/vue/alert-dialog";
import { OverlayHost } from "@ui-sdk/vue/overlays";
import { createResizableController, Resizable, ResizableHandle, ResizablePanel } from "@ui-sdk/vue/resizable";
import { useShortcut } from "@ui-sdk/vue/shortcuts";
import { Toast, ToastClose, ToastDescription, ToastRegion, ToastTitle } from "@ui-sdk/vue/toast";
import { computed, onMounted, ref, shallowRef, watch } from "vue";
import BootPanel from "./ui/components/BootPanel.vue";
import CodeEditor from "./ui/components/CodeEditor.vue";
import CommandPalette, { type PaletteAction } from "./ui/components/CommandPalette.vue";
import DeckSettings from "./ui/components/DeckSettings.vue";
import GuestConsole from "./ui/components/GuestConsole.vue";
import Icon from "./ui/components/Icon.vue";
import IconButton from "./ui/components/IconButton.vue";
import PreviewControls from "./ui/components/PreviewControls.vue";
import ShortcutsDialog from "./ui/components/ShortcutsDialog.vue";
import SlideOutline from "./ui/components/SlideOutline.vue";
import SlidePreview, { type ClickState } from "./ui/components/SlidePreview.vue";
import SlideProperties from "./ui/components/SlideProperties.vue";
import StatusBar from "./ui/components/StatusBar.vue";
import TopBar from "./ui/components/TopBar.vue";
import { useDeckLayouts } from "./ui/composables/useDeckLayouts.ts";
import { useGuestSession, type SyncState } from "./ui/composables/useGuestSession.ts";
import { SLIDE_SHORTCUTS, useSlideActions } from "./ui/composables/useSlideActions.ts";
import { useToast } from "./ui/composables/useToast.ts";
import { BUILTIN_LAYOUTS, forcedColorSchema } from "./ui/layouts.ts";
import { createSlideIds } from "./ui/outline/ids.ts";
import { slideKeys } from "./ui/outline/keys.ts";
import { setFrontmatterMany, setHeadmatterMany, setNotes } from "./ui/slideOps.ts";
import { PHASE_LABEL } from "./ui/phases.ts";
import { setTheme, THEME_CHOICES, themeChoice } from "./ui/themes.ts";
import sample from "./ui/sample.md?raw";
import { parseSlides, slideAtLine, slideNo, type SlideInfo } from "./ui/slides.ts";

const mock = new URLSearchParams(location.search).has("mock");
const STORE_KEY = "unslidev:slides.md";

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
const { show: showToast } = useToast();

const editor = ref<InstanceType<typeof CodeEditor>>();
const preview = ref<InstanceType<typeof SlidePreview>>();

const currentNo = ref(1);
const editingNo = ref(1);
// The slide the cursor is in, hidden ones included: what slide actions act on.
const editingIndex = ref(0);
const cursor = ref({ line: 1, col: 1 });

const slideIds = createSlideIds();
const ids = shallowRef<string[]>([]);
const refreshIds = () => (ids.value = slideIds.update(slideKeys(doc.value, slides.value)));
watch(slides, refreshIds, { flush: "sync", immediate: true });

const clickState = ref<ClickState>({ clicks: 0, total: null, dark: null });
const currentSlide = computed(() => numbered.value.find((s) => s.no === currentNo.value));
const headmatter = computed(() => slides.value[0]?.frontmatter ?? {});
const deckTitle = computed(() => {
	const t = headmatter.value.title;
	return (typeof t === "string" || typeof t === "number" ? String(t) : "") || slides.value[0]?.title || "slides";
});
// Slidev ignores the color-schema message when the deck sets light or dark:
// read the scheme the preview resolved, or work it out from the headmatter.
const forcedScheme = computed(() => forcedColorSchema(headmatter.value, clickState.value.scheme));
watch(deckTitle, (t) => (document.title = `${t} · unslidev`), { immediate: true });

const vertical = createResizableController();
const horizontal = createResizableController();
const consoleOpen = ref(false);
const outlineOpen = ref(true);
// A handle's hit area reaches under popups drawn over it; the outline's menu crosses the outline handle.
const outlineMenuOpen = ref(false);
const paletteOpen = ref(false);
const shortcutsOpen = ref(false);

function syncPanels() {
	consoleOpen.value = !vertical.isCollapsed("console");
	outlineOpen.value = !horizontal.isCollapsed("outline");
}
function setConsole(open: boolean) {
	if (open) vertical.expand("console");
	else vertical.collapse("console");
	consoleOpen.value = open;
}
function setOutline(open: boolean) {
	if (open) horizontal.expand("outline");
	else horizontal.collapse("outline");
	outlineOpen.value = open;
}

function onChange(text: string) {
	doc.value = text;
	store(STORE_KEY, text);
	session.schedule(text);
}

let cursorTimer: ReturnType<typeof setTimeout> | undefined;
function onCursorLine(line: number) {
	const s = slideAtLine(slides.value, line);
	if (s) editingIndex.value = s.index;
	if (!s || s.no === null) return;
	editingNo.value = s.no;
	if (cursorTimer) clearTimeout(cursorTimer);
	const no = s.no;
	cursorTimer = setTimeout(() => {
		if (no !== currentNo.value) goTo(no);
	}, 220);
}

const slideActions = useSlideActions({ slides, editor, activeIndex: editingIndex, ids: { permute: slideIds.permute, refresh: refreshIds } });
const { propertiesOpen, propertiesIndex, deckOpen } = slideActions;
watch(editingIndex, (i) => (propertiesIndex.value = i));

const { layouts: deckLayouts, poke: pokeLayouts, stale: staleLayouts, refresh: refreshLayouts } = useDeckLayouts(() => preview.value?.layouts() ?? Promise.resolve([]));
const layoutChoices = computed(() => [...new Set([...BUILTIN_LAYOUTS, ...deckLayouts.value])]);
const themeLayouts = computed(() => deckLayouts.value.filter((l) => !(BUILTIN_LAYOUTS as readonly string[]).includes(l)));
function onClicks(state: ClickState) {
	clickState.value = state;
	pokeLayouts();
}
// A reconnected or restarted dev server, or a new theme, can bring other layouts: fetch them once the preview is back.
watch(ready, staleLayouts);
watch(() => headmatter.value.theme, staleLayouts);
// The preview's resolved scheme is stale until Slidev reloads the edited headmatter: use the headmatter's until then.
let schemeTimer: ReturnType<typeof setTimeout> | undefined;
watch(
	() => JSON.stringify([headmatter.value.colorSchema, (headmatter.value.config as { colorSchema?: unknown } | undefined)?.colorSchema, headmatter.value.theme]),
	() => {
		clickState.value = { ...clickState.value, scheme: null };
		if (schemeTimer) clearTimeout(schemeTimer);
		schemeTimer = setTimeout(() => preview.value?.report(), 1500);
	},
);

function goTo(no: number) {
	const n = Math.max(1, Math.min(no, total.value || 1));
	currentNo.value = n;
	preview.value?.navigate(n);
}
function revealSlide(s: SlideInfo, focus: boolean) {
	if (s.no !== null) goTo(s.no);
	editor.value?.revealLine(s.bodyLine < s.endLine ? s.bodyLine : s.startLine, focus);
}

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
async function copyMarkdown() {
	try {
		await navigator.clipboard.writeText(doc.value);
		showToast("Copied slides.md to the clipboard", { type: "success" });
	} catch {
		showToast("Couldn't copy to the clipboard", { type: "error" });
	}
}
async function reset() {
	if (doc.value === sample) return showToast("Already showing the sample deck", { type: "info" });
	const yes = await confirm({
		title: "Reset to the sample deck?",
		description: "This replaces everything in slides.md. You can undo it in the editor with Ctrl+Z.",
		confirmLabel: "Reset deck",
	});
	if (!yes) return;
	editor.value?.replaceAll(sample);
	showToast("Reset to the sample deck", { description: "Undo with Ctrl+Z in the editor.", type: "info" });
	goTo(1);
}
async function save() {
	store(STORE_KEY, doc.value);
	await session.flush();
	showToast(ready.value ? "Saved and synced to the VM" : "Saved locally", {
		description: ready.value ? undefined : "It syncs as soon as the VM is up.",
		type: "success",
	});
}

function run(action: string) {
	if (action.startsWith("theme:")) return setTheme(action.slice(6));
	if (slideActions.run(action)) return;
	switch (action) {
		case "click-next":
			return preview.value?.next();
		case "click-prev":
			return preview.value?.prev();
		case "slide-dark":
			return forcedScheme.value ? undefined : preview.value?.setDark(!clickState.value.dark);
		case "export":
			return openGuest("/export");
		case "present":
			return openGuest("/");
		case "presenter":
			return openGuest(`/presenter/${currentNo.value}`);
		case "overview":
			return openGuest("/overview");
		case "open-slide":
			return openGuest(`/${currentNo.value}`);
		case "save":
			return void save();
		case "download":
			return download();
		case "copy":
			return void copyMarkdown();
		case "reset":
			return void reset();
		case "console":
			return setConsole(!consoleOpen.value);
		case "outline":
			return setOutline(!outlineOpen.value);
		case "reload":
			return preview.value?.reload();
		case "shortcuts":
			shortcutsOpen.value = true;
			return;
		case "palette":
			paletteOpen.value = true;
			return;
		case "next":
			return goTo(currentNo.value + 1);
		case "prev":
			return goTo(currentNo.value - 1);
		case "first":
			return goTo(1);
		case "last":
			return goTo(total.value);
		case "focus-editor":
			return editor.value?.focus();
		case "retry":
			return void session.boot(doc.value);
	}
}

const SHORTCUTS = {
	palette: "mod+k",
	save: "mod+s",
	console: "mod+j",
	outline: "mod+b",
	next: "alt+pagedown",
	prev: "alt+pageup",
	present: "mod+shift+enter",
	shortcuts: "shift+?",
} as const;
for (const [action, keys] of Object.entries(SHORTCUTS)) useShortcut(keys, () => run(action), { description: action });

const paletteActions = computed<PaletteAction[]>(() => [
	{ value: "present", label: "Present from the start", icon: "play", group: "Present", shortcut: SHORTCUTS.present, disabled: !ready.value },
	{ value: "presenter", label: "Open presenter view", icon: "presenter", group: "Present", disabled: !ready.value },
	{ value: "overview", label: "Open slide overview", icon: "grid", group: "Present", disabled: !ready.value },
	{ value: "open-slide", label: "Open this slide in a new tab", icon: "external", group: "Present", disabled: !ready.value },
	{
		value: "export",
		label: "Export… (PDF, PNG, PPTX)",
		icon: "download",
		group: "Present",
		disabled: !ready.value,
		keywords: ["pdf", "png", "pptx", "print", "save"],
	},
	{
		value: "slide-dark",
		label: clickState.value.dark ? "Show the slides in light mode" : "Show the slides in dark mode",
		icon: clickState.value.dark ? "sun" : "moon",
		group: "Present",
		disabled: !ready.value || !!forcedScheme.value,
		keywords: ["color", "schema", "dark", "light"],
	},
	{ value: "next", label: "Next slide", icon: "chevronRight", group: "Navigate", shortcut: SHORTCUTS.next },
	{ value: "prev", label: "Previous slide", icon: "chevronLeft", group: "Navigate", shortcut: SHORTCUTS.prev },
	{ value: "first", label: "First slide", icon: "chevronUp", group: "Navigate" },
	{ value: "last", label: "Last slide", icon: "chevronDown", group: "Navigate" },
	{ value: "click-next", label: "Next click", icon: "pointer", group: "Navigate", disabled: !ready.value, keywords: ["step", "animation", "v-click"] },
	{ value: "click-prev", label: "Previous click", icon: "pointer", group: "Navigate", disabled: !ready.value, keywords: ["step", "animation", "v-click"] },
	{ value: "focus-editor", label: "Focus the editor", icon: "file", group: "Navigate" },
	...slideActions.paletteActions.value,
	{ value: "save", label: "Save and sync", icon: "save", group: "File", shortcut: SHORTCUTS.save },
	{ value: "download", label: "Download slides.md", icon: "download", group: "File" },
	{ value: "copy", label: "Copy markdown", icon: "copy", group: "File", keywords: ["clipboard"] },
	{ value: "reset", label: "Reset to the sample deck…", icon: "trash", group: "File", keywords: ["clear", "new"] },
	{ value: "outline", label: outlineOpen.value ? "Hide slide outline" : "Show slide outline", icon: "sidebar", group: "View", shortcut: SHORTCUTS.outline, keywords: ["sidebar"] },
	{ value: "console", label: consoleOpen.value ? "Hide guest console" : "Show guest console", icon: "panelBottom", group: "View", shortcut: SHORTCUTS.console, keywords: ["terminal", "log", "shell"] },
	{ value: "reload", label: "Reload preview", icon: "reset", group: "View", disabled: !ready.value },
	{ value: "shortcuts", label: "Keyboard shortcuts", icon: "keyboard", group: "View", keywords: ["help", "keys"] },
	...THEME_CHOICES.map<PaletteAction>((t) => ({
		value: `theme:${t.id}`,
		label: t.id === "system" ? "Theme: match the system" : `Theme: ${t.label.toLowerCase()}`,
		icon: t.id === themeChoice.value ? "check" : "contrast",
		group: "Theme",
		keywords: ["appearance", "color", "mode", t.id === "system" ? "auto" : ""],
	})),
]);

const shortcutGroups = [
	{
		title: "General",
		items: [
			{ keys: SHORTCUTS.palette, label: "Command palette" },
			{ keys: SHORTCUTS.save, label: "Save and sync to the VM" },
			{ keys: SHORTCUTS.present, label: "Present from the start" },
			{ keys: SHORTCUTS.shortcuts, label: "Show this list" },
		],
	},
	{
		title: "Layout",
		items: [
			{ keys: SHORTCUTS.outline, label: "Toggle slide outline" },
			{ keys: SHORTCUTS.console, label: "Toggle guest console" },
		],
	},
	{
		title: "Slides",
		items: [
			{ keys: SHORTCUTS.next, label: "Next slide" },
			{ keys: SHORTCUTS.prev, label: "Previous slide" },
			{ keys: "arrowup", label: "Previous slide in the outline" },
			{ keys: "arrowdown", label: "Next slide in the outline" },
		],
	},
	{ title: "Slide editing", items: slideActions.shortcutItems },
	{
		title: "Editor",
		items: [
			{ keys: "mod+f", label: "Find" },
			{ keys: "mod+/", label: "Toggle comment" },
			{ keys: "mod+z", label: "Undo" },
			{ keys: "mod+shift+z", label: "Redo" },
		],
	},
];

const SYNC_LABEL: Record<SyncState, string> = {
	synced: "Synced",
	pending: "Editing",
	queued: "Queued for the VM",
	writing: "Syncing",
	error: "Sync failed",
};
const syncLabel = computed(() => (ready.value || sync.value !== "synced" ? SYNC_LABEL[sync.value] : "Saved locally"));
const phaseLabel = computed(() => (session.unsupported.value.length ? "unsupported" : PHASE_LABEL[status.value.phase].toLowerCase()));
const tone = computed(() => {
	if (session.unsupported.value.length || status.value.phase === "error") return "error";
	if (ready.value) return "ready";
	return busy.value ? "busy" : "idle";
});
const coarse = matchMedia("(pointer: coarse)").matches;

onMounted(() => {
	requestAnimationFrame(syncPanels);
	void session.boot(doc.value);
});
</script>

<template>
	<div class="app">
		<TopBar
			:status="status"
			:elapsed-ms="elapsedMs"
			:busy="busy"
			:unsupported="session.unsupported.value.length > 0"
			:mock="mock"
			:deck-title="deckTitle"
			:dirty="sync !== 'synced'"
			@palette="paletteOpen = true"
			@action="run"
		/>

		<Resizable
			orientation="vertical"
			class="workspace"
			aria-label="Workspace and console"
			auto-save-id="unslidev:layout-v"
			:controller="vertical"
			@layout-change="syncPanels"
		>
			<ResizablePanel id="workspace-main" :min-size="30">
				<Resizable class="main" aria-label="Outline, editor and preview" auto-save-id="unslidev:layout-h" :controller="horizontal" :disabled="outlineMenuOpen" @layout-change="syncPanels">
					<ResizablePanel id="outline" class="pane outline-pane" default-size="256px" min-size="200px" max-size="380px" collapsible>
						<header class="pane-head">
							<span class="pane-title">Slides</span>
							<span class="count">{{ total }}</span>
							<span class="spacer" />
							<IconButton icon="settings" label="Deck settings" small data-testid="deck-settings-button" @click="run('deck-settings')" />
							<IconButton icon="plus" label="Add slide" :shortcut="SLIDE_SHORTCUTS.add" small data-testid="add-slide" @click="run('add')" />
							<IconButton icon="sidebar" label="Hide slide outline" :shortcut="SHORTCUTS.outline" small @click="setOutline(false)" />
						</header>
						<SlideOutline
							:slides="slides"
							:ids="ids"
							:current="currentNo"
							:editing="editingNo"
							:shortcuts="SLIDE_SHORTCUTS"
							:theme-layouts="themeLayouts"
							@select="(s) => revealSlide(s, false)"
							@action="(a, i) => slideActions.run(a, i)"
							@reorder="slideActions.reorder"
							@menu-open="(o) => (outlineMenuOpen = o)"
						/>
					</ResizablePanel>
					<ResizableHandle class="handle" aria-label="Resize slide outline" />
					<ResizablePanel id="editor" class="pane editor-pane" :default-size="40" :min-size="20">
						<header class="pane-head">
							<IconButton
								v-if="!outlineOpen"
								icon="sidebar"
								label="Show slide outline"
								:shortcut="SHORTCUTS.outline"
								small
								@click="setOutline(true)"
							/>
							<div class="tab"><Icon name="file" /><span>slides.md</span></div>
							<span class="crumb" data-testid="editing-crumb">
								<Icon name="chevronRight" />
								<span class="slide-no">{{ slideNo(editingNo) }}</span>
								<span class="crumb-title">{{ numbered.find((s) => s.no === editingNo)?.title || "Untitled" }}</span>
							</span>
						</header>
						<CodeEditor
							ref="editor"
							class="editor"
							:initial="initial"
							:keys="{ 'Mod-Enter': () => run('add') }"
							@change="onChange"
							@cursor-line="onCursorLine"
							@cursor="(line, col) => (cursor = { line, col })"
						/>
					</ResizablePanel>
					<ResizableHandle class="handle" aria-label="Resize editor and preview" data-testid="split-handle" />
					<ResizablePanel id="preview" class="pane preview-pane" :min-size="25">
						<header class="pane-head">
							<div class="nav">
								<IconButton icon="chevronLeft" label="Previous slide" :shortcut="SHORTCUTS.prev" small :disabled="currentNo <= 1" @click="goTo(currentNo - 1)" />
								<span class="counter" data-testid="slide-counter">{{ slideNo(currentNo) }} / {{ slideNo(total) }}</span>
								<IconButton icon="chevronRight" label="Next slide" :shortcut="SHORTCUTS.next" small :disabled="currentNo >= total" @click="goTo(currentNo + 1)" />
							</div>
							<span class="slide-title">{{ currentSlide?.title }}</span>
							<span class="spacer" />
							<PreviewControls
								:state="clickState"
								:ready="ready"
								:forced-scheme="forcedScheme"
								@next="run('click-next')"
								@prev="run('click-prev')"
								@dark="(d) => preview?.setDark(d)"
								@export="run('export')"
							/>
							<IconButton icon="reset" label="Reload preview" small :disabled="!ready" @click="preview?.reload()" />
							<IconButton icon="external" label="Open this slide in a new tab" small :disabled="!ready" @click="run('open-slide')" />
						</header>
						<div class="stage-wrap" :class="{ booting: !ready }">
							<div class="stage">
								<SlidePreview ref="preview" :guest="session.guest.value" :ready="ready" @slide="(no) => (currentNo = no)" @clicks="onClicks" @load="refreshLayouts" />
								<BootPanel
									v-if="!ready"
									:status="status"
									:phase-at="session.phaseAt"
									:elapsed-ms="elapsedMs"
									:log-lines="session.logLines.value"
									:unsupported="session.unsupported.value"
									@retry="run('retry')"
								/>
							</div>
						</div>
					</ResizablePanel>
				</Resizable>
			</ResizablePanel>
			<ResizableHandle class="handle" aria-label="Resize guest console" />
			<ResizablePanel id="console" class="console-pane" :default-size="0" min-size="180px" collapsible>
				<GuestConsole
					:lines="session.logLines.value"
					:can-exec="ready"
					@close="setConsole(false)"
					@clear="session.clearLog()"
					@exec="session.exec"
				/>
			</ResizablePanel>
		</Resizable>

		<StatusBar
			:console-open="consoleOpen"
			:phase="phaseLabel"
			:tone="tone"
			:sync="sync"
			:sync-label="syncLabel"
			:sync-error="session.syncError.value || undefined"
			:line="cursor.line"
			:col="cursor.col"
			:current="currentNo"
			:total="total"
			:layout="currentSlide?.layout ?? (currentSlide?.index === 0 ? 'cover' : 'default')"
			:chars="doc.length"
			:log-count="session.logLines.value.length"
			@update:console-open="setConsole"
			@palette="paletteOpen = true"
			@shortcuts="shortcutsOpen = true"
			@properties="slideActions.openProperties(currentSlide?.index)"
		/>

		<CommandPalette
			v-model:open="paletteOpen"
			:actions="paletteActions"
			:slides="slides"
			:current="currentNo"
			@run="run"
			@slide="(s) => revealSlide(s, !coarse)"
		/>
		<ShortcutsDialog v-model:open="shortcutsOpen" :groups="shortcutGroups" />
		<SlideProperties
			v-model:open="propertiesOpen"
			:doc="doc"
			:index="propertiesIndex"
			:slides="slides"
			:layouts="layoutChoices"
			@set="(i, v) => slideActions.apply((t) => setFrontmatterMany(t, i, v))"
			@notes="(i, n) => slideActions.apply((t) => setNotes(t, i, n))"
		/>
		<DeckSettings v-model:open="deckOpen" :doc="doc" @save="(v) => slideActions.apply((t) => setHeadmatterMany(t, v))" />

		<ToastRegion side="bottom" align="end" class="toasts">
			<Toast>
				<Icon data-show="success" name="circleCheck" />
				<Icon data-show="info" name="info" />
				<Icon data-show="error" name="alert" />
				<div class="toast-text">
					<ToastTitle />
					<ToastDescription />
				</div>
				<ToastClose class="btn icon small muted" aria-label="Dismiss" />
			</Toast>
		</ToastRegion>
		<OverlayHost />
	</div>
</template>

<style scoped>
.app {
	height: 100dvh;
	display: flex;
	flex-direction: column;
	min-width: 0;
}
.workspace {
	flex: 1;
	min-height: 0;
	border: 0;
	border-radius: 0;
}
.workspace :deep([data-slot="resizable-panel"]) {
	padding: 0;
}
.main {
	height: 100%;
	min-height: 0;
}
.pane {
	display: flex;
	flex-direction: column;
	min-width: 0;
	min-height: 0;
}
.outline-pane {
	background: var(--bg-1);
}
.editor-pane {
	background: var(--ed-bg);
}
.preview-pane {
	background: var(--bg-0);
}
.console-pane {
	min-height: 0;
}
.editor {
	flex: 1;
}

.handle {
	background: var(--border);
	transition: background-color var(--fast) var(--ease);
}
.handle:is(:hover, [data-hovering], [data-dragging], :focus-visible) {
	background: var(--fg-muted);
}
.handle:focus-visible {
	outline: none;
	box-shadow: 0 0 0 2px var(--accent-soft);
}
:global([data-slot="resizable"][data-dragging] .preview-frame) {
	pointer-events: none;
}

.pane-head {
	display: flex;
	align-items: center;
	gap: 8px;
	height: var(--pane-head-h);
	padding: 0 8px 0 16px;
	border-bottom: 1px solid var(--border);
	background: var(--bg-1);
	flex: none;
	min-width: 0;
	white-space: nowrap;
}
.editor-pane .pane-head {
	padding-inline-start: 8px;
}
.preview-pane .pane-head {
	padding-inline-start: 8px;
}
.pane-title {
	font-weight: 500;
	color: var(--fg-strong);
}
.count {
	font: 400 12px/16px var(--font-mono);
	color: var(--fg-muted);
	font-variant-numeric: tabular-nums;
}
.tab {
	display: flex;
	align-items: center;
	gap: 8px;
	height: 28px;
	padding: 0 12px 0 8px;
	border-radius: 6px;
	background: var(--bg-3);
	font: 400 12px var(--font-mono);
	color: var(--fg-strong);
	flex: none;
}
.tab :deep(.icon) {
	color: var(--fg-muted);
}
.crumb {
	display: flex;
	align-items: center;
	gap: 8px;
	min-width: 0;
	color: var(--fg);
}
.crumb :deep(.icon) {
	color: var(--fg-muted);
	opacity: 0.6;
}
.crumb .slide-no {
	min-width: 0;
}
.crumb-title {
	overflow: hidden;
	text-overflow: ellipsis;
}
.spacer {
	flex: 1;
}
.nav {
	display: flex;
	align-items: center;
	gap: 4px;
}
.counter {
	font: 400 12px var(--font-mono);
	color: var(--fg-strong);
	min-width: 56px;
	text-align: center;
	font-variant-numeric: tabular-nums;
}
.slide-title {
	color: var(--fg);
	overflow: hidden;
	text-overflow: ellipsis;
	min-width: 0;
}

/* The stage: the darkest surface in the room, so the slide is the lit thing. */
.stage-wrap {
	flex: 1;
	min-height: 0;
	position: relative;
	padding: 32px;
	container-type: size;
	display: flex;
	align-items: center;
	justify-content: center;
	background: var(--bg-0);
}
.stage {
	position: relative;
	width: min(100cqw - 64px, (100cqh - 64px) * 16 / 9);
	aspect-ratio: 16 / 9;
	border-radius: 6px;
	overflow: hidden;
	background: var(--slide-bg);
	box-shadow:
		0 0 0 1px var(--border),
		var(--shadow-float);
}
.stage-wrap.booting {
	padding: 0;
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

.toasts {
	margin-bottom: calc(var(--statusbar-h) + 12px);
}
.toasts :deep([data-slot="toast"]) {
	padding: 12px 8px 12px 16px;
	flex-wrap: nowrap;
}
.toast-text {
	flex: 1;
	min-width: 0;
	display: flex;
	flex-direction: column;
	gap: 2px;
}
.toasts :deep([data-show]) {
	display: none;
}
.toasts :deep([data-type="success"] [data-show="success"]),
.toasts :deep([data-type="info"] [data-show="info"]),
.toasts :deep([data-type="error"] [data-show="error"]) {
	display: block;
}

@media (max-width: 760px) {
	/* Resizable writes the row direction inline; phones stack preview over editor instead. */
	.main {
		flex-direction: column !important;
	}
	.main > .handle,
	.outline-pane,
	.slide-title,
	.crumb {
		display: none;
	}
	.preview-pane {
		order: -1;
		flex: none !important;
		border-bottom: 1px solid var(--border);
	}
	.editor-pane {
		flex: 1 1 auto !important;
		min-height: 160px;
	}
	.stage-wrap {
		flex: none;
		height: auto;
		padding: 12px;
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
