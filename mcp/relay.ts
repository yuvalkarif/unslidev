// The relay between MCP clients on this machine and unslidev tabs in a browser.
//
// One relay per agent session (each MCP client starts its own), and one port.
// The first relay to bind 127.0.0.1:<port> is the hub: tabs connect to it at
// /page, and the other relays at /agent, so every session reaches every tab.
// When the hub exits, the next call on another relay binds the port, and the
// tabs, which retry, come back to it.
import { createServer, type Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";

export interface Deck {
	id: string;
	title: string;
	connectedAt: number;
}

export interface RelayOptions {
	port?: number;
	/** Origins a tab may connect from, beyond the defaults; "*" in a port matches any. */
	origins?: string[];
	/** How long a call waits for a tab to (re)connect before it fails. */
	waitForTabMs?: number;
	/** How long a tab has to answer (a delete waits for the person). */
	callTimeoutMs?: number;
	log?: (line: string) => void;
}

export const DEFAULT_PORT = 7330;
const DEFAULT_ORIGINS = ["https://yuvalkarif.github.io", "http://localhost:*", "http://127.0.0.1:*", "https://localhost:*"];

export class RelayError extends Error {}

export function originAllowed(origin: string | undefined, allowed: string[]): boolean {
	if (!origin) return false;
	return allowed.some((a) => {
		if (a === origin) return true;
		if (!a.endsWith(":*")) return false;
		const base = a.slice(0, -2);
		return origin === base || (origin.startsWith(`${base}:`) && /^\d+$/.test(origin.slice(base.length + 1)));
	});
}

type Result = { ok?: unknown; error?: string };
interface Waiter {
	resolve(r: Result): void;
	timer: ReturnType<typeof setTimeout>;
	/** For a call sent to a tab: which one. */
	tab?: WebSocket;
}

let seq = 0;
const nextId = () => `${process.pid}-${++seq}`;

export function createRelay(opts: RelayOptions = {}) {
	const port = opts.port ?? DEFAULT_PORT;
	const origins = [...DEFAULT_ORIGINS, ...(opts.origins ?? [])];
	const waitForTabMs = opts.waitForTabMs ?? 8000;
	const callTimeoutMs = opts.callTimeoutMs ?? 5 * 60_000;
	const log = opts.log ?? (() => {});

	let role: "none" | "hub" | "client" = "none";
	let electing: Promise<void> | null = null;
	let closed = false;

	// ---- hub
	let http: Server | null = null;
	let sockets: WebSocketServer | null = null;
	const pages = new Map<string, { ws: WebSocket; deck: Deck }>();
	const pageWaiters = new Map<string, Waiter>();
	const tabListeners = new Set<() => void>();

	// ---- client
	let hub: WebSocket | null = null;
	const hubWaiters = new Map<string, Waiter>();

	const decks = () => [...pages.values()].map((p) => p.deck).sort((a, b) => b.connectedAt - a.connectedAt);

	function pick(deck: string | undefined): { ws: WebSocket; deck: Deck } {
		const all = [...pages.values()].sort((a, b) => b.deck.connectedAt - a.deck.connectedAt);
		if (!deck) return all[0]!;
		const q = deck.toLowerCase();
		const byId = all.find((p) => p.deck.id === deck);
		if (byId) return byId;
		const matches = all.filter((p) => p.deck.title.toLowerCase().includes(q));
		if (matches.length === 1) return matches[0]!;
		const list = all.map((p) => `${p.deck.id} ("${p.deck.title}")`).join(", ");
		if (!matches.length) throw new RelayError(`No connected tab matches "${deck}". Connected: ${list}.`);
		throw new RelayError(`"${deck}" matches ${matches.length} tabs: pass one id. Connected: ${list}.`);
	}

	/** Resolves once a tab is connected, or after `ms`. */
	function tabConnected(ms: number): Promise<boolean> {
		if (pages.size) return Promise.resolve(true);
		return new Promise((resolve) => {
			const done = () => {
				clearTimeout(timer);
				tabListeners.delete(done);
				resolve(pages.size > 0);
			};
			const timer = setTimeout(done, ms);
			tabListeners.add(done);
		});
	}

	async function hubCall(deck: string | undefined, tool: string, input: unknown): Promise<Result> {
		if (!(await tabConnected(waitForTabMs)))
			return { error: "No unslidev tab is connected. Ask the person to open unslidev and click Connect agent in its status bar (and, on a remote machine, to forward this port)." };
		let target: { ws: WebSocket; deck: Deck };
		try {
			target = pick(deck);
		} catch (e) {
			return { error: (e as Error).message };
		}
		const id = nextId();
		return new Promise<Result>((resolve) => {
			const timer = setTimeout(() => {
				pageWaiters.delete(id);
				resolve({ error: `The tab didn't answer ${tool} within ${Math.round(callTimeoutMs / 1000)} s.` });
			}, callTimeoutMs);
			pageWaiters.set(id, { resolve, timer, tab: target.ws });
			target.ws.send(JSON.stringify({ type: "call", id, tool, input: input ?? {} }));
		});
	}

	function onPage(ws: WebSocket) {
		let deckId: string | null = null;
		ws.on("message", (data) => {
			let msg: { type: string; id?: string; title?: string; ok?: unknown; error?: string };
			try {
				msg = JSON.parse(String(data));
			} catch {
				return;
			}
			if (msg.type === "hello" && typeof msg.id === "string") {
				deckId = msg.id;
				pages.get(deckId)?.ws.close();
				pages.set(deckId, { ws, deck: { id: deckId, title: String(msg.title ?? "slides"), connectedAt: Date.now() } });
				log(`tab ${deckId} connected: ${msg.title}`);
				ws.send(JSON.stringify({ type: "welcome" }));
				for (const l of [...tabListeners]) l();
			} else if (msg.type === "deck" && deckId) {
				const p = pages.get(deckId);
				if (p?.ws === ws) p.deck.title = String(msg.title ?? p.deck.title);
			} else if (msg.type === "result" && msg.id) {
				const w = pageWaiters.get(msg.id);
				if (!w) return;
				pageWaiters.delete(msg.id);
				clearTimeout(w.timer);
				w.resolve(msg.error !== undefined ? { error: msg.error } : { ok: msg.ok });
			}
		});
		ws.on("close", () => {
			if (deckId && pages.get(deckId)?.ws === ws) {
				pages.delete(deckId);
				log(`tab ${deckId} left`);
			}
			for (const [id, w] of pageWaiters) {
				if (w.tab !== ws) continue;
				pageWaiters.delete(id);
				clearTimeout(w.timer);
				w.resolve({ error: "The tab closed or reloaded before it answered. Check the deck with get_deck before you retry." });
			}
		});
	}

	function onAgent(ws: WebSocket) {
		ws.on("message", async (data) => {
			let msg: { type: string; id: string; deck?: string; tool?: string; input?: unknown };
			try {
				msg = JSON.parse(String(data));
			} catch {
				return;
			}
			const r: Result = msg.type === "decks" ? { ok: decks() } : msg.type === "call" ? await hubCall(msg.deck, String(msg.tool), msg.input) : { error: `unknown request ${msg.type}` };
			if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "result", id: msg.id, ...r }));
		});
	}

	function becomeHub(): Promise<boolean> {
		return new Promise((resolve) => {
			const server = createServer((_, res) => {
				res.writeHead(200, { "content-type": "text/plain" });
				res.end("unslidev-mcp relay\n");
			});
			const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 2 ** 20 });
			server.on("upgrade", (req, socket, head) => {
				const path = (req.url ?? "").split("?")[0];
				const origin = req.headers.origin;
				// A browser always sends Origin: /agent is for the other relays only, /page for unslidev's origins.
				const ok = path === "/page" ? originAllowed(origin, origins) : path === "/agent" ? origin === undefined : false;
				if (!ok) {
					log(`refused ${path} from ${origin ?? "no origin"}`);
					socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
					return;
				}
				wss.handleUpgrade(req, socket, head, (ws) => (path === "/page" ? onPage(ws) : onAgent(ws)));
			});
			server.once("error", (e: NodeJS.ErrnoException) => {
				if (e.code !== "EADDRINUSE") log(`can't listen on ${port}: ${e.message}`);
				resolve(false);
			});
			server.listen(port, "127.0.0.1", () => {
				http = server;
				sockets = wss;
				role = "hub";
				log(`hub on 127.0.0.1:${port}`);
				resolve(true);
			});
		});
	}

	function becomeClient(): Promise<boolean> {
		return new Promise((resolve) => {
			const ws = new WebSocket(`ws://127.0.0.1:${port}/agent`);
			ws.once("open", () => {
				hub = ws;
				role = "client";
				log(`client of the hub on ${port}`);
				resolve(true);
			});
			ws.once("error", () => resolve(false));
			ws.on("message", (data) => {
				const msg = JSON.parse(String(data)) as { id: string } & Result;
				const w = hubWaiters.get(msg.id);
				if (!w) return;
				hubWaiters.delete(msg.id);
				clearTimeout(w.timer);
				w.resolve(msg.error !== undefined ? { error: msg.error } : { ok: msg.ok });
			});
			ws.on("close", () => {
				if (hub !== ws) return;
				hub = null;
				role = "none";
				log("the hub went away");
				// Someone has to hold the port for the tabs to come back to, before the next call.
				if (!closed) setTimeout(() => void ensure().catch(() => {}), 50 + Math.random() * 150);
				for (const [id, w] of hubWaiters) {
					hubWaiters.delete(id);
					clearTimeout(w.timer);
					w.resolve({ error: "HUB_GONE" });
				}
			});
		});
	}

	/** Be the hub or a client of it. */
	function ensure(): Promise<void> {
		if (role !== "none") return Promise.resolve();
		electing ??= (async () => {
			try {
				for (let i = 0; i < 20 && !closed; i++) {
					if (await becomeHub()) return;
					if (await becomeClient()) return;
					await new Promise((r) => setTimeout(r, 100 + Math.random() * 200));
				}
				throw new RelayError(`Port ${port} is taken by something that isn't an unslidev relay.`);
			} finally {
				electing = null;
			}
		})();
		return electing;
	}

	function viaHub(msg: Record<string, unknown>): Promise<Result> {
		const id = nextId();
		return new Promise((resolve) => {
			const timer = setTimeout(() => {
				hubWaiters.delete(id);
				resolve({ error: "The relay hub didn't answer." });
			}, callTimeoutMs + waitForTabMs + 5000);
			hubWaiters.set(id, { resolve, timer });
			hub!.send(JSON.stringify({ ...msg, id }));
		});
	}

	async function request(msg: { type: "call"; deck?: string; tool: string; input?: unknown } | { type: "decks" }): Promise<Result> {
		await ensure();
		const r: Result = role === "hub" ? (msg.type === "decks" ? { ok: decks() } : await hubCall(msg.deck, msg.tool, msg.input)) : await viaHub(msg);
		// Not resent: the tab may have run it before the hub went. The next call elects a new hub.
		if (r.error === "HUB_GONE") return { error: "The relay hub (another agent session) exited during this call, so it may or may not have run. Check with get_deck, then retry." };
		return r;
	}

	return {
		/** Bind the port or join the hub now, so tabs can connect before the first call. */
		start: ensure,
		async call(tool: string, input: unknown, deck?: string): Promise<unknown> {
			const r = await request({ type: "call", deck, tool, input });
			if (r.error !== undefined) throw new RelayError(r.error);
			return r.ok;
		},
		async decks(): Promise<Deck[]> {
			const r = await request({ type: "decks" });
			if (r.error !== undefined) throw new RelayError(r.error);
			return r.ok as Deck[];
		},
		get role() {
			return role;
		},
		async close() {
			closed = true;
			hub?.close();
			for (const ws of sockets?.clients ?? []) ws.terminate();
			const server = http;
			http = null;
			if (server) {
				const done = new Promise<void>((r) => server.close(() => r()));
				server.closeAllConnections();
				await done;
			}
		},
	};
}

export type Relay = ReturnType<typeof createRelay>;
