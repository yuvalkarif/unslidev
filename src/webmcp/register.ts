import type { DeckTool } from "./tools.ts";

interface ModelContext {
	registerTool(tool: DeckTool, options?: { signal?: AbortSignal }): Promise<void> | void;
}

/**
 * Register the tools with the browser's WebMCP (`document.modelContext`), where
 * it has one; returns the cleanup. A browser agent, or a desktop one through a
 * WebMCP bridge extension, then calls them on this page.
 */
export function registerDeckTools(tools: DeckTool[]): () => void {
	const context = (document as Document & { modelContext?: ModelContext }).modelContext;
	const controller = new AbortController();
	if (typeof context?.registerTool !== "function") return () => {};
	for (const tool of tools) {
		Promise.resolve()
			.then(() =>
				context.registerTool(
					{
						...tool,
						// A tool that throws reaches the agent as an error with its message.
						execute: (input) => tool.execute(input && typeof input === "object" ? input : {}),
					},
					{ signal: controller.signal },
				),
			)
			.catch((e: unknown) => {
				if ((e as Error)?.name !== "AbortError") console.warn(`WebMCP: couldn't register ${tool.name}`, e);
			});
	}
	return () => controller.abort();
}
