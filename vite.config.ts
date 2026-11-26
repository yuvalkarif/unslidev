import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

// The page must be cross-origin isolated (SharedArrayBuffer for the kernel's
// worker CPUs). Guest preview documents get COEP from public/vm-sw.js.
const isolation = {
	"Cross-Origin-Opener-Policy": "same-origin",
	"Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig({
	plugins: [vue()],
	// Separate caches let several dev servers share one checkout.
	cacheDir: process.env.VITE_CACHE_DIR ?? "node_modules/.vite",
	optimizeDeps: { exclude: ["unkernel"] },
	server: { headers: isolation, port: 5173 },
	preview: { headers: isolation },
	build: { target: "es2023" },
});
