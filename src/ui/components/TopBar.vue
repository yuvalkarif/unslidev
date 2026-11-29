<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { Menu, MenuContent, MenuGroup, MenuGroupLabel, MenuItem, MenuItemIcon, MenuSeparator, MenuShortcut, MenuTrigger } from "@ui-sdk/vue/menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@ui-sdk/vue/tooltip";
import { useShortcutHint } from "@ui-sdk/vue/shortcuts";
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
	deckTitle: string;
	dirty: boolean;
}>();
const emit = defineEmits<{ action: [value: string]; palette: [] }>();

const ready = computed(() => props.status.phase === "ready");
const label = computed(() => (props.unsupported ? "Unsupported" : PHASE_LABEL[props.status.phase]));
const tone = computed(() => {
	if (props.unsupported || props.status.phase === "error") return "error";
	if (ready.value) return "ready";
	if (props.busy) return "busy";
	return "idle";
});
const progress = computed(() => props.status.progress);
const detail = computed(() => [props.status.message, props.status.error].filter(Boolean).join(" — ") || label.value);
const { text: paletteKeys } = useShortcutHint("mod+k");
</script>

<template>
	<header class="topbar">
		<div class="brand">
			<img :src="`${base}favicon.svg`" alt="" width="20" height="20" />
			<span class="wordmark"><span class="un">un</span>slidev</span>
			<span class="crumb-sep" aria-hidden="true">/</span>
			<span class="crumb" :title="deckTitle">{{ deckTitle }}</span>
			<span v-if="dirty" class="dirty" title="Unsynced changes" aria-label="Unsynced changes" />
			<span v-if="mock" class="mock-tag" title="Running against the mock guest (?mock)">mock</span>
		</div>

		<Button class="search" data-testid="palette-trigger" @click="emit('palette')">
			<Icon name="search" :size="14" />
			<span class="search-text">Search slides or run a command…</span>
			<kbd aria-hidden="true">{{ paletteKeys }}</kbd>
		</Button>

		<div class="right">
			<Tooltip :delay="300">
				<TooltipTrigger
					class="pill"
					:class="`tone-${tone}`"
					data-testid="status-pill"
					aria-label="VM status"
					@click="emit('action', 'console')"
				>
					<span class="dot" />
					<span class="phase" data-testid="status-phase">{{ label }}</span>
					<span class="time">{{ formatElapsed(elapsedMs) }}</span>
					<span v-if="busy" class="bar" :class="{ indeterminate: progress === undefined }">
						<span class="fill" :style="progress !== undefined ? { width: `${Math.round(progress * 100)}%` } : undefined" />
					</span>
				</TooltipTrigger>
				<TooltipContent side="bottom" :side-offset="6" class="pill-tip">{{ detail }}</TooltipContent>
			</Tooltip>

			<div class="present">
				<Button
					class="btn present-main"
					data-variant="solid"
					:disabled="!ready"
					focusable-when-disabled
					data-testid="present"
					@click="emit('action', 'present')"
				>
					<Icon name="play" :size="13" /><span class="lbl">Present</span>
				</Button>
				<Menu @action="(v: string) => emit('action', v)">
					<MenuTrigger class="btn present-more" data-variant="solid" aria-label="More ways to present" :disabled="!ready">
						<Icon name="chevronDown" :size="13" />
					</MenuTrigger>
					<MenuContent align="end" :side-offset="6">
						<MenuItem value="present"><MenuItemIcon><Icon name="play" :size="14" /></MenuItemIcon>Present from the start</MenuItem>
						<MenuItem value="presenter"><MenuItemIcon><Icon name="presenter" :size="14" /></MenuItemIcon>Presenter view</MenuItem>
						<MenuItem value="overview"><MenuItemIcon><Icon name="grid" :size="14" /></MenuItemIcon>Slide overview</MenuItem>
						<MenuSeparator />
						<MenuItem value="open-slide"><MenuItemIcon><Icon name="external" :size="14" /></MenuItemIcon>Open this slide in a new tab</MenuItem>
					</MenuContent>
				</Menu>
			</div>

			<Menu @action="(v: string) => emit('action', v)">
				<MenuTrigger class="btn icon muted" aria-label="More actions" data-testid="more-menu">
					<Icon name="more" :size="16" />
				</MenuTrigger>
				<MenuContent align="end" :side-offset="6">
					<MenuGroup>
						<MenuGroupLabel>File</MenuGroupLabel>
						<MenuItem value="save" shortcut="mod+s"><MenuItemIcon><Icon name="save" :size="14" /></MenuItemIcon>Save and sync<MenuShortcut /></MenuItem>
						<MenuItem value="download" data-testid="download"><MenuItemIcon><Icon name="download" :size="14" /></MenuItemIcon>Download slides.md</MenuItem>
						<MenuItem value="copy"><MenuItemIcon><Icon name="copy" :size="14" /></MenuItemIcon>Copy markdown</MenuItem>
					</MenuGroup>
					<MenuSeparator />
					<MenuGroup>
						<MenuGroupLabel>View</MenuGroupLabel>
						<MenuItem value="outline" shortcut="mod+b"><MenuItemIcon><Icon name="sidebar" :size="14" /></MenuItemIcon>Toggle slide outline<MenuShortcut /></MenuItem>
						<MenuItem value="console" shortcut="mod+j"><MenuItemIcon><Icon name="panelBottom" :size="14" /></MenuItemIcon>Toggle guest console<MenuShortcut /></MenuItem>
						<MenuItem value="reload" :disabled="!ready"><MenuItemIcon><Icon name="reset" :size="14" /></MenuItemIcon>Reload preview</MenuItem>
						<MenuItem value="shortcuts" shortcut="shift+?"><MenuItemIcon><Icon name="keyboard" :size="14" /></MenuItemIcon>Keyboard shortcuts<MenuShortcut /></MenuItem>
					</MenuGroup>
					<MenuSeparator />
					<MenuItem value="reset" destructive data-testid="reset" data-agent-confirm="Replaces everything in slides.md with the sample deck"><MenuItemIcon><Icon name="trash" :size="14" /></MenuItemIcon>Reset to the sample deck…</MenuItem>
				</MenuContent>
			</Menu>
		</div>
	</header>
