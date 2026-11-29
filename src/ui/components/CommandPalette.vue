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
import { slideNo, type SlideInfo } from "../slides.ts";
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
					<Icon name="search" />
					<CommandInput aria-label="Search commands and slides" placeholder="Search commands and slides" />
					<kbd>esc</kbd>
				</div>
				<CommandEmpty class="empty">No matching commands or slides</CommandEmpty>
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
								<CommandItemIcon><Icon :name="a.icon" /></CommandItemIcon>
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
							<CommandItemIcon><span class="slide-no">{{ slideNo(s.no) }}</span></CommandItemIcon>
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
	gap: 12px;
	padding: 0 16px;
	border-bottom: 1px solid var(--border-strong);
	color: var(--fg-muted);
}
.search :deep([data-slot="command-input"]) {
	flex: 1;
	height: 52px;
	padding: 0;
	border: 0;
	background: transparent;
	font-size: 15px;
	color: var(--fg-strong);
}
.search :deep([data-slot="command-input"]):focus-visible {
	outline: none;
}
.empty[data-empty] {
	padding: 32px 16px;
	text-align: center;
	color: var(--fg-muted);
}
.list {
	max-height: min(420px, 56vh);
	padding: 4px;
}
.list :deep([data-slot="command-item"]) {
	gap: 12px;
	min-height: 36px;
	padding: 0 8px;
	border-radius: 12px;
	color: var(--fg-strong);
	cursor: pointer;
}
.list :deep([data-slot="command-item"][data-highlighted]) {
	background: var(--bg-3);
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
.list :deep([data-slot="command-item-icon"]) .slide-no {
	min-width: 16px;
}
.hint {
	font: 400 12px var(--font-mono);
	color: var(--fg-muted);
}
.foot {
	display: flex;
	gap: 16px;
	padding: 8px 16px;
	border-top: 1px solid var(--border);
	font-size: 12px;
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
