<script setup lang="ts">
import { Input } from "@ui-sdk/vue/input";
import { nextTick, onMounted, ref, watch } from "vue";
import IconButton from "./IconButton.vue";
import Icon from "./Icon.vue";

const props = defineProps<{ lines: string[]; canExec: boolean; embedded?: boolean }>();
const emit = defineEmits<{ close: []; clear: []; exec: [cmd: string] }>();

const body = ref<HTMLElement>();
const cmd = ref("");
const history: string[] = [];
let historyAt = -1;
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
onMounted(() => toBottom(true));

function submit() {
	const c = cmd.value.trim();
	if (!c || !props.canExec) return;
	emit("exec", c);
	if (history.at(-1) !== c) history.push(c);
	historyAt = -1;
	cmd.value = "";
	stick = true;
}
function onKey(e: KeyboardEvent) {
	if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
	if (!history.length) return;
	e.preventDefault();
	if (e.key === "ArrowUp") historyAt = historyAt < 0 ? history.length - 1 : Math.max(0, historyAt - 1);
	else historyAt = historyAt < 0 ? -1 : historyAt + 1 >= history.length ? -1 : historyAt + 1;
	cmd.value = historyAt < 0 ? "" : history[historyAt]!;
}
</script>

<template>
	<section class="console" aria-label="Guest console" data-testid="console">
		<header v-if="!embedded" class="bar">
			<Icon name="terminal" />
			<span class="name">Guest console</span>
			<span class="count">{{ lines.length }} lines</span>
			<span class="spacer" />
			<IconButton icon="trash" label="Clear console" small side="top" @click="emit('clear')" />
			<IconButton icon="x" label="Close console" shortcut="mod+j" small side="top" @click="emit('close')" />
		</header>
		<div ref="body" class="lines" @scroll="onScroll">
			<div v-if="!lines.length" class="empty">No output yet.</div>
			<div v-for="(l, i) in lines" :key="i" class="line" :class="{ note: l.startsWith('⁣') }">{{ l.replace("⁣", "") || " " }}</div>
		</div>
		<form class="prompt" @submit.prevent="submit">
			<span class="ps1" aria-hidden="true">$</span>
			<Input
				v-model:value="cmd"
				class="prompt-input"
				:disabled="!canExec"
				:placeholder="canExec ? 'Run a command in the guest, like ls /work · ↑ for history' : 'Available once the VM is running'"
				spellcheck="false"
				autocomplete="off"
				aria-label="Guest shell command"
				@keydown="onKey"
			/>
		</form>
	</section>
</template>

<style scoped>
.console {
	height: 100%;
	display: flex;
	flex-direction: column;
	background: var(--bg-0);
	min-height: 0;
}
.bar {
	display: flex;
	align-items: center;
	gap: 8px;
	height: 36px;
	padding: 0 4px 0 16px;
	flex: none;
	color: var(--fg-muted);
	background: var(--bg-1);
	border-bottom: 1px solid var(--border);
}
.name {
	font-weight: 500;
	color: var(--fg-strong);
}
.count {
	font: 400 12px var(--font-mono);
}
.spacer {
	flex: 1;
}
.lines {
	flex: 1;
	min-height: 0;
	overflow: auto;
	padding: 8px 16px;
	font: 400 12px/20px var(--font-mono);
	color: var(--fg);
}
.line {
	white-space: pre-wrap;
	overflow-wrap: anywhere;
}
.line.note {
	color: var(--fg-strong);
}
.empty {
	color: var(--fg-muted);
}
.prompt {
	display: flex;
	align-items: center;
	gap: 8px;
	padding: 0 16px;
	height: 36px;
	border-top: 1px solid var(--border);
	flex: none;
}
.ps1 {
	font: 400 12px var(--font-mono);
	color: var(--fg-muted);
}
.prompt-input {
	flex: 1;
	min-width: 0;
	height: 100%;
	padding: 0;
	background: transparent;
	border: 0;
	border-radius: 0;
	box-shadow: none;
	outline: 0;
	color: var(--fg);
	font: 12px var(--font-mono);
}
.prompt-input::placeholder {
	color: var(--fg-muted);
}
.prompt-input:focus-visible {
	outline: none;
}
</style>
