<script setup lang="ts">
import { Tooltip, TooltipContent, TooltipShortcut, TooltipTrigger } from "@ui-sdk/vue/tooltip";
import Icon, { type IconName } from "./Icon.vue";

withDefaults(
	defineProps<{
		icon: IconName;
		label: string;
		shortcut?: string;
		disabled?: boolean;
		small?: boolean;
		side?: "top" | "bottom" | "left" | "right";
		pressed?: boolean;
	}>(),
	{ side: "bottom", pressed: undefined },
);
defineEmits<{ click: [event: MouseEvent] }>();
// Tooltip renders no element, so attributes like data-testid go on the button.
defineOptions({ inheritAttrs: false });
</script>

<template>
	<Tooltip :shortcut="shortcut" :delay="400">
		<TooltipTrigger
			v-bind="$attrs"
			class="btn icon muted"
			:class="{ small }"
			:aria-label="label"
			:aria-pressed="pressed"
			:aria-disabled="disabled || undefined"
			:data-disabled="disabled || undefined"
			@click="(e: MouseEvent) => !disabled && $emit('click', e)"
		>
			<Icon :name="icon" />
		</TooltipTrigger>
		<TooltipContent :side="side" :side-offset="6">
			{{ label }}
			<TooltipShortcut v-if="shortcut" />
		</TooltipContent>
	</Tooltip>
</template>
