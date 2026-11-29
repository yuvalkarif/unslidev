import { toast } from "@ui-sdk/vue/toast";

export function useToast() {
	return {
		show(message: string, opts: { description?: string; type?: "success" | "info" | "error"; ms?: number } = {}) {
			const fn = opts.type ? toast[opts.type] : toast;
			fn(message, { description: opts.description, duration: opts.ms });
		},
	};
}
