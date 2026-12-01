import { expect, test } from "vitest";
import { fontFaces } from "./previewFonts.ts";

test("fontFaces keeps Google's latin subsets and unmarked faces", () => {
	const css = `/* cyrillic */
@font-face { font-family: 'Nunito Sans'; src: url(https://x/cyr.woff2) format('woff2'); }
/* latin-ext */
@font-face { font-family: 'Nunito Sans'; src: url(https://x/latext.woff2) format('woff2'); }
/* latin */
@font-face { font-family: 'Nunito Sans'; src: url(https://x/lat.woff2) format('woff2'); }
@font-face { font-family: Local; src: url(./local.woff2); }`;
	const faces = fontFaces(css);
	expect(faces).toHaveLength(3);
	expect(faces.join()).not.toContain("cyr.woff2");
	expect(faces[0]!.startsWith("@font-face")).toBe(true);
});
