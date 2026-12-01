import type { GuestPhase } from "../guest/types.ts";

export const PHASE_LABEL: Record<GuestPhase, string> = {
	idle: "Idle",
	checking: "Checking",
	booting: "Booting",
	mounting: "Mounting",
	starting: "Starting",
	ready: "Ready",
	error: "Error",
};

/** The boot steps shown in the checklist, in order. */
export const BOOT_STEPS: { phase: GuestPhase; title: string; detail: string }[] = [
	{ phase: "checking", title: "Check browser support", detail: "WebAssembly JSPI, cross-origin isolation, service worker" },
	{ phase: "booting", title: "Boot the Linux kernel", detail: "A real kernel compiled to WebAssembly, plus an Alpine userland, or a warm one resumed" },
	{ phase: "mounting", title: "Mount the Slidev runtime", detail: "Node.js and Slidev from a read-only filesystem image" },
	{ phase: "starting", title: "Start the Slidev dev server", detail: "slidev dev under emulation: seconds when resumed, about a minute from scratch" },
	{ phase: "ready", title: "Live preview", detail: "Vite HMR straight into this tab" },
];

const ORDER: GuestPhase[] = ["idle", "checking", "booting", "mounting", "starting", "ready"];

export function phaseRank(p: GuestPhase): number {
	return ORDER.indexOf(p);
}

export function formatElapsed(ms: number): string {
	const s = Math.max(0, Math.floor(ms / 1000));
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function formatDuration(ms: number): string {
	if (ms < 1000) return `${Math.round(ms)} ms`;
	if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
	return formatElapsed(ms);
}
