// test/cache.e2e.mjs: a service worker without the disk cache, as an older
// coi-sw.js (or main's, over a PR preview) would be. It passes everything to
// the network.
"use strict";
self.addEventListener("install", () => { self.skipWaiting(); });
self.addEventListener("activate", (event) => { event.waitUntil(self.clients.claim()); });
self.addEventListener("fetch", () => {});
