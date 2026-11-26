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
}

export interface SlidevGuest {
	readonly status: GuestStatus;
	/** Called on every status change; returns an unsubscribe. */
	onStatus(cb: (s: GuestStatus) => void): () => void;
	/** Guest console text (slidev's stdout/stderr, boot lines). */
	onLog(cb: (text: string) => void): () => void;
	/** Boot the VM and start Slidev with this slides.md. Resolves once ready. */
	start(markdown: string): Promise<void>;
	/** Replace slides.md in the guest; Slidev hot-reloads the preview. */
	writeSlides(markdown: string): Promise<void>;
	/** Same-origin URL that shows the guest's Slidev at this path ("/", "/3", "/presenter/1", "/overview"). */
	previewUrl(path?: string): string;
	/** Run a shell command in the guest (debugging / terminal panel). */
	exec(cmd: string): Promise<{ stdout: string; stderr: string; exitCode: number }>;
	/** Power off the VM. */
	stop(): Promise<void>;
}
