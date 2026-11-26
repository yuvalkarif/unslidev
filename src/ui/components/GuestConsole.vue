<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import Icon from "./Icon.vue";

const props = defineProps<{ lines: string[]; open: boolean; canExec: boolean }>();
const emit = defineEmits<{ toggle: []; clear: []; exec: [cmd: string] }>();

const body = ref<HTMLElement>();
const cmd = ref("");
let stick = true;

function onScroll() {
	const el = body.value;
	if (el) stick = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
}
async function toBottom(force = false) {
	await nextTick();
	const el = body.value;
	if (el && (stick || force)) el.scrollTop = el.scrollHeight;
}
watch(() => props.lines.length, () => toBottom());
watch(
	() => props.open,
	(o) => o && toBottom(true),
);

function submit() {
	const c = cmd.value.trim();
	if (!c) return;
	emit("exec", c);
	cmd.value = "";
	stick = true;
}
</script>

<template>
	<section class="console" :class="{ open }" data-testid="console">
		<header class="bar" @click="emit('toggle')">
			<Icon name="terminal" :size="14" />
			<span class="name">Guest console</span>
			<span class="count">{{ lines.length }} lines</span>
			<span class="spacer" />
			<button v-if="open" class="btn ghost small" title="Clear" @click.stop="emit('clear')"><Icon name="trash" :size="13" /></button>
			<button class="btn ghost small" :title="open ? 'Collapse' : 'Expand'" :aria-expanded="open" @click.stop="emit('toggle')">
				<Icon :name="open ? 'chevronDown' : 'chevronUp'" :size="14" />
			</button>
		</header>
		<div v-show="open" class="content">
			<div ref="body" class="lines" @scroll="onScroll">
				<div v-if="!lines.length" class="empty">No output yet.</div>
				<div v-for="(l, i) in lines" :key="i" class="line" :class="{ note: l.startsWith('⁣') }">{{ l.replace("⁣", "") || " " }}</div>
			</div>
			<form class="prompt" @submit.prevent="submit">
				<span class="ps1">$</span>
				<input
					v-model="cmd"
					:disabled="!canExec"
					:placeholder="canExec ? 'Run a command in the guest (e.g. ls /work, ps)' : 'Available once the VM is running'"
					spellcheck="false"
					autocomplete="off"
					aria-label="Guest shell command"
				/>
			</form>
		</div>
	</section>
</template>

<style scoped>
.console {
	flex: none;
	display: flex;
	flex-direction: column;
	background: var(--bg-1);
	border-top: 1px solid var(--border);
	min-height: 0;
}
.console.open {
	height: var(--console-h);
}
.bar {
	display: flex;
	align-items: center;
	gap: 8px;
	height: 30px;
	padding: 0 6px 0 12px;
	flex: none;
	cursor: pointer;
	user-select: none;
	color: var(--fg-muted);
	font-size: 12px;
}
.bar:hover {
	color: var(--fg);
}
.name {
	font-weight: 600;
	color: var(--fg);
}
.count {
	font-family: var(--font-mono);
	font-size: 11px;
}
.spacer {
	flex: 1;
}
.content {
	flex: 1;
	min-height: 0;
	display: flex;
	flex-direction: column;
	border-top: 1px solid var(--border);
	background: var(--bg-0);
}
.lines {
	flex: 1;
	overflow: auto;
	padding: 6px 12px;
	font: 12px/1.55 var(--font-mono);
	color: var(--fg);
}
.line {
	white-space: pre-wrap;
	word-break: break-all;
}
.line.note {
	color: var(--accent);
}
.empty {
	color: var(--fg-muted);
}
.prompt {
	display: flex;
	align-items: center;
	gap: 8px;
	padding: 0 12px;
	height: 30px;
	border-top: 1px solid var(--border);
	flex: none;
}
.ps1 {
	font-family: var(--font-mono);
	color: var(--accent);
}
.prompt input {
	flex: 1;
	min-width: 0;
	background: transparent;
	border: 0;
	outline: 0;
	color: var(--fg);
	font: 12px var(--font-mono);
}
.prompt input::placeholder {
	color: var(--fg-muted);
	opacity: 0.7;
}
</style>
