import { syntaxHighlighting } from "@codemirror/language";
import { oneDarkHighlightStyle } from "@codemirror/theme-one-dark";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

// One Dark's token colours on the app's own surfaces.
const chrome = EditorView.theme(
	{
		"&": {
			color: "var(--ed-fg)",
			backgroundColor: "var(--ed-bg)",
			height: "100%",
			fontSize: "13.5px",
		},
		"&.cm-focused": { outline: "none" },
		".cm-scroller": {
			fontFamily: "var(--font-mono)",
			lineHeight: "1.65",
			overscrollBehavior: "contain",
		},
		".cm-content": { padding: "10px 0 40vh", caretColor: "var(--accent)" },
		".cm-line": { padding: "0 16px 0 10px" },
		".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--accent)", borderLeftWidth: "2px" },
		"&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
			{ backgroundColor: "var(--ed-selection) !important" },
		".cm-activeLine": { backgroundColor: "var(--ed-active-line)" },
		".cm-gutters": {
			backgroundColor: "var(--ed-bg)",
			color: "var(--ed-gutter)",
			border: "none",
			paddingLeft: "6px",
		},
		".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--fg-muted)" },
		".cm-lineNumbers .cm-gutterElement": { minWidth: "3ch", padding: "0 10px 0 4px" },
		".cm-foldGutter .cm-gutterElement": { color: "var(--ed-gutter)", opacity: "0", transition: "opacity .15s" },
		".cm-gutters:hover .cm-foldGutter .cm-gutterElement": { opacity: "1" },
		".cm-matchingBracket, .cm-nonmatchingBracket": { backgroundColor: "rgba(120, 140, 180, .25)", outline: "none" },
		".cm-searchMatch": { backgroundColor: "rgba(245, 177, 76, .25)", outline: "1px solid rgba(245,177,76,.5)" },
		".cm-selectionMatch": { backgroundColor: "rgba(120, 140, 180, .18)" },
		".cm-panels": { backgroundColor: "var(--bg-2)", color: "var(--fg)", borderColor: "var(--border)" },
		".cm-panels input, .cm-panels button": { fontFamily: "inherit" },
		".cm-tooltip": { backgroundColor: "var(--bg-2)", border: "1px solid var(--border)", color: "var(--fg)" },
		".cm-foldPlaceholder": { backgroundColor: "var(--bg-3)", border: "none", color: "var(--fg-muted)" },

		// Slide structure (see decorations.ts)
		".cm-fm-line": { backgroundColor: "var(--ed-fm-bg)", color: "var(--ed-fm-value)" },
		".cm-fm-first": { boxShadow: "inset 0 1px 0 var(--ed-sep)" },
		".cm-fm-mark": { color: "var(--ed-fm-mark)" },
		".cm-fm-key": { color: "var(--ed-fm-key)" },
		".cm-fm-comment": { color: "var(--ed-gutter)", fontStyle: "italic" },
		".cm-sep-line": { boxShadow: "inset 0 1px 0 var(--ed-sep)", color: "var(--ed-fm-mark)" },
		".cm-sep-line *": { color: "var(--ed-fm-mark) !important" },
		".cm-slide-badge": {
			display: "inline-block",
			marginLeft: "12px",
			padding: "0 7px",
			borderRadius: "4px",
			fontSize: "10.5px",
			lineHeight: "17px",
			fontFamily: "var(--font-ui)",
			fontWeight: "600",
			letterSpacing: ".04em",
			textTransform: "uppercase",
			color: "var(--accent)",
			backgroundColor: "var(--accent-soft)",
			verticalAlign: "1px",
			userSelect: "none",
			pointerEvents: "none",
		},
	},
	{ dark: true },
);

export const editorTheme: Extension = [chrome, syntaxHighlighting(oneDarkHighlightStyle)];
