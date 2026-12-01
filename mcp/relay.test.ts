import { afterEach, describe, expect, test } from "vitest";
import { WebSocket } from "ws";
import { createRelay, originAllowed, type Relay } from "./relay.ts";

const ORIGIN = "https://yuvalkarif.github.io";
let port = 17330 + Math.floor(Math.random() * 1000);
const open: Array<{ close(): unknown }> = [];
afterEach(async () => {
	for (const o of open.splice(0)) await o.close();
	port++;
});

function relay(extra: Parameters<typeof createRelay>[0] = {}): Relay {
	const r = createRelay({ port, waitForTabMs: 3000, ...extra });
	open.push(r);
	return r;
}

/** A tab: answers each call with what `answer` returns, and reconnects like link.ts. */
function tab(id: string, title: string, answer: (tool: string, input: any) => unknown = (tool, input) => ({ tool, input, id }), origin = ORIGIN) {
	const t = { calls: [] as string[], ws: null as WebSocket | null, stop: false, connected: 0 };
	const connect = () => {
		if (t.stop) return;
		const ws = new WebSocket(`ws://127.0.0.1:${port}/page`, { origin });
		t.ws = ws;
		ws.on("open", () => ws.send(JSON.stringify({ type: "hello", id, title })));
		ws.on("message", async (d) => {
			const m = JSON.parse(String(d));
			if (m.type === "welcome") t.connected++;
			if (m.type !== "call") return;
			t.calls.push(m.tool);
			try {
				ws.send(JSON.stringify({ type: "result", id: m.id, ok: await answer(m.tool, m.input) }));
			} catch (e) {
				ws.send(JSON.stringify({ type: "result", id: m.id, error: (e as Error).message }));
			}
		});
		ws.on("error", () => {});
		ws.on("close", () => setTimeout(connect, 100));
	};
	connect();
	open.push({ close: () => ((t.stop = true), t.ws?.terminate()) });
	return t;
}

const until = async (fn: () => boolean, ms = 3000) => {
	const end = Date.now() + ms;
	while (!fn()) {
		if (Date.now() > end) throw new Error("timed out");
		await new Promise((r) => setTimeout(r, 20));
	}
};

describe("relay", () => {
	test("origins: unslidev's site and localhost, nothing else", () => {
		const allowed = ["https://yuvalkarif.github.io", "http://localhost:*"];
		expect(originAllowed("https://yuvalkarif.github.io", allowed)).toBe(true);
		expect(originAllowed("http://localhost:5173", allowed)).toBe(true);
		expect(originAllowed("http://localhost", allowed)).toBe(true);
		expect(originAllowed("http://localhost.evil.com", allowed)).toBe(false);
		expect(originAllowed("http://localhost:80.evil.com", allowed)).toBe(false);
		expect(originAllowed("https://evil.github.io", allowed)).toBe(false);
		expect(originAllowed(undefined, allowed)).toBe(false);
	});

	test("a call reaches the tab and comes back", async () => {
		const r = relay();
		await r.start();
		expect(r.role).toBe("hub");
		const t = tab("a1", "Talk");
		expect(await r.call("get_deck", { x: 1 })).toEqual({ tool: "get_deck", input: { x: 1 }, id: "a1" });
		expect(t.calls).toEqual(["get_deck"]);
	});

	test("a tool's error comes back as an error", async () => {
		const r = relay();
		await r.start();
		tab("a1", "Talk", () => {
			throw new Error("old_string isn't in slides.md");
		});
		await expect(r.call("edit_file", {})).rejects.toThrow("old_string isn't in slides.md");
	});

	test("no tab: the call says how to connect one", async () => {
		const r = relay({ waitForTabMs: 200 });
		await expect(r.call("get_deck", {})).rejects.toThrow(/click Connect agent/);
	});

	test("a call waits for a tab that connects meanwhile", async () => {
		const r = relay();
		await r.start();
		const pending = r.call("get_deck", {});
		setTimeout(() => tab("late", "Late"), 300);
		expect(await pending).toMatchObject({ id: "late" });
	});

	test("refuses tabs from other origins, and agents from a browser", async () => {
		const r = relay();
		await r.start();
		const refused = (path: string, origin?: string) =>
			new Promise<number>((resolve) => {
				const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, origin ? { origin } : {});
				ws.on("unexpected-response", (_, res) => resolve(res.statusCode ?? 0));
				ws.on("open", () => (ws.close(), resolve(101)));
				ws.on("error", () => {});
			});
		expect(await refused("/page", "https://evil.example")).toBe(403);
		expect(await refused("/page")).toBe(403);
		expect(await refused("/agent", "https://yuvalkarif.github.io")).toBe(403);
		expect(await refused("/elsewhere")).toBe(403);
	});

	test("several tabs: newest by default, or by title or id", async () => {
		const r = relay();
		await r.start();
		const a = tab("aaa", "Q3 review");
		await until(() => a.connected > 0);
		const b = tab("bbb", "Intro talk");
		await until(() => b.connected > 0);
		expect((await r.decks()).map((d) => d.id)).toEqual(["bbb", "aaa"]);
		expect(await r.call("get_deck", {})).toMatchObject({ id: "bbb" });
		expect(await r.call("get_deck", {}, "q3")).toMatchObject({ id: "aaa" });
		expect(await r.call("get_deck", {}, "aaa")).toMatchObject({ id: "aaa" });
		const c = tab("ccc", "Q3 review, again");
		await until(() => c.connected > 0);
		await expect(r.call("get_deck", {}, "q3")).rejects.toThrow(/matches 2 tabs/);
		await expect(r.call("get_deck", {}, "nope")).rejects.toThrow(/No connected tab matches/);
	});

	test("several sessions share one hub, and the next one takes over when it exits", async () => {
		const first = relay();
		await first.start();
		const second = relay();
		await second.start();
		const third = relay();
		await third.start();
		expect([first.role, second.role, third.role]).toEqual(["hub", "client", "client"]);
		const t = tab("aaa", "Talk");
		expect(await second.call("get_deck", {})).toMatchObject({ id: "aaa" });
		expect(await third.call("get_deck", {})).toMatchObject({ id: "aaa" });
		expect((await second.decks()).map((d) => d.id)).toEqual(["aaa"]);

		await first.close();
		await until(() => [second.role, third.role].sort().join() === "client,hub");
		await until(() => t.connected >= 2);
		expect(await second.call("get_deck", {})).toMatchObject({ id: "aaa" });
		expect(await third.call("get_deck", {})).toMatchObject({ id: "aaa" });
	});

	test("a tab that closes mid-call fails the call instead of hanging", async () => {
		const r = relay();
		await r.start();
		let t: ReturnType<typeof tab>;
		t = tab("aaa", "Talk", () => {
			t.stop = true;
			t.ws!.terminate();
			return new Promise(() => {});
		});
		await expect(r.call("delete_file", {})).rejects.toThrow(/closed or reloaded/);
	});
});