</template>

<style scoped>
.topbar {
	display: grid;
	grid-template-columns: minmax(0, 1fr) minmax(200px, 440px) minmax(0, 1fr);
	align-items: center;
	gap: 16px;
	height: var(--topbar-h);
	padding: 0 8px 0 14px;
	background: var(--bg-1);
	border-bottom: 1px solid var(--border);
}
.brand {
	display: flex;
	align-items: center;
	gap: 8px;
	min-width: 0;
}
.wordmark {
	font-weight: 700;
	font-size: 14px;
	letter-spacing: -0.01em;
	color: var(--fg-strong);
	flex: none;
}
.wordmark .un {
	color: var(--accent);
	font-weight: 600;
}
.crumb-sep {
	color: var(--border-strong);
	font-size: 16px;
	flex: none;
}
.crumb {
	color: var(--fg);
	font-weight: 500;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
	min-width: 0;
}
.dirty {
	flex: none;
	width: 7px;
	height: 7px;
	border-radius: 50%;
	background: var(--warn);
}
.mock-tag {
	flex: none;
	font: 600 10px/16px var(--font-mono);
	text-transform: uppercase;
	letter-spacing: 0.06em;
	padding: 0 6px;
	border-radius: 4px;
	color: var(--warn);
	background: color-mix(in srgb, var(--warn) 14%, transparent);
}

.search {
	justify-content: flex-start;
	gap: 8px;
	width: 100%;
	height: 30px;
	padding: 0 6px 0 10px;
	border: 1px solid var(--border-strong);
	border-radius: 8px;
	background: var(--bg-2);
	color: var(--fg-muted);
	font-weight: 450;
	transition:
		border-color 0.12s,
		background 0.12s;
}
.search:hover {
	border-color: #4a4e5e;
	background: var(--bg-3);
	color: var(--fg);
}
.search-text {
	flex: 1;
	text-align: start;
	overflow: hidden;
	text-overflow: ellipsis;
}

.right {
	display: flex;
	align-items: center;
	justify-content: flex-end;
	gap: 6px;
	min-width: 0;
}

.pill {
	position: relative;
	gap: 7px;
	height: 28px;
	padding: 0 10px 0 9px;
	min-width: 0;
	border: 1px solid var(--border);
	border-radius: 999px;
	background: var(--bg-2);
	font-size: 12px;
	font-weight: 500;
	overflow: hidden;
}
.pill:hover {
	border-color: var(--border-strong);
	background: var(--bg-3);
}
.dot {
	width: 7px;
	height: 7px;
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
	color: var(--fg-strong);
}
.time {
	font: 11px var(--font-mono);
	color: var(--fg-muted);
	font-variant-numeric: tabular-nums;
}
.bar {
	position: absolute;
	inset: auto 0 0;
	height: 2px;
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
.pill-tip {
	max-width: 360px;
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

.present {
	display: flex;
}
.present-main {
	border-start-end-radius: 0;
	border-end-end-radius: 0;
	padding: 0 10px 0 9px;
}
.present-more {
	width: 24px;
	padding: 0;
	border-start-start-radius: 0;
	border-end-start-radius: 0;
	border-inline-start: 1px solid color-mix(in srgb, var(--on-accent) 30%, transparent);
}

@media (max-width: 1100px) {
	.topbar {
		grid-template-columns: auto minmax(120px, 1fr) auto;
	}
	.crumb,
	.crumb-sep,
	.time {
		display: none;
	}
}
@media (max-width: 760px) {
	.topbar {
		gap: 8px;
		padding: 0 6px 0 10px;
	}
	.wordmark,
	.mock-tag,
	.search kbd {
		display: none;
	}
	.search-text,
	.lbl {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
	}
	.search {
		width: 30px;
		justify-self: end;
		padding: 0;
		justify-content: center;
	}
}
</style>
