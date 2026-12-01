// The page's first module (index.html loads it before src/main.ts; a build
// puts both in one entry, this one evaluated first): start downloading the
// prebuilt warm guest (src/guest/prebuilt.ts) while the app mounts and the
// guest's chunk loads. Only on a page that can run it: cross-origin isolated
// (on GitHub Pages, after src/coi.ts's one reload), with JSPI and service
// workers, and not the mock guest.
import { prefetchPrebuilt } from "./guest/prebuilt.ts";

const wasm = globalThis.WebAssembly as unknown as { Suspending?: unknown } | undefined;
if (globalThis.crossOriginIsolated && typeof wasm?.Suspending === "function" && "serviceWorker" in navigator &&
	!new URLSearchParams(location.search).has("mock")) prefetchPrebuilt();
