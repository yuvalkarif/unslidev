<script setup lang="ts">
import {
	Menu,
	MenuContent,
	MenuContextTrigger,
	MenuItem,
	MenuItemIcon,
	MenuSeparator,
	MenuShortcut,
	MenuSub,
	MenuSubContent,
	MenuSubTrigger,
} from "@ui-sdk/vue/menu";
import { computed, ref } from "vue";
import { NEW_SLIDE_LAYOUTS } from "../layouts.ts";
import { slideKeys } from "../outline/keys.ts";
import { SortableOutline, SortableOutlineItem } from "../outline/sortable.ts";
import { isHidden } from "../slideOps.ts";
import { slideNo, type SlideInfo } from "../slides.ts";
import Icon from "./Icon.vue";

export type OutlineAction = "add" | "duplicate" | "move-up" | "move-down" | "toggle-hide" | "delete" | "properties" | `layout:${string}`;

const props = defineProps<{
	slides: SlideInfo[];
	doc: string;
	current: number;
	editing: number;
	shortcuts: Partial<Record<OutlineAction, string>>;
	themeLayouts?: string[];
}>();
const emit = defineEmits<{
	select: [slide: SlideInfo];
	action: [action: OutlineAction, index: number];
	/** `order[i]` is the old index of the slide now at i; `moved` is the old index of the dragged slide. */
	reorder: [order: number[], moved: number];
	menuOpen: [open: boolean];
}>();

const keys = computed(() => slideKeys(props.doc, props.slides));
const byKey = computed(() => new Map(keys.value.map((k, i) => [k, props.slides[i]])));
const selected = computed(() => {
	const i = props.slides.findIndex((s) => s.no === props.current);
	return i < 0 ? null : keys.value[i];
});

function onSelect(key: string) {
	const s = byKey.value.get(key);
	if (s) emit("select", s);
}
function onOrderChange(order: string[], details: { cancel: () => void }) {
	const old = order.map((k) => keys.value.indexOf(k));
	if (old.some((i) => i < 0)) return details.cancel();
	// Keyboard and pointer moves both leave focus on the moved row, which still carries its old index.
	const focused = rowOf(document.activeElement);
	emit("reorder", old, focused ?? old[old.findIndex((o, i) => o !== i)] ?? 0);
}

// The context menu is shared by every row: remember which row it opened on.
const menuIndex = ref(0);
const menuSlide = computed(() => props.slides[menuIndex.value]);
function rowOf(target: EventTarget | null): number | null {
	const el = (target as Element | null)?.closest?.("[data-index]");
	return el ? Number(el.getAttribute("data-index")) : null;
}
function onContext(e: Event) {
	const i = rowOf(e.target) ?? rowOf(document.activeElement);
	menuIndex.value =
		i ??
		Math.max(
			0,
			props.slides.findIndex((s) => s.no === props.current),
		);
}
function onKeydownCapture(e: KeyboardEvent) {
	if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) onContext(e);
	else if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
		const i = rowOf(e.target);
		if (i === null) return;
		e.preventDefault();
		e.stopPropagation();
		emit("action", e.key === "ArrowUp" ? "move-up" : "move-down", i);
	}
}
function run(value: string) {
	emit("action", value as OutlineAction, menuIndex.value);
}

const layouts = computed(() => [...new Set([...(props.themeLayouts ?? []), ...NEW_SLIDE_LAYOUTS])]);
const metaOf = (s: SlideInfo) => (s.no === null ? "hidden" : (s.layout ?? (s.index === 0 ? "cover" : "default")));
</script>

