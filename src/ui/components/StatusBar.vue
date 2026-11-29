<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { Toggle } from "@ui-sdk/vue/toggle";
import { useShortcutHint } from "@ui-sdk/vue/shortcuts";
import type { SyncState } from "../composables/useGuestSession.ts";
import Icon from "./Icon.vue";

defineProps<{
	phase: string;
	tone: string;
	sync: SyncState;
	syncLabel: string;
	syncError?: string;
	line: number;
	col: number;
	current: number;
	total: number;
	layout?: string;
	chars: number;
	logCount: number;
}>();
const emit = defineEmits<{ palette: []; shortcuts: [] }>();
const consoleOpen = defineModel<boolean>("consoleOpen", { required: true });
const { text: paletteKeys } = useShortcutHint("mod+k");
</script>

<template>
	<footer class="statusbar">
		<Toggle v-model:pressed="consoleOpen" class="seg vm" :class="`tone-${tone}`" aria-label="Guest console" data-testid="console-toggle">
			<Icon name="terminal" :size="12" />
			<span>VM {{ phase }}</span>
			<span class="count">{{ logCount }}</span>
		</Toggle>
		<span class="sr-only" role="status">VM {{ phase }}</span>
		<span class="seg sync" :class="`sync-${sync}`" :title="syncError || undefined" data-testid="sync-state">
			<span class="sync-dot" />{{ syncLabel }}
		</span>
		<span class="spacer" />
		<span class="seg hide-sm" data-testid="cursor-pos">Ln {{ line }}, Col {{ col }}</span>
		<span class="seg">Slide {{ current }}/{{ total }}</span>
		<span v-if="layout" class="seg hide-sm">{{ layout }}</span>
		<span class="seg hide-sm">{{ chars.toLocaleString() }} chars</span>
		<span class="seg hide-sm">Markdown · Slidev</span>
		<Button class="seg action hide-sm" @click="emit('palette')">
			<Icon name="command" :size="11" />Commands <kbd aria-hidden="true">{{ paletteKeys }}</kbd>
		</Button>
		<Button class="seg action" aria-label="Keyboard shortcuts" @click="emit('shortcuts')">
			<Icon name="keyboard" :size="13" />
		</Button>
	</footer>
</template>

<style scoped>
.statusbar {
	display: flex;
	align-items: stretch;
	height: var(--statusbar-h);
	padding: 0 4px;
	background: var(--bg-1);
	border-top: 1px solid var(--border);
	font-size: 11.5px;
	color: var(--fg-muted);
	white-space: nowrap;
	flex: none;
	overflow: hidden;
}
.seg {
	display: inline-flex;
	align-items: center;
	gap: 6px;
	height: auto;
	padding: 0 8px;
	border: 0;
	border-radius: 0;
	background: transparent;
	color: inherit;
	font-size: inherit;
	font-weight: 450;
	font-variant-numeric: tabular-nums;
}
button.seg {
	cursor: pointer;
}
button.seg:hover {
	background: var(--bg-3);
	color: var(--fg-strong);
}
.vm[data-pressed] {
	background: var(--bg-3);
	color: var(--fg-strong);
}
.vm .count {
	font: 10px/14px var(--font-mono);
	padding: 0 5px;
	border-radius: 999px;
	background: var(--bg-3);
}
.tone-ready :deep(.icon) {
	color: var(--ok);
}
.tone-busy :deep(.icon) {
	color: var(--accent);
}
.tone-error {
	color: var(--err);
}
.sync-dot {
	width: 6px;
	height: 6px;
	border-radius: 50%;
	background: var(--ok);
	flex: none;
}
.sync-pending .sync-dot,
.sync-writing .sync-dot {
	background: var(--accent);
	animation: blink 0.9s ease-in-out infinite;
}
.sync-queued .sync-dot {
	background: var(--warn);
}
.sync-error {
	color: var(--err);
}
.sync-error .sync-dot {
	background: var(--err);
}
@keyframes blink {
	50% {
		opacity: 0.3;
	}
}
.spacer {
	flex: 1;
}
.action kbd {
	padding: 0 4px;
	line-height: 14px;
	font-size: 10px;
}
.sr-only {
	position: absolute;
	width: 1px;
	height: 1px;
	overflow: hidden;
	clip-path: inset(50%);
}
@media (max-width: 760px) {
	.hide-sm {
		display: none;
	}
}
</style>
