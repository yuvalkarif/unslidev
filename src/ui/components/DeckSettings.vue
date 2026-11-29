<script setup lang="ts">
// The deck's headmatter as a form. Save writes every changed key as one edit,
// so a single Ctrl+Z in the editor takes it back.
import { Autocomplete, AutocompleteContent, AutocompleteInput, AutocompleteItem, AutocompleteLabel, AutocompleteList } from "@ui-sdk/vue/autocomplete";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/vue/dialog";
import { Field, FieldLabel } from "@ui-sdk/vue/field";
import { Input } from "@ui-sdk/vue/input";
import { NumberInput, NumberInputControl, NumberInputDecrement, NumberInputGroup, NumberInputIncrement } from "@ui-sdk/vue/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/vue/select";
import { Switch, SwitchThumb } from "@ui-sdk/vue/switch";
import { onMounted, reactive, ref, watch } from "vue";
import { colorSchemaValue, deckColorSchema, FALLBACK_THEMES, loadThemes, TRANSITIONS } from "../layouts.ts";
import { getFrontmatter, type FmPatch } from "../slideOps.ts";
import Icon from "./Icon.vue";

const props = defineProps<{ doc: string }>();
const emit = defineEmits<{ save: [patch: FmPatch] }>();
const open = defineModel<boolean>("open", { required: true });

const themes = ref<string[]>(FALLBACK_THEMES);
onMounted(async () => (themes.value = await loadThemes()));

const ASPECTS = ["16/9", "4/3", "1/1", "9/16"];
const SCHEMES = [
	{ value: "auto", label: "Follow the viewer" },
	{ value: "light", label: "Always light" },
	{ value: "dark", label: "Always dark" },
];
const RECORD = [
	{ value: "dev", label: "In dev only (default)" },
	{ value: "true", label: "Always" },
	{ value: "build", label: "In builds only" },
	{ value: "false", label: "Never" },
];

interface Form {
	theme: string;
	title: string;
	sans: string;
	serif: string;
	mono: string;
	aspectRatio: string;
	colorSchema: string;
	transition: string;
	drawingsEnabled: boolean;
	drawingsPersist: boolean;
	record: string;
	lineNumbers: boolean;
	mdc: boolean;
	canvasWidth: number | null;
}
const form = reactive<Form>(blank());
let base: Form = blank();

function blank(): Form {
	return {
		theme: "",
		title: "",
		sans: "",
		serif: "",
		mono: "",
		aspectRatio: "",
		colorSchema: "auto",
		transition: "",
		drawingsEnabled: true,
		drawingsPersist: false,
		record: "dev",
		lineNumbers: false,
		mdc: false,
		canvasWidth: null,
	};
}

// Fonts written as YAML lists are shown joined and written back as lists.
let fontLists: Record<"sans" | "serif" | "mono", boolean> = { sans: false, serif: false, mono: false };

function load() {
	const fm = getFrontmatter(props.doc, 0);
	const s = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "");
	const map = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
	const fonts = map(fm.fonts);
	const drawings = map(fm.drawings);
	const font = (k: "sans" | "serif" | "mono") => (Array.isArray(fonts[k]) ? (fonts[k] as unknown[]).map(s).join(", ") : s(fonts[k]));
	fontLists = { sans: Array.isArray(fonts.sans), serif: Array.isArray(fonts.serif), mono: Array.isArray(fonts.mono) };
	Object.assign(form, {
		theme: s(fm.theme),
		title: s(fm.title),
		sans: font("sans"),
		serif: font("serif"),
		mono: font("mono"),
		aspectRatio: s(fm.aspectRatio),
		colorSchema: deckColorSchema(fm),
		transition: s(fm.transition),
		drawingsEnabled: drawings.enabled !== false,
		drawingsPersist: !!drawings.persist,
		record: fm.record === undefined || fm.record === null ? "dev" : s(fm.record),
		lineNumbers: !!fm.lineNumbers,
		mdc: !!fm.mdc,
		canvasWidth: typeof fm.canvasWidth === "number" ? fm.canvasWidth : null,
	} satisfies Form);
	base = { ...form };
}
watch(open, (o) => o && load(), { immediate: true });

function changed<K extends keyof Form>(k: K) {
	return form[k] !== base[k];
}

