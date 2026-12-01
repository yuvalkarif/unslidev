// Dev-only test page for the guest runtime (guest-test.html; test/guest.e2e.mjs drives it).
// Boots the guest with a two-slide deck and shows previewUrl("/") in the iframe.
// window.guest and window.guestTimings are for the test.
import { createSlidevGuest, type GuestStatus } from "./guest/index.ts";

const params = new URLSearchParams(location.search);
const cpus = params.has("cpus") ? Number(params.get("cpus")) : undefined;
const memoryMiB = params.has("mem") ? Number(params.get("mem")) : undefined;
const cacheParam = params.get("cache"); // "fresh": drop a saved guest, "0": neither save nor restore
const cache = cacheParam === "fresh" ? "fresh" : cacheParam !== "0";
const guest = createSlidevGuest({
	cpus, memoryMiB, cache, prefetchImage: params.get("prefetch") !== "0", prebuilt: params.get("prebuilt") !== "0",
	nodeOptions: params.get("node") ?? undefined, imageUrl: params.get("image") ?? undefined, distroUrl: params.get("distro") ?? undefined, // e.g. an OUT= build of image/build.sh
});
const statusEl = document.getElementById("status")!;
const logEl = document.getElementById("log")!;
const frame = document.getElementById("preview") as HTMLIFrameElement;
const timings: Record<string, number> = {};
const w = window as unknown as Record<string, unknown>;
w.guest = guest;
w.guestTimings = timings;
w.deck = (title: string) => deck(title);

export const deck = (title: string) => `---
theme: default
title: Guest test
---

# ${title}

The first slide.

---

# Slide Two

The second slide.
`;

guest.onStatus((s: GuestStatus) => {
	timings[s.phase] ??= s.elapsedMs;
	statusEl.textContent = `${s.phase} ${(s.elapsedMs / 1000).toFixed(1)}s: ${s.message}${s.progress !== undefined ? ` ${Math.round(s.progress * 100)}%` : ""}${s.error ? ` (${s.error})` : ""}`;
	console.log(`[status] ${statusEl.textContent}`);
});
let logText = "";
guest.onLog((t) => {
	logText += t;
	if (logText.length > 200_000) logText = logText.slice(-150_000);
	logEl.textContent = logText;
	logEl.scrollTop = logEl.scrollHeight;
});
w.guestLog = () => logText;

guest.start(deck("Hello from unkernel")).then(() => {
	frame.src = guest.previewUrl("/");
}, (e) => console.error("start failed", e));
