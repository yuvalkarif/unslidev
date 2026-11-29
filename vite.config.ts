import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

// The page must be cross-origin isolated (SharedArrayBuffer for the kernel's
// worker CPUs). Guest preview documents get COEP from public/vm-sw.js. Hosts
// that cannot send headers (GitHub Pages) get them from public/coi-sw.js.
const isolation = {
	"Cross-Origin-Opener-Policy": "same-origin",
	"Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig({
	// UNSLIDEV_BASE=/unslidev/ for GitHub Pages (.github/workflows/pages.yml).
	base: process.env.UNSLIDEV_BASE ?? "/",
	plugins: [vue()],
	// Separate caches let several dev servers share one checkout.
	cacheDir: process.env.VITE_CACHE_DIR ?? "node_modules/.vite",
	optimizeDeps: { exclude: ["unkernel"] },
	// UNSLIDEV_NO_HMR=1 (test/guest.e2e.mjs): edits in the shared checkout do not reload the page under test.
	server: { headers: isolation, port: 5173, ...(process.env.UNSLIDEV_NO_HMR ? { hmr: false } : {}) },
	preview: { headers: isolation },
	build: { target: "es2023" },
});
