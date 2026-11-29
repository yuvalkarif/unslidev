# unslidev

An online [Slidev](https://github.com/slidevjs/slidev) editor that runs the
real Slidev dev server in your browser tab, inside a Linux kernel compiled to
WebAssembly by [unkernel](https://github.com/pithings/unkernel).

Try it at **https://yuvalkarif.github.io/unslidev/**. It needs Chrome or Edge
137 or later, and the first start takes about two minutes.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
  <img alt="The unslidev editor with the slide list, slides.md in CodeMirror, and the Slidev preview showing the cover slide" src="docs/screenshot-light.png">
</picture>

There is no backend. The page boots Alpine Linux in a Web Worker, mounts a
disk image with Node.js and `@slidev/cli`, and runs `slidev dev` in the VM.
The preview pane shows that dev server. Vite's hot reload, Slidev's layouts,
`v-click`, and Shiki highlighting all behave as they do on your laptop.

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

- **Kernel and distro.** The `unkernel` SDK boots its kernel with the Alpine
  image from the unkernel GitHub release, `public/images/alpine.erofs`. The VM
  has no network.
- **Slidev image.** `image/build.sh` builds `public/images/slidev.erofs`, a
  zstd-compressed erofs image. It holds Node.js for `linux-arm64-musl`,
  Alpine's `libstdc++` and `libgcc`, and `node_modules` for `@slidev/cli`.
  The host installs those modules with
  `npm --os=linux --cpu=arm64 --libc=musl`. The guest mounts the image at
  `/opt/slidev`, with an overlay at `/work` that holds `slides.md`.
- **Preview relay.** Slidev runs with `--base /vm/<vmId>/3030/`. A service
  worker, `public/vm-sw.js`, answers that path by asking the page, and the
  page calls `vm.fetch()` on the guest's port 3030. Vite's HMR WebSocket goes
  through a shim, `public/vm-ws.js`, and `vm.connect()`. Both files come from
  unkernel's own guest preview, under its MIT license.
- **Editing.** The page debounces each edit and writes it to its file under
  `/work` in the guest through a temp file and a rename, run in the guest so
  that Slidev's watcher gets inotify events. Slidev then hot-updates the
  preview. The page splits the outline with Slidev's own slide rules.
  Clicking a slide or moving the cursor moves the deck through
  `__slidev__.nav`.
- **Project files.** The whole project, from `slides.md` to `components/`,
  `layouts/`, `styles/`, `setup/`, `public/` and `uno.config.ts`, lives in the
  page's IndexedDB (`unslidev-projects`, `src/project/store.ts`), apart from
  the VM snapshot, so it survives image upgrades and dropped snapshots. On
  every start and restore the guest hashes `/work`, and the page pushes the
  files that differ in one `tar` and deletes the ones the project no longer
  has. Changes made inside the guest, by Slidev's side editor or the
  terminal, come back through `inotifyd`: the guest hashes the paths it
  names and any file whose inode, size or times moved, and falls back to
  polling if `inotifyd` exits. The page's writes, deletes, renames and
  syncs reach the guest one at a time, in order. Projects export and import as
  zip, and import from a GitHub repository, folder or gist; the page
  fetches them, since the VM has no network. A zip is checked against its
  central directory (entry count, sizes, CRCs) before it's offered. An
  import goes to the guest first, which checks for symbolic links and files
  in the way before deleting anything; the store takes it only after that,
  and a Save retries a replacement the store refused. Without IndexedDB,
  only `slides.md` is kept (in localStorage), and Save says so.
- **Terminal.** The bottom panel has a shell on a pty in `/work`. Once it
  has been opened, the page stops saving the VM as the warm snapshot.
  Edits to `setup/` or a Vite or UnoCSS config make Slidev restart its
  server, and the preview says so. **Restart Slidev** does it by hand.
- **Warm image.** At build time, `image/warm.mjs` boots the image in unkernel
  under Node, runs Slidev on the sample deck, and bakes Vite's optimized
  dependencies and Node's compile cache into `/app`. `image/manifest.mjs`
  records each image's size and hash, and the guest checks them at boot.
- **Warm starts.** Once the preview loads, the page saves a snapshot of the VM
  to IndexedDB. On the next visit it checks the snapshot's size and SHA-256,
  then restores it instead of booting and starting Slidev again.

Measured in headless Chrome 151 on an 8-core Linux machine:

| | Slidev ready | First slide rendered |
|---|---|---|
| First visit, fresh boot | about 50 s | about 140 s |
| Later visits, snapshot restore | about 5 s | about 10 s |

After that, an edit reaches the preview by HMR in 1 to 5 s.

## Run it locally

You need Node 24 or later, pnpm, and a browser with WebAssembly JSPI: Chrome
or Edge 137+, Firefox 153+, or Safari 27+.

```sh
pnpm install
pnpm assets          # downloads alpine.erofs from the unkernel release
pnpm image           # builds public/images/slidev.erofs and manifest.json in about 8 min
pnpm dev             # http://localhost:5173
```

`pnpm image` needs `libzstd-dev`, `liblz4-dev`, `uuid-dev`, and autotools.

`vite.config.ts` sends the COOP and COEP headers, so the page is
cross-origin isolated and the kernel can use several worker CPUs. Open
`/?mock` to run the UI against a fake guest.

## Deploy to GitHub Pages

`.github/workflows/pages.yml` builds `main` with `UNSLIDEV_BASE=/<repo>/` and
deploys it to Pages on every push. Pages can't send COOP and COEP headers.
`src/coi.ts` registers a service worker, `public/coi-sw.js`, that adds them to
the document and to its workers' scripts. The first visit reloads once to
pick up that worker.

The workflow doesn't build the Slidev image. After `pnpm image`, run
`pnpm release-image` to upload the image as a GitHub release, then commit the
`image/release.txt` that it writes.

Each open pull request also gets a preview at `/<repo>/pr/<number>/`.
`.github/workflows/preview.yml` builds the PR, and `pages.yml` deploys it
next to `main`. A bot comment on the PR links the preview and shows whether
the build is running, failed, or live. Previews share `main`'s images unless
the PR changes `image/release.txt` or `package.json`. PRs from forks get no
preview.

## Tests

The tests drive headless Chrome through Playwright with `channel: "chrome"`.

```sh
node test/ui.e2e.mjs          # editor UI against the mock guest, dev server on :5174
node test/guest.e2e.mjs       # the guest runtime alone, through guest-test.html
node test/app.e2e.mjs         # the whole app against the real guest, dev server on :5173
node test/files.e2e.mjs       # project files against the real guest: <Foo/> from components/Foo.vue
```

## Limits

- **The first start takes about 2 minutes.** Node, Vite, UnoCSS, and Shiki
  run on an emulated aarch64 CPU. Later visits restore the saved VM.
- **The snapshot takes about 900 MB of IndexedDB.**
- **Only the default theme works.** The guest has no network, so themes and
  addons have to be baked into the image through `image/app/package.json`.
- **Imported code runs in this page.** A project's Vue components and setup
  code run same-origin with the editor, so import only projects you trust.
  The editor asks before it imports anything.
- **Preview pages are cross-origin isolated.** A cross-origin asset, such as
  a web font or a remote image, loads only if its server sends CORS or CORP
  headers.

## License

MIT. `public/vm-sw.js`, `public/vm-ws.js`, and
`src/guest/{sw,preview,preview-ws,ws}.ts` come from unkernel's MIT-licensed
page and SDK. The unkernel package ships a GPL-2.0 Linux kernel and base
system. The images contain Alpine, Node.js, and npm packages under their own
licenses.
