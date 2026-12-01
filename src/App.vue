<script setup lang="ts">
import { confirm } from "@ui-sdk/vue/alert-dialog";
import { OverlayHost } from "@ui-sdk/vue/overlays";
import { createResizableController, Resizable, ResizableHandle, ResizablePanel } from "@ui-sdk/vue/resizable";
import { useShortcut } from "@ui-sdk/vue/shortcuts";
import { createFileInputController, FileInput } from "@ui-sdk/vue/file-input";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/vue/tabs";
import { Toast, ToastClose, ToastDescription, ToastRegion, ToastTitle } from "@ui-sdk/vue/toast";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { ENTRY, extName } from "./project/paths.ts";
import { PartialSaveError } from "./project/store.ts";
import FileTabs from "./ui/components/FileTabs.vue";
import FileTree from "./ui/components/FileTree.vue";
import PromptDialog from "./ui/components/PromptDialog.vue";
import TerminalPanel from "./ui/components/TerminalPanel.vue";
import { useProject } from "./ui/composables/useProject.ts";
import { projectActions } from "./ui/projectActions.ts";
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
import { SLIDE_SHORTCUTS, useSlideActions, type EditorApi } from "./ui/composables/useSlideActions.ts";
import { useToast } from "./ui/composables/useToast.ts";
import { BUILTIN_LAYOUTS, forcedColorSchema } from "./ui/layouts.ts";
import { createSlideIds } from "./ui/outline/ids.ts";
import { slideKeys } from "./ui/outline/keys.ts";
import { setFrontmatterMany, setHeadmatterMany, setNotes, toChange } from "./ui/slideOps.ts";
import { PHASE_LABEL } from "./ui/phases.ts";
import { setTheme, THEME_CHOICES, themeChoice } from "./ui/themes.ts";
import sample from "./ui/sample.md?raw";
import { parseSlides, slideAtLine, slideNo, type SlideInfo } from "./ui/slides.ts";
import { createAgentLink, DEFAULT_RELAY, type LinkState } from "./webmcp/link.ts";
import { registerDeckTools } from "./webmcp/register.ts";
import { deckTools, type DeckHost } from "./webmcp/tools.ts";

const mock = new URLSearchParams(location.search).has("mock");

// The deck lives in the project store (src/project/store.ts), loaded before the editor mounts.
const initial = ref(sample);
const doc = ref(sample);
const slides = computed(() => parseSlides(doc.value));
const numbered = computed(() => slides.value.filter((s) => s.no !== null));
const total = computed(() => numbered.value.length);

const session = useGuestSession({ mock, onGuest: (g) => project.watchGuest(g) });
const { status, ready, busy, elapsedMs, sync } = session;
const { show: showToast } = useToast();

const editor = ref<InstanceType<typeof CodeEditor>>();
const project = useProject(session, {
	external: (path, text) => {
		if (path === ENTRY) doc.value = text;
		editor.value?.setText(path, text);
	},
	closed: (path) => editor.value?.closeFile(path),
	renamed: (from, to) => editor.value?.renameFile(from, to),
	notice: (m) => showToast(m, { type: "error" }),
});
const activeFile = project.active;
const files = projectActions(project, (t, o) => showToast(t, o), openFile);
const activeIsText = computed(() => project.isText(activeFile.value));
const activeImage = computed(() => {
	if (activeIsText.value) return null;
	const f = project.files.value.get(activeFile.value);
	const mime: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", ico: "image/x-icon", bmp: "image/bmp" };
	const type = mime[extName(activeFile.value)];
	return f && type ? URL.createObjectURL(new Blob([f.bytes as Uint8Array<ArrayBuffer>], { type })) : null;
});
watch(activeImage, (_, old) => old && URL.revokeObjectURL(old));

function openFile(path: string, focus = false) {
	project.openTab(path);
	if (focus) requestAnimationFrame(() => editor.value?.focus());
}
// On a new tab, and when the open file turns text or not (rewritten in another encoding):
// the editor shows only a text file, and never another file's text in its place.
watch([activeFile, activeIsText], ([path, text], [oldPath, wasText]) => {
	if (text) editor.value?.openFile(path, project.text(path) ?? "");
	else if (path === oldPath && wasText) editor.value?.closeFile(path);
});

