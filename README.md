# unslidev

**Try it: https://yuvalkarif.github.io/unslidev/** (Chrome or Edge 137+; the
first start takes a couple of minutes).

Each open pull request is also deployed, at
`https://yuvalkarif.github.io/unslidev/pr/<number>/`, and a comment on the PR
links it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
  <img alt="The unslidev editor: the slide list, slides.md in CodeMirror, and the Slidev preview showing the cover slide" src="docs/screenshot-light.png">
</picture>

An online [Slidev](https://github.com/slidevjs/slidev) editor where the real
Slidev dev server runs in your browser tab, inside a Linux kernel compiled to
WebAssembly ([unkernel](https://github.com/pithings/unkernel)).

There is no backend. The page boots Alpine Linux in a Web Worker, mounts a
disk image with Node.js and `@slidev/cli`, and runs `slidev dev` in the VM.
The preview pane shows that dev server, so Vite's hot reload and Slidev's
layouts, `v-click` and Shiki highlighting all run as they would on your laptop.

```
┌──────────── browser tab ─────────────────────────────────────────────┐
│  editor (Vue + CodeMirror)          preview <iframe /vm/<id>/3030/>  │
│        │ writeSlides()                    │ fetch / WebSocket        │
│        ▼                                  ▼                          │
│  unkernel (Linux 7.x → wasm, Web Worker, 4 CPUs)    service worker   │
│   └ Alpine aarch64 ─ /opt/slidev (slidev.erofs)    relays requests ◄─┘
│       └ node slidev.mjs slides.md --base /vm/<id>/3030/              │
└──────────────────────────────────────────────────────────────────────┘
```

## How it works

- **Kernel and distro.** The `unkernel` SDK boots its kernel bundle with the
  Alpine image from its GitHub release (`public/images/alpine.erofs`). The
  VM has no network.
- **Slidev runtime image.** `image/build.sh` builds `public/images/slidev.erofs`,
  an erofs image (zstd) holding Node.js for `linux-arm64-musl`, Alpine's
  `libstdc++`/`libgcc`, and `node_modules` for `@slidev/cli`, installed on
  the host with `npm --os=linux --cpu=arm64 --libc=musl`. The guest mounts it
  at `/opt/slidev`, with an overlay at `/work` where `slides.md` lives.
- **Preview relay.** Slidev runs with `--base /vm/<vmId>/3030/`. A service
  worker (`public/vm-sw.js`) answers that path by asking the page, which
  calls `vm.fetch()` on the guest's port 3030. Vite's HMR WebSocket goes
  through a shim (`public/vm-ws.js`) and `vm.connect()`. Both are adapted
  from unkernel's own guest preview (MIT).
- **Editing.** Each edit, debounced, is written to `/work/slides.md` in the
  guest (temp file and rename), and Slidev hot-updates the preview. The
  outline is parsed in the page with Slidev's slide-splitting rules, and
  clicking a slide or moving the cursor drives the deck through
  `__slidev__.nav`.
- **Warm image.** At build time, `image/warm.mjs` boots the image in unkernel
  under Node, runs Slidev on the sample deck, and bakes Vite's optimized
  dependencies and Node's compile cache into `/app`. `image/manifest.mjs`
  records the images' sizes and hashes, and the guest checks them at boot.
- **Warm starts.** Once the preview has loaded, the VM is snapshotted to
  IndexedDB, and the snapshot is checked by size and SHA-256 before use. The
  next visit restores it instead of booting and starting Slidev again.

Measured in headless Chrome 151 on an 8-core Linux box:

| | Slidev ready | First slide rendered |
|---|---|---|
| First visit (fresh boot) | about 50 s | about 140 s |
| Later visits (snapshot restore) | about 5 s | about 10 s |

After that, edits reach the preview by HMR in about 1–5 s.

## Run it

Requirements: Node 24+, pnpm, and a browser with WebAssembly JSPI (Chrome or
Edge 137+, Firefox 153+, Safari 27+).

```sh
pnpm install
pnpm assets          # downloads alpine.erofs from the unkernel release
pnpm image           # builds public/images/slidev.erofs + manifest.json, about 8 min (needs libzstd-dev, liblz4-dev, uuid-dev, autotools)
pnpm dev             # http://localhost:5173
```

`vite.config.ts` serves the page cross-origin isolated (COOP/COEP), so the
kernel can use several worker CPUs. `/?mock` runs the UI with a fake guest.

## Deploy (GitHub Pages)

`.github/workflows/pages.yml` builds the app with `UNSLIDEV_BASE=/<repo>/`
on every push to `main` and deploys it to Pages. Pages cannot send COOP/COEP
headers, so `public/coi-sw.js`, a service worker registered at the app's base
by `src/coi.ts`, adds them to the document and its workers' scripts (the
first visit reloads once to go through it).

The workflow does not build the Slidev image. After `pnpm image`, run
`pnpm release-image` to upload it as a release, then commit the
`image/release.txt` it writes.

## Tests

The tests drive headless Chrome via Playwright (`channel: "chrome"`):

```sh
node test/ui.e2e.mjs          # editor UI against the mock guest (dev server on :5174)
node test/guest.e2e.mjs       # the guest runtime alone, via guest-test.html
node test/app.e2e.mjs         # the whole app against the real guest (dev server on :5173)
```

## Limits

- **The first start is slow (about 2 minutes).** Node, Vite, UnoCSS and
  Shiki run on an emulated aarch64 CPU. Later visits restore the saved VM.
- **The snapshot is large.** It takes about 900 MB of IndexedDB.
- **Only the default theme is available.** The guest has no network, so
  themes and addons must be baked into the image (`image/app/package.json`).
- **Preview pages are cross-origin isolated.** Cross-origin assets (web
  fonts, remote images) load only if they send CORS/CORP headers.

## License

MIT. `public/vm-sw.js`, `public/vm-ws.js` and `src/guest/{sw,preview,preview-ws,ws}.ts`
are adapted from unkernel's MIT-licensed page and SDK. The unkernel package
ships a GPL-2.0 Linux kernel and base system; the images contain Alpine,
Node.js and npm packages under their own licenses.
