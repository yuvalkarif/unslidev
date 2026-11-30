// Slide and deck actions for the outline, the command palette and shortcuts:
// each one runs a slideOps function on the current document and applies the
// result to the editor as one transaction, so undo, saving, guest sync and the
// outline all follow from the editor's own change event.
import { confirm } from "@ui-sdk/vue/alert-dialog";
import { useShortcut } from "@ui-sdk/vue/shortcuts";
import { computed, ref, type ComputedRef, type Ref } from "vue";
import type { PaletteAction } from "../components/CommandPalette.vue";
import { NEW_SLIDE_LAYOUTS, newSlideFor } from "../layouts.ts";
import { deleteSlide, duplicateSlide, insertSlide, isHidden, moveSlide, reorderSlides, toChange, toggleHidden, type OpResult } from "../slideOps.ts";
import type { SlideInfo } from "../slides.ts";
import { expand, SNIPPETS } from "../snippets.ts";
import { useToast } from "./useToast.ts";

export interface EditorApi {
	/** The document as the editor holds it: CodeMirror turns CRLF into "\n". */
	text(): string;
	applyChanges(changes: { from: number; to: number; insert: string }[], opts?: { line?: number; focus?: boolean }): void;
	insertText(text: string, cursor?: number): void;
	/** Put the cursor at the start of a 0-based line. */
	revealLine(line: number, focus?: boolean): void;
}

export const SLIDE_SHORTCUTS = {
	add: "mod+enter",
	duplicate: "mod+shift+d",
	"move-up": "alt+shift+pageup",
	"move-down": "alt+shift+pagedown",
	"toggle-hide": "mod+shift+h",
	properties: "alt+enter",
	delete: "mod+shift+backspace",
} as const;

/** Every action here changes slides.md (or opens a panel that does). */
const SLIDE_ACTIONS = new Set(["add", "duplicate", "move-up", "move-down", "move-top", "move-bottom", "toggle-hide", "delete", "properties", "deck-settings"]);

