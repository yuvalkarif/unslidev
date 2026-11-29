<script setup lang="ts">
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/vue/dialog";
import { formatShortcut } from "@ui-sdk/vue/shortcuts";
import { onMounted, ref } from "vue";
import Icon from "./Icon.vue";

defineProps<{ groups: { title: string; items: { keys: string; label: string }[] }[] }>();
const open = defineModel<boolean>("open", { required: true });

// formatShortcut reads the platform, so wait for mount like useShortcutHint does.
const mounted = ref(false);
onMounted(() => (mounted.value = true));
const fmt = (keys: string) => (mounted.value ? formatShortcut(keys) : keys);
</script>

<template>
	<Dialog v-model:open="open">
		<DialogBackdrop />
		<DialogContent class="shortcuts">
			<header class="head">
				<div>
					<DialogTitle>Keyboard shortcuts</DialogTitle>
					<DialogDescription class="desc">Everything in the editor is reachable from the keyboard.</DialogDescription>
				</div>
				<DialogClose class="btn icon muted" aria-label="Close shortcuts"><Icon name="x" /></DialogClose>
			</header>
			<div class="cols">
				<section v-for="g in groups" :key="g.title">
					<h3>{{ g.title }}</h3>
					<dl>
						<div v-for="i in g.items" :key="i.keys" class="row">
							<dt>{{ i.label }}</dt>
							<dd><kbd>{{ fmt(i.keys) }}</kbd></dd>
						</div>
					</dl>
				</section>
			</div>
		</DialogContent>
	</Dialog>
</template>

<style scoped>
.shortcuts {
	width: min(640px, calc(100% - 32px));
	gap: 24px;
}
.head {
	display: flex;
	align-items: flex-start;
	justify-content: space-between;
	gap: 12px;
}
.desc {
	margin: 4px 0 0;
	color: var(--fg);
}
.cols {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
	gap: 24px 32px;
}
h3 {
	margin: 0 0 4px;
	font-size: 12px;
	line-height: 16px;
	font-weight: 500;
	color: var(--fg-muted);
}
dl {
	margin: 0;
}
.row {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 12px;
	padding: 8px 0;
	border-bottom: 1px solid var(--border);
}
dt {
	color: var(--fg-strong);
}
dd {
	margin: 0;
}
</style>
