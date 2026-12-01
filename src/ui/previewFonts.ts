// The preview's @font-face rules with their fonts inlined, for drawing a slide
// to an image (SlidePreview's capture). A theme's Google Fonts stylesheet is a
// cross-origin <link>, so its rules can't be read from the document: it's
// fetched again (Google sends CORS), and only its latin subsets are kept.

const cache = new Map<string, Promise<string>>();

function dataUrl(url: string, fetcher: typeof fetch): Promise<string> {
	let p = cache.get(url);
	if (!p) {
		p = fetcher(url)
			.then((r) => (r.ok ? r.blob() : Promise.reject(new Error(`${r.status}`))))
			.then((b) => new Promise<string>((resolve, reject) => {
				const reader = new FileReader();
				reader.onload = () => resolve(String(reader.result));
				reader.onerror = () => reject(reader.error);
				reader.readAsDataURL(b);
			}));
		p.catch(() => cache.delete(url));
		cache.set(url, p);
	}
	return p;
}

/** The @font-face blocks of a stylesheet's text; Google's subset comments ("/* latin *\/") filter them. */
export function fontFaces(css: string): string[] {
	const out: string[] = [];
	const re = /(\/\*\s*([\w-]+)\s*\*\/\s*)?@font-face\s*{[^}]*}/g;
	for (let m = re.exec(css); m; m = re.exec(css)) {
		const subset = m[2];
		if (subset && subset !== "latin" && subset !== "latin-ext") continue;
		out.push(m[0].slice(m[1]?.length ?? 0));
	}
	return out;
}

async function inline(face: string, base: string, fetcher: typeof fetch): Promise<string> {
	const urls = [...face.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)];
	let out = face;
	for (const [whole, , raw] of urls) {
		if (raw.startsWith("data:")) continue;
		try {
			out = out.replace(whole, `url("${await dataUrl(new URL(raw, base).href, fetcher)}")`);
		} catch {
			/* that format stays remote; the image falls back for it */
		}
	}
	return out;
}

const familyOf = (face: string) => /font-family\s*:\s*(['"]?)([^;'"}]+)\1/i.exec(face)?.[2]?.trim().toLowerCase();

/** Font families the element and its descendants ask for, lower-cased. */
export function usedFamilies(el: Element): Set<string> {
	const win = el.ownerDocument.defaultView!;
	const out = new Set<string>();
	for (const n of [el, ...el.querySelectorAll("*")]) {
		for (const f of win.getComputedStyle(n).fontFamily.split(",")) out.add(f.trim().replace(/^['"]|['"]$/g, "").toLowerCase());
	}
	return out;
}

/** The @font-face rules for `families` (all, without it), each font a data: URL. */
export async function previewFontCss(doc: Document, families?: Set<string>): Promise<string> {
	const win = doc.defaultView;
	const wanted = (face: string) => !families || families.has(familyOf(face) ?? "");
	// The preview's own fetch for its files (they come from the guest), the page's for other sites.
	const own = (win?.fetch.bind(win) ?? fetch) as typeof fetch;
	const fetcher = ((url: string) => (new URL(url, doc.baseURI).origin === location.origin ? own(url) : fetch(url))) as typeof fetch;
	const faces: Promise<string>[] = [];
	for (const sheet of [...doc.styleSheets]) {
		const base = sheet.href ?? doc.baseURI;
		let rules: CSSRuleList | null = null;
		try {
			rules = sheet.cssRules;
		} catch {
			rules = null;
		}
		if (rules) {
			for (const r of [...rules]) if (r.constructor.name === "CSSFontFaceRule" && wanted(r.cssText)) faces.push(inline(r.cssText, base, fetcher));
		} else if (sheet.href) {
			const css = await fetcher(sheet.href).then((r) => (r.ok ? r.text() : ""), () => "");
			for (const f of fontFaces(css)) if (wanted(f)) faces.push(inline(f, sheet.href, fetcher));
		}
	}
	return (await Promise.all(faces)).join("\n");
}
