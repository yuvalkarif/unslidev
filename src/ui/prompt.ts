import { createDialogController } from "@ui-sdk/vue/dialog";

export interface PromptOptions {
	title: string;
	description?: string;
	label: string;
	value?: string;
	placeholder?: string;
	confirmLabel: string;
	/** A reason the value can't be used, or null. */
	validate?: (value: string) => string | null;
	/** Select the name before the extension, as file renames do. */
	selectStem?: boolean;
}

export const promptDialog = createDialogController<PromptOptions, string>();

/** Ask for a line of text (PromptDialog.vue): the value, or null when cancelled. */
export async function prompt(options: PromptOptions): Promise<string | null> {
	const r = await promptDialog.open({ payload: options });
	return r.returnValue ?? null;
}
