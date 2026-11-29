<script setup lang="ts">
import { Listbox, ListboxItem } from "@ui-sdk/vue/listbox";
import { computed } from "vue";
import { slideNo, type SlideInfo } from "../slides.ts";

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
				<span class="slide-no no">{{ slideNo(s.no) }}</span>
				<span class="title">{{ s.title || "Untitled" }}</span>
				<span class="meta">{{ s.no === null ? "hidden" : (s.layout ?? (s.index === 0 ? "cover" : "default")) }}</span>
				<span class="caret" aria-hidden="true" title="Cursor is in this slide" />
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
	padding: 8px;
	border: 0;
	border-radius: 0;
}
.item {
	position: relative;
	gap: 8px;
	align-items: center;
	height: 32px;
	min-height: 0;
	padding: 0 8px;
	border-radius: 6px;
	cursor: pointer;
	color: var(--fg);
	transition:
		background-color var(--fast) var(--ease),
		color var(--fast) var(--ease);
}
.item:hover,
.item[data-highlighted] {
	background: var(--bg-3);
	color: var(--fg-strong);
}
.item[data-selected] {
	background: var(--bg-4);
	color: var(--fg-strong);
	box-shadow: inset 0 1px 0 var(--highlight);
}
.item[data-selected] .no {
	color: var(--accent);
}
.item:focus-visible {
	outline: 2px solid var(--accent);
	outline-offset: -2px;
}
.item.hidden .title {
	color: var(--fg-muted);
}
.title {
	flex: 1;
	min-width: 0;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}
.item[data-selected] .title {
	font-weight: 500;
}
.meta {
	flex: none;
	max-width: 40%;
	font: 400 12px/16px var(--font-mono);
	color: var(--fg-muted);
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}
/* The editor's cursor is in this slide: a sliver of the cursor's colour at the row's edge. */
.caret {
	position: absolute;
	inset-inline-start: 0;
	top: 8px;
	bottom: 8px;
	width: 2px;
	border-radius: 1px;
	background: var(--accent);
	opacity: 0;
	transition: opacity var(--fast) var(--ease);
}
.item.editing .caret {
	opacity: 1;
}
</style>
