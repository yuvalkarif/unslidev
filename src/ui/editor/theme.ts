import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { Compartment, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";

// One Dark's token mapping, with every colour read from a --syn-* token in
// style.css, so light and dark switch without rebuilding the editor.
const highlight = HighlightStyle.define([
	{ tag: t.keyword, color: "var(--syn-keyword)" },
	{ tag: [t.name, t.deleted, t.character, t.propertyName, t.macroName], color: "var(--syn-name)" },
	{ tag: [t.function(t.variableName), t.labelName], color: "var(--syn-function)" },
	{ tag: [t.color, t.constant(t.name), t.standard(t.name)], color: "var(--syn-constant)" },
	{ tag: [t.definition(t.name), t.separator], color: "var(--syn-definition)" },
	{
		tag: [t.typeName, t.className, t.number, t.changed, t.annotation, t.modifier, t.self, t.namespace],
		color: "var(--syn-type)",
	},
	{
		tag: [t.operator, t.operatorKeyword, t.url, t.escape, t.regexp, t.link, t.special(t.string)],
		color: "var(--syn-operator)",
	},
	{ tag: [t.meta, t.comment], color: "var(--syn-comment)" },
	{ tag: t.strong, fontWeight: "bold" },
	{ tag: t.emphasis, fontStyle: "italic" },
	{ tag: t.strikethrough, textDecoration: "line-through" },
	{ tag: t.link, color: "var(--syn-link)", textDecoration: "underline" },
	{ tag: t.heading, fontWeight: "bold", color: "var(--syn-heading)" },
	{ tag: [t.atom, t.bool, t.special(t.variableName)], color: "var(--syn-constant)" },
	{ tag: [t.processingInstruction, t.string, t.inserted], color: "var(--syn-string)" },
	{ tag: t.invalid, color: "var(--syn-invalid)" },
]);

const chrome = EditorView.theme(
	{
		"&": {
			color: "var(--ed-fg)",
			backgroundColor: "var(--ed-bg)",
			height: "100%",
			fontSize: "13px",
		},
		"&.cm-focused": { outline: "none" },
		".cm-scroller": {
			fontFamily: "var(--font-mono)",
			lineHeight: "22px",
			overscrollBehavior: "contain",
		},
		".cm-content": { padding: "12px 0 40vh", caretColor: "var(--accent)" },
		".cm-line": { padding: "0 16px 0 12px" },
		".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--accent)", borderLeftWidth: "2px" },
		"&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
			{ backgroundColor: "var(--ed-selection) !important" },
		".cm-activeLine": { backgroundColor: "var(--ed-active-line)" },
		".cm-gutters": {
			backgroundColor: "var(--ed-bg)",
			color: "var(--ed-gutter)",
			border: "none",
			paddingLeft: "8px",
		},
		".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--fg-muted)" },
		".cm-lineNumbers .cm-gutterElement": { minWidth: "3ch", padding: "0 8px 0 4px" },
		".cm-foldGutter .cm-gutterElement": { color: "var(--ed-gutter)", opacity: "0", transition: "opacity 140ms cubic-bezier(0.22, 1, 0.36, 1)" },
		".cm-gutters:hover .cm-foldGutter .cm-gutterElement": { opacity: "1" },
		".cm-matchingBracket, .cm-nonmatchingBracket": { backgroundColor: "var(--ed-bracket)", outline: "none" },
		".cm-searchMatch": {
			backgroundColor: "color-mix(in srgb, var(--ed-search) 25%, transparent)",
			outline: "1px solid color-mix(in srgb, var(--ed-search) 50%, transparent)",
		},
		".cm-selectionMatch": { backgroundColor: "var(--ed-match)" },
		".cm-panels": { backgroundColor: "var(--bg-2)", color: "var(--fg)", borderColor: "var(--border)" },
		".cm-panels input, .cm-panels button": { fontFamily: "inherit" },
		".cm-tooltip": { backgroundColor: "var(--bg-2)", border: "1px solid var(--border)", color: "var(--fg)" },
		".cm-foldPlaceholder": { backgroundColor: "var(--bg-3)", border: "none", color: "var(--fg-muted)" },

		// Slide structure (see decorations.ts)
		".cm-fm-line": { backgroundColor: "var(--ed-fm-bg)", color: "var(--ed-fm-value)" },
		".cm-fm-first": { boxShadow: "inset 0 1px 0 var(--ed-sep)" },
		".cm-fm-mark": { color: "var(--ed-fm-mark)" },
		".cm-fm-key": { color: "var(--ed-fm-key)" },
		".cm-fm-comment": { color: "var(--ed-gutter)" },
		".cm-sep-line": { boxShadow: "inset 0 1px 0 var(--ed-sep)", color: "var(--ed-fm-mark)" },
		".cm-sep-line *": { color: "var(--ed-fm-mark) !important" },
		".cm-slide-badge": {
			display: "inline-block",
			marginLeft: "16px",
			fontSize: "12px",
			fontFamily: "var(--font-mono)",
			fontVariantNumeric: "tabular-nums",
			color: "var(--fg-muted)",
			userSelect: "none",
			pointerEvents: "none",
		},
	},
);

// CodeMirror's own defaults (search panel, tooltips, autocomplete) pick light
// or dark from this flag, so it is swapped with the theme.
const darkFlag = (dark: boolean) => EditorView.theme({}, { dark });
export const schemeSlot = new Compartment();

export function editorTheme(dark: boolean): Extension {
	return [chrome, schemeSlot.of(darkFlag(dark)), syntaxHighlighting(highlight)];
}

export function setEditorScheme(view: EditorView, dark: boolean) {
	view.dispatch({ effects: schemeSlot.reconfigure(darkFlag(dark)) });
}
