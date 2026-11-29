<script setup lang="ts">
// The current slide's frontmatter and presenter notes, beside the preview.
// Each field writes to slides.md when it's committed (a choice, Enter or
// leaving the field), so the editor, undo and the preview all follow.
import {
	Autocomplete,
	AutocompleteContent,
	AutocompleteEmpty,
	AutocompleteInput,
	AutocompleteItem,
	AutocompleteLabel,
	AutocompleteList,
} from "@ui-sdk/vue/autocomplete";
import { Drawer, DrawerClose, DrawerContent, DrawerDescription, DrawerTitle } from "@ui-sdk/vue/drawer";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/vue/field";
import { Input } from "@ui-sdk/vue/input";
import { NumberInput, NumberInputControl, NumberInputDecrement, NumberInputGroup, NumberInputIncrement } from "@ui-sdk/vue/number-input";
import { Switch, SwitchThumb } from "@ui-sdk/vue/switch";
import { Textarea } from "@ui-sdk/vue/textarea";
import { computed, reactive, ref, watch } from "vue";
import { TRANSITIONS } from "../layouts.ts";
import { getFrontmatter, getNotes, type FmPatch } from "../slideOps.ts";
import { isHidden, slideNo, type SlideInfo } from "../slides.ts";
import Icon from "./Icon.vue";

const props = defineProps<{ doc: string; index: number; slides: SlideInfo[]; layouts: string[] }>();
const emit = defineEmits<{ set: [index: number, patch: FmPatch]; notes: [index: number, text: string] }>();
const open = defineModel<boolean>("open", { required: true });

const TEXT_KEYS = ["layout", "class", "transition", "background"] as const;
const NUMBER_KEYS = ["clicks", "zoom", "level"] as const;
type TextKey = (typeof TEXT_KEYS)[number];
type NumberKey = (typeof NUMBER_KEYS)[number];

const slide = computed(() => props.slides[props.index]);
const first = computed(() => props.index === 0);

const fields = reactive<Record<TextKey, string>>({ layout: "", class: "", transition: "", background: "" });
const numbers = reactive<Record<NumberKey, number | null>>({ clicks: null, zoom: null, level: null });
const hide = ref(false);
const notes = ref("");
// What slides.md holds, so a commit only writes what changed here.
let base: { text: Record<TextKey, string>; numbers: Record<NumberKey, number | null>; hide: boolean; notes: string } | null = null;

const editingHere = () => !!document.activeElement?.closest('[data-testid="slide-properties"]');
function load() {
	if (!slide.value) return;
	const fm = getFrontmatter(props.doc, props.index);
	const str = (k: string) => {
		const v = fm[k];
		return typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "";
	};
	const num = (k: string) => {
		const n = typeof fm[k] === "number" ? (fm[k] as number) : Number.parseFloat(str(k));
		return Number.isFinite(n) ? n : null;
	};
	for (const k of TEXT_KEYS) fields[k] = str(k);
	for (const k of NUMBER_KEYS) numbers[k] = num(k);
	hide.value = isHidden({ frontmatter: fm });
	notes.value = getNotes(props.doc, props.index);
	base = { text: { ...fields }, numbers: { ...numbers }, hide: hide.value, notes: notes.value };
}

watch(
	() => [open.value, props.index] as const,
	([o]) => o && load(),
	{ immediate: true },
);
// Edits made in the editor show up here, unless a field here is being edited.
watch(
	() => props.doc,
	() => {
		if (open.value && !editingHere()) load();
	},
);

function commitText(k: TextKey) {
	if (!base) return;
	const v = fields[k].trim();
	if (v === base.text[k]) return;
	base.text[k] = v;
	emit("set", props.index, { [k]: v || null });
}
function commitNumber(k: NumberKey, v: number | null) {
	numbers[k] = v;
	if (!base || v === base.numbers[k]) return;
	base.numbers[k] = v;
	emit("set", props.index, { [k]: v });
}
function commitHide(v: boolean) {
	hide.value = v;
	if (!base || v === base.hide) return;
	base.hide = v;
	emit("set", props.index, v ? { hide: true } : { hide: null, disabled: null });
}
let notesTimer: ReturnType<typeof setTimeout> | undefined;
function commitNotes() {
	if (notesTimer) clearTimeout(notesTimer);
	if (!base || notes.value.trim() === base.notes) return;
	base.notes = notes.value.trim();
	emit("notes", props.index, notes.value);
}
function onNotesInput() {
	if (notesTimer) clearTimeout(notesTimer);
	notesTimer = setTimeout(commitNotes, 800);
}

