// Visual slide structure in the editor: frontmatter blocks get a tinted band
// with key/value colours, separators get a rule, and every slide's first line
// gets its number, like "02 · two-cols".
import { syntaxTree } from "@codemirror/language";
import { type EditorState, type Extension, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import { parseSlides, slideNo, type SlideInfo } from "../slides.ts";

export const slidesField = StateField.define<SlideInfo[]>({
	create: (state) => parseSlides(state.doc.toString()),
	update: (value, tr) => (tr.docChanged ? parseSlides(tr.state.doc.toString()) : value),
});

class SlideBadge extends WidgetType {
	constructor(
		readonly no: number | null,
		readonly layout: string | undefined,
	) {
		super();
	}
	eq(other: SlideBadge) {
		return other.no === this.no && other.layout === this.layout;
	}
	toDOM() {
		const el = document.createElement("span");
		el.className = "cm-slide-badge";
		el.textContent = (this.no === null ? "hidden" : slideNo(this.no)) + (this.layout ? ` · ${this.layout}` : "");
		return el;
	}
	ignoreEvent() {
		return true;
	}
}

const fmLine = Decoration.line({ class: "cm-fm-line" });
const fmFirst = Decoration.line({ class: "cm-fm-line cm-fm-first" });
const fmLast = Decoration.line({ class: "cm-fm-line cm-fm-last" });
const sepLine = Decoration.line({ class: "cm-sep-line" });
const marks = {
	FrontmatterMark: Decoration.mark({ class: "cm-fm-mark" }),
	FrontmatterKey: Decoration.mark({ class: "cm-fm-key" }),
	FrontmatterComment: Decoration.mark({ class: "cm-fm-comment" }),
};

function build(view: EditorView): DecorationSet {
	const { state } = view;
	const slides = state.field(slidesField);
	type Item = { from: number; to: number; deco: Decoration };
	const items: Item[] = [];
	const tree = syntaxTree(state);

	for (const { from, to } of view.visibleRanges) {
		tree.iterate({
			from,
			to,
			enter(node) {
				if (node.name === "Frontmatter") {
					const first = state.doc.lineAt(node.from).number;
					const last = state.doc.lineAt(node.to).number;
					for (let n = Math.max(first, state.doc.lineAt(from).number); n <= Math.min(last, state.doc.lineAt(to).number); n++) {
						const l = state.doc.line(n);
						items.push({ from: l.from, to: l.from, deco: n === first ? fmFirst : n === last ? fmLast : fmLine });
					}
				} else if (node.name === "SlideSeparator") {
					items.push({ from: node.from, to: node.from, deco: sepLine });
				} else if (node.name in marks) {
					items.push({ from: node.from, to: node.to, deco: marks[node.name as keyof typeof marks] });
				}
			},
		});
	}
	for (const s of slides) {
		if (s.startLine + 1 > state.doc.lines) continue;
		const line = state.doc.line(s.startLine + 1);
		if (!view.visibleRanges.some((r) => line.from >= r.from && line.from <= r.to)) continue;
		items.push({ from: line.to, to: line.to, deco: Decoration.widget({ widget: new SlideBadge(s.no, s.layout), side: 1 }) });
	}

	return Decoration.set(
		items.map((it) => it.deco.range(it.from, it.to)),
		true,
	);
}

const slidePlugin = ViewPlugin.fromClass(
	class {
		decorations: DecorationSet;
		constructor(view: EditorView) {
			this.decorations = build(view);
		}
		update(u: ViewUpdate) {
			if (u.docChanged || u.viewportChanged || syntaxTree(u.state) !== syntaxTree(u.startState)) this.decorations = build(u.view);
		}
	},
	{ decorations: (v) => v.decorations },
);

export function slideStructure(): Extension {
	return [slidesField, slidePlugin];
}

export function slidesOf(state: EditorState) {
	return state.field(slidesField);
}
