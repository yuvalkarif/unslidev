import { createApp } from "vue";
import App from "./App.vue";
import { ensureIsolated } from "./coi.ts";
import "./ui/style.css";

if (await ensureIsolated()) createApp(App).mount("#app");
