/// <reference types="vite/client" />
declare module "*.vue" {
	import type { DefineComponent } from "vue";
	const component: DefineComponent<object, object, unknown>;
	export default component;
}

interface ImportMetaEnv {
	readonly VITE_IMAGES_BASE?: string;
	/** Google Analytics 4 measurement ID (src/analytics.ts). */
	readonly VITE_GA_ID?: string;
}
