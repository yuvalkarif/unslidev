// A single-select listbox whose options can be dragged, or picked up with
// Space/Enter and moved with the arrows, to reorder them. Selection follows
// focus like a listbox; the order is controlled by the owner, which commits a
// drop by rewriting slides.md.
import { createChange, createReorder, createRovingFocus, definePrimitive, type ChangeDetails, type ReorderDraft, type ReorderReason } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/vue/primitive";

/** `key` is the item that was picked up and moved. */
export type OrderChangeDetails = ChangeDetails<ReorderReason> & { key?: string };

type SortableOptions = {
	order?: string[];
	defaultOrder?: string[];
	onOrderChange?: (order: string[], details: OrderChangeDetails) => void;
	selected?: string | null;
	onSelect?: (key: string) => void;
};

const sortable = definePrimitive({
	name: "sortable-outline",
	options: { order: "value", defaultOrder: "value", onOrderChange: "callback", selected: "value", onSelect: "callback" },
	controlled: ["order"],
	state: (options: SortableOptions) => ({
		order: options.order ?? options.defaultOrder ?? ([] as string[]),
		moving: null as ReorderDraft | null,
		focused: null as string | null,
		selected: options.selected ?? null,
	}),
	sync: (options) => ({ ...(options.order === undefined ? {} : { order: options.order }), selected: options.selected ?? null }),
	api: (context) => {
		const change = createChange(context);
		const roving = createRovingFocus(context, {
			slot: "item",
			key: "focused",
			remember: false,
			preferred: (item) => item.key === context.store.get().selected,
			claims: (state, item) => (state.selected === null ? true : item.key === state.selected),
		});
		const reorder = createReorder(context, {
			slot: "item",
			key: "order",
			draft: "moving",
			set: (value, details) => change("order", value, { ...details, key: context.store.get().moving?.key }),
			// The list scrolls: drag a copy above the page so it isn't clipped, and scroll near the edges.
			preview: true,
			createAutoScroll: { edge: 40, speed: 14 },
			label: (key) => context.props<{ label?: string }>("item", key)?.label,
		});
		return {
			roving,
			reorder,
			select(key: string) {
				context.options().onSelect?.(key);
			},
		};
	},
	slots: (slot) => ({
		root: slot<{}, { order: string[]; dragging: boolean }>({
			state: (state, part) => ({ order: part.api.reorder.order(state), dragging: !!state.moving?.pointer }),
			role: "listbox",
			keys: { none: "Each option handles the arrows, Home, End, Space and Enter itself." },
			attrs: (state) => ({ "aria-roledescription": "sortable list", "data-dragging": state.moving?.pointer ? "" : undefined }),
		}),
		item: slot<{ value: string; label?: string }, { selected: boolean; grabbed: boolean; dragging: boolean }>({
			props: { value: "string", label: "string" },
			role: "option",
			focus: "roving",
			press: ({ api, key }) => api.select(key),
			state: (state, part) => ({
				selected: state.selected === part.key,
				grabbed: part.api.reorder.moving(state, part.key),
				dragging: part.api.reorder.dragging(state, part.key),
			}),
			attrs: (state, part) => ({
				"aria-selected": String(state.selected === part.key),
				"aria-roledescription": "sortable item",
				tabindex: part.api.roving.tabIndex(state, part),
				"data-selected": state.selected === part.key ? "" : undefined,
				"data-grabbed": part.api.reorder.moving(state, part.key) ? "" : undefined,
				"data-dragging": part.api.reorder.dragging(state, part.key) ? "" : undefined,
			}),
			on: {
				keydown: (event, { el, api, key }) => {
					if (api.reorder.keydown(event as KeyboardEvent, key)) return;
					const moved = api.roving.keydown(event as KeyboardEvent, el!);
					if (moved && moved.key !== moved.from) api.select(moved.key);
				},
				pointerdown: (event, { api, key }) => api.reorder.pointerdown(event as PointerEvent, key),
			},
			bind: (el, part) => {
				const cleanups = [part.api.roving.bind(el, part), part.api.reorder.bind(el, part)];
				return () => cleanups.forEach((cleanup) => cleanup());
			},
		}),
	}),
});

const { Root: SortableOutline, Item: SortableOutlineItem } = createParts(sortable, { root: "div", item: "div" });

export { sortable, SortableOutline, SortableOutlineItem };
