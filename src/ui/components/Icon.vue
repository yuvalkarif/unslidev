<script setup lang="ts">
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
	shield: "M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z",
	search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4.2-4.2",
	sidebar: "M4 5h16v14H4zM9.5 5v14",
	panelBottom: "M4 5h16v14H4zM4 14.5h16",
	keyboard: "M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M7 14h10",
	more: "M5 12h.01M12 12h.01M19 12h.01",
	save: "M5 4h11l3 3v13H5zM8 4v5h7V4M8 20v-6h8v6",
	copy: "M9 9h11v11H9zM5 15H4V4h11v1",
	info: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5M12 8v.01",
	contrast: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 3v18M12 7h4M12 11h5.5M12 15h5M12 19h2",
	circleCheck: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8.5 12.5l2.5 2.5 4.5-5",
	command: "M9 6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3z",
	slides: "M4 5h16v11H4zM8 20h8M12 16v4",
	branch: "M6 4v12M18 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM6 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18 8c0 5-6 4-12 8",
	folder: "M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z",
	filePlus: "M6 3h8l4 4v14H6zM14 3v4h4M12 11v6M9 14h6",
	folderPlus: "M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM12 10v6M9 13h6",
	upload: "M12 16V5M7 10l5-5 5 5M5 20h14",
	pencil: "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4",
	image: "M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15 9h.01",
	archive: "M4 4h16v4H4zM5 8v12h14V8M10 12h4",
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
		stroke-width="1.5"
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
