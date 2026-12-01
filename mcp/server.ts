#!/usr/bin/env node
// unslidev-mcp: an MCP server (stdio) whose tools edit a deck open in
// unslidev in the browser. Add it to an MCP client, then click Connect agent
// in the unslidev tab:
//
//   claude mcp add unslidev -- npx -y unslidev-mcp
//
// UNSLIDEV_MCP_PORT (default 7330) is the port tabs connect to;
// UNSLIDEV_MCP_ORIGINS adds origins (comma-separated) a tab may connect from.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { AGENT_NOTES, TOOL_DEFS } from "../src/webmcp/defs.ts";
import { createRelay, DEFAULT_PORT } from "./relay.ts";

const port = Number(process.env.UNSLIDEV_MCP_PORT ?? DEFAULT_PORT);
const relay = createRelay({
	port,
	origins: (process.env.UNSLIDEV_MCP_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
	log: (line) => process.stderr.write(`[unslidev-mcp] ${line}\n`),
});

const DECK = {
	type: "string",
	description: "Which connected tab: an id or part of a title from list_decks. Leave it out to use the tab that connected last.",
};

const tools = [
	...TOOL_DEFS.map((t) => ({ ...t, inputSchema: { ...t.inputSchema, properties: { ...t.inputSchema.properties, deck: DECK } } })),
	{
		name: "list_decks",
		description: "The unslidev tabs connected to this machine, newest first: each one's id and deck title.",
		inputSchema: { type: "object" as const, properties: {} },
		annotations: { readOnlyHint: true },
	},
];

const instructions = `${AGENT_NOTES}
## Connecting

The deck is in a browser tab, which connects to this server when the person clicks Connect agent in unslidev's status bar. If a tool says no tab is connected, ask them to. When the browser is on another machine than this server (a remote dev box), port ${port} must be forwarded to it, like \`ssh -L ${port}:localhost:${port}\`.

Before you write slides, read get_slidev_skill once.
`;

const server = new Server({ name: "unslidev", version: "0.1.0" }, { capabilities: { tools: {} }, instructions });

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
	const { name, arguments: args = {} } = req.params;
	try {
		if (name === "list_decks") return text(await relay.decks());
		if (!TOOL_DEFS.some((t) => t.name === name)) throw new Error(`Unknown tool ${name}`);
		const { deck, ...input } = args as Record<string, unknown>;
		return text(await relay.call(name, input, typeof deck === "string" && deck ? deck : undefined));
	} catch (e) {
		return { content: [{ type: "text" as const, text: e instanceof Error ? e.message : String(e) }], isError: true };
	}
});

function text(value: unknown) {
	// screenshot_slide: the picture as an image block, the rest as text.
	const v = value as { image?: { mimeType?: unknown; data?: unknown } } | null;
	if (v && typeof v === "object" && v.image && typeof v.image.data === "string" && typeof v.image.mimeType === "string") {
		const { image, ...rest } = v as { image: { mimeType: string; data: string } };
		return {
			content: [
				{ type: "image" as const, data: image.data, mimeType: image.mimeType },
				{ type: "text" as const, text: JSON.stringify(rest, null, 2) },
			],
		};
	}
	return { content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] };
}

// Listen (or join the hub) right away, so a tab can connect before the first call.
relay.start().catch((e) => process.stderr.write(`[unslidev-mcp] ${e.message}\n`));
await server.connect(new StdioServerTransport());

const quit = () => void relay.close().finally(() => process.exit(0));
process.stdin.on("end", quit);
process.on("SIGINT", quit);
process.on("SIGTERM", quit);
