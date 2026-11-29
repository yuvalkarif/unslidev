<script setup lang="ts">
import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { basicSetup } from "codemirror";
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { slideStructure } from "../editor/decorations.ts";
import { slidevMarkdown } from "../editor/slidevSyntax.ts";
import { editorTheme, setEditorScheme } from "../editor/theme.ts";
import { scheme } from "../themes.ts";

const props = defineProps<{ initial: string }>();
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
