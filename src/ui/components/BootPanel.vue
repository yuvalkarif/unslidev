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
					<span class="badge err"><Icon name="shield" :size="18" /></span>
					<div>
						<h2>This browser can't run the VM</h2>
						<p class="lead">
							unslidev boots a Linux kernel compiled to WebAssembly right in this tab, which needs a few recent browser features. You can still edit and
							download <code>slides.md</code>.
						</p>
					</div>
				</div>
				<ul class="problems">
					<li v-for="p in unsupported" :key="p"><Icon name="x" :size="14" />{{ p }}</li>
				</ul>
				<p class="hint">Try a current desktop Chrome or Edge.</p>
			</template>

			<template v-else>
				<div class="head">
					<span class="badge" :class="{ err: failed }"><Icon :name="failed ? 'alert' : 'cpu'" :size="18" /></span>
					<div class="head-text">
						<h2 v-if="failed">The VM didn't start</h2>
						<h2 v-else>Booting Slidev in a Linux VM in your browser</h2>
						<p class="lead" v-if="!failed">
							No server: the dev server runs inside a kernel compiled to WebAssembly, in this tab. First start takes about a minute. Edits you make meanwhile are
							kept and applied as soon as it's up.
						</p>
						<p class="lead error-text" v-else data-testid="boot-error">{{ status.error || status.message }}</p>
					</div>
					<div class="clock" :title="`${Math.round(elapsedMs)} ms`">{{ formatElapsed(elapsedMs) }}</div>
				</div>

				<ol class="steps">
					<li v-for="s in steps" :key="s.phase" :class="s.state">
						<span class="mark">
							<Icon v-if="s.state === 'done'" name="check" :size="13" />
							<Icon v-else-if="s.state === 'failed'" name="x" :size="13" />
							<span v-else-if="s.state === 'active'" class="spinner" />
						</span>
						<div class="step-text">
							<div class="step-title">{{ s.title }}</div>
							<div class="step-detail">
								{{ s.state === "active" && status.message ? status.message : s.detail }}
							</div>
							<div v-if="s.state === 'active' && status.progress !== undefined" class="step-progress">
								<span :style="{ width: `${Math.round(status.progress * 100)}%` }" />
							</div>
						</div>
						<span class="took">{{ s.took }}</span>
					</li>
				</ol>

				<div class="log" ref="logEl" aria-label="Guest log">
					<div v-if="!tail.length" class="log-empty">Waiting for the guest console…</div>
					<div v-for="(l, i) in tail" :key="logLines.length - tail.length + i" class="log-line" :class="{ note: l.startsWith('⁣') }">{{ l.replace("⁣", "") || " " }}</div>
				</div>

				<div v-if="failed" class="foot">
					<Button class="btn" data-variant="solid" @click="$emit('retry')"><Icon name="reset" :size="14" />Try again</Button>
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
	padding: 24px;
	overflow: auto;
}
.card {
	width: min(620px, 100%);
	max-height: 100%;
	display: flex;
	flex-direction: column;
	gap: 18px;
	padding: 22px 22px 18px;
	background: var(--bg-1);
	border: 1px solid var(--border);
	border-radius: 12px;
	box-shadow: 0 24px 60px -20px rgba(0, 0, 0, 0.6);
	min-height: 0;
}
.head {
	display: flex;
	gap: 14px;
	align-items: flex-start;
}
.head-text {
	flex: 1;
	min-width: 0;
}
.badge {
	display: grid;
	place-items: center;
	width: 36px;
	height: 36px;
	border-radius: 9px;
	flex: none;
	color: var(--accent);
	background: var(--accent-soft);
}
.badge.err {
	color: var(--err);
	background: color-mix(in srgb, var(--err) 14%, transparent);
}
h2 {
	margin: 0 0 4px;
	font-size: 15px;
	font-weight: 650;
	color: var(--fg-strong);
	letter-spacing: -0.005em;
}
.lead {
	margin: 0;
	color: var(--fg-muted);
	font-size: 13px;
	line-height: 1.55;
}
.error-text {
	color: color-mix(in srgb, var(--err) 75%, var(--fg));
	font-family: var(--font-mono);
	font-size: 12px;
	word-break: break-word;
}
.clock {
	font: 600 22px/36px var(--font-mono);
	color: var(--fg-strong);
	font-variant-numeric: tabular-nums;
	flex: none;
}

.steps {
	list-style: none;
	margin: 0;
	padding: 0;
	display: flex;
	flex-direction: column;
	gap: 2px;
}
.steps li {
	display: flex;
	align-items: flex-start;
	gap: 12px;
	padding: 7px 8px;
	border-radius: 7px;
}
.steps li.active {
	background: var(--bg-2);
}
.mark {
	width: 20px;
	height: 20px;
	border-radius: 50%;
	display: grid;
	place-items: center;
	flex: none;
	border: 1.5px solid var(--border-strong);
	color: var(--bg-0);
	margin-top: 1px;
}
.done .mark {
	background: var(--ok);
	border-color: var(--ok);
}
.failed .mark {
	background: var(--err);
	border-color: var(--err);
}
.active .mark {
	border-color: transparent;
}
.spinner {
	width: 18px;
	height: 18px;
	border-radius: 50%;
	border: 2px solid var(--accent-soft);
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
	font-size: 13px;
	font-weight: 550;
	color: var(--fg);
}
.todo .step-title {
	color: var(--fg-muted);
}
.step-detail {
	font-size: 12px;
	color: var(--fg-muted);
	margin-top: 1px;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}
.todo .step-detail {
	opacity: 0.7;
}
.step-progress {
	height: 3px;
	border-radius: 2px;
	background: var(--bg-3);
	margin-top: 6px;
	overflow: hidden;
}
.step-progress span {
	display: block;
	height: 100%;
	background: var(--accent);
	transition: width 0.3s ease;
}
.took {
	font: 11.5px/20px var(--font-mono);
	color: var(--fg-muted);
	font-variant-numeric: tabular-nums;
	flex: none;
}

.log {
	background: var(--bg-0);
	border: 1px solid var(--border);
	border-radius: 8px;
	padding: 8px 10px;
	height: 148px;
	flex: none;
	overflow: auto;
	font: 11.5px/1.55 var(--font-mono);
	color: var(--fg-muted);
}
.log-line {
	white-space: pre-wrap;
	word-break: break-all;
}
.log-line.note {
	color: var(--accent);
}
.log-empty {
	opacity: 0.6;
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
	font-size: 13px;
	color: var(--fg);
}
.problems li :deep(.icon) {
	color: var(--err);
	margin-top: 3px;
}
code {
	font-family: var(--font-mono);
	font-size: 0.92em;
	color: var(--fg);
}

@media (max-width: 760px) {
	.boot {
		padding: 10px;
		align-items: flex-start;
	}
	.card {
		padding: 14px;
		gap: 12px;
		max-height: none;
	}
	.lead {
		display: none;
	}
	.step-detail {
		display: none;
	}
	.steps li {
		padding: 4px 6px;
	}
	.log {
		height: 90px;
	}
	.clock {
		font-size: 17px;
		line-height: 24px;
	}
	.badge {
		width: 28px;
		height: 28px;
	}
}
</style>
