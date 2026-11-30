import { createAgent, registerTools } from "@ui-sdk/vue/agent";
import { createApp } from "vue";
import { startAnalytics } from "./analytics.ts";
import App from "./App.vue";
import { ensureIsolated } from "./coi.ts";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "@ui-sdk/core/web.css";
import "./ui/style.css";

if (await ensureIsolated()) {
	startAnalytics();
	createApp(App).mount("#app");
	const agent = createAgent({ allow: (step) => !step.confirm || window.confirm(step.confirm) });
	// The bridge already asks the person, so WebMCP's own gate would ask twice.
	registerTools(agent, { allow: () => true });
	if (import.meta.env.DEV) Object.assign(window, { __uiAgent: agent });
}
