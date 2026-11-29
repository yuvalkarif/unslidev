// The contract between the editor UI (src/ui, src/App.vue) and the guest
// runtime (src/guest): a Slidev dev server running inside an unkernel VM.
// Keep this file stable; both sides code against it.

export type GuestPhase =
	| "idle"        // nothing started yet
	| "checking"    // browser support (JSPI, service worker, cross-origin isolation)
	| "booting"     // kernel + Alpine boot
	| "mounting"    // attaching/mounting the Slidev runtime image
	| "starting"    // slidev dev server launching inside the guest
	| "ready"       // dev server answers; preview URL is live
	| "error";

export interface GuestStatus {
	phase: GuestPhase;
	/** One human-readable line about what is happening now. */
	message: string;
	/** 0..1 when known (downloads), else undefined. */
	progress?: number;
	/** Set when phase is "error". */
	error?: string;
	/** ms since start() was called. */
	elapsedMs: number;
	/** While "ready": Slidev is restarting its server (a config or setup/ change, or restartSlidev()). */
	restarting?: boolean;
}

export interface SlidevGuest {
	readonly status: GuestStatus;
	/** Called on every status change; returns an unsubscribe. */
	onStatus(cb: (s: GuestStatus) => void): () => void;
	/** Guest console text (slidev's stdout/stderr, boot lines). */
	onLog(cb: (text: string) => void): () => void;
	/** Boot the VM and start Slidev with this slides.md (and these other project files: their slides.md, when given, is used as it is). Resolves once ready. */
	start(markdown: string, files?: ProjectFiles): Promise<void>;
	/** Replace slides.md in the guest; Slidev hot-reloads the preview. */
	writeSlides(markdown: string): Promise<void>;
	/** Same-origin URL that shows the guest's Slidev at this path ("/", "/3", "/presenter/1", "/overview"). */
	previewUrl(path?: string): string;
	/** Run a shell command in the guest (debugging / terminal panel). */
	exec(cmd: string): Promise<{ stdout: string; stderr: string; exitCode: number }>;
	/** Power off the VM. */
	stop(): Promise<void>;

	// ---- project files (paths relative to /work, checked by projectPath()) ----

	/** The project's files in the guest, with their SHA-256 (node_modules, .vite, .cache and .slidev left out). */
	listFiles(): Promise<GuestFileEntry[]>;
	readFile(path: string): Promise<Uint8Array>;
	/** Write a file (beside it, then rename over it). Writes to one path run in order, and a burst ends in one write of the last. */
	writeFile(path: string, data: Uint8Array | string): Promise<void>;
	remove(path: string, opts?: { recursive?: boolean }): Promise<void>;
	rename(from: string, to: string): Promise<void>;
	mkdir(path: string): Promise<void>;
	/**
	 * Bring /work in line with these files: hash what the guest has, push
	 * what differs in one batch, and delete files the project no longer has
	 * (the image's package.json and lock file are kept). Before start()
	 * resolves, start() calls it with the files it was given.
	 */
	syncProject(files: ProjectFiles): Promise<ProjectSyncResult>;
	/**
	 * Changes made in the guest (Slidev's side editor, drawings, a shell):
	 * each path with its new bytes, or null once deleted. Writes made through
	 * this API are not reported.
	 */
	onFileChange(cb: (changes: GuestFileChange[]) => void): () => void;
	/** Look for guest changes now (the page regained focus, say). */
	pollFiles(): Promise<void>;

	// ---- terminal and server ----

	/** A shell on a pty in /work. Once one has been opened, the warm VM is not saved. */
	openTerminal(size: { cols: number; rows: number }): Promise<GuestTerminal>;
	/** Stop Slidev and start it again; status says "restarting" meanwhile. */
	restartSlidev(): Promise<void>;
}

/** path -> bytes, every file of the project. */
export type ProjectFiles = ReadonlyMap<string, Uint8Array>;

export interface GuestFileEntry {
	path: string;
	size: number;
	/** SHA-256, hex. */
	hash: string;
}

export interface GuestFileChange {
	path: string;
	/** The new content, or null when the file was deleted. */
	bytes: Uint8Array | null;
}

export interface ProjectSyncResult {
	written: string[];
	removed: string[];
	/** Files the guest has that the page should keep (the image's package.json): path -> bytes. */
	kept: Map<string, Uint8Array>;
}

export interface GuestTerminal {
	readonly output: ReadableStream<Uint8Array>;
	write(data: string | Uint8Array): Promise<void>;
	resize(cols: number, rows: number): void;
	close(): Promise<void>;
	/** Settles when the shell ends. */
	readonly ended: Promise<unknown>;
}
