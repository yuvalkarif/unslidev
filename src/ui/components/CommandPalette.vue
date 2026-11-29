<script setup lang="ts">
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandGroupLabel,
	CommandInput,
	CommandItem,
	CommandItemIcon,
	CommandList,
	CommandSeparator,
	CommandShortcut,
} from "@ui-sdk/vue/command";
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/vue/dialog";
import type { SlideInfo } from "../slides.ts";
import Icon, { type IconName } from "./Icon.vue";

export interface PaletteAction {
	value: string;
	label: string;
	icon: IconName;
	group: string;
	shortcut?: string;
	keywords?: string[];
	disabled?: boolean;
}

const props = defineProps<{ actions: PaletteAction[]; slides: SlideInfo[]; current: number }>();
const emit = defineEmits<{ run: [value: string]; slide: [slide: SlideInfo] }>();
const open = defineModel<boolean>("open", { required: true });

const groups = (actions: PaletteAction[]) => [...new Set(actions.map((a) => a.group))];

function onAction(value: string) {
	open.value = false;
	if (value.startsWith("slide:")) {
		const s = props.slides.find((x) => x.index === Number(value.slice(6)));
		if (s) emit("slide", s);
	} else emit("run", value);
}
</script>

<template>
	<Dialog v-model:open="open">
		<DialogBackdrop />
		<DialogContent class="palette" data-testid="palette">
			<DialogTitle class="sr-only">Command palette</DialogTitle>
			<Command class="cmd" loop @action="onAction">
				<div class="search">
					<Icon name="search" :size="15" />
					<CommandInput aria-label="Search commands and slides" placeholder="Search commands and slides…" />
					<kbd>esc</kbd>
				</div>
				<CommandEmpty class="empty">No matching commands or slides.</CommandEmpty>
				<CommandList class="list">
					<template v-for="(g, gi) in groups(actions)" :key="g">
						<CommandSeparator v-if="gi > 0" />
						<CommandGroup>
							<CommandGroupLabel>{{ g }}</CommandGroupLabel>
							<CommandItem
								v-for="a in actions.filter((x) => x.group === g)"
								:key="a.value"
								:value="a.value"
								:label="a.label"
								:keywords="a.keywords"
								:disabled="a.disabled"
								:shortcut="a.shortcut"
							>
								<CommandItemIcon><Icon :name="a.icon" :size="15" /></CommandItemIcon>
								<span class="label">{{ a.label }}</span>
								<CommandShortcut v-if="a.shortcut" />
							</CommandItem>
						</CommandGroup>
					</template>
					<CommandSeparator />
					<CommandGroup>
						<CommandGroupLabel>Go to slide</CommandGroupLabel>
						<CommandItem
							v-for="s in slides"
							:key="s.index"
							:value="`slide:${s.index}`"
							:label="`${s.no ?? ''} ${s.title || 'Untitled'}`"
							:keywords="[s.layout ?? '', 'slide', 'go']"
						>
							<CommandItemIcon><span class="slide-no">{{ s.no ?? "–" }}</span></CommandItemIcon>
							<span class="label">{{ s.title || "Untitled" }}</span>
							<span class="hint">{{ s.no === current ? "current" : s.no === null ? "hidden" : (s.layout ?? "") }}</span>
						</CommandItem>
					</CommandGroup>
				</CommandList>
				<footer class="foot" aria-hidden="true">
					<span><kbd>↑</kbd><kbd>↓</kbd> navigate</span>
					<span><kbd>↵</kbd> run</span>
					<span><kbd>esc</kbd> close</span>
				</footer>
			</Command>
		</DialogContent>
	</Dialog>
</template>

<style scoped>
.palette {
	width: min(620px, calc(100% - 32px));
	margin-top: 12vh;
	padding: 0;
	gap: 0;
	overflow: hidden;
}
.cmd {
	width: 100%;
	border: 0;
	border-radius: 0;
	background: transparent;
}
.search {
	display: flex;
	align-items: center;
	gap: 10px;
	padding: 0 14px;
	border-bottom: 1px solid var(--border-strong);
	color: var(--fg-muted);
}
.search :deep([data-slot="command-input"]) {
	flex: 1;
	height: 50px;
	padding: 0;
	border: 0;
	font-size: 14.5px;
	color: var(--fg-strong);
}
.search :deep([data-slot="command-input"]):focus-visible {
	outline: none;
}
.empty[data-empty] {
	padding: 28px 16px;
	text-align: center;
	color: var(--fg-muted);
}
.list {
	max-height: min(420px, 56vh);
	padding: 6px;
}
.list :deep([data-slot="command-item"]) {
	gap: 10px;
	min-height: 34px;
	padding: 0 10px;
	border-radius: 7px;
	color: var(--fg);
	cursor: pointer;
}
.list :deep([data-slot="command-item"][data-highlighted]) {
	background: var(--bg-4);
	color: var(--fg-strong);
}
.list :deep([data-slot="command-item-icon"]) {
	display: flex;
	color: var(--fg-muted);
}
.label {
	flex: 1;
	min-width: 0;
	overflow: hidden;
	white-space: nowrap;
	text-overflow: ellipsis;
}
.slide-no {
	min-width: 22px;
	height: 18px;
	padding: 0 4px;
	border-radius: 4px;
	font: 600 10.5px/18px var(--font-mono);
	text-align: center;
	background: var(--bg-0);
}
.hint {
	font: 11px var(--font-mono);
	color: var(--fg-muted);
}
.foot {
	display: flex;
	gap: 16px;
	padding: 8px 14px;
	border-top: 1px solid var(--border);
	font-size: 11.5px;
	color: var(--fg-muted);
}
.foot span {
	display: flex;
	align-items: center;
	gap: 4px;
}
.sr-only {
	position: absolute;
	width: 1px;
	height: 1px;
	overflow: hidden;
	clip-path: inset(50%);
	white-space: nowrap;
}
</style>