// Only the edited keys go into the patch, nested ones by path, so the rest of
// `fonts` or `drawings` (a provider, a custom persist path) stays as written.
function save() {
	const out: FmPatch = {};
	for (const k of ["theme", "title", "aspectRatio", "transition"] as const) if (changed(k)) out[k] = form[k].trim() || null;
	if (changed("colorSchema")) out.colorSchema = colorSchemaValue(getFrontmatter(props.doc, 0), form.colorSchema);
	if (changed("record")) out.record = form.record === "dev" ? null : form.record === "true" ? true : form.record === "false" ? false : form.record;
	if (changed("lineNumbers")) out.lineNumbers = form.lineNumbers || null;
	if (changed("mdc")) out.mdc = form.mdc || null;
	if (changed("canvasWidth")) out.canvasWidth = form.canvasWidth;
	for (const k of ["sans", "serif", "mono"] as const) {
		if (!changed(k)) continue;
		const v = form[k].trim();
		out[`fonts.${k}`] = !v
			? null
			: fontLists[k]
				? v
						.split(",")
						.map((f) => f.trim())
						.filter(Boolean)
				: v;
	}
	if (changed("drawingsEnabled")) out["drawings.enabled"] = form.drawingsEnabled ? null : false;
	if (changed("drawingsPersist")) out["drawings.persist"] = form.drawingsPersist || null;
	if (Object.keys(out).length) emit("save", out);
	open.value = false;
}
</script>

<template>
	<Dialog v-model:open="open">
		<DialogBackdrop />
		<DialogContent class="deck-settings" data-testid="deck-settings">
			<header class="head">
				<div>
					<DialogTitle class="title">Deck settings</DialogTitle>
					<DialogDescription class="desc">The headmatter at the top of slides.md.</DialogDescription>
				</div>
				<DialogClose class="btn icon muted small" aria-label="Close deck settings"><Icon name="x" /></DialogClose>
			</header>

			<form class="grid" @submit.prevent="save">
				<div class="field">
					<Autocomplete :value="form.theme" :items="themes" open-on-focus @value-change="(v: string) => (form.theme = v)">
						<AutocompleteLabel class="label">Theme</AutocompleteLabel>
						<AutocompleteInput placeholder="default" spellcheck="false" data-testid="deck-theme" />
						<AutocompleteContent class="suggest">
							<AutocompleteList>
								<AutocompleteItem v-for="t in themes" :key="t" :value="t">{{ t }}</AutocompleteItem>
							</AutocompleteList>
						</AutocompleteContent>
					</Autocomplete>
				</div>

				<Field class="field">
					<FieldLabel class="label">Title</FieldLabel>
					<Input v-model="form.title" placeholder="Slidev" data-testid="deck-title" />
				</Field>

				<fieldset class="fonts">
					<legend class="label">Fonts</legend>
					<Field class="field">
						<FieldLabel class="sub">Sans</FieldLabel>
						<Input v-model="form.sans" placeholder="Inter" spellcheck="false" data-testid="deck-font-sans" />
					</Field>
					<Field class="field">
						<FieldLabel class="sub">Serif</FieldLabel>
						<Input v-model="form.serif" placeholder="Robot Slab" spellcheck="false" />
					</Field>
					<Field class="field">
						<FieldLabel class="sub">Mono</FieldLabel>
						<Input v-model="form.mono" placeholder="Fira Code" spellcheck="false" />
					</Field>
					<p class="desc wide">The VM has no network, so only fonts baked into the image or installed locally will load.</p>
				</fieldset>

				<div class="field">
					<Autocomplete :value="form.aspectRatio" :items="ASPECTS" open-on-focus @value-change="(v: string) => (form.aspectRatio = v)">
						<AutocompleteLabel class="label">Aspect ratio</AutocompleteLabel>
						<AutocompleteInput placeholder="16/9" spellcheck="false" />
						<AutocompleteContent class="suggest">
							<AutocompleteList>
								<AutocompleteItem v-for="a in ASPECTS" :key="a" :value="a">{{ a }}</AutocompleteItem>
							</AutocompleteList>
						</AutocompleteContent>
					</Autocomplete>
				</div>

				<Field class="field">
					<FieldLabel class="label">Canvas width</FieldLabel>
					<NumberInput :value="form.canvasWidth" :min="320" :max="3840" :step="10" @value-change="(v: number | null) => (form.canvasWidth = v)">
						<NumberInputGroup class="num">
							<NumberInputDecrement aria-label="Narrower" />
							<NumberInputControl placeholder="980" />
							<NumberInputIncrement aria-label="Wider" />
						</NumberInputGroup>
					</NumberInput>
				</Field>

				<Field class="field">
					<FieldLabel class="label">Color schema</FieldLabel>
					<Select v-model:value="form.colorSchema" :items="SCHEMES">
						<SelectTrigger data-testid="deck-color"><SelectValue /></SelectTrigger>
						<SelectContent>
							<SelectItem v-for="c in SCHEMES" :key="c.value" :value="c.value">{{ c.label }}</SelectItem>
						</SelectContent>
					</Select>
				</Field>

				<div class="field">
					<Autocomplete :value="form.transition" :items="[...TRANSITIONS]" open-on-focus @value-change="(v: string) => (form.transition = v)">
						<AutocompleteLabel class="label">Default transition</AutocompleteLabel>
						<AutocompleteInput placeholder="none" spellcheck="false" />
						<AutocompleteContent class="suggest">
							<AutocompleteList>
								<AutocompleteItem v-for="t in TRANSITIONS" :key="t" :value="t">{{ t }}</AutocompleteItem>
							</AutocompleteList>
						</AutocompleteContent>
					</Autocomplete>
				</div>

				<Field class="field">
					<FieldLabel class="label">Recording</FieldLabel>
					<Select v-model:value="form.record" :items="RECORD">
						<SelectTrigger><SelectValue /></SelectTrigger>
						<SelectContent>
							<SelectItem v-for="r in RECORD" :key="r.value" :value="r.value">{{ r.label }}</SelectItem>
						</SelectContent>
					</Select>
				</Field>

				<div class="switches wide">
					<label class="switch-row">
						<span class="label">Drawings</span>
						<Switch v-model:checked="form.drawingsEnabled" data-testid="deck-drawings"><SwitchThumb /></Switch>
					</label>
					<label class="switch-row">
						<span class="label">Keep drawings</span>
						<Switch v-model:checked="form.drawingsPersist" :disabled="!form.drawingsEnabled" data-testid="deck-drawings-persist"><SwitchThumb /></Switch>
					</label>
					<label class="switch-row">
						<span class="label">Code line numbers</span>
						<Switch v-model:checked="form.lineNumbers" data-testid="deck-line-numbers"><SwitchThumb /></Switch>
					</label>
					<label class="switch-row">
						<span class="label">MDC syntax</span>
						<Switch v-model:checked="form.mdc"><SwitchThumb /></Switch>
					</label>
				</div>

				<footer class="foot wide">
					<p class="desc">Saving writes the headmatter; undo it in the editor with Ctrl+Z.</p>
					<DialogClose class="btn">Cancel</DialogClose>
					<button type="submit" class="btn" data-variant="solid" data-testid="deck-save">Save</button>
				</footer>
			</form>
		</DialogContent>
	</Dialog>
