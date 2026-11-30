// The page's end of the local agent relay (mcp/): a WebSocket to the relay on
// the person's machine, which carries an MCP client's tool calls to this tab.
// The page dials out because nothing can connect to a browser tab.
import type { DeckTool } from "./tools.ts";

export const DEFAULT_RELAY = "ws://localhost:7330/page";

export type LinkState = "off" | "connecting" | "connected" | "retrying";

type Incoming = { type: "call"; id: string; tool: string; input?: Record<string, unknown> } | { type: "welcome" };

export interface AgentLink {
	connect(url?: string): void;
	disconnect(): void;
	/** Tell the relay the deck's title changed. */
	rename(title: string): void;
	readonly state: LinkState;
	readonly url: string;
}

function tabId(): string {
	try {
		const have = sessionStorage.getItem("unslidev:agent-tab");
		if (have) return have;
		const id = crypto.randomUUID().slice(0, 8);
		sessionStorage.setItem("unslidev:agent-tab", id);
		return id;
	} catch {
		return crypto.randomUUID().slice(0, 8);
	}
}

export function createAgentLink(opts: {
	tools: DeckTool[];
	title: () => string;
	onState: (state: LinkState, detail?: string) => void;
	/** Each call an agent made, for the page to show. */
	onCall?: (tool: string, ok: boolean) => void;
}): AgentLink {
	const tools = new Map(opts.tools.map((t) => [t.name, t]));
	const id = tabId();
	let ws: WebSocket | null = null;
	let url = DEFAULT_RELAY;
	let state: LinkState = "off";
	let wanted = false;
	let retry: ReturnType<typeof setTimeout> | undefined;
	let delay = 500;
	// One call at a time: two agents editing at once see each other's result, never half of it.
	let queue: Promise<unknown> = Promise.resolve();

	const set = (s: LinkState, detail?: string) => {
		state = s;
		opts.onState(s, detail);
	};
	const send = (msg: unknown) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(msg));

	async function run(msg: Extract<Incoming, { type: "call" }>) {
		const tool = tools.get(msg.tool);
		try {
			if (!tool) throw new Error(`This page has no tool named ${msg.tool}.`);
			const ok = await tool.execute(msg.input ?? {});
			send({ type: "result", id: msg.id, ok: ok ?? null });
			opts.onCall?.(msg.tool, true);
		} catch (e) {
			send({ type: "result", id: msg.id, error: e instanceof Error ? e.message : String(e) });
			opts.onCall?.(msg.tool, false);
		}
	}

	function open() {
		clearTimeout(retry);
		if (!wanted) return;
		set(state === "connected" || state === "retrying" ? "retrying" : "connecting");
		let socket: WebSocket;
		try {
			socket = new WebSocket(url);
		} catch (e) {
			wanted = false;
			set("off", e instanceof Error ? e.message : String(e));
			return;
		}
		ws = socket;
		socket.onopen = () => {
			delay = 500;
			send({ type: "hello", id, title: opts.title(), tools: [...tools.keys()] });
		};
		socket.onmessage = (e) => {
			let msg: Incoming;
			try {
				msg = JSON.parse(String(e.data));
			} catch {
				return;
			}
			if (msg.type === "welcome") set("connected");
			else if (msg.type === "call") queue = queue.then(() => run(msg));
		};
		socket.onclose = () => {
			if (ws !== socket) return;
			ws = null;
			if (!wanted) return set("off");
			// The relay comes and goes with the agent's session, and another one takes its port over: keep trying.
			set("retrying");
			retry = setTimeout(open, delay);
			delay = Math.min(delay * 2, 5000);
		};
	}

	return {
		connect(next) {
			if (next) url = next;
			wanted = true;
			delay = 500;
			ws?.close();
			ws = null;
			open();
		},
		disconnect() {
			wanted = false;
			clearTimeout(retry);
			const s = ws;
			ws = null;
			s?.close();
			set("off");
		},
		rename(title) {
			send({ type: "deck", title });
		},
		get state() {
			return state;
		},
		get url() {
			return url;
		},
	};
}
