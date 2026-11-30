<script setup lang="ts">
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { onBeforeUnmount, ref, watch } from "vue";
import type { GuestTerminal, SlidevGuest } from "../../guest/types.ts";

const props = defineProps<{ guest: SlidevGuest | null; ready: boolean; visible: boolean }>();

const host = ref<HTMLDivElement>();
const state = ref<"idle" | "opening" | "open" | "ended" | "error">("idle");
const error = ref("");
let term: Terminal | null = null;
let fit: FitAddon | null = null;
let session: GuestTerminal | null = null;
let observer: ResizeObserver | null = null;
/** Bumped on unmount and on a new guest: a shell that opens after either is closed, not shown. */
let token = 0;

function css(name: string) {
	return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || undefined;
}

function ensureTerm() {
	if (term || !host.value) return;
	term = new Terminal({
		fontFamily: css("--font-mono") ?? "monospace",
		fontSize: 12,
		cursorBlink: true,
		scrollback: 5000,
		theme: { background: css("--bg-0"), foreground: css("--fg"), cursor: css("--accent") },
	});
	fit = new FitAddon();
	term.loadAddon(fit);
	term.open(host.value);
	term.onData((d) => {
		if (session) void session.write(d);
		else if (state.value === "ended" && d === "\r") void open();
	});
	observer = new ResizeObserver(() => {
		if (!props.visible || !fit || !term) return;
		try {
			fit.fit();
			session?.resize(term.cols, term.rows);
		} catch {
			/* not laid out */
		}
	});
	observer.observe(host.value);
}

async function open() {
	const g = props.guest;
	if (!g || !props.ready || state.value === "opening" || session) return;
	ensureTerm();
	if (!term) return;
	try {
		fit?.fit();
	} catch {
		/* not laid out */
	}
	state.value = "opening";
	const mine = ++token;
	try {
		const s = await g.openTerminal({ cols: term.cols, rows: term.rows });
		if (mine !== token) {
			void s.close().catch(() => {});
			return;
		}
		session = s;
		state.value = "open";
		const reader = s.output.getReader();
		void (async () => {
			try {
				for (;;) {
					const { done, value } = await reader.read();
					if (done) break;
					term?.write(value);
				}
			} catch {
				/* the session ended */
			}
			if (session === s) {
				session = null;
				state.value = "ended";
				term?.write("\r\n\x1b[2m[the shell exited; press Enter for a new one]\x1b[0m\r\n");
			}
		})();
		term.focus();
	} catch (e) {
		if (mine !== token) return;
		state.value = "error";
		error.value = e instanceof Error ? e.message : String(e);
	}
}

watch(
	() => [props.visible, props.ready] as const,
	([v, r]) => {
		if (v && r && state.value === "idle") void open();
		if (v) requestAnimationFrame(() => { try { fit?.fit(); } catch { /* hidden */ } term?.focus(); });
	},
	{ immediate: true },
);
watch(
	() => props.guest,
	() => {
		token++;
		const s = session;
		session = null;
		void s?.close().catch(() => {});
		if (state.value !== "idle") state.value = "ended";
	},
);

onBeforeUnmount(() => {
	token++;
	observer?.disconnect();
	void session?.close().catch(() => {});
	term?.dispose();
});
</script>

<template>
	<div class="terminal" data-testid="terminal" :data-state="state">
		<div ref="host" class="xterm-host" />
		<div v-if="!ready" class="note">The terminal opens once the VM is running.</div>
		<div v-else-if="state === 'error'" class="note">Couldn't open a shell: {{ error }}</div>
	</div>
</template>

<style scoped>
.terminal {
	position: relative;
	flex: 1;
	min-height: 0;
	display: flex;
	background: var(--bg-0);
}
.xterm-host {
	flex: 1;
	min-width: 0;
	padding: 6px 0 0 12px;
}
.xterm-host :deep(.xterm) {
	height: 100%;
}
.xterm-host :deep(.xterm-viewport) {
	background: var(--bg-0) !important;
}
.note {
	position: absolute;
	inset: 0;
	display: flex;
	align-items: center;
	justify-content: center;
	color: var(--fg-muted);
	background: var(--bg-0);
}
</style>
