// What the file tree, the command palette and the import/export actions do to
// the project: ask (names, confirmation), then call useProject.
import { confirm } from "@ui-sdk/vue/alert-dialog";
import type { ImportedFile } from "../project/archive.ts";
import { baseName, ENTRY, isTextFile, PROTECTED, safePath } from "../project/paths.ts";
import { ImportNotStored, type Project } from "./composables/useProject.ts";
import { prompt } from "./prompt.ts";

type Toast = (title: string, opts?: { description?: string; type?: "success" | "info" | "error" }) => void;

export function saveBlob(blob: Blob, name: string) {
	const url = URL.createObjectURL(blob);
	const a = Object.assign(document.createElement("a"), { href: url, download: name });
	document.body.append(a);
	a.click();
	a.remove();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function projectActions(project: Project, toast: Toast, open: (path: string, focus?: boolean) => void) {
	const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
	const validName = (dir: string, kind: "file" | "folder" = "file") => (v: string) => {
		if (!v) return "Enter a name";
		const p = safePath(join(dir, v));
		if (!p) return "Use a path inside the project, without .. or node_modules";
		if (project.files.value.has(p) || project.paths.value.some((x) => x.startsWith(`${p}/`))) return `${p} exists already`;
		return project.conflict(p, kind);
	};

	async function createFile(dir = "") {
		const name = await prompt({
			title: "New file",
			description: dir ? `In ${dir}/` : "Paths like components/Counter.vue make their folders.",
			label: "File name",
			placeholder: dir ? "Counter.vue" : "components/Counter.vue",
			confirmLabel: "Create",
			validate: validName(dir),
		});
		if (!name) return;
		try {
			const p = await project.create(join(dir, name));
			open(p, true);
		} catch (e) {
			toast("Couldn't create the file", { description: message(e), type: "error" });
		}
	}

	async function createFolder(dir = "") {
		const name = await prompt({ title: "New folder", label: "Folder name", placeholder: "components", confirmLabel: "Create", validate: validName(dir, "folder") });
		if (!name) return;
		try {
			await project.mkdir(join(dir, name));
		} catch (e) {
			toast("Couldn't create the folder", { description: message(e), type: "error" });
		}
	}

	async function rename(path: string) {
		if (PROTECTED.has(path)) return toast(`${path} can't be renamed`, { description: path === ENTRY ? "It's Slidev's entry." : "It belongs to the Slidev image.", type: "info" });
		const to = await prompt({
			title: `Rename ${baseName(path)}`,
			label: "New path",
			value: path,
			confirmLabel: "Rename",
			selectStem: true,
			validate: (v) => (v === path ? null : validName("", project.files.value.has(path) ? "file" : "folder")(v)),
		});
		if (!to || to === path) return;
		try {
			await project.rename(path, to);
		} catch (e) {
			toast("Couldn't rename it", { description: message(e), type: "error" });
		}
	}

	async function remove(path: string) {
		if (PROTECTED.has(path)) return toast(`${path} can't be deleted`, { description: path === ENTRY ? "It's Slidev's entry." : "It belongs to the Slidev image.", type: "info" });
		const isFile = project.files.value.has(path);
		const count = isFile ? 1 : project.paths.value.filter((p) => p.startsWith(`${path}/`)).length;
		const yes = await confirm({
			title: `Delete ${baseName(path)}?`,
			description: isFile ? `${path} is removed from the project and the VM.` : `The folder ${path} and the ${count} file${count === 1 ? "" : "s"} in it are removed.`,
			confirmLabel: "Delete",
		});
		if (!yes) return;
		try {
			await project.remove(path);
			toast(`Deleted ${path}`, { type: "info" });
		} catch (e) {
			toast("Couldn't delete it", { description: message(e), type: "error" });
		}
	}

	function download(path: string) {
		const f = project.files.value.get(path);
		if (!f) return;
		saveBlob(new Blob([f.bytes as Uint8Array<ArrayBuffer>], { type: isTextFile(path, f.bytes) ? "text/plain;charset=utf-8" : "application/octet-stream" }), baseName(path));
	}

	async function upload(files: File[], dir = "public") {
		const { IMPORT_MAX_BYTES, IMPORT_MAX_FILES } = await import("../project/archive.ts");
		const size = files.reduce((n, f) => n + f.size, 0);
		if (files.length > IMPORT_MAX_FILES || size > IMPORT_MAX_BYTES) {
			return toast("Couldn't add the files", { description: `At most ${IMPORT_MAX_FILES} files and ${IMPORT_MAX_BYTES / 2 ** 20} MiB at once.`, type: "error" });
		}
		const bad = files.filter((f) => !safePath(join(dir, f.name)));
		const list: Array<{ path: string; bytes: Uint8Array }> = [];
		for (const f of files) if (safePath(join(dir, f.name))) list.push({ path: join(dir, f.name), bytes: new Uint8Array(await f.arrayBuffer()) });
		const ok = list;
		if (bad.length) toast(`Skipped ${bad.length} file${bad.length === 1 ? "" : "s"}`, { description: "Their names can't be used in the project.", type: "error" });
		if (!ok.length) return;
		const replaced = ok.filter((f) => project.files.value.has(safePath(f.path)!));
		if (replaced.length && !(await confirm({ title: "Replace existing files?", description: replaced.map((f) => f.path).join(", "), confirmLabel: "Replace" }))) return;
		try {
			await project.put(ok);
			open(safePath(ok[0]!.path)!);
			toast(ok.length === 1 ? `Added ${safePath(ok[0]!.path)}` : `Added ${ok.length} files to ${dir}/`, {
				description: dir === "public" ? `Use them in slides as /${ok.length === 1 ? baseName(ok[0]!.path) : "<name>"}.` : undefined,
				type: "success",
			});
		} catch (e) {
			toast("Couldn't add the files", { description: message(e), type: "error" });
		}
	}

	async function exportZip() {
		const blob = await project.exportZip();
		saveBlob(blob, "slidev-project.zip");
	}

	async function replaceWith(files: ImportedFile[], from: string) {
		const yes = await confirm({
			title: `Replace the project with ${from}?`,
			description: `${files.length} file${files.length === 1 ? "" : "s"} replace everything in this project. Its components and setup code run in this page, so import only projects you trust. Export a zip first to keep what you have.`,
			confirmLabel: "Replace project",
		});
		if (!yes) return false;
		try {
			await project.replace(files);
		} catch (e) {
			if (!(e instanceof ImportNotStored)) throw e;
			toast(`Imported ${from}, but couldn't save it`, { description: e.message, type: "error" });
			return true;
		}
		toast(`Imported ${from}`, { description: `${files.length} files`, type: "success" });
		return true;
	}

	async function importZip(file: File) {
		try {
			const { unzipProject } = await import("../project/archive.ts");
			const files = await unzipProject(file);
			await replaceWith(files, file.name);
		} catch (e) {
			toast("Couldn't import the zip", { description: message(e), type: "error" });
		}
	}

	async function importUrl() {
		const { parseRemote, fetchRemote } = await import("../project/archive.ts");
		const url = await prompt({
			title: "Import from GitHub",
			description: "A repository, a folder in one (…/tree/<branch>/<folder>), or a gist. It needs slides.md at its root.",
			label: "URL",
			placeholder: "https://github.com/owner/repo",
			confirmLabel: "Fetch",
			validate: (v) => (parseRemote(v) ? null : "Use a github.com or gist.github.com URL"),
		});
		if (!url) return;
		const src = parseRemote(url)!;
		const name = src.kind === "gist" ? `gist ${src.id.slice(0, 8)}` : `${src.owner}/${src.repo}${src.dir ? `/${src.dir}` : ""}`;
		toast(`Fetching ${name}…`, { type: "info" });
		try {
			const files = await fetchRemote(src);
			await replaceWith(files, name);
		} catch (e) {
			toast(`Couldn't import ${name}`, { description: message(e), type: "error" });
		}
	}

	return { createFile, createFolder, rename, remove, download, upload, exportZip, importZip, importUrl };
}
