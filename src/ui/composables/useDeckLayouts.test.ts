import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDeckLayouts } from "./useDeckLayouts.ts";

const flush = () => vi.advanceTimersByTimeAsync(0);

describe("useDeckLayouts", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it("fetches once until the preview reloads, then fetches again", async () => {
		let names = ["default", "cover"];
		const fetch = vi.fn(async () => names);
		const l = useDeckLayouts(fetch);
		l.poke();
		l.poke();
		await flush();
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(l.layouts.value).toEqual(["default", "cover"]);
		names = ["default", "cover", "seriph-only"];
		l.refresh();
		await flush();
		expect(l.layouts.value).toContain("seriph-only");
	});

	it("after the theme changes, fetches on the next poke", async () => {
		let names = ["default"];
		const l = useDeckLayouts(async () => names);
		l.poke();
		await flush();
		names = ["default", "intro"];
		l.stale();
		await flush();
		expect(l.layouts.value).toEqual(["default"]);
		l.poke();
		await flush();
		expect(l.layouts.value).toEqual(["default", "intro"]);
	});

	it("retries a failed fetch with a short backoff", async () => {
		const fetch = vi
			.fn<() => Promise<string[]>>()
			.mockResolvedValueOnce([])
			.mockRejectedValueOnce(new Error("offline"))
			.mockResolvedValue(["default"]);
		const l = useDeckLayouts(fetch, [100, 200]);
		l.poke();
		await flush();
		expect(fetch).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(100);
		expect(fetch).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(200);
		expect(fetch).toHaveBeenCalledTimes(3);
		expect(l.layouts.value).toEqual(["default"]);
	});

	it("drops a fetch that was in flight when the preview reloaded", async () => {
		let resolveOld!: (v: string[]) => void;
		const fetch = vi
			.fn<() => Promise<string[]>>()
			.mockImplementationOnce(() => new Promise((r) => (resolveOld = r)))
			.mockResolvedValue(["default", "new"]);
		const l = useDeckLayouts(fetch);
		l.poke();
		l.refresh();
		await flush();
		resolveOld(["default", "old"]);
		await flush();
		expect(l.layouts.value).toEqual(["default", "new"]);
	});
});
