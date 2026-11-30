// Project paths: relative to the guest's /work, "/"-separated, normalized.
// Every path the page sends to the guest goes through projectPath() first.

export const ENTRY = "slides.md";

/** Directories that belong to the runtime, not the project: never listed, synced or written (but for Slidev's .slidev/drawings). */
export const IGNORED_DIRS = ["node_modules", ".vite", ".cache", ".slidev", ".git"] as const;

/** Files from the Slidev image: kept in the guest, never deleted or renamed by a sync. */
export const IMAGE_FILES = ["package.json", "package-lock.json"] as const;

/**
 * Root folders Slidev reads (and the guest always makes, so its watchers see
 * files added later): never a file, or every later sync fails at mkdir -p.
 */
export const SLIDEV_DIRS = ["components", "layouts", "public", "setup", "styles", "snippets", "pages"] as const;

/** Why `p` (a projectPath()) can't be a file: it is one of Slidev's root folders. */
export function reservedFolder(p: string): string | null {
	return (SLIDEV_DIRS as readonly string[]).includes(p) ? `${p} is a folder Slidev uses, so it can't be a file` : null;
}

/** Files the editor won't delete or rename: Slidev's entry and the image's package files. */
export const PROTECTED = new Set<string>([ENTRY, ...IMAGE_FILES]);

/** Files and directories whose change makes Slidev restart its server, not hot-update. */
export function restartsSlidev(path: string): boolean {
	return path.startsWith("setup/") || /^(uno|vite|unocss)\.config\.[cm]?[jt]s$/.test(path);
}

export class PathError extends Error {}

/**
 * Normalize a path inside the project: "/work/a//b/./c" -> "a/b/c". Throws a
 * PathError for anything outside it ("..", empty), in an ignored directory,
 * or with control characters.
 */
export function projectPath(input: string): string {
	// Checked as given: trimming would hide a trailing newline or tab.
	// eslint-disable-next-line no-control-regex
	if (/[\x00-\x1f\x7f]/.test(input)) throw new PathError(`${JSON.stringify(input)} has control characters`);
	let p = input.replace(/\\/g, "/").trim();
	if (p.startsWith("/work/")) p = p.slice(6);
	else if (p === "/work") p = "";
	p = p.replace(/^\/+/, "");
	const parts: string[] = [];
	for (const seg of p.split("/")) {
		if (seg === "" || seg === ".") continue;
		if (seg === "..") throw new PathError(`"${input}" leaves the project`);
		parts.push(seg);
	}
	if (!parts.length) throw new PathError("the path is empty");
	if (parts.some((s) => /[<>:"|?*]/.test(s) || s !== s.trim())) throw new PathError(`"${input}" has characters a file name can't have`);
	const drawings = parts[0] === ".slidev" && parts[1] === "drawings" && parts.length > 2;
	if (!drawings && parts.some((s) => (IGNORED_DIRS as readonly string[]).includes(s))) throw new PathError(`"${input}" is in a directory the runtime owns`);
	const out = parts.join("/");
	if (out.length > 1024) throw new PathError("the path is too long");
	return out;
}

/** projectPath(), or null instead of throwing. */
export function safePath(input: string): string | null {
	try {
		return projectPath(input);
	} catch {
		return null;
	}
}

export const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);
export const dirName = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
export const extName = (p: string) => {
	const b = baseName(p);
	const i = b.lastIndexOf(".");
	return i > 0 ? b.slice(i + 1).toLowerCase() : "";
};
/** Whether `p` is `dir` or inside it. */
export const within = (p: string, dir: string) => p === dir || p.startsWith(`${dir}/`);

const TEXT_EXT = new Set(["md", "markdown", "vue", "ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "json", "jsonc", "css", "scss", "sass", "less", "postcss", "html", "htm", "svg", "yaml", "yml", "txt", "csv", "toml", "xml", "gitignore", "npmrc", "env", "editorconfig"]);
const KNOWN_BINARY = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "ico", "bmp", "mp4", "webm", "mov", "mp3", "wav", "ogg", "woff", "woff2", "ttf", "otf", "eot", "pdf", "zip", "gz", "wasm"]);

/**
 * Whether the editor should open this file as text: the editor writes UTF-8
 * back, so with its bytes, only a file that is UTF-8 (UTF-16 with a BOM, or
 * Latin-1, opens read-only) and has no NUL bytes in its start.
 */
export function isTextFile(path: string, bytes?: Uint8Array): boolean {
	const ext = extName(path);
	if (KNOWN_BINARY.has(ext)) return false;
	if (!bytes) return TEXT_EXT.has(ext) || !ext || baseName(path).startsWith(".");
	if (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) return false;
	const n = Math.min(bytes.length, 8000);
	for (let i = 0; i < n; i++) if (bytes[i] === 0) return false;
	try {
		// Whole files up to 4 MiB; past that, the start (stream: a character cut at the end is fine).
		const all = bytes.length <= 4 * 2 ** 20;
		new TextDecoder("utf-8", { fatal: true }).decode(all ? bytes : bytes.subarray(0, 64 * 1024), { stream: !all });
		return true;
	} catch {
		return false;
	}
}
