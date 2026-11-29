<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { Toggle } from "@ui-sdk/vue/toggle";
import { useShortcutHint } from "@ui-sdk/vue/shortcuts";
import type { SyncState } from "../composables/useGuestSession.ts";
import { slideNo } from "../slides.ts";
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
const emit = defineEmits<{ palette: []; shortcuts: []; properties: [] }>();
const consoleOpen = defineModel<boolean>("consoleOpen", { required: true });
const { text: paletteKeys } = useShortcutHint("mod+k");
</script>

<template>
	<footer class="statusbar">
		<Toggle v-model:pressed="consoleOpen" class="seg vm" :class="`tone-${tone}`" aria-label="Guest console" data-testid="console-toggle">
			<span class="vm-dot" />
			<span>VM {{ phase }}</span>
			<span class="count">{{ logCount }}</span>
		</Toggle>
		<span class="sr-only" role="status">VM {{ phase }}</span>
		<span class="seg sync" :class="`sync-${sync}`" :title="syncError || undefined" data-testid="sync-state">
			<span class="sync-dot" />{{ syncLabel }}
		</span>
		<span class="spacer" />
		<span class="seg hide-sm" data-testid="cursor-pos">Ln {{ line }}, Col {{ col }}</span>
		<span class="seg">Slide {{ slideNo(current) }} of {{ slideNo(total) }}</span>
		<Button v-if="layout" class="seg action hide-sm" title="Slide properties" data-testid="status-layout" @click="emit('properties')">
			{{ layout }}
		</Button>
		<span class="seg hide-sm">{{ chars.toLocaleString() }} chars</span>
		<span class="seg hide-sm">Markdown · Slidev</span>
		<Button class="seg action hide-sm" @click="emit('palette')">
			Commands <kbd aria-hidden="true">{{ paletteKeys }}</kbd>
		</Button>
		<Button class="seg action" aria-label="Keyboard shortcuts" @click="emit('shortcuts')">
			<Icon name="keyboard" />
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
	font-size: 12px;
	line-height: 16px;
	color: var(--fg-muted);
	white-space: nowrap;
	flex: none;
	overflow: hidden;
}
.seg {
	display: inline-flex;
	align-items: center;
	gap: 8px;
	height: auto;
	padding: 0 8px;
	border: 0;
	border-radius: 0;
	background: transparent;
	color: inherit;
	font-size: inherit;
	font-weight: 400;
	font-variant-numeric: tabular-nums;
}
button.seg {
	cursor: pointer;
	transition:
		background-color var(--fast) var(--ease),
		color var(--fast) var(--ease);
}
button.seg:hover {
	background: var(--bg-3);
	color: var(--fg-strong);
}
.vm {
	color: var(--fg);
}
.vm[data-pressed] {
	background: var(--bg-3);
	color: var(--fg-strong);
}
.vm .count {
	font-family: var(--font-mono);
	color: var(--fg-muted);
}
.vm-dot,
.sync-dot {
	width: 6px;
	height: 6px;
	border-radius: 50%;
	flex: none;
	background: var(--fg-muted);
}
.tone-ready .vm-dot {
	background: var(--ok);
}
.tone-busy .vm-dot {
	background: var(--accent);
}
.tone-error {
	color: var(--err);
}
.tone-error .vm-dot {
	background: var(--err);
}
.sync-synced .sync-dot {
	background: var(--ok);
}
.sync-writing .sync-dot {
	background: var(--accent);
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
.spacer {
	flex: 1;
}
.action kbd {
	height: 18px;
	padding: 0 4px;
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
