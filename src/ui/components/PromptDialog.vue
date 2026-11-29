<script setup lang="ts">
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/vue/dialog";
import { Field, FieldError, FieldLabel } from "@ui-sdk/vue/field";
import { Input } from "@ui-sdk/vue/input";
import { computed, nextTick, ref } from "vue";
import { promptDialog, type PromptOptions } from "../prompt.ts";

const PromptContent = DialogContent<PromptOptions>;
const value = ref("");
const touched = ref(false);
// Confirmed: the caller moves focus (into the new file, say); cancelled: back to the trigger.
const confirmed = ref(false);
const options = ref<PromptOptions | null>(null);
const problem = computed(() => (options.value?.validate?.(value.value.trim()) ?? null));

function onOpenChange(open: boolean) {
	if (!open) return;
	options.value = promptDialog.getPayload() ?? null;
	value.value = options.value?.value ?? "";
	touched.value = false;
	confirmed.value = false;
	void nextTick(() => {
		const el = document.querySelector<HTMLInputElement>("[data-testid=prompt-input]");
		if (!el) return;
		el.focus();
		const v = el.value;
		const dot = v.lastIndexOf(".");
		const slash = v.lastIndexOf("/") + 1;
		if (options.value?.selectStem && dot > slash) el.setSelectionRange(slash, dot);
		else el.select();
	});
}

function submit() {
	touched.value = true;
	const v = value.value.trim();
	if (!v || problem.value) return;
	confirmed.value = true;
	promptDialog.close({ returnValue: v });
}
</script>

<template>
	<Dialog :controller="promptDialog" @open-change="onOpenChange">
		<DialogBackdrop />
		<PromptContent v-slot="{ state }" class="prompt-dialog" :final-focus="confirmed ? 'none' : 'trigger'">
			<form class="body" @submit.prevent="submit">
				<div>
					<DialogTitle>{{ state.payload?.title }}</DialogTitle>
					<DialogDescription v-if="state.payload?.description" class="desc">{{ state.payload.description }}</DialogDescription>
				</div>
				<Field :invalid="(touched || !!value.trim()) && !!problem" class="field">
					<FieldLabel>{{ state.payload?.label }}</FieldLabel>
					<Input
						v-model:value="value"
						class="input"
						data-testid="prompt-input"
						spellcheck="false"
						autocomplete="off"
						:placeholder="state.payload?.placeholder"
					/>
					<FieldError v-if="(touched || value.trim()) && problem" match>{{ problem }}</FieldError>
				</Field>
				<div class="actions">
					<DialogClose class="btn" type="button">Cancel</DialogClose>
					<button class="btn" data-variant="solid" type="submit" data-testid="prompt-confirm" :data-disabled="!value.trim() || !!problem || undefined">
						{{ state.payload?.confirmLabel }}
					</button>
				</div>
			</form>
		</PromptContent>
	</Dialog>
</template>

<style scoped>
.prompt-dialog {
	width: min(440px, calc(100% - 32px));
}
.body {
	display: flex;
	flex-direction: column;
	gap: 16px;
}
.desc {
	margin: 4px 0 0;
	color: var(--fg);
}
.field {
	display: flex;
	flex-direction: column;
	gap: 6px;
}
.input {
	font-family: var(--font-mono);
	font-size: 13px;
}
.actions {
	display: flex;
	justify-content: flex-end;
	gap: 8px;
}
</style>
