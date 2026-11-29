<script setup lang="ts">
import { computed } from "vue";
import type { GuestStatus } from "../../guest/types.ts";
import { formatElapsed, PHASE_LABEL } from "../phases.ts";
import Icon from "./Icon.vue";

const base = import.meta.env.BASE_URL;

const props = defineProps<{
	status: GuestStatus;
	elapsedMs: number;
	busy: boolean;
	unsupported: boolean;
	mock: boolean;
}>();
defineEmits<{ present: []; presenter: []; overview: []; download: []; reset: [] }>();

const ready = computed(() => props.status.phase === "ready");
const label = computed(() => (props.unsupported ? "Unsupported" : PHASE_LABEL[props.status.phase]));
const tone = computed(() => {
	if (props.unsupported || props.status.phase === "error") return "error";
	if (ready.value) return "ready";
	if (props.busy) return "busy";
	return "idle";
});
const progress = computed(() => props.status.progress);
const title = computed(() => [props.status.message, props.status.error].filter(Boolean).join(" — "));
</script>

<template>
	<header class="topbar">
		<div class="brand">
			<img :src="`${base}favicon.svg`" alt="" width="22" height="22" />
			<span class="wordmark"><span class="un">un</span>slidev</span>
			<span v-if="mock" class="mock-tag" title="Running against the mock guest (?mock)">mock</span>
		</div>

		<div class="pill" :class="`tone-${tone}`" :title="title" role="status" aria-live="polite" data-testid="status-pill">
			<span class="dot" />
			<span class="phase" data-testid="status-phase">{{ label }}</span>
			<span class="msg">{{ status.message }}</span>
			<span class="time">{{ formatElapsed(elapsedMs) }}</span>
			<span v-if="busy" class="bar" :class="{ indeterminate: progress === undefined }">
				<span class="fill" :style="progress !== undefined ? { width: `${Math.round(progress * 100)}%` } : undefined" />
			</span>
		</div>

		<nav class="actions">
			<button class="btn primary" :disabled="!ready" title="Open the deck in a new tab" @click="$emit('present')">
				<Icon name="play" /><span class="lbl">Present</span>
			</button>
			<button class="btn" :disabled="!ready" title="Presenter view for the current slide" @click="$emit('presenter')">
				<Icon name="presenter" /><span class="lbl">Presenter</span>
			</button>
			<button class="btn" :disabled="!ready" title="Slide overview" @click="$emit('overview')">
				<Icon name="grid" /><span class="lbl">Overview</span>
			</button>
			<span class="sep" />
			<button class="btn icon-only" title="Download slides.md" data-testid="download" @click="$emit('download')">
				<Icon name="download" />
			</button>
			<button class="btn icon-only" title="Reset to the sample deck (undo with Ctrl+Z)" data-testid="reset" @click="$emit('reset')">
				<Icon name="reset" />
			</button>
		</nav>
	</header>
</template>

<style scoped>
.topbar {
	display: flex;
	align-items: center;
	gap: 16px;
	height: var(--topbar-h);
	padding: 0 10px 0 14px;
	background: var(--bg-1);
	border-bottom: 1px solid var(--border);
	min-width: 0;
}
.brand {
	display: flex;
	align-items: center;
	gap: 9px;
	flex: none;
}
.wordmark {
	font-weight: 700;
	font-size: 15px;
	letter-spacing: -0.01em;
	color: var(--fg-strong);
}
.wordmark .un {
	color: var(--accent);
	font-weight: 600;
}
.mock-tag {
	font: 600 10px/16px var(--font-mono);
	text-transform: uppercase;
	letter-spacing: 0.06em;
	padding: 0 6px;
	border-radius: 4px;
	color: var(--warn);
	background: color-mix(in srgb, var(--warn) 14%, transparent);
}

.pill {
	position: relative;
	display: flex;
	align-items: center;
	gap: 8px;
	height: 28px;
	padding: 0 12px 0 10px;
	margin: 0 auto;
	max-width: 520px;
	min-width: 0;
	border-radius: 999px;
	background: var(--bg-2);
	border: 1px solid var(--border);
	font-size: 12.5px;
	overflow: hidden;
}
.dot {
	width: 8px;
	height: 8px;
	border-radius: 50%;
	flex: none;
	background: var(--fg-muted);
}
.tone-busy .dot {
	background: var(--accent);
	animation: pulse 1.2s ease-in-out infinite;
}
.tone-ready .dot {
	background: var(--ok);
	box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 22%, transparent);
}
.tone-error .dot {
	background: var(--err);
}
.tone-error {
	border-color: color-mix(in srgb, var(--err) 45%, var(--border));
}
.phase {
	font-weight: 600;
	color: var(--fg-strong);
	flex: none;
}
.msg {
	color: var(--fg-muted);
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
	min-width: 0;
}
.time {
	font-family: var(--font-mono);
	font-size: 11.5px;
	color: var(--fg-muted);
	font-variant-numeric: tabular-nums;
	flex: none;
	margin-left: auto;
	padding-left: 4px;
}
.bar {
	position: absolute;
	left: 0;
	right: 0;
	bottom: 0;
	height: 2px;
	background: transparent;
}
.bar .fill {
	display: block;
	height: 100%;
	background: var(--accent);
	transition: width 0.3s ease;
}
.bar.indeterminate .fill {
	width: 30%;
	animation: slide 1.4s ease-in-out infinite;
}
@keyframes slide {
	from {
		transform: translateX(-100%);
	}
	to {
		transform: translateX(340%);
	}
}
@keyframes pulse {
	50% {
		opacity: 0.35;
	}
}

.actions {
	display: flex;
	align-items: center;
	gap: 4px;
	flex: none;
}
.sep {
	width: 1px;
	height: 18px;
	background: var(--border);
	margin: 0 4px;
}

@media (max-width: 1100px) {
	.actions .btn:not(.primary) .lbl {
		display: none;
	}
	.actions .btn:not(.primary) {
		padding: 0 7px;
	}
}
@media (max-width: 760px) {
	.topbar {
		gap: 8px;
		padding: 0 6px 0 10px;
	}
	.wordmark,
	.mock-tag,
	.msg {
		display: none;
	}
	.pill {
		margin: 0;
		padding: 0 10px 0 9px;
		flex: 1 1 auto;
		max-width: none;
	}
	.actions {
		margin-left: auto;
		gap: 2px;
	}
	.actions .btn .lbl {
		display: none;
	}
	.actions .btn {
		padding: 0 7px;
	}
	.sep {
		display: none;
	}
}
</style>
