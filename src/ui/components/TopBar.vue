<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import {
	Menu,
	MenuContent,
	MenuGroup,
	MenuGroupLabel,
	MenuItem,
	MenuItemIcon,
	MenuItemIndicator,
	MenuRadioGroup,
	MenuRadioItem,
	MenuSeparator,
	MenuShortcut,
	MenuSub,
	MenuSubContent,
	MenuSubTrigger,
	MenuTrigger,
} from "@ui-sdk/vue/menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@ui-sdk/vue/tooltip";
import { useShortcutHint } from "@ui-sdk/vue/shortcuts";
import { computed } from "vue";
import type { GuestStatus } from "../../guest/types.ts";
import { formatElapsed, PHASE_LABEL } from "../phases.ts";
import { THEME_CHOICES, themeChoice } from "../themes.ts";
import Icon from "./Icon.vue";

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
			<span class="wordmark"><span class="un">un</span>slidev</span>
			<span class="crumb-sep" aria-hidden="true">/</span>
			<span class="crumb" :title="deckTitle">{{ deckTitle }}</span>
			<span v-if="dirty" class="dirty" title="Unsynced changes" aria-label="Unsynced changes" />
			<span v-if="mock" class="mock-tag" title="Running against the mock guest (?mock)">mock</span>
		</div>

		<Button class="search" data-testid="palette-trigger" @click="emit('palette')">
			<Icon name="search" />
			<span class="search-text">Search or run a command</span>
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
						<span class="fill" :style="progress !== undefined ? { transform: `scaleX(${progress})` } : undefined" />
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
					<Icon name="play" /><span class="lbl">Present</span>
				</Button>
				<Menu @action="(v: string) => emit('action', v)">
					<MenuTrigger class="btn present-more" data-variant="solid" aria-label="More ways to present" :disabled="!ready">
						<Icon name="chevronDown" />
					</MenuTrigger>
					<MenuContent align="end" :side-offset="6">
						<MenuItem value="present"><MenuItemIcon><Icon name="play" /></MenuItemIcon>Present from the start</MenuItem>
						<MenuItem value="presenter"><MenuItemIcon><Icon name="presenter" /></MenuItemIcon>Presenter view</MenuItem>
						<MenuItem value="overview"><MenuItemIcon><Icon name="grid" /></MenuItemIcon>Slide overview</MenuItem>
						<MenuSeparator />
						<MenuItem value="open-slide"><MenuItemIcon><Icon name="external" /></MenuItemIcon>Open this slide in a new tab</MenuItem>
					</MenuContent>
				</Menu>
			</div>

			<Menu @action="(v: string) => emit('action', v)">
				<MenuTrigger class="btn icon muted" aria-label="More actions" data-testid="more-menu">
					<Icon name="more" />
				</MenuTrigger>
				<MenuContent align="end" :side-offset="6">
					<MenuGroup>
						<MenuGroupLabel>File</MenuGroupLabel>
						<MenuItem value="save" shortcut="mod+s"><MenuItemIcon><Icon name="save" /></MenuItemIcon>Save and sync<MenuShortcut /></MenuItem>
						<MenuItem value="download" data-testid="download"><MenuItemIcon><Icon name="download" /></MenuItemIcon>Download slides.md</MenuItem>
						<MenuItem value="copy"><MenuItemIcon><Icon name="copy" /></MenuItemIcon>Copy markdown</MenuItem>
					</MenuGroup>
					<MenuSeparator />
					<MenuGroup>
						<MenuGroupLabel>View</MenuGroupLabel>
						<MenuItem value="outline" shortcut="mod+b"><MenuItemIcon><Icon name="sidebar" /></MenuItemIcon>Toggle slide outline<MenuShortcut /></MenuItem>
						<MenuItem value="console" shortcut="mod+j"><MenuItemIcon><Icon name="panelBottom" /></MenuItemIcon>Toggle guest console<MenuShortcut /></MenuItem>
						<MenuItem value="reload" :disabled="!ready"><MenuItemIcon><Icon name="reset" /></MenuItemIcon>Reload preview</MenuItem>
						<MenuItem value="shortcuts" shortcut="shift+?"><MenuItemIcon><Icon name="keyboard" /></MenuItemIcon>Keyboard shortcuts<MenuShortcut /></MenuItem>
						<MenuSub>
							<MenuSubTrigger data-testid="theme-menu">
								<MenuItemIcon><Icon name="contrast" /></MenuItemIcon>Theme
								<span class="sub-value">{{ THEME_CHOICES.find((t) => t.id === themeChoice)?.label }}</span>
								<Icon name="chevronRight" class="sub-chevron" />
							</MenuSubTrigger>
							<MenuSubContent :side-offset="4">
								<MenuRadioGroup v-model:value="themeChoice" name="theme">
									<MenuRadioItem v-for="t in THEME_CHOICES" :key="t.id" :value="t.id">
										<MenuItemIndicator />{{ t.label }}
									</MenuRadioItem>
								</MenuRadioGroup>
							</MenuSubContent>
						</MenuSub>
					</MenuGroup>
					<MenuSeparator />
					<MenuItem value="reset" destructive data-testid="reset" data-agent-confirm="Replaces everything in slides.md with the sample deck"><MenuItemIcon><Icon name="trash" /></MenuItemIcon>Reset to the sample deck…</MenuItem>
				</MenuContent>
			</Menu>
		</div>
	</header>
