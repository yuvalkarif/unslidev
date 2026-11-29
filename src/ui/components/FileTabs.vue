<script setup lang="ts">
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/vue/tabs";
import { baseName, ENTRY } from "../../project/paths.ts";
import Icon from "./Icon.vue";

defineProps<{ tabs: string[]; active: string }>();
const emit = defineEmits<{ select: [path: string]; close: [path: string] }>();

function onValue(v: string | null) {
	if (v) emit("select", v);
}
function onAux(e: MouseEvent, path: string) {
	if (e.button === 1 && path !== ENTRY) {
		e.preventDefault();
		emit("close", path);
	}
}
</script>

<template>
	<Tabs class="file-tabs" :value="active" @value-change="onValue">
		<div class="strip">
			<slot name="before" />
			<TabsList class="list" aria-label="Open files" data-testid="file-tabs">
				<span v-for="t in tabs" :key="t" class="tab-wrap" :data-active="t === active || undefined">
					<TabsTab :value="t" class="tab" :title="t" :data-path="t" @click="emit('select', t)" @auxclick="(e: MouseEvent) => onAux(e, t)">
						<Icon name="file" />
						<span class="label">{{ baseName(t) }}</span>
					</TabsTab>
					<button
						v-if="t !== ENTRY"
						type="button"
						class="close"
						tabindex="-1"
						:aria-label="`Close ${t}`"
						@click="emit('close', t)"
					>
						<Icon name="x" :size="12" />
					</button>
				</span>
			</TabsList>
			<slot name="after" />
		</div>
		<TabsPanel :value="active" class="panel">
			<slot />
		</TabsPanel>
	</Tabs>
</template>

<style scoped>
.file-tabs {
	flex: 1;
	min-height: 0;
	display: flex;
	flex-direction: column;
	gap: 0;
}
.strip {
	display: flex;
	align-items: center;
	gap: 8px;
	height: var(--pane-head-h);
	padding: 0 8px;
	border-bottom: 1px solid var(--border);
	background: var(--bg-1);
	flex: none;
	min-width: 0;
}
.list {
	display: flex;
	gap: 2px;
	min-width: 0;
	overflow-x: auto;
	scrollbar-width: none;
	border: 0;
	padding: 0;
	background: transparent;
	box-shadow: none;
}
.tab-wrap {
	position: relative;
	display: flex;
	align-items: center;
	flex: none;
	border-radius: 6px;
}
.tab-wrap[data-active] {
	background: var(--bg-3);
}
.tab {
	display: flex;
	align-items: center;
	gap: 8px;
	height: 28px;
	padding: 0 12px 0 8px;
	border-radius: 6px;
	border: 0;
	background: transparent;
	font: 400 12px var(--font-mono);
	color: var(--fg-muted);
	cursor: pointer;
}
.tab-wrap:has(.close) .tab {
	padding-inline-end: 28px;
}
.tab[data-selected] {
	color: var(--fg-strong);
}
.tab :deep(.icon) {
	color: var(--fg-muted);
}
.tab:hover {
	color: var(--fg-strong);
}
.close {
	position: absolute;
	inset-inline-end: 4px;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	width: 20px;
	height: 20px;
	border: 0;
	border-radius: 4px;
	background: transparent;
	color: var(--fg-muted);
	cursor: pointer;
}
.close:hover {
	background: var(--bg-4);
	color: var(--fg-strong);
}
.panel {
	flex: 1;
	min-height: 0;
	display: flex;
	flex-direction: column;
	padding: 0;
	border: 0;
}
.panel:focus-visible {
	outline: none;
}
</style>