export function useSlideActions(opts: {
	slides: ComputedRef<SlideInfo[]>;
	editor: Readonly<Ref<EditorApi | undefined>>;
	/** The slide the cursor is in, or the one selected in the outline. */
	activeIndex: Ref<number>;
	/** Told how slides move, so outline rows keep their identity. `refresh` applies a move that left the text as it was. */
	ids?: { permute(from: (number | null)[]): void; refresh(): void };
	/** Whether slides.md can be edited: false while it opens read-only (not UTF-8), and every action that changes it is off. */
	writable?: Readonly<Ref<boolean>>;
}) {
	const { show: toast } = useToast();
	const propertiesOpen = ref(false);
	const propertiesIndex = ref(0);
	const deckOpen = ref(false);

	const writable = () => opts.writable?.value ?? true;
	/** False, after saying why, when slides.md is read-only. */
	function canEdit(): boolean {
		if (writable()) return true;
		toast("slides.md is read-only", { description: "It isn't UTF-8 text, so the editor won't rewrite it. Replace it with a UTF-8 copy to edit the slides.", type: "info" });
		return false;
	}

	function apply(op: (text: string) => OpResult, focus = false): OpResult | undefined {
		const editor = opts.editor.value;
		if (!editor || !canEdit()) return;
		// Offsets must be into the editor's text, which can differ from what was loaded (CRLF).
		const before = editor.text();
		let r: OpResult;
		try {
			r = op(before);
		} catch (e) {
			toast("Couldn't change the slides", { description: String((e as Error).message ?? e), type: "error" });
			return;
		}
		if (r.from) opts.ids?.permute(r.from);
		if (r.text !== before) editor.applyChanges([toChange(before, r.text)], { line: r.line, focus });
		else if (r.from) {
			// Swapping two identical slides changes nothing in slides.md, but the rows still swap,
			// and the cursor (which sets the active slide) moves to the row that moved.
			opts.ids?.refresh();
			editor.revealLine(r.line, focus);
		}
		if (r.from) opts.activeIndex.value = r.index;
		return r;
	}

	async function remove(index: number) {
		const s = opts.slides.value[index];
		if (!s || opts.slides.value.length <= 1) return;
		const yes = await confirm({
			title: `Delete slide ${s.no ?? "(hidden)"}?`,
			description: `“${s.title || "Untitled"}” and its notes are removed from slides.md. Undo with Ctrl+Z in the editor.`,
			confirmLabel: "Delete slide",
		});
		if (yes) apply((t) => deleteSlide(t, index));
	}

	function openProperties(index = opts.activeIndex.value) {
		if (!canEdit()) return;
		propertiesIndex.value = Math.max(0, Math.min(index, opts.slides.value.length - 1));
		propertiesOpen.value = true;
	}

	/** Runs a slide, deck or snippet action; false when the action isn't one of these. */
	function run(action: string, index = opts.activeIndex.value): boolean {
		const n = opts.slides.value.length;
		if (SLIDE_ACTIONS.has(action) || action.startsWith("layout:") || action.startsWith("snippet:")) {
			if (!canEdit()) return true;
		}
		if (action.startsWith("layout:")) {
			apply((t) => insertSlide(t, index, newSlideFor(action.slice(7))));
			return true;
		}
		if (action.startsWith("snippet:")) {
			const sn = SNIPPETS.find((s) => s.id === action.slice(8));
			if (sn?.slide) apply((t) => insertSlide(t, index, sn.slide), true);
			else if (sn?.text) {
				const { text, cursor } = expand(sn.text);
				opts.editor.value?.insertText(text, cursor);
			}
			return true;
		}
		switch (action) {
			case "add":
				apply((t) => insertSlide(t, index));
				return true;
			case "duplicate":
				apply((t) => duplicateSlide(t, index));
				return true;
			case "move-up":
				if (index > 0) apply((t) => moveSlide(t, index, index - 1));
				return true;
			case "move-down":
				if (index < n - 1) apply((t) => moveSlide(t, index, index + 1));
				return true;
			case "move-top":
				if (index > 0) apply((t) => moveSlide(t, index, 0));
				return true;
			case "move-bottom":
				if (index < n - 1) apply((t) => moveSlide(t, index, n - 1));
				return true;
			case "toggle-hide":
				apply((t) => toggleHidden(t, index));
				return true;
			case "delete":
				void remove(index);
				return true;
			case "properties":
				openProperties(index);
				return true;
			case "deck-settings":
				deckOpen.value = true;
				return true;
		}
		return false;
	}

	function reorder(order: number[], moved: number) {
		apply((t) => reorderSlides(t, order, moved));
	}

	for (const [action, keys] of Object.entries(SLIDE_SHORTCUTS)) useShortcut(keys, () => run(action), { description: action });

	const active = computed(() => opts.slides.value[opts.activeIndex.value]);
	const paletteActions = computed<PaletteAction[]>(() => {
		const i = opts.activeIndex.value;
		const n = opts.slides.value.length;
		const off = !writable();
		const list: PaletteAction[] = [
			{ value: "add", label: "Add a slide after this one", icon: "plus", group: "Slide", shortcut: SLIDE_SHORTCUTS.add, keywords: ["new", "insert"] },
			{
				value: "duplicate",
				label: "Duplicate this slide",
				icon: "duplicate",
				group: "Slide",
				shortcut: SLIDE_SHORTCUTS.duplicate,
				keywords: ["copy", "clone"],
			},
			{
				value: "move-up",
				label: "Move this slide up",
				icon: "chevronUp",
				group: "Slide",
				shortcut: SLIDE_SHORTCUTS["move-up"],
				disabled: i <= 0,
				keywords: ["reorder"],
			},
			{
				value: "move-down",
				label: "Move this slide down",
				icon: "chevronDown",
				group: "Slide",
				shortcut: SLIDE_SHORTCUTS["move-down"],
				disabled: i >= n - 1,
				keywords: ["reorder"],
			},
			{ value: "move-top", label: "Move this slide to the start", icon: "chevronUp", group: "Slide", disabled: i <= 0, keywords: ["reorder", "first"] },
			{ value: "move-bottom", label: "Move this slide to the end", icon: "chevronDown", group: "Slide", disabled: i >= n - 1, keywords: ["reorder", "last"] },
			{
				value: "toggle-hide",
				label: active.value && isHidden(active.value) ? "Unhide this slide" : "Hide this slide",
				icon: "eye",
				group: "Slide",
				shortcut: SLIDE_SHORTCUTS["toggle-hide"],
				keywords: ["hide", "show", "skip", "disabled"],
			},
			{
				value: "properties",
				label: "Slide properties…",
				icon: "sliders",
				group: "Slide",
				shortcut: SLIDE_SHORTCUTS.properties,
				keywords: ["layout", "class", "transition", "background", "notes", "frontmatter"],
			},
			{ value: "delete", label: "Delete this slide…", icon: "trash", group: "Slide", shortcut: SLIDE_SHORTCUTS.delete, disabled: n <= 1, keywords: ["remove"] },
			{
				value: "deck-settings",
				label: "Deck settings…",
				icon: "settings",
				group: "Deck",
				keywords: ["headmatter", "theme", "title", "fonts", "aspect", "color", "drawings", "config"],
			},
			...NEW_SLIDE_LAYOUTS.map<PaletteAction>((l) => ({
				value: `layout:${l}`,
				label: `New slide with layout: ${l}`,
				icon: "layers",
				group: "New slide",
				keywords: ["layout", "add", "insert"],
			})),
			...SNIPPETS.map<PaletteAction>((s) => ({
				value: `snippet:${s.id}`,
				label: s.label,
				icon: "snippet",
				group: "Insert",
				keywords: ["snippet", ...s.keywords],
			})),
		];
		return off ? list.map((a) => ({ ...a, disabled: true })) : list;
	});

	const shortcutItems = [
		{ keys: SLIDE_SHORTCUTS.add, label: "Add a slide after this one" },
		{ keys: SLIDE_SHORTCUTS.duplicate, label: "Duplicate the slide" },
		{ keys: SLIDE_SHORTCUTS["move-up"], label: "Move the slide up" },
		{ keys: SLIDE_SHORTCUTS["move-down"], label: "Move the slide down" },
		{ keys: "alt+arrowup", label: "Move up (in the outline)" },
		{ keys: "space", label: "Pick up and drop (in the outline)" },
		{ keys: SLIDE_SHORTCUTS["toggle-hide"], label: "Hide or unhide the slide" },
		{ keys: SLIDE_SHORTCUTS.properties, label: "Slide properties" },
		{ keys: SLIDE_SHORTCUTS.delete, label: "Delete the slide" },
	];

	return { run, reorder, apply, paletteActions, shortcutItems, propertiesOpen, propertiesIndex, openProperties, deckOpen };
}