function onChoose(k: TextKey, value: string, details: { reason: string }) {
	fields[k] = value;
	if (details.reason !== "input-change") commitText(k);
}

const onLayout = (v: string, d: { reason: string }) => onChoose("layout", v, d);
const onTransition = (v: string, d: { reason: string }) => onChoose("transition", v, d);

const defaultLayout = computed(() => (first.value ? "cover" : "default"));
</script>

<template>
	<Drawer v-model:open="open" side="right" :modal="false" :close-on-outside-press="false">
		<DrawerContent class="slide-props" data-testid="slide-properties" initial-focus="content">
			<header class="head">
				<div class="head-text">
					<DrawerTitle class="title">Slide properties</DrawerTitle>
					<DrawerDescription class="desc">
						<span class="slide-no">{{ slideNo(slide?.no) }}</span>
						{{ slide?.title || "Untitled" }}
					</DrawerDescription>
				</div>
				<DrawerClose class="btn icon muted small" aria-label="Close slide properties"><Icon name="x" /></DrawerClose>
			</header>

			<div class="body">
				<p v-if="first" class="hint">The first slide's frontmatter is the deck's headmatter; deck-wide settings are under Deck settings.</p>

				<div class="field">
					<Autocomplete :value="fields.layout" :items="layouts" open-on-focus @value-change="onLayout">
						<AutocompleteLabel class="label">Layout</AutocompleteLabel>
						<AutocompleteInput :placeholder="defaultLayout" data-testid="prop-layout" @blur="commitText('layout')" @keydown.enter="commitText('layout')" />
						<AutocompleteContent class="suggest">
							<AutocompleteEmpty class="empty">A layout from the theme or ./layouts</AutocompleteEmpty>
							<AutocompleteList>
								<AutocompleteItem v-for="l in layouts" :key="l" :value="l">{{ l }}</AutocompleteItem>
							</AutocompleteList>
						</AutocompleteContent>
					</Autocomplete>
				</div>

				<Field class="field">
					<FieldLabel class="label">Class</FieldLabel>
					<Input v-model="fields.class" placeholder="text-center" spellcheck="false" data-testid="prop-class" @change="commitText('class')" />
					<FieldDescription class="desc">UnoCSS classes for the slide.</FieldDescription>
				</Field>

				<div class="field">
					<Autocomplete :value="fields.transition" :items="[...TRANSITIONS]" open-on-focus @value-change="onTransition">
						<AutocompleteLabel class="label">Transition</AutocompleteLabel>
						<AutocompleteInput
							:placeholder="first ? 'deck default' : 'inherit'"
							data-testid="prop-transition"
							@blur="commitText('transition')"
							@keydown.enter="commitText('transition')"
						/>
						<AutocompleteContent class="suggest">
							<AutocompleteList>
								<AutocompleteItem v-for="t in TRANSITIONS" :key="t" :value="t">{{ t }}</AutocompleteItem>
							</AutocompleteList>
						</AutocompleteContent>
					</Autocomplete>
				</div>

				<Field class="field">
					<FieldLabel class="label">Background</FieldLabel>
					<Input
						v-model="fields.background"
						placeholder="an image URL or a color"
						spellcheck="false"
						data-testid="prop-background"
						@change="commitText('background')"
					/>
					<FieldDescription class="desc">An image URL or a CSS color, for layouts that use it.</FieldDescription>
				</Field>

				<div class="row">
					<Field class="field">
						<FieldLabel class="label">Clicks</FieldLabel>
						<NumberInput :value="numbers.clicks" :min="0" :step="1" @value-change="(v) => (numbers.clicks = v)" @value-commit="(v) => commitNumber('clicks', v)">
							<NumberInputGroup class="num">
								<NumberInputDecrement aria-label="Fewer clicks" />
								<NumberInputControl placeholder="auto" data-testid="prop-clicks" />
								<NumberInputIncrement aria-label="More clicks" />
							</NumberInputGroup>
						</NumberInput>
					</Field>
					<Field class="field">
						<FieldLabel class="label">Zoom</FieldLabel>
						<NumberInput :value="numbers.zoom" :min="0.1" :max="5" :step="0.1" @value-change="(v) => (numbers.zoom = v)" @value-commit="(v) => commitNumber('zoom', v)">
							<NumberInputGroup class="num">
								<NumberInputDecrement aria-label="Zoom out" />
								<NumberInputControl placeholder="1" data-testid="prop-zoom" />
								<NumberInputIncrement aria-label="Zoom in" />
							</NumberInputGroup>
						</NumberInput>
					</Field>
					<Field class="field">
						<FieldLabel class="label">Level</FieldLabel>
						<NumberInput :value="numbers.level" :min="1" :max="6" :step="1" @value-change="(v) => (numbers.level = v)" @value-commit="(v) => commitNumber('level', v)">
							<NumberInputGroup class="num">
								<NumberInputDecrement aria-label="Lower level" />
								<NumberInputControl placeholder="1" data-testid="prop-level" />
								<NumberInputIncrement aria-label="Higher level" />
							</NumberInputGroup>
						</NumberInput>
					</Field>
				</div>

				<label class="switch-row">
					<span>
						<span class="label">Hide this slide</span>
						<span class="desc">Hidden slides get no number and are skipped when presenting.</span>
					</span>
					<Switch :checked="hide" data-testid="prop-hide" @checked-change="commitHide"><SwitchThumb /></Switch>
				</label>

				<Field class="field notes">
					<FieldLabel class="label">Presenter notes</FieldLabel>
					<Textarea
						v-model="notes"
						rows="7"
						placeholder="What to say on this slide. Markdown works."
						data-testid="prop-notes"
						@input="onNotesInput"
						@change="commitNotes"
					/>
					<FieldDescription class="desc">Saved as the HTML comment at the end of the slide.</FieldDescription>
				</Field>
			</div>
		</DrawerContent>
	</Drawer>
