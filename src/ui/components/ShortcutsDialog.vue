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
				<DialogClose class="btn icon muted" aria-label="Close shortcuts"><Icon name="x" :size="15" /></DialogClose>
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
	gap: 18px;
}
.head {
	display: flex;
	align-items: flex-start;
	justify-content: space-between;
	gap: 12px;
}
.desc {
	margin: 4px 0 0;
	color: var(--fg-muted);
}
.cols {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
	gap: 18px 28px;
}
h3 {
	margin: 0 0 6px;
	font-size: 10.5px;
	font-weight: 600;
	letter-spacing: 0.06em;
	text-transform: uppercase;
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
	padding: 6px 0;
	border-bottom: 1px solid var(--border);
}
dt {
	color: var(--fg);
}
dd {
	margin: 0;
}
</style>
