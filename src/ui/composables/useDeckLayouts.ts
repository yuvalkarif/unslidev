// The layouts the deck's dev server knows, fetched from the preview. A fetch
// is due on the first click report, and again whenever the preview reloads,
// reconnects or the deck's theme changes. A failed fetch (no names) is retried
// a couple of times with a short backoff.
import { ref } from "vue";

export function useDeckLayouts(fetch: () => Promise<string[]>, retryMs: readonly number[] = [800, 2000]) {
	const layouts = ref<string[]>([]);
	let due = true;
	let gen = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;

	function attempt(g: number, n: number) {
		void fetch()
			.catch(() => [] as string[])
			.then((names) => {
				if (g !== gen) return;
				if (names.length) layouts.value = names;
				else if (n < retryMs.length) timer = setTimeout(() => attempt(g, n + 1), retryMs[n]);
			});
	}

	/** The preview is live: fetch if one is due. */
	function poke() {
		if (!due) return;
		due = false;
		attempt(gen, 0);
	}
	/** What the preview knows may have changed: fetch on the next poke, dropping any fetch in flight. */
	function stale() {
		gen++;
		due = true;
		if (timer) clearTimeout(timer);
		timer = undefined;
	}
	/** The preview just (re)loaded: fetch now. */
	function refresh() {
		stale();
		poke();
	}

	return { layouts, poke, stale, refresh };
}
