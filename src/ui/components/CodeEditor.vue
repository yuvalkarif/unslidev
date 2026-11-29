<script setup lang="ts">
import { isolateHistory } from "@codemirror/commands";
import { EditorSelection, Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { basicSetup } from "codemirror";
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { slideStructure } from "../editor/decorations.ts";
import { slidevMarkdown } from "../editor/slidevSyntax.ts";
import { editorTheme, setEditorScheme } from "../editor/theme.ts";
import { scheme } from "../themes.ts";

/** `keys`: app commands that win over CodeMirror's own bindings, like Mod-Enter. */
const props = defineProps<{ initial: string; keys?: Record<string, () => void> }>();
const emit = defineEmits<{
	change: [doc: string];
	cursorLine: [line: number];
	cursor: [line: number, col: number];
}>();

const host = ref<HTMLDivElement>();
let view: EditorView | null = null;

onMounted(() => {
	view = new EditorView({
		parent: host.value!,
		doc: props.initial,
		extensions: [
			Prec.highest(keymap.of(Object.entries(props.keys ?? {}).map(([key, run]) => ({ key, run: () => (run(), true) })))),
			basicSetup,
			slidevMarkdown(),
			slideStructure(),
			editorTheme(scheme.value === "dark"),
			EditorView.lineWrapping,
			EditorView.contentAttributes.of({ "aria-label": "slides.md", spellcheck: "false" }),
			EditorView.updateListener.of((u) => {
				if (u.docChanged) emit("change", u.state.doc.toString());
				if (u.docChanged || u.selectionSet) {
					const head = u.state.selection.main.head;
					const line = u.state.doc.lineAt(head);
					emit("cursorLine", line.number - 1);
					emit("cursor", line.number, head - line.from + 1);
				}
			}),
		],
	});
	// CodeMirror keeps "\n" line breaks whatever the text had (CRLF); the app's copy must match what's here.
	const text = view.state.doc.toString();
	if (text !== props.initial) emit("change", text);
});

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