<template>
	<div class="outline-wrap">
		<Menu @action="run" @open-change="(o: boolean) => emit('menuOpen', o)">
			<MenuContextTrigger class="outline-scroll" aria-label="Slide actions" @contextmenu.capture="onContext" @keydown.capture="onKeydownCapture">
				<SortableOutline
					v-slot="{ state }"
					class="outline"
					aria-label="Slides"
					aria-describedby="outline-help"
					data-testid="outline"
					:order="keys"
					:selected="selected"
					@select="onSelect"
					@order-change="onOrderChange"
				>
					<template v-for="key in state.order" :key="key">
						<SortableOutlineItem
							v-if="byKey.get(key)"
							:value="key"
							:label="byKey.get(key)!.title || 'Untitled'"
							class="item"
							:class="{
								active: byKey.get(key)!.no !== null && byKey.get(key)!.no === current,
								editing: byKey.get(key)!.no !== null && byKey.get(key)!.no === editing,
								hidden: byKey.get(key)!.no === null,
							}"
							:data-no="byKey.get(key)!.no ?? undefined"
							:data-index="byKey.get(key)!.index"
						>
							<span class="slide-no no">{{ slideNo(byKey.get(key)!.no) }}</span>
							<span class="title">{{ byKey.get(key)!.title || "Untitled" }}</span>
							<span class="meta">{{ metaOf(byKey.get(key)!) }}</span>
							<span class="caret" aria-hidden="true" title="Cursor is in this slide" />
						</SortableOutlineItem>
					</template>
				</SortableOutline>
			</MenuContextTrigger>
			<MenuContent data-testid="outline-menu">
				<MenuItem value="add" :shortcut="shortcuts.add"
					><MenuItemIcon><Icon name="plus" /></MenuItemIcon>Add slide after<MenuShortcut v-if="shortcuts.add"
				/></MenuItem>
				<MenuSub>
					<MenuSubTrigger data-testid="layout-submenu">
						<MenuItemIcon><Icon name="layers" /></MenuItemIcon>New slide with layout
						<Icon name="chevronRight" class="sub-chevron" />
					</MenuSubTrigger>
					<MenuSubContent :side-offset="4" class="layout-menu">
						<MenuItem v-for="l in layouts" :key="l" :value="`layout:${l}`">{{ l }}</MenuItem>
					</MenuSubContent>
				</MenuSub>
				<MenuItem value="duplicate" :shortcut="shortcuts.duplicate"
					><MenuItemIcon><Icon name="duplicate" /></MenuItemIcon>Duplicate<MenuShortcut v-if="shortcuts.duplicate"
				/></MenuItem>
				<MenuSeparator />
				<MenuItem value="move-up" :disabled="menuIndex === 0" :shortcut="shortcuts['move-up']"
					><MenuItemIcon><Icon name="chevronUp" /></MenuItemIcon>Move up<MenuShortcut v-if="shortcuts['move-up']"
				/></MenuItem>
				<MenuItem value="move-down" :disabled="menuIndex >= slides.length - 1" :shortcut="shortcuts['move-down']"
					><MenuItemIcon><Icon name="chevronDown" /></MenuItemIcon>Move down<MenuShortcut v-if="shortcuts['move-down']"
				/></MenuItem>
				<MenuItem value="toggle-hide" :shortcut="shortcuts['toggle-hide']"
					><MenuItemIcon><Icon name="eye" /></MenuItemIcon>{{ menuSlide && isHidden(menuSlide) ? "Unhide" : "Hide"
					}}<MenuShortcut v-if="shortcuts['toggle-hide']"
				/></MenuItem>
				<MenuItem value="properties" :shortcut="shortcuts.properties"
					><MenuItemIcon><Icon name="sliders" /></MenuItemIcon>Slide properties…<MenuShortcut v-if="shortcuts.properties"
				/></MenuItem>
				<MenuSeparator />
				<MenuItem value="delete" destructive :disabled="slides.length <= 1" :shortcut="shortcuts.delete"
					><MenuItemIcon><Icon name="trash" /></MenuItemIcon>Delete…<MenuShortcut v-if="shortcuts.delete"
				/></MenuItem>
			</MenuContent>
		</Menu>
		<p id="outline-help" class="sr-only">Space picks a slide up to move it with the arrows. Shift+F10 opens its actions.</p>
	</div>
</template>

<style scoped>
.outline-wrap {
	flex: 1;
	min-height: 0;
	display: flex;
	flex-direction: column;
}
.outline-scroll {
	flex: 1;
	min-height: 0;
	overflow-y: auto;
	display: flex;
	flex-direction: column;
}
.outline {
	display: flex;
	flex-direction: column;
	gap: 2px;
	padding: 8px;
}
.item {
	position: relative;
	display: flex;
	gap: 8px;
	align-items: center;
	height: 32px;
	flex: none;
	padding: 0 8px;
	border-radius: 6px;
	cursor: pointer;
	color: var(--fg);
	touch-action: pan-y;
	user-select: none;
	transition:
		background-color var(--fast) var(--ease),
		color var(--fast) var(--ease);
}
.item:hover {
	background: var(--bg-3);
	color: var(--fg-strong);
}
.item[data-selected] {
	background: var(--bg-4);
	color: var(--fg-strong);
	box-shadow: inset 0 1px 0 var(--highlight);
}
.item[data-selected] .no {
	color: var(--accent);
}
.item:focus-visible {
	outline: 2px solid var(--accent);
	outline-offset: -2px;
}
/* Picked up with the keyboard, or dragged: lifted off the list. */
.item[data-grabbed] {
	background: var(--bg-4);
	color: var(--fg-strong);
	box-shadow:
		0 0 0 1px var(--accent),
		var(--shadow-float);
	z-index: 1;
}
.item[data-dragging] {
	transform: translate(var(--drag-x, 0), var(--drag-y, 0));
	cursor: grabbing;
	transition: none;
}
.item.hidden .title {
	color: var(--fg-muted);
	text-decoration: line-through;
	text-decoration-color: var(--border-strong);
}
.title {
	flex: 1;
	min-width: 0;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}
.item[data-selected] .title {
	font-weight: 500;
}
.meta {
	flex: none;
	max-width: 40%;
	font: 400 12px/16px var(--font-mono);
	color: var(--fg-muted);
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}
/* The editor's cursor is in this slide: a sliver of the cursor's colour at the row's edge. */
.caret {
	position: absolute;
	inset-inline-start: 0;
	top: 8px;
	bottom: 8px;
	width: 2px;
	border-radius: 1px;
	background: var(--accent);
	opacity: 0;
	transition: opacity var(--fast) var(--ease);
}
.item.editing .caret {
	opacity: 1;
}
.sub-chevron {
	margin-inline-start: auto;
	color: var(--fg-muted);
}
.layout-menu {
	max-height: min(420px, 70vh);
	overflow-y: auto;
	font-family: var(--font-mono);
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
