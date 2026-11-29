// Stable ids for the outline's rows, for this session. Slide ops say how they
// move slides (`permute`), so a moved slide keeps its id even when another
// slide has the same text; any other edit is matched up by content.
let seq = 0;
const fresh = () => `s${(++seq).toString(36)}`;

export interface SlideIds {
	/** The next update follows a slide op: `from[i]` is the old index of the slide now at i, or null for a new one. */
	permute(from: (number | null)[]): void;
	/** Ids for the deck's slides, given each slide's content key (outline/keys.ts). */
	update(keys: string[]): string[];
}

export function createSlideIds(): SlideIds {
	let ids: string[] = [];
	let keys: string[] = [];
	let pending: string[] | null = null;

	function match(next: string[]): string[] {
		// Same number of slides: an edit inside one of them.
		if (next.length === keys.length) return ids;
		const out: (string | undefined)[] = new Array(next.length);
		let head = 0;
		while (head < next.length && head < keys.length && next[head] === keys[head]) out[head] = ids[head++];
		let tail = 0;
		while (tail < next.length - head && tail < keys.length - head && next.at(-1 - tail) === keys.at(-1 - tail)) {
			out[next.length - 1 - tail] = ids[keys.length - 1 - tail];
			tail++;
		}
		const free = new Map<string, string[]>();
		for (let i = head; i < keys.length - tail; i++) free.set(keys[i], [...(free.get(keys[i]) ?? []), ids[i]]);
		for (let i = head; i < next.length - tail; i++) out[i] = free.get(next[i])?.shift() ?? fresh();
		return out as string[];
	}

	return {
		permute(from) {
			pending = from.map((o) => (o === null ? undefined : ids[o]) ?? fresh());
		},
		update(next) {
			ids = pending && pending.length === next.length ? pending : match(next);
			pending = null;
			keys = next;
			return ids;
		},
	};
}
