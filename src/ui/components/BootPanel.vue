<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, nextTick, ref, watch } from "vue";
import type { GuestPhase, GuestStatus } from "../../guest/types.ts";
import { BOOT_STEPS, formatDuration, formatElapsed, phaseRank } from "../phases.ts";
import Icon from "./Icon.vue";

const props = defineProps<{
	status: GuestStatus;
	phaseAt: Partial<Record<GuestPhase, number>>;
	elapsedMs: number;
	logLines: string[];
	unsupported: string[];
}>();
defineEmits<{ retry: [] }>();

const failed = computed(() => props.status.phase === "error");
/** Furthest phase reached (an error keeps the step it failed on). */
const reached = computed<GuestPhase>(() => {
	if (!failed.value) return props.status.phase;
	let best: GuestPhase = "idle";
	for (const p of Object.keys(props.phaseAt) as GuestPhase[]) if (p !== "error" && phaseRank(p) > phaseRank(best)) best = p;
	return best;
});

type StepState = "done" | "active" | "failed" | "todo";
const steps = computed(() =>
	BOOT_STEPS.map((s, i) => {
		const r = phaseRank(reached.value);
		const sr = phaseRank(s.phase);
		let state: StepState = sr < r ? "done" : sr === r ? "active" : "todo";
		if (s.phase === "ready" && state === "active") state = "done";
		if (failed.value && state === "active") state = "failed";
		const t0 = props.phaseAt[s.phase];
		const nextPhase = BOOT_STEPS[i + 1]?.phase;
		const t1 = nextPhase ? props.phaseAt[nextPhase] : undefined;
		let took: string | undefined;
		if (t0 !== undefined && state === "done" && t1 !== undefined) took = formatDuration(t1 - t0);
		else if (t0 !== undefined && state === "active" && props.elapsedMs - t0 >= 1000) took = `${Math.floor((props.elapsedMs - t0) / 1000)} s`;
		return { ...s, state, took };
	}),
);

const tail = computed(() => props.logLines.slice(-60));
const logEl = ref<HTMLElement>();
watch(
	() => props.logLines.length,
	async () => {
		await nextTick();
		const el = logEl.value;
		if (el) el.scrollTop = el.scrollHeight;
	},
);
</script>

<template>
	<div class="boot" data-testid="boot-panel">
		<div class="card">
			<template v-if="unsupported.length">
				<div class="head">
					<div class="head-text">
						<h2>This browser can't run the VM</h2>
						<p class="lead">
							unslidev boots a Linux kernel compiled to WebAssembly right in this tab, which needs a few recent browser features. You can still edit and
							download <code>slides.md</code>.
						</p>
					</div>
				</div>
				<ul class="problems">
					<li v-for="p in unsupported" :key="p"><Icon name="x" /><span>{{ p }}</span></li>
				</ul>
				<p class="hint">Try a current desktop Chrome or Edge.</p>
			</template>

			<template v-else>
				<div class="head">
					<div class="head-text">
						<h2 v-if="failed">The VM didn't start</h2>
						<h2 v-else>Booting Slidev in a Linux VM in your browser</h2>
						<p class="lead" v-if="!failed">
							No server: the dev server runs inside a kernel compiled to WebAssembly, in this tab. It resumes a warm VM in seconds; booting one from scratch
							takes a couple of minutes. Edits you make meanwhile are kept and applied as soon as it's up.
						</p>
						<p class="lead error-text" v-else data-testid="boot-error">{{ status.error || status.message }}</p>
					</div>
					<div class="clock" :title="`${Math.round(elapsedMs)} ms`">{{ formatElapsed(elapsedMs) }}</div>
				</div>

				<ol class="steps">
					<li v-for="s in steps" :key="s.phase" :class="s.state">
						<span class="mark">
							<Icon v-if="s.state === 'done'" name="check" />
							<Icon v-else-if="s.state === 'failed'" name="x" />
							<span v-else-if="s.state === 'todo'" class="ring" />
							<span v-else-if="s.state === 'active'" class="spinner" />
						</span>
						<div class="step-text">
							<div class="step-title">{{ s.title }}</div>
							<div class="step-detail">
								{{ s.state === "active" && status.message ? status.message : s.detail }}
							</div>
							<div v-if="s.state === 'active' && status.progress !== undefined" class="step-progress">
								<span :style="{ transform: `scaleX(${status.progress})` }" />
							</div>
						</div>
						<span class="took">{{ s.took }}</span>
					</li>
				</ol>

				<div class="log" ref="logEl" aria-label="Guest log">
					<div v-if="!tail.length" class="log-empty">Waiting for kernel output</div>
					<div v-for="(l, i) in tail" :key="logLines.length - tail.length + i" class="log-line" :class="{ note: l.startsWith('⁣') }">{{ l.replace("⁣", "") || " " }}</div>
				</div>

				<div v-if="failed" class="foot">
					<Button class="btn" data-variant="solid" @click="$emit('retry')"><Icon name="reset" />Try again</Button>
					<span class="hint">The full log is in the guest console below.</span>
				</div>
			</template>
		</div>
	</div>
