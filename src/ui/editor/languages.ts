import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { vue } from "@codemirror/lang-vue";
import { yaml } from "@codemirror/lang-yaml";
import type { Extension } from "@codemirror/state";
import { extName } from "../../project/paths.ts";

/** Whether the file gets the slide outline, slide decorations and navigation on cursor. */
export const isMarkdown = (path: string) => ["md", "markdown"].includes(extName(path));

/** The CodeMirror language for a file other than markdown, by its extension. */
export function languageFor(path: string): Extension {
	switch (extName(path)) {
		case "ts":
		case "mts":
		case "cts":
			return javascript({ typescript: true });
		case "tsx":
			return javascript({ typescript: true, jsx: true });
		case "js":
		case "mjs":
		case "cjs":
			return javascript();
		case "jsx":
			return javascript({ jsx: true });
		case "css":
		case "postcss":
		case "scss":
		case "less":
			return css();
		case "json":
		case "jsonc":
			return json();
		case "yaml":
		case "yml":
			return yaml();
		case "html":
		case "htm":
		case "svg":
			return html();
		case "vue":
			return vue();
		default:
			return [];
	}
}
