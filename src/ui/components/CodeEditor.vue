<script setup lang="ts">
import { Compartment, EditorSelection, EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { basicSetup } from "codemirror";
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { slideStructure } from "../editor/decorations.ts";
import { isMarkdown, languageFor } from "../editor/languages.ts";
import { slidevMarkdown } from "../editor/slidevSyntax.ts";
import { editorTheme, schemeSlot, setEditorScheme } from "../editor/theme.ts";
import { scheme } from "../themes.ts";

const props = withDefaults(defineProps<{ initial: string; path?: string }>(), { path: "slides.md" });
const emit = defineEmits<{
	change: [doc: string, path: string];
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
// Everything that depends on the path, so a rename swaps it and keeps the selection and undo history.
const pathSlot = new Compartment();

function pathExtensions(path: string): Extension[] {
	const md = isMarkdown(path);
	return [
		md ? [slidevMarkdown(), slideStructure(), EditorView.lineWrapping] : languageFor(path),
		EditorView.contentAttributes.of({ "aria-label": path, spellcheck: "false" }),
		EditorView.updateListener.of((u) => {
			if (u.docChanged) emit("change", u.state.doc.toString(), path);
			if (u.docChanged || u.selectionSet) {
				const head = u.state.selection.main.head;
				const line = u.state.doc.lineAt(head);
				if (md) emit("cursorLine", line.number - 1);
				emit("cursor", line.number, head - line.from + 1);
			}
		}),
	];
}

const makeState = (path: string, text: string) =>
	EditorState.create({ doc: text, extensions: [basicSetup, pathSlot.of(pathExtensions(path)), editorTheme(scheme.value === "dark")] });

onMounted(() => {
	const state = makeState(active, props.initial);
	states.set(active, state);
	view = new EditorView({ parent: host.value!, state });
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

/** Replace a file's text from outside (the guest changed it), as one undoable change. */
function setText(path: string, text: string) {
	if (!view || (path === active && activeClosed)) return;
	const state = path === active ? view.state : states.get(path);
	if (!state || state.doc.toString() === text) return;
	const spec = { changes: { from: 0, to: state.doc.length, insert: text }, userEvent: "input.external" };
	if (path === active) view.dispatch(spec);
	else states.set(path, state.update(spec).state);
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
