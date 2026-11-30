<script setup lang="ts">
import { createFileInputController, FileInput, FileInputDropzone, FileInputTrigger } from "@ui-sdk/vue/file-input";
import { Menu, MenuContent, MenuContextTrigger, MenuItem, MenuSeparator } from "@ui-sdk/vue/menu";
import { Tree, TreeGroup, TreeItem, TreeItemIndicator, TreeItemLabel, treeFromPaths, type TreeItemData } from "@ui-sdk/vue/tree";
import { computed, h, ref, watch, type FunctionalComponent } from "vue";
import { dirName, extName, PROTECTED } from "../../project/paths.ts";
import Icon, { type IconName } from "./Icon.vue";
import IconButton from "./IconButton.vue";

const props = defineProps<{ paths: string[]; active: string }>();
const emit = defineEmits<{
	open: [path: string];
	create: [kind: "file" | "folder", dir: string];
	rename: [path: string];
	remove: [path: string];
	download: [path: string];
	upload: [files: File[]];
}>();

const items = computed(() => treeFromPaths(props.paths));
const files = computed(() => new Set(props.paths.filter((p) => !p.endsWith("/"))));

const ancestors = (p: string) => {
	const out: string[] = [];
	for (let d = dirName(p); d; d = dirName(d)) out.push(d);
	return out;
};
const expanded = ref<string[]>(ancestors(props.active));
watch(
	() => props.active,
	(p) => {
		const add = ancestors(p).filter((d) => !expanded.value.includes(d));
		if (add.length) expanded.value = [...expanded.value, ...add];
	},
);

const ICONS: Record<string, IconName> = { png: "image", jpg: "image", jpeg: "image", gif: "image", svg: "image", webp: "image", avif: "image", ico: "image", zip: "archive" };
const iconFor = (path: string): IconName => ICONS[extName(path)] ?? "file";

const Items: FunctionalComponent<{ items: TreeItemData[] }> = ({ items }) =>
	items.map(({ value, label, children }) =>
		h(TreeItem, { key: value, value, "data-path": value, "data-kind": children ? "folder" : "file" }, () => [
			h(TreeItemLabel, { class: "row" }, () => [
				children
					? h(TreeItemIndicator, { class: "chev" }, () => h(Icon, { name: "chevronRight", size: 14 }))
					: h("span", { class: "chev", "aria-hidden": "true" }),
				h(Icon, { name: children ? "folder" : iconFor(value), size: 14, class: "kind" }),
				h("span", { class: "name" }, label),
			]),
			children && h(TreeGroup, {}, () => h(Items, { items: children })),
		]),
	);

// The row a context menu opened on ("" for the empty space: the project root).
const target = ref("");
const targetIsFile = computed(() => files.value.has(target.value));
const targetDir = computed(() => (targetIsFile.value ? dirName(target.value) : target.value));
function pickTarget(e: Event) {
	const row = (e.target as Element | null)?.closest<HTMLElement>("[data-path]");
	target.value = row?.dataset.path ?? "";
}

function onAction(value: string) {
	if (files.value.has(value)) emit("open", value);
}

function onMenu(action: string) {
	const t = target.value;
	switch (action) {
		case "new-file":
			return emit("create", "file", targetDir.value);
		case "new-folder":
			return emit("create", "folder", targetDir.value);
		case "rename":
			return emit("rename", t);
		case "delete":
			return emit("remove", t);
		case "download":
			return emit("download", t);
		case "upload":
			return void uploads.open();
	}
}

const uploads = createFileInputController();
function onFiles(list: File[]) {
	if (!list.length) return;
	emit("upload", [...list]);
	uploads.clear();
}
defineExpose({ upload: () => uploads.open() });
</script>

