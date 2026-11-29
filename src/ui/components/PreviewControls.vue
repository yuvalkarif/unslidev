<script setup lang="ts">
// Click stepping, the deck's dark/light switch and export, beside the preview.
import { Toggle } from "@ui-sdk/vue/toggle";
import { computed } from "vue";
import Icon from "./Icon.vue";
import IconButton from "./IconButton.vue";
import type { ClickState } from "./SlidePreview.vue";

const props = defineProps<{ state: ClickState; ready: boolean; forcedScheme?: "light" | "dark" | null }>();
const emit = defineEmits<{ next: []; prev: []; dark: [dark: boolean]; export: [] }>();

const counter = computed(() => (props.state.total ? `click ${props.state.clicks}/${props.state.total}` : "no clicks"));
const dark = computed({
	get: () => (props.forcedScheme ? props.forcedScheme === "dark" : (props.state.dark ?? false)),
	set: (v: boolean) => emit("dark", v),
});
</script>

<template>
	<div class="preview-controls">
		<div class="clicks" role="group" aria-label="Clicks">
			<IconButton icon="chevronLeft" label="Previous click" small :disabled="!ready" data-testid="click-prev" @click="emit('prev')" />
			<span class="click-counter" data-testid="click-counter" aria-live="polite">{{ counter }}</span>
			<IconButton icon="chevronRight" label="Next click" small :disabled="!ready" data-testid="click-next" @click="emit('next')" />
		</div>
		<span class="wide-only">
			<Toggle
				v-model:pressed="dark"
				class="btn icon muted small"
				aria-label="Dark slides"
				:title="forcedScheme ? `The deck sets colorSchema: ${forcedScheme}` : dark ? 'Slides in dark mode' : 'Slides in light mode'"
				:disabled="!ready || !!forcedScheme"
				data-testid="slide-dark"
			>
				<Icon :name="dark ? 'moon' : 'sun'" />
			</Toggle>
			<IconButton icon="download" label="Export… (PDF, PNG, PPTX in a new tab)" small :disabled="!ready" data-testid="export" @click="emit('export')" />
		</span>
	</div>
</template>

<style scoped>
.preview-controls {
	display: flex;
	align-items: center;
	gap: 4px;
}
.wide-only {
	display: flex;
	align-items: center;
	gap: 4px;
}
.clicks {
	display: flex;
	align-items: center;
	gap: 2px;
	padding-inline-end: 4px;
	margin-inline-end: 4px;
	border-inline-end: 1px solid var(--border);
}
.click-counter {
	min-width: 72px;
	text-align: center;
	font: 400 12px var(--font-mono);
	color: var(--fg-muted);
	font-variant-numeric: tabular-nums;
}
/* Phones: the palette has the dark switch and export; keep click stepping. */
@media (max-width: 760px) {
	.click-counter,
	.wide-only {
		display: none;
	}
}
</style>
