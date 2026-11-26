import { onBeforeUnmount, ref } from "vue";

export function useToast() {
	const toast = ref("");
	let timer: ReturnType<typeof setTimeout> | undefined;
	function show(message: string, ms = 2200) {
		toast.value = message;
		if (timer) clearTimeout(timer);
		timer = setTimeout(() => (toast.value = ""), ms);
	}
	onBeforeUnmount(() => timer && clearTimeout(timer));
	return { toast, show };
}