<template>
	<FileInput multiple :controller="uploads" aria-label="Upload files to public/" @value-change="onFiles">
		<div class="files">
			<div class="tools" role="group" aria-label="File actions">
				<IconButton icon="filePlus" label="New file" small data-testid="new-file" @click="emit('create', 'file', '')" />
				<IconButton icon="folderPlus" label="New folder" small @click="emit('create', 'folder', '')" />
				<FileInputTrigger class="btn icon small muted" aria-label="Upload files to public/" data-testid="upload">
					<Icon name="upload" />
				</FileInputTrigger>
			</div>
			<FileInputDropzone class="drop">
				<Menu @action="onMenu">
					<MenuContextTrigger class="ctx" tabindex="-1" @contextmenu.capture="pickTarget" @keydown.capture="pickTarget">
						<Tree
							v-model:expanded="expanded"
							class="tree"
							aria-label="Project files"
							data-testid="file-tree"
							:paths="paths"
							:value="active"
							@action="onAction"
						>
							<Items :items="items" />
						</Tree>
					</MenuContextTrigger>
					<MenuContent data-testid="file-menu">
						<MenuItem value="new-file">New file…</MenuItem>
						<MenuItem value="new-folder">New folder…</MenuItem>
						<MenuItem value="upload">Upload to public/…</MenuItem>
						<template v-if="target">
							<MenuSeparator />
							<MenuItem value="rename" :disabled="PROTECTED.has(target)">Rename…</MenuItem>
							<MenuItem v-if="targetIsFile" value="download">Download</MenuItem>
							<MenuItem value="delete" destructive :disabled="PROTECTED.has(target)">Delete…</MenuItem>
						</template>
					</MenuContent>
				</Menu>
				<div class="drop-hint" aria-hidden="true"><Icon name="upload" /> Drop to add to public/</div>
			</FileInputDropzone>
		</div>
	</FileInput>
</template>

<style scoped>
.files {
	flex: 1;
	min-height: 0;
	display: flex;
	flex-direction: column;
}
.tools {
	display: flex;
	gap: 2px;
	padding: 4px 8px 0;
	flex: none;
}
.drop {
	position: relative;
	flex: 1;
	min-height: 0;
	display: flex;
	flex-direction: column;
	border: 0;
	padding: 0;
	border-radius: 0;
	background: transparent;
	align-items: stretch;
	justify-content: flex-start;
}
.ctx {
	flex: 1;
	min-height: 0;
	overflow-y: auto;
	padding: 4px 8px 8px;
	outline: none;
}
.tree {
	gap: 0;
	border: 0;
	padding: 0;
	background: transparent;
}
.drop-hint {
	display: none;
	position: absolute;
	inset: 8px;
	border: 1px dashed var(--accent);
	border-radius: 8px;
	background: color-mix(in srgb, var(--bg-1) 88%, transparent);
	color: var(--fg-strong);
	align-items: center;
	justify-content: center;
	gap: 8px;
	pointer-events: none;
}
.drop[data-dragging] .drop-hint {
	display: flex;
}
:deep(.row) {
	display: flex;
	align-items: center;
	gap: 6px;
	height: 28px;
	padding: 0 8px 0 calc((var(--tree-level, 1) - 1) * 14px + 4px);
	border-radius: 6px;
	cursor: pointer;
	color: var(--fg);
	white-space: nowrap;
}
:deep(.row:hover) {
	background: var(--bg-3);
	color: var(--fg-strong);
}
:deep(.row[data-selected]) {
	background: var(--bg-4);
	color: var(--fg-strong);
}
:deep([data-slot="tree-item"]:focus-visible > .row) {
	outline: 2px solid var(--accent);
	outline-offset: -2px;
}
:deep([data-slot="tree-item"]:focus-visible) {
	outline: none;
}
:deep(.chev) {
	display: inline-flex;
	width: 14px;
	flex: none;
	color: var(--fg-muted);
	transition: transform var(--fast) var(--ease);
}
:deep(.chev[data-expanded]) {
	transform: rotate(90deg);
}
:deep(.kind) {
	flex: none;
	color: var(--fg-muted);
}
:deep(.name) {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	font: 400 12px var(--font-mono);
}
</style>
