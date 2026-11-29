// Light and dark. "system" follows the OS; "light" and "dark" pin one.
// The resolved scheme goes on <html data-theme>, which style.css keys on.
// index.html runs the same resolution inline before first paint.
import { computed, ref, watch } from "vue";

export type ThemeChoice = "system" | "light" | "dark";
export type Scheme = "light" | "dark";

export const THEME_CHOICES: { id: ThemeChoice; label: string }[] = [
	{ id: "system", label: "System" },
	{ id: "light", label: "Light" },
	{ id: "dark", label: "Dark" },
];

/** Kept in sync with the inline script in index.html. */
export const THEME_KEY = "unslidev:theme";
/** The top bar's colour in each scheme, for the browser's theme-color. */
const CHROME: Record<Scheme, string> = { dark: "#141415", light: "#fafafa" };

function isChoice(v: unknown): v is ThemeChoice {
	return v === "system" || v === "light" || v === "dark";
}

function saved(): ThemeChoice {
	try {
		const v = localStorage.getItem(THEME_KEY);
		return isChoice(v) ? v : "system";
	} catch {
		return "system";
	}
}

const media = matchMedia("(prefers-color-scheme: light)");
const systemScheme = ref<Scheme>(media.matches ? "light" : "dark");
media.addEventListener("change", (e) => (systemScheme.value = e.matches ? "light" : "dark"));

/** What the person chose. Writing it applies and saves the theme. */
export const themeChoice = ref<ThemeChoice>(saved());
/** The scheme actually showing. */
export const scheme = computed<Scheme>(() => (themeChoice.value === "system" ? systemScheme.value : themeChoice.value));

watch(themeChoice, (v) => {
	try {
		if (v === "system") localStorage.removeItem(THEME_KEY);
		else localStorage.setItem(THEME_KEY, v);
	} catch {
		/* storage blocked: the theme still applies for this visit */
	}
});

watch(
	scheme,
	(s) => {
		const root = document.documentElement;
		root.dataset.theme = s;
		root.style.colorScheme = s;
		document.querySelector('meta[name="color-scheme"]')?.setAttribute("content", s);
		document.querySelector('meta[name="theme-color"]')?.setAttribute("content", CHROME[s]);
	},
	{ immediate: true },
);

export function setTheme(v: string) {
	if (isChoice(v)) themeChoice.value = v;
}