</template>

<style scoped>
.topbar {
	display: grid;
	grid-template-columns: minmax(0, 1fr) minmax(200px, 480px) minmax(0, 1fr);
	align-items: center;
	gap: 16px;
	height: var(--topbar-h);
	padding: 0 8px 0 16px;
	background: var(--bg-1);
	border-bottom: 1px solid var(--border);
}
.brand {
	display: flex;
	align-items: center;
	gap: 12px;
	min-width: 0;
}
.wordmark {
	font-size: 15px;
	font-weight: 500;
	line-height: 1;
	color: var(--fg-strong);
	flex: none;
}
.wordmark .un {
	color: var(--fg-muted);
}
.crumb-sep {
	color: var(--fg-muted);
	opacity: 0.5;
	flex: none;
}
.crumb {
	color: var(--fg);
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
	min-width: 0;
}
.dirty {
	flex: none;
	width: 6px;
	height: 6px;
	border-radius: 50%;
	background: var(--fg-muted);
}
.mock-tag {
	flex: none;
	font: 400 12px/16px var(--font-mono);
	color: var(--warn);
}

.search {
	justify-content: flex-start;
	gap: 8px;
	width: 100%;
	height: 32px;
	padding: 0 6px 0 12px;
	border: 1px solid var(--border);
	border-radius: 8px;
	background: var(--bg-2);
	color: var(--fg-muted);
	font-weight: 400;
	transition:
		border-color var(--fast) var(--ease),
		background-color var(--fast) var(--ease),
		color var(--fast) var(--ease);
}
.search:hover {
	border-color: var(--border-strong);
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
	gap: 8px;
	min-width: 0;
}

/* VM status: a live dot, the phase and the clock, read like a stage monitor. */
.pill {
	position: relative;
	gap: 8px;
	height: 32px;
	padding: 0 12px;
	min-width: 0;
	border: 0;
	border-radius: 8px;
	background: transparent;
	font-size: 13px;
	font-weight: 400;
	overflow: hidden;
	transition: background-color var(--fast) var(--ease);
}
.pill:hover {
	background: var(--bg-3);
}
.dot {
	width: 6px;
	height: 6px;
	border-radius: 50%;
	flex: none;
	background: var(--fg-muted);
}
.tone-busy .dot {
	background: var(--accent);
	animation: live 1.6s var(--ease) infinite;
}
.tone-ready .dot {
	background: var(--ok);
}
.tone-error .dot {
	background: var(--err);
}
.tone-error .phase {
	color: var(--err);
}
.phase {
	color: var(--fg-strong);
}
.time {
	font: 400 12px var(--font-mono);
	color: var(--fg-muted);
	font-variant-numeric: tabular-nums;
}
.bar {
	position: absolute;
	inset: auto 12px 4px;
	height: 2px;
	border-radius: 1px;
	overflow: hidden;
	background: var(--bg-3);
}
.bar .fill {
	display: block;
	height: 100%;
	width: 100%;
	background: var(--accent);
	transform-origin: left;
	transition: transform 0.3s var(--ease);
}
.bar.indeterminate .fill {
	width: 30%;
	animation: slide 1.4s var(--ease) infinite;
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
/* The VM really is working while this runs. */
@keyframes live {
	50% {
		opacity: 0.35;
	}
}

.present {
	display: flex;
}
.sub-value {
	margin-inline-start: auto;
	color: var(--fg-muted);
}
.sub-chevron {
	color: var(--fg-muted);
}
.present-main {
	border-start-end-radius: 0;
	border-end-end-radius: 0;
	padding: 0 12px;
}
.present-more {
	width: 28px;
	padding: 0;
	border-start-start-radius: 0;
	border-end-start-radius: 0;
	border-inline-start: 1px solid color-mix(in srgb, var(--on-lamp) 20%, transparent);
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
		padding: 0 8px 0 12px;
	}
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
		width: 32px;
		justify-self: end;
		padding: 0;
		justify-content: center;
	}
}
</style>