</template>

<style scoped>
.boot {
	position: absolute;
	inset: 0;
	display: flex;
	align-items: center;
	justify-content: center;
	padding: 32px;
	overflow: auto;
}
.card {
	width: min(640px, 100%);
	max-height: 100%;
	display: flex;
	flex-direction: column;
	gap: 24px;
	padding: 24px;
	background: var(--bg-1);
	border: 1px solid var(--border);
	border-radius: 16px;
	box-shadow: var(--shadow-float);
	min-height: 0;
	animation: enter 0.4s var(--ease) both;
}
@keyframes enter {
	from {
		opacity: 0;
		transform: translateY(8px);
	}
}
.head {
	display: flex;
	gap: 24px;
	align-items: flex-start;
}
.head-text {
	flex: 1;
	min-width: 0;
}
h2 {
	margin: 0 0 8px;
	font-size: 16px;
	line-height: 24px;
	font-weight: 500;
	color: var(--fg-strong);
}
.lead {
	margin: 0;
	max-width: 56ch;
	color: var(--fg);
	font-size: 13px;
	line-height: 20px;
}
.error-text {
	color: color-mix(in srgb, var(--err) 75%, var(--fg-strong));
	font-family: var(--font-mono);
	font-size: 12px;
	word-break: break-word;
}
.clock {
	font: 400 28px/24px var(--font-mono);
	color: var(--fg-strong);
	font-variant-numeric: tabular-nums;
	flex: none;
}

/* The timeline: a mark column, the step, and its time in a right-aligned mono column. */
.steps {
	list-style: none;
	margin: 0 -8px;
	padding: 0;
	display: flex;
	flex-direction: column;
	gap: 2px;
}
.steps li {
	display: flex;
	align-items: flex-start;
	gap: 12px;
	padding: 8px;
	border-radius: 8px;
	transition: background-color var(--fast) var(--ease);
}
.steps li.active {
	background: var(--bg-2);
}
.mark {
	width: 16px;
	height: 20px;
	display: grid;
	place-items: center;
	flex: none;
}
.done .mark {
	color: var(--ok);
}
.failed .mark {
	color: var(--err);
}
.ring {
	width: 10px;
	height: 10px;
	border-radius: 50%;
	border: 1.5px solid var(--fg-muted);
	opacity: 0.6;
}
.spinner {
	width: 14px;
	height: 14px;
	border-radius: 50%;
	border: 1.5px solid var(--accent-soft);
	border-top-color: var(--accent);
	animation: spin 0.8s linear infinite;
}
@keyframes spin {
	to {
		transform: rotate(360deg);
	}
}
.step-text {
	flex: 1;
	min-width: 0;
}
.step-title {
	color: var(--fg-strong);
}
.active .step-title {
	font-weight: 500;
}
.todo .step-title {
	color: var(--fg);
}
.step-detail {
	font-size: 12px;
	line-height: 16px;
	color: var(--fg-muted);
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}
.step-progress {
	height: 2px;
	border-radius: 1px;
	background: var(--bg-4);
	margin-top: 8px;
	overflow: hidden;
}
.step-progress span {
	display: block;
	height: 100%;
	background: var(--accent);
	transform-origin: left;
	transition: transform 0.3s var(--ease);
}
.took {
	min-width: 48px;
	text-align: end;
	font: 400 12px/20px var(--font-mono);
	color: var(--fg-muted);
	font-variant-numeric: tabular-nums;
	flex: none;
}

.log {
	background: var(--bg-0);
	border: 1px solid var(--border);
	border-radius: 8px;
	padding: 8px 12px;
	height: 148px;
	flex: none;
	overflow: auto;
	font: 400 12px/20px var(--font-mono);
	color: var(--fg-muted);
}
.log-line {
	white-space: pre-wrap;
	overflow-wrap: anywhere;
}
.log-line:last-child {
	color: var(--fg);
}
.log-line.note {
	color: var(--fg-strong);
}
.log-empty {
	opacity: 0.7;
}
.foot {
	display: flex;
	align-items: center;
	gap: 12px;
}
.hint {
	color: var(--fg-muted);
	font-size: 12px;
	margin: 0;
}
.problems {
	list-style: none;
	margin: 0;
	padding: 0;
	display: flex;
	flex-direction: column;
	gap: 8px;
}
.problems li {
	display: flex;
	gap: 8px;
	align-items: flex-start;
	color: var(--fg-strong);
}
.problems li :deep(.icon) {
	color: var(--err);
	margin-top: 2px;
}
code {
	font-family: var(--font-mono);
	font-size: 12px;
	color: var(--fg-strong);
}

@media (max-width: 760px) {
	.boot {
		padding: 12px;
		align-items: flex-start;
	}
	.card {
		padding: 16px;
		gap: 12px;
		max-height: none;
		border-radius: 12px;
	}
	.lead,
	.step-detail {
		display: none;
	}
	.steps li {
		padding: 4px 8px;
	}
	.log {
		height: 88px;
	}
	.clock {
		font-size: 20px;
	}
}
</style>
