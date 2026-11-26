<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import type { SlideInfo } from "../slides.ts";

const props = defineProps<{ slides: SlideInfo[]; current: number; editing: number }>();
const emit = defineEmits<{ select: [slide: SlideInfo] }>();

const strip = ref<HTMLElement>();
watch(
	() => props.current,
	async (no) => {
		await nextTick();
		const el = strip.value?.querySelector<HTMLElement>(`[data-no="${no}"]`);
		el?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
	},
);
</script>

<template>
	<div ref="strip" class="outline" role="listbox" aria-label="Slides" data-testid="outline">
		<button
			v-for="s in slides"
			:key="s.index"
			class="item"
			role="option"
			:class="{ active: s.no !== null && s.no === current, editing: s.no !== null && s.no === editing, hidden: s.no === null }"
			:aria-selected="s.no === current"
			:data-no="s.no ?? undefined"
			:title="s.no === null ? 'Hidden slide (hide: true)' : `Go to slide ${s.no}`"
			@click="emit('select', s)"
		>
			<span class="no">{{ s.no ?? "–" }}</span>
			<span class="body">
				<span class="title">{{ s.title || "Untitled" }}</span>
				<span class="meta">{{ s.layout ?? (s.index === 0 ? "cover" : "default") }}</span>
			</span>
		</button>
	</div>
</template>

<style scoped>
.outline {
	display: flex;
	gap: 8px;
	padding: 10px 12px;
	overflow-x: auto;
	overflow-y: hidden;
	scrollbar-width: thin;
	border-top: 1px solid var(--border);
	background: var(--bg-1);
	flex: none;
}
.item {
	all: unset;
	box-sizing: border-box;
	display: flex;
	gap: 9px;
	align-items: flex-start;
	width: 168px;
	flex: none;
	padding: 8px 10px 8px 8px;
	border-radius: 8px;
	background: var(--bg-2);
	border: 1px solid var(--border);
	cursor: pointer;
	transition:
		border-color 0.12s,
		background 0.12s;
}
.item:hover {
	border-color: var(--border-strong);
	background: var(--bg-3);
}
.item:focus-visible {
	outline: 2px solid var(--accent);
	outline-offset: 1px;
}
.item.editing {
	border-color: var(--border-strong);
}
.item.active {
	border-color: var(--accent);
	background: color-mix(in srgb, var(--accent) 9%, var(--bg-2));
}
.item.hidden {
	opacity: 0.55;
}
.no {
	font: 600 11px/18px var(--font-mono);
	min-width: 18px;
	height: 18px;
	padding: 0 4px;
	box-sizing: border-box;
	text-align: center;
	border-radius: 4px;
	color: var(--fg-muted);
	background: var(--bg-0);
	flex: none;
}
.active .no {
	color: var(--bg-0);
	background: var(--accent);
}
.body {
	display: flex;
	flex-direction: column;
	min-width: 0;
	gap: 2px;
}
.title {
	font-size: 12.5px;
	font-weight: 550;
	color: var(--fg);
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
@media (max-width: 760px) {
	.outline {
		padding: 8px 10px;
		gap: 6px;
	}
	.item {
		width: 136px;
		padding: 6px 8px 6px 6px;
	}
}
</style>
