// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// Adapted from unkernel (MIT, web/src/sw.ts) for unslidev: the registration
// of the preview's service worker (public/vm-sw.js). Its scope is /vm/, the
// guest preview only: the editor and its build's files always come from the
// network (and the HTTP cache).

const SW_URL = `${import.meta.env.BASE_URL}vm-sw.js`;
const SCOPE = `${import.meta.env.BASE_URL}vm/`;

/** Service workers exist (secure contexts: https, localhost). */
export const swSupported = (): boolean => typeof navigator !== "undefined" && "serviceWorker" in navigator && isSecureContext;

let reg: Promise<ServiceWorkerRegistration> | null = null;

/** Register the worker (once); resolves when a worker is active. */
export function serviceWorker(): Promise<ServiceWorkerRegistration> {
	if (!swSupported()) return Promise.reject(new Error("service workers need a secure context (https or localhost)"));
	reg ??= register();
	reg.catch(() => { reg = null; });
	return reg;
}

async function register(): Promise<ServiceWorkerRegistration> {
	// Not navigator.serviceWorker.ready: the scope /vm/ does not control this page, so it never resolves.
	const r = await navigator.serviceWorker.register(SW_URL, { scope: SCOPE, updateViaCache: "none" });
	// register() with an unchanged URL does not look for a new script: ask now (a new one activates at once).
	if (r.active) { r.update().catch(() => {}); return r; }
	const w = r.installing ?? r.waiting;
	if (!w) throw new Error("the service worker did not install");
	await new Promise<void>((resolve, reject) => {
		const check = () => {
			if (w.state === "activated") resolve();
			else if (w.state === "redundant") reject(new Error("the service worker failed to install"));
		};
		w.addEventListener("statechange", check);
		check();
	});
	return r;
}
