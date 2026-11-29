<script setup lang="ts">
import { Listbox, ListboxItem } from "@ui-sdk/vue/listbox";
import { computed } from "vue";
import type { SlideInfo } from "../slides.ts";

const props = defineProps<{ slides: SlideInfo[]; current: number; editing: number }>();
const emit = defineEmits<{ select: [slide: SlideInfo] }>();

const selected = computed(() => props.slides.find((s) => s.no === props.current)?.index ?? null);

function onValueChange(index: number | null) {
	const s = props.slides.find((x) => x.index === index);
	if (s) emit("select", s);
}
</script>

<template>
	<div class="outline-wrap">
		<Listbox
			class="outline"
			aria-label="Slides"
			data-testid="outline"
			:value="selected"
			@value-change="onValueChange"
		>
			<ListboxItem
				v-for="s in slides"
				:key="s.index"
				:value="s.index"
				:label="s.title || 'Untitled'"
				class="item"
				:class="{ active: s.no !== null && s.no === current, editing: s.no !== null && s.no === editing, hidden: s.no === null }"
				:data-no="s.no ?? undefined"
			>
				<span class="no">{{ s.no ?? "–" }}</span>
				<span class="body">
					<span class="title">{{ s.title || "Untitled" }}</span>
					<span class="meta">
						{{ s.layout ?? (s.index === 0 ? "cover" : "default") }}<template v-if="s.no === null"> · hidden</template>
					</span>
				</span>
				<span v-if="s.no !== null && s.no === editing" class="caret" aria-hidden="true" title="Cursor is in this slide" />
			</ListboxItem>
		</Listbox>
	</div>
</template>

<style scoped>
.outline-wrap {
	flex: 1;
	min-height: 0;
	display: flex;
	flex-direction: column;
}
/* Listbox's root doesn't receive this component's scope attribute, so reach it through the wrapper. */
.outline-wrap > :deep(.outline) {
	width: 100%;
	flex: 1;
	min-height: 0;
	overflow-y: auto;
	gap: 2px;
	padding: 6px;
	border: 0;
	border-radius: 0;
}
.item {
	gap: 10px;
	align-items: flex-start;
	min-height: 0;
	padding: 7px 8px;
	border-radius: 7px;
	cursor: pointer;
	color: var(--fg);
	transition: background 0.1s;
}
.item:hover,
.item[data-highlighted] {
	background: var(--bg-3);
}
.item[data-selected] {
	background: var(--bg-4);
	color: var(--fg-strong);
	box-shadow: inset 0 0 0 1px var(--border-strong);
}
.item:focus-visible {
	outline: 2px solid var(--accent);
	outline-offset: -2px;
}
.item.hidden {
	opacity: 0.6;
}
.no {
	flex: none;
	min-width: 22px;
	height: 18px;
	padding: 0 4px;
	border-radius: 4px;
	font: 600 10.5px/18px var(--font-mono);
	text-align: center;
	color: var(--fg-muted);
	background: var(--bg-0);
	font-variant-numeric: tabular-nums;
}
.item[data-selected] .no {
	color: var(--on-accent);
	background: var(--accent);
}
.body {
	display: flex;
	flex-direction: column;
	gap: 1px;
	min-width: 0;
	flex: 1;
}
.title {
	font-size: 12.5px;
	font-weight: 550;
	line-height: 18px;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}
.meta {
	font: 10.5px/14px var(--font-mono);
	color: var(--fg-muted);
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}
.caret {
	flex: none;
	width: 6px;
	height: 6px;
	margin-top: 6px;
	border-radius: 50%;
	background: var(--accent);
}
</style>
