// A draggable vertical split: returns the left pane's share of `container`.
import { ref, type Ref } from "vue";

export function useSplit(container: Ref<HTMLElement | undefined>, opts: { key: string; initial: number; min: number; max: number }) {
	const clamp = (v: number) => Math.min(opts.max, Math.max(opts.min, v));
	let saved = NaN;
	try {
		saved = Number.parseFloat(localStorage.getItem(opts.key) ?? "");
	} catch {
		/* storage blocked */
	}
	const ratio = ref(clamp(Number.isFinite(saved) ? saved : opts.initial));
	const dragging = ref(false);

	function startDrag(e: PointerEvent) {
		const el = container.value;
		if (!el || e.button !== 0) return;
		e.preventDefault();
		const handle = e.currentTarget as HTMLElement;
		handle.setPointerCapture(e.pointerId);
		dragging.value = true;
		const rect = el.getBoundingClientRect();
		const move = (ev: PointerEvent) => {
			ratio.value = clamp((ev.clientX - rect.left) / rect.width);
		};
		const up = () => {
			dragging.value = false;
			handle.removeEventListener("pointermove", move);
			handle.removeEventListener("pointerup", up);
			handle.removeEventListener("pointercancel", up);
			try {
				localStorage.setItem(opts.key, ratio.value.toFixed(4));
			} catch {
				/* ignore */
			}
		};
		handle.addEventListener("pointermove", move);
		handle.addEventListener("pointerup", up);
		handle.addEventListener("pointercancel", up);
	}

	return { ratio, dragging, startDrag };
}