const loaded = ref(false);
const RAIL_KEY = "unslidev:rail";
const railTab = ref<"files" | "outline">((() => {
	try {
		return localStorage.getItem(RAIL_KEY) === "files" ? "files" : "outline";
	} catch {
		return "outline";
	}
})());
watch(railTab, (t) => {
	try {
		localStorage.setItem(RAIL_KEY, t);
	} catch {
		/* blocked */
	}
});
const bottomTab = ref<"console" | "terminal">("console");
const zipInput = createFileInputController();
function onZip(list: File[]) {
	const f = list[0];
	zipInput.clear();
	if (f) void files.importZip(f);
}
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

function onChange(text: string, path: string) {
	if (path === ENTRY) doc.value = text;
	project.edit(path, text);
}

// Not an edit: CodeMirror turned the loaded slides.md's CRLF into "\n". The outline reads what the editor holds.
function onNormalized(text: string, path: string) {
	if (path === ENTRY) doc.value = text;
}

let cursorTimer: ReturnType<typeof setTimeout> | undefined;
function onCursorLine(line: number) {
	if (activeFile.value !== ENTRY) return;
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

/** Show slides.md in the editor (its tab, its EditorState) if another file is open. */
function showEntry() {
	if (activeFile.value === ENTRY) return;
	openFile(ENTRY);
	editor.value?.openFile(ENTRY, doc.value);
}
// slides.md opens read-only when it isn't UTF-8: the editor then holds no text of it (or a stale
// one), so nothing that edits the slides may run until it is text again.
const deckWritable = computed(() => project.isText(ENTRY));
// Slide actions, the properties panel, deck settings and snippets edit slides.md whatever tab is open:
// each call switches to it first, so the change lands in its own text and undo history.
const slidesEditor = computed<EditorApi | undefined>(() => {
	const e = editor.value;
	if (!e || !deckWritable.value) return undefined;
	return {
		text: () => (showEntry(), e.text()),
		applyChanges: (changes, o) => (showEntry(), e.applyChanges(changes, o)),
		insertText: (text, cursor) => (showEntry(), e.insertText(text, cursor)),
		revealLine: (line, focus) => (showEntry(), e.revealLine(line, focus)),
	};
});
const slideActions = useSlideActions({ slides, editor: slidesEditor, activeIndex: editingIndex, ids: { permute: slideIds.permute, refresh: refreshIds }, writable: deckWritable });
const { propertiesOpen, propertiesIndex, deckOpen } = slideActions;
watch(editingIndex, (i) => (propertiesIndex.value = i));

// Fetched on the first poke after a (re)load, once the slide reports in, not on the iframe's load: Vite compiles
// every layout the module imports, which the first slide would wait behind (most of them no deck uses).
const { layouts: deckLayouts, poke: pokeLayouts, stale: staleLayouts } = useDeckLayouts(() => preview.value?.layouts() ?? Promise.resolve([]));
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
	showEntry();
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
	showEntry();
	editor.value?.replaceAll(sample);
	showToast("Reset to the sample deck", { description: "Undo with Ctrl+Z in the editor.", type: "info" });
	goTo(1);
}
async function save() {
	let guest: string;
	try {
		({ guest } = await project.save());
	} catch (e) {
		if (e instanceof PartialSaveError && e.entrySaved) {
			const n = e.lost.length;
			showToast("Only slides.md could be saved", {
				description: `The browser's storage (IndexedDB) isn't available: ${n === 1 ? e.lost[0] : `${n} other files`} ${n === 1 ? "is" : "are"} kept in this tab only. Export a zip to keep them.`,
				type: "error",
			});
		} else {
			showToast("Couldn't save to the browser's storage", { description: e instanceof Error ? e.message : String(e), type: "error" });
		}
		return;
	}
	if (guest === "synced") showToast("Saved and synced to the VM", { type: "success" });
	else if (guest === "queued") showToast("Saved locally", { description: "It syncs as soon as the VM is up.", type: "success" });
	else showToast("Saved locally, but the VM didn't take it", { description: guest, type: "error" });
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
			return void session.boot(project.allFiles);
		case "files":
			setOutline(true);
			railTab.value = "files";
			return;
		case "new-file":
			return void files.createFile();
		case "export-zip":
			return void files.exportZip();
		case "import-zip":
			return void zipInput.open();
		case "import-url":
			return void files.importUrl();
		case "terminal":
			setConsole(true);
			bottomTab.value = "terminal";
			return;
		case "restart":
			return void restartSlidev();
		case "agent":
			return toggleAgent();
		case "close-tab":
			if (activeFile.value !== ENTRY) project.closeTab(activeFile.value);
			return;
	}
}