</template>

<style scoped>
.head {
	display: flex;
	align-items: flex-start;
	gap: 8px;
	padding: 16px 12px 12px 16px;
	border-bottom: 1px solid var(--border);
}
.head-text {
	flex: 1;
	min-width: 0;
	display: flex;
	flex-direction: column;
	gap: 4px;
}
.title {
	margin: 0;
	font-size: 14px;
	font-weight: 600;
	color: var(--fg-strong);
}
.head .desc {
	display: flex;
	align-items: center;
	gap: 8px;
	margin: 0;
	color: var(--fg);
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}
.body {
	flex: 1;
	min-height: 0;
	overflow-y: auto;
	display: flex;
	flex-direction: column;
	gap: 16px;
	padding: 16px;
}
.hint {
	margin: 0;
	padding: 8px 12px;
	border-radius: 8px;
	background: var(--bg-3);
	color: var(--fg);
	font-size: 12px;
	line-height: 16px;
}
.field {
	display: flex;
	flex-direction: column;
	gap: 6px;
	min-width: 0;
}
.label {
	font-size: 12px;
	font-weight: 500;
	color: var(--fg-strong);
}
.desc {
	font-size: 12px;
	line-height: 16px;
	color: var(--fg-muted);
}
.row {
	display: grid;
	grid-template-columns: repeat(3, minmax(0, 1fr));
	gap: 8px;
}
.num {
	width: 100%;
}
.num :deep([data-slot="number-input-control"]) {
	min-width: 0;
	width: 100%;
	font-family: var(--font-mono);
}
.field :deep(input),
.field :deep(textarea) {
	width: 100%;
	font-family: var(--font-mono);
	font-size: 12px;
}
.switch-row {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 16px;
	cursor: pointer;
}
.switch-row > span {
	display: flex;
	flex-direction: column;
	gap: 2px;
}
.notes :deep(textarea) {
	resize: vertical;
	line-height: 18px;
}
.suggest {
	max-height: 280px;
	font-family: var(--font-mono);
}
.empty {
	padding: 8px;
	color: var(--fg-muted);
	font-size: 12px;
}
</style>

<style>
/* The drawer's content renders without this component's scope attribute. */
[data-slot="drawer-content"].slide-props {
	width: min(360px, 100vw);
	height: 100%;
	display: flex;
	flex-direction: column;
	background: var(--bg-2);
	border: 0;
	border-inline-start: 1px solid var(--border-strong);
	border-radius: 0;
	box-shadow: var(--shadow-float);
	padding: 0;
	gap: 0;
}
</style>
