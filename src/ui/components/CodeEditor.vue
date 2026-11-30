<script setup lang="ts">
import { isolateHistory } from "@codemirror/commands";
import { Compartment, EditorSelection, EditorState, Prec, type Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { basicSetup } from "codemirror";
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { slideStructure } from "../editor/decorations.ts";
import { isMarkdown, languageFor } from "../editor/languages.ts";
import { slidevMarkdown } from "../editor/slidevSyntax.ts";
import { editorTheme, schemeSlot, setEditorScheme } from "../editor/theme.ts";
import { scheme } from "../themes.ts";

/** `keys`: app commands that win over CodeMirror's own bindings, like Mod-Enter, in every file. */
const props = withDefaults(defineProps<{ initial: string; path?: string; keys?: Record<string, () => void> }>(), { path: "slides.md" });
const emit = defineEmits<{
	change: [doc: string, path: string];
	/** The text as the editor holds it differs from `initial` (CRLF): no edit, only the app's copy to match. */
	normalized: [doc: string, path: string];
	cursorLine: [line: number];
	cursor: [line: number, col: number];
}>();

const host = ref<HTMLDivElement>();
let view: EditorView | null = null;
// One EditorState per open file (its text, selection and undo history); the view shows the active one.
const states = new Map<string, EditorState>();
let active = props.path;
/** The active file was closed: switching away drops its state instead of keeping it. */
let activeClosed = false;
/** The user event of setText()'s transactions. */
const EXTERNAL = "input.external";
// Everything that depends on the path, so a rename swaps it and keeps the selection and undo history.
const pathSlot = new Compartment();

function pathExtensions(path: string): Extension[] {
	const md = isMarkdown(path);
	return [
		md ? [slidevMarkdown(), slideStructure(), EditorView.lineWrapping] : languageFor(path),
		EditorView.contentAttributes.of({ "aria-label": path, spellcheck: "false" }),
		EditorView.updateListener.of((u) => {
			// A change from outside (setText) is what the store and the guest have already: not an edit to send back.
			if (u.docChanged && !u.transactions.some((tr) => tr.isUserEvent(EXTERNAL))) emit("change", u.state.doc.toString(), path);
			if (u.docChanged || u.selectionSet) {
				const head = u.state.selection.main.head;
				const line = u.state.doc.lineAt(head);
				if (md) emit("cursorLine", line.number - 1);
				emit("cursor", line.number, head - line.from + 1);
			}
		}),
	];
}

const appKeys = Prec.highest(keymap.of(Object.entries(props.keys ?? {}).map(([key, run]) => ({ key, run: () => (run(), true) }))));

const makeState = (path: string, text: string) =>
	EditorState.create({ doc: text, extensions: [appKeys, basicSetup, pathSlot.of(pathExtensions(path)), editorTheme(scheme.value === "dark")] });

onMounted(() => {
	const state = makeState(active, props.initial);
	states.set(active, state);
	view = new EditorView({ parent: host.value!, state });
	// CodeMirror keeps "\n" line breaks whatever the text had (CRLF); the app's copy must match what's here.
	const text = state.doc.toString();
	if (text !== props.initial) emit("normalized", text, active);
});

/** Show `path`, creating its state from `text` when it isn't open yet. */
function openFile(path: string, text: string) {
	if (!view) return;
	if (path === active && states.has(path) && !activeClosed) return;
	if (!activeClosed) states.set(active, view.state);
	activeClosed = false;
	let next = states.get(path);
	if (!next) {
		next = makeState(path, text);
		states.set(path, next);
	}
	active = path;
	view.setState(next);
	// A state made or kept while another scheme was on: bring it to the current one.
	view.dispatch({ effects: schemeSlot.reconfigure(EditorView.theme({}, { dark: scheme.value === "dark" })) });
	const head = view.state.selection.main.head;
	const line = view.state.doc.lineAt(head);
	emit("cursor", line.number, head - line.from + 1);
}

/**
 * Replace a file's text from outside (the guest changed it), as one undoable
 * change. No `change` event: the app has these bytes already, and CodeMirror's
 * "\n" for a CRLF file would write them back changed. `normalized` says what
 * the editor holds instead, when it differs.
 */
function setText(path: string, text: string) {
	if (!view || (path === active && activeClosed)) return;
	const state = path === active ? view.state : states.get(path);
	if (!state || state.doc.toString() === text) return;
	const spec = { changes: { from: 0, to: state.doc.length, insert: text }, userEvent: EXTERNAL };
	let next: EditorState;
	if (path === active) {
		view.dispatch(spec);
		next = view.state;
	} else {
		next = state.update(spec).state;
		states.set(path, next);
	}
	const held = next.doc.toString();
	if (held !== text) emit("normalized", held, path);
}

function closeFile(path: string) {
	states.delete(path);
	if (path === active) activeClosed = true;
}

function renameFile(from: string, to: string) {
	if (!view) return;
	const reconfigure = { effects: pathSlot.reconfigure(pathExtensions(to)) };
	if (from === active && !activeClosed) {
		states.delete(from);
		active = to;
		view.dispatch(reconfigure);
		states.set(to, view.state);
		return;
	}
	const state = states.get(from);
	if (!state) return;
	states.delete(from);
	states.set(to, state.update(reconfigure).state);
}

watch(scheme, (s) => view && setEditorScheme(view, s === "dark"));

onBeforeUnmount(() => view?.destroy());

defineExpose({
	/** Replace the whole document as one undoable change. */
	replaceAll(text: string) {
		if (!view) return;
		view.dispatch({
			changes: { from: 0, to: view.state.doc.length, insert: text },
			selection: EditorSelection.cursor(0),
			scrollIntoView: true,
			userEvent: "input.replace",
		});
	},
	/**
	 * Apply edits as one undoable transaction (offsets into the current doc),
	 * optionally moving the cursor to the start of a 0-based line of the result.
	 */
	applyChanges(changes: { from: number; to: number; insert: string }[], opts: { line?: number; focus?: boolean; userEvent?: string } = {}) {
		if (!view) return;
		const set = view.state.changes(changes);
		const doc = set.apply(view.state.doc);
		const at = opts.line === undefined ? undefined : doc.line(Math.min(doc.lines, Math.max(0, opts.line) + 1)).from;
		view.dispatch({
			changes: set,
			userEvent: opts.userEvent ?? "input.slide",
			// Its own undo step: typing right after doesn't merge into it.
			annotations: isolateHistory.of("full"),
			...(at === undefined ? {} : { selection: EditorSelection.cursor(at), effects: EditorView.scrollIntoView(at, { y: "center" }) }),
		});
		if (opts.focus) view.focus();
	},
	/** Replace the selection with text (a snippet); `cursor` is the caret's offset inside it. */
	insertText(text: string, cursor = text.length) {
		if (!view) return;
		const { from, to } = view.state.selection.main;
		view.dispatch({
			changes: { from, to, insert: text },
			selection: EditorSelection.cursor(from + cursor),
			scrollIntoView: true,
			userEvent: "input.snippet",
			annotations: isolateHistory.of("full"),
		});
		view.focus();
	},
	/** The document as the editor holds it right now. */
	text() {
		return view?.state.doc.toString() ?? "";
	},
	/** Put the cursor at the start of a 0-based line and scroll it near the top. */
	revealLine(line: number, focus = true) {
		if (!view) return;
		const l = view.state.doc.line(Math.min(view.state.doc.lines, line + 1));
		view.dispatch({
			selection: EditorSelection.cursor(l.from),
			effects: EditorView.scrollIntoView(l.from, { y: "start", yMargin: 24 }),
		});
		if (focus) view.focus();
	},
	focus() {
		view?.focus();
	},
	openFile,
	setText,
	closeFile,
	renameFile,
	/** The text of an open file, or null. */
	textOf(path: string): string | null {
		const state = path === active ? (activeClosed ? null : view?.state) : states.get(path);
		return state ? state.doc.toString() : null;
	},
	get view() {
		return view;
	},
});
</script>

<template>
	<div ref="host" class="code-editor" />
</template>

<style scoped>
.code-editor {
	height: 100%;
	min-height: 0;
	overflow: hidden;
}
.code-editor :deep(.cm-editor) {
	height: 100%;
}
</style>