async function restartSlidev() {
	const g = session.guest.value;
	if (!g || !ready.value) return;
	try {
		await g.restartSlidev();
		preview.value?.reload();
	} catch (e) {
		showToast("Couldn't restart Slidev", { description: e instanceof Error ? e.message : String(e), type: "error" });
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
	"close-tab": "alt+w",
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
	{ value: "new-file", label: "New file…", icon: "filePlus", group: "File", keywords: ["component", "layout", "create"] },
	{ value: "files", label: "Show project files", icon: "folder", group: "File", keywords: ["tree", "explorer"] },
	{ value: "export-zip", label: "Export project as zip", icon: "archive", group: "File", keywords: ["download", "backup"] },
	{ value: "import-zip", label: "Import project from zip…", icon: "upload", group: "File", keywords: ["open", "load"] },
	{ value: "import-url", label: "Import from GitHub or a gist…", icon: "branch", group: "File", keywords: ["repo", "url", "clone"] },
	{ value: "download", label: "Download slides.md", icon: "download", group: "File" },
	{ value: "copy", label: "Copy markdown", icon: "copy", group: "File", keywords: ["clipboard"] },
	{ value: "reset", label: "Reset to the sample deck…", icon: "trash", group: "File", keywords: ["clear", "new"] },
	{ value: "outline", label: outlineOpen.value ? "Hide slide outline" : "Show slide outline", icon: "sidebar", group: "View", shortcut: SHORTCUTS.outline, keywords: ["sidebar"] },
	{ value: "console", label: consoleOpen.value ? "Hide guest console" : "Show guest console", icon: "panelBottom", group: "View", shortcut: SHORTCUTS.console, keywords: ["terminal", "log", "shell"] },
	{ value: "reload", label: "Reload preview", icon: "reset", group: "View", disabled: !ready.value },
	{ value: "restart", label: "Restart Slidev", icon: "reset", group: "View", disabled: !ready.value, keywords: ["server", "vite"] },
	{ value: "terminal", label: "Open terminal", icon: "terminal", group: "View", disabled: !ready.value, keywords: ["shell", "pty"] },
	{
		value: "agent",
		label: agentState.value === "off" ? "Connect a local agent (unslidev-mcp)" : "Disconnect the agent",
		icon: "terminal",
		group: "View",
		keywords: ["mcp", "claude", "ai", "relay"],
	},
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
			{ keys: SHORTCUTS["close-tab"], label: "Close the file's tab" },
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
const restarting = computed(() => ready.value && !!status.value.restarting);
const phaseLabel = computed(() => (session.unsupported.value.length ? "unsupported" : restarting.value ? "restarting" : PHASE_LABEL[status.value.phase].toLowerCase()));
const tone = computed(() => {
	if (session.unsupported.value.length || status.value.phase === "error") return "error";
	if (restarting.value) return "busy";
	if (ready.value) return "ready";
	return busy.value ? "busy" : "idle";
});
const coarse = matchMedia("(pointer: coarse)").matches;

// WebMCP: the deck's tools for a browser agent, or a desktop one through a bridge (src/webmcp/).
const deckHost: DeckHost = {
	paths: () => project.paths.value,
	text: (path) => (path === ENTRY ? (deckWritable.value ? doc.value : null) : project.isText(path) ? project.text(path) : null),
	writeDeck(next, line) {
		const e = slidesEditor.value;
		if (!e) throw new Error("slides.md can't be edited right now.");
		const before = e.text();
		e.applyChanges([toChange(before, next)], { line });
	},
	async writeFile(path, text) {
		if (project.files.value.has(path)) {
			project.edit(path, text);
			editor.value?.setText(path, text);
		} else await project.create(path, text);
		openFile(path);
	},
	removeFile: (path) => project.remove(path),
	goTo,
	current: () => currentNo.value,
	status: () => ({ vm: phaseLabel.value, ready: ready.value, sync: sync.value }),
	async capture(no, clicks) {
		const p = preview.value;
		if (!p || !ready.value) throw new Error("The preview isn't up yet: the VM is still starting.");
		const shot = await p.capture(no, clicks);
		currentNo.value = shot.no;
		return shot;
	},
	log: () => session.logLines.value,
	confirm: (title, description) => confirm({ title, description, confirmLabel: "Delete" }),
};
const deckToolList = deckTools(deckHost);
let unregisterDeckTools = () => {};

// The local relay (mcp/): an MCP client on this machine edits the deck through this tab.
const AGENT_KEY = "unslidev:agent";
const agentState = ref<LinkState>("off");
const agentUrl = ref(DEFAULT_RELAY);
const agentLink = createAgentLink({
	tools: deckToolList,
	title: () => deckTitle.value,
	onState: (s, detail) => {
		agentState.value = s;
		if (detail) showToast("Couldn't connect the agent", { description: detail, type: "error" });
	},
});
watch(deckTitle, (t) => agentLink.rename(t));
function rememberAgent(on: boolean) {
	try {
		if (on) localStorage.setItem(AGENT_KEY, agentUrl.value);
		else localStorage.removeItem(AGENT_KEY);
	} catch {
		/* blocked */
	}
}
function toggleAgent() {
	if (agentState.value !== "off") {
		agentLink.disconnect();
		rememberAgent(false);
		return;
	}
	agentLink.connect(agentUrl.value);
	rememberAgent(true);
}
function initAgent() {
	// ?agent=ws://host:port/page points at a relay elsewhere (a forwarded port, say), and connects.
	const param = new URLSearchParams(location.search).get("agent");
	let saved: string | null = null;
	try {
		saved = localStorage.getItem(AGENT_KEY);
	} catch {
		/* blocked */
	}
	if (param) agentUrl.value = param;
	else if (saved) agentUrl.value = saved;
	if (param || saved) toggleAgent();
}

const onFocus = () => void (ready.value && session.guest.value?.pollFiles());
// Leaving (a refresh, a closed tab): the draft goes to localStorage now, synchronously; the store's
// write may not land before the page is gone. A hidden tab can be discarded with no pagehide, so hiding keeps the draft too.
const onHide = () => {
	project.saveDraft();
	void project.flushStore().catch(() => {});
};
const onVisibility = () => document.visibilityState === "hidden" && project.saveDraft();
onMounted(async () => {
	requestAnimationFrame(syncPanels);
	window.addEventListener("focus", onFocus);
	window.addEventListener("pagehide", onHide);
	document.addEventListener("visibilitychange", onVisibility);
	try {
		const problem = await project.load(sample);
		if (problem) showToast("Opened the copy of slides.md this browser kept", { description: `The project store isn't usable (${problem}), so other files may be missing.`, type: "error" });
	} catch (e) {
		showToast("Couldn't load the saved project", { description: e instanceof Error ? e.message : String(e), type: "error" });
	}
	initial.value = doc.value = project.text(ENTRY) ?? sample;
	loaded.value = true;
	unregisterDeckTools = registerDeckTools(deckToolList);
	if (import.meta.env.DEV) Object.assign(window, { __deckTools: deckToolList, __guest: () => session.guest.value });
	initAgent();
	void session.boot(project.allFiles);
});
onBeforeUnmount(() => {
	unregisterDeckTools();
	agentLink.disconnect();
	window.removeEventListener("focus", onFocus);
	window.removeEventListener("pagehide", onHide);
	document.removeEventListener("visibilitychange", onVisibility);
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
						<Tabs v-model:value="railTab" class="rail">
							<header class="pane-head rail-head">
								<TabsList class="rail-tabs" aria-label="Side panel">
									<TabsTab value="files" class="rail-tab" data-testid="rail-files">Files <span class="count">{{ project.paths.value.length }}</span></TabsTab>
									<TabsTab value="outline" class="rail-tab" data-testid="rail-outline">Slides <span class="count">{{ total }}</span></TabsTab>
								</TabsList>
								<span class="spacer" />
								<template v-if="railTab === 'outline'">
									<IconButton icon="settings" label="Deck settings" small data-testid="deck-settings-button" :disabled="!deckWritable" @click="run('deck-settings')" />
									<IconButton icon="plus" label="Add slide" :shortcut="SLIDE_SHORTCUTS.add" small data-testid="add-slide" :disabled="!deckWritable" @click="run('add')" />
								</template>
								<IconButton icon="sidebar" label="Hide side panel" :shortcut="SHORTCUTS.outline" small @click="setOutline(false)" />
							</header>
							<TabsPanel value="files" class="rail-panel">
								<FileTree
									:paths="project.treePaths.value"
									:active="activeFile"
									@open="openFile"
									@create="(kind, dir) => (kind === 'file' ? files.createFile(dir) : files.createFolder(dir))"
									@rename="files.rename"
									@remove="files.remove"
									@download="files.download"
									@upload="(list) => files.upload(list)"
								/>
							</TabsPanel>
							<TabsPanel value="outline" class="rail-panel">
								<SlideOutline
									:slides="slides"
									:ids="ids"
									:current="currentNo"
									:editing="editingNo"
									:shortcuts="SLIDE_SHORTCUTS"
									:theme-layouts="themeLayouts"
									:readonly="!deckWritable"
									@select="(s) => revealSlide(s, false)"
									@action="(a, i) => slideActions.run(a, i)"
									@reorder="slideActions.reorder"
									@menu-open="(o) => (outlineMenuOpen = o)"
								/>
							</TabsPanel>
						</Tabs>
					</ResizablePanel>
					<ResizableHandle class="handle" aria-label="Resize slide outline" />
					<ResizablePanel id="editor" class="pane editor-pane" :default-size="40" :min-size="20">
						<FileTabs
							:tabs="project.tabs.value"
							:active="activeFile"
							@select="openFile"
							@close="project.closeTab"
						>
							<template #before>
								<IconButton
									v-if="!outlineOpen"
									icon="sidebar"
									label="Show side panel"
									:shortcut="SHORTCUTS.outline"
									small
									@click="setOutline(true)"
								/>
							</template>
							<template #after>
								<span v-if="activeFile === 'slides.md'" class="crumb" data-testid="editing-crumb">
									<Icon name="chevronRight" />
									<span class="slide-no">{{ slideNo(editingNo) }}</span>
									<span class="crumb-title">{{ numbered.find((s) => s.no === editingNo)?.title || "Untitled" }}</span>
								</span>
							</template>
							<CodeEditor
								v-if="loaded"
								v-show="activeIsText"
								ref="editor"
								class="editor"
								:initial="initial"
								:keys="{ 'Mod-Enter': () => run('add') }"
								@change="onChange"
								@normalized="onNormalized"
								@cursor-line="onCursorLine"
								@cursor="(line, col) => (cursor = { line, col })"
							/>
							<div v-if="!activeIsText" class="binary" data-testid="binary-view">
								<img v-if="activeImage" :src="activeImage" :alt="activeFile" />
								<p>{{ activeFile }} isn't text, so it can't be edited here.</p>
								<button type="button" class="btn" @click="files.download(activeFile)"><Icon name="download" /> Download</button>
							</div>
						</FileTabs>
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
								<SlidePreview ref="preview" :guest="session.guest.value" :ready="ready" @slide="(no) => (currentNo = no)" @clicks="onClicks" @load="staleLayouts" />
								<div v-if="restarting" class="restarting" role="status" data-testid="restarting"><span class="spin" />Slidev is restarting…</div>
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
				<Tabs v-model:value="bottomTab" class="bottom">
					<header class="bottom-head">
						<TabsList class="rail-tabs" aria-label="Bottom panel">
							<TabsTab value="console" class="rail-tab" data-testid="tab-console">Console <span class="count">{{ session.logLines.value.length }}</span></TabsTab>
							<TabsTab value="terminal" class="rail-tab" data-testid="tab-terminal">Terminal</TabsTab>
						</TabsList>
						<span class="spacer" />
						<button type="button" class="btn small" data-testid="restart-slidev" :data-disabled="!ready || restarting || undefined" @click="ready && !restarting && restartSlidev()">
							<Icon name="reset" /> Restart Slidev
						</button>
						<IconButton v-if="bottomTab === 'console'" icon="trash" label="Clear console" small side="top" @click="session.clearLog()" />
						<IconButton icon="x" label="Close panel" :shortcut="SHORTCUTS.console" small side="top" @click="setConsole(false)" />
					</header>
					<TabsPanel value="console" class="bottom-panel">
						<GuestConsole
							embedded
							:lines="session.logLines.value"
							:can-exec="ready"
							@close="setConsole(false)"
							@clear="session.clearLog()"
							@exec="session.exec"
						/>
					</TabsPanel>
					<TabsPanel value="terminal" class="bottom-panel" keep-mounted>
						<TerminalPanel :guest="session.guest.value" :ready="ready" :visible="consoleOpen && bottomTab === 'terminal'" />
					</TabsPanel>
				</Tabs>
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
			:agent="agentState"
			:agent-url="agentUrl"
			@agent="toggleAgent"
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
		<PromptDialog />
		<FileInput :controller="zipInput" :accept="['.zip', 'application/zip']" class="sr-only" aria-label="Import a project zip" @value-change="onZip" />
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
	min-height: 0;
}
.rail {
	flex: 1;
	min-height: 0;
	display: flex;
	flex-direction: column;
	gap: 0;
}
.rail-head {
	padding-inline-start: 8px;
}
.rail-tabs {
	display: flex;
	gap: 2px;
	border: 0;
	padding: 0;
	background: transparent;
	box-shadow: none;
}
.rail-tab {
	display: flex;
	align-items: center;
	gap: 6px;
	height: 28px;
	padding: 0 10px;
	border: 0;
	border-radius: 6px;
	background: transparent;
	color: var(--fg-muted);
	font-weight: 500;
	cursor: pointer;
}
.rail-tab:hover {
	color: var(--fg-strong);
}
.rail-tab[data-selected] {
	background: var(--bg-3);
	color: var(--fg-strong);
}
.rail-panel,
.bottom-panel {
	flex: 1;
	min-height: 0;
	display: flex;
	flex-direction: column;
	padding: 0;
	border: 0;
}
.rail-panel[hidden],
.bottom-panel[hidden] {
	display: none;
}
.rail-panel:focus-visible,
.bottom-panel:focus-visible {
	outline: none;
}
.bottom {
	height: 100%;
	display: flex;
	flex-direction: column;
	gap: 0;
	background: var(--bg-0);
}
.bottom-head {
	display: flex;
	align-items: center;
	gap: 4px;
	height: 36px;
	padding: 0 4px 0 8px;
	flex: none;
	background: var(--bg-1);
	border-bottom: 1px solid var(--border);
}
.binary {
	flex: 1;
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: 12px;
	padding: 24px;
	color: var(--fg);
}
.binary img {
	max-width: 100%;
	max-height: 60%;
	object-fit: contain;
	border-radius: 6px;
	box-shadow: 0 0 0 1px var(--border);
	background: repeating-conic-gradient(var(--bg-2) 0 25%, var(--bg-1) 0 50%) 0 0 / 16px 16px;
}
.restarting {
	position: absolute;
	top: 12px;
	left: 50%;
	transform: translateX(-50%);
	display: flex;
	align-items: center;
	gap: 8px;
	padding: 6px 12px;
	border-radius: 999px;
	background: var(--bg-2);
	border: 1px solid var(--border-strong);
	color: var(--fg-strong);
	font-size: 12px;
	box-shadow: var(--shadow-float);
}
.spin {
	width: 12px;
	height: 12px;
	border-radius: 50%;
	border: 2px solid var(--fg-muted);
	border-top-color: transparent;
	animation: spin 0.8s linear infinite;
}
@keyframes spin {
	to {
		transform: rotate(360deg);
	}
}
@media (prefers-reduced-motion: reduce) {
	.spin {
		animation-duration: 2.4s;
	}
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