</template>

<style scoped>
.head {
	display: flex;
	align-items: flex-start;
	justify-content: space-between;
	gap: 12px;
}
.title {
	margin: 0;
}
.head .desc {
	margin: 4px 0 0;
	color: var(--fg);
}
.grid {
	display: grid;
	grid-template-columns: repeat(2, minmax(0, 1fr));
	gap: 16px;
}
.wide,
.fonts {
	grid-column: 1 / -1;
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
.sub {
	font-size: 12px;
	color: var(--fg-muted);
}
.desc {
	margin: 0;
	font-size: 12px;
	line-height: 16px;
	color: var(--fg-muted);
}
.fonts {
	display: grid;
	grid-template-columns: repeat(3, minmax(0, 1fr));
	gap: 8px 12px;
	margin: 0;
	padding: 0;
	border: 0;
}
.fonts legend {
	padding: 0;
	margin-bottom: 6px;
}
.field :deep(input) {
	width: 100%;
	min-width: 0;
}
.num {
	width: 100%;
}
.num :deep([data-slot="number-input-control"]) {
	min-width: 0;
	width: 100%;
}
.field :deep([data-slot="select-trigger"]) {
	width: 100%;
}
.switches {
	display: grid;
	grid-template-columns: repeat(2, minmax(0, 1fr));
	gap: 12px 24px;
	padding-top: 4px;
}
.switch-row {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 12px;
	cursor: pointer;
}
.foot {
	display: flex;
	align-items: center;
	justify-content: flex-end;
	gap: 8px;
	padding-top: 4px;
}
.foot .desc {
	flex: 1;
}
.suggest {
	max-height: 260px;
}
@media (max-width: 560px) {
	.grid,
	.switches,
	.fonts {
		grid-template-columns: minmax(0, 1fr);
	}
	.foot .desc {
		display: none;
	}
}
</style>

<style>
/* The dialog's content renders without this component's scope attribute. */
[data-slot="dialog-content"].deck-settings {
	width: min(620px, calc(100% - 32px));
	max-height: calc(100dvh - 48px);
	overflow-y: auto;
	gap: 20px;
}
</style>
