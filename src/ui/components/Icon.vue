<script setup lang="ts">
// Stroke icons (Lucide-style, 24px grid), inlined so there's no icon dependency.
const PATHS = {
	play: "M7 4.5v15a.5.5 0 0 0 .76.43l12.5-7.5a.5.5 0 0 0 0-.86L7.76 4.07A.5.5 0 0 0 7 4.5z",
	presenter: "M3 4h18v12H3zM12 16v4M8 20h8M7 8h6M7 11h4",
	grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
	download: "M12 4v11M7 10l5 5 5-5M5 20h14",
	reset: "M4 12a8 8 0 1 0 2.34-5.66L4 8.67M4 4v4.67h4.67",
	terminal: "M5 7l5 5-5 5M12 17h7",
	chevronUp: "M6 15l6-6 6 6",
	chevronDown: "M6 9l6 6 6-6",
	chevronLeft: "M15 6l-6 6 6 6",
	chevronRight: "M9 6l6 6-6 6",
	check: "M5 12.5l4.5 4.5L19 7.5",
	x: "M6 6l12 12M18 6L6 18",
	alert: "M12 3l10 18H2zM12 10v5M12 18v.01",
	external: "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5",
	trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13",
	file: "M6 3h8l4 4v14H6zM14 3v4h4",
	cpu: "M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4",
	layers: "M12 3l9 5-9 5-9-5zM3 13l9 5 9-5",
	server: "M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01",
	sparkle: "M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M6 18l2.5-2.5M15.5 8.5L18 6",
	shield: "M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z",
} as const;

export type IconName = keyof typeof PATHS;

withDefaults(defineProps<{ name: IconName; size?: number | string }>(), { size: 16 });
</script>

<template>
	<svg
		class="icon"
		:width="size"
		:height="size"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		stroke-width="1.9"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
	>
		<path :d="PATHS[name]" />
	</svg>
</template>

<style scoped>
.icon {
	flex: none;
	display: block;
}
</style>
