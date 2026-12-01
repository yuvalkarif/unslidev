# unslidev

An online [Slidev](https://github.com/slidevjs/slidev) editor that runs the
real Slidev dev server in your browser tab, inside a Linux kernel compiled to
WebAssembly by [unkernel](https://github.com/pithings/unkernel).

Try it at **https://yuvalkarif.github.io/unslidev/**. It needs Chrome or Edge
137 or later. The first slide shows about six seconds after the page opens,
plus a 68 MiB download on a first visit.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
  <img alt="The unslidev editor with the Files and Slides rail, the slides.md tab in CodeMirror, and the Slidev preview with its slide and click controls showing the cover slide" src="docs/screenshot-light.png">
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
  Alpine's `libstdc++` and `libgcc`, and `node_modules` for `@slidev/cli`
  and a few official themes. The host installs those modules from
  `image/app/package-lock.json` with
  `npm ci --os=linux --cpu=arm64 --libc=musl`. `image/patch.mjs` then trims
  Slidev's startup (twoslash off by default, the MCP server and Babel
  loaded on first use, no Vue devtools) and has Vite pre-bundle the page's
  dependencies. The build also deletes files nothing reads, such as source
  maps, docs, and unused builds. The guest mounts the image at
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
  `__slidev__.nav`. Slide actions (add, duplicate, move, hide, delete, drag to
  reorder, frontmatter and notes in the properties panel, the deck settings)
  rewrite whole slides in `src/ui/slideOps.ts` and reach `slides.md`'s editor
  as one undoable change, switching to its tab first if another file is open.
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
  under Node and runs Slidev on the sample deck, once per baked-in theme.
  Then it bakes Vite's optimized dependencies and Node's compile cache into
  `/app`. `image/manifest.mjs` records each image's size and hash, which the
  guest checks at boot, and the image's themes (`themes` in `manifest.json`).
- **Prebuilt guest.** `image/snapshot.mjs` then boots the finished image under
  Node with the browser guest's settings (4 CPUs, 2048 MiB, the sample deck)
  and loads the preview in headless Chrome three times, through a relay with
  Vite's HMR socket connected, as the editor does. It saves that VM as
  `slidev-<base>.snap.zst` (zstd, about 68 MiB), one per app base, since
  Slidev's `--base` is part of the running server: `slidev-root` for `/` and
  `slidev-unslidev` for `/unslidev/`. `manifest.json` lists them under
  `snapshots`. A first visit downloads the one for its base, decodes and
  checks it in a worker while it arrives (`src/guest/prebuilt-worker.ts`),
  and restores it instead of booting. The image is then read by range, about
  1 MiB for the first slide. A `.preview.pack` beside it fills the preview's
  cache with Vite's optimized dependencies. A snapshot that fails its checks,
  or that the kernel refuses, sends the page to a fresh boot.
- **Warm starts.** Once the preview loads, the page saves a snapshot of the VM
  to IndexedDB. On the next visit it checks the snapshot's size and a
  SHA-256 over every 8 MiB chunk of it, then restores it instead of booting
  and starting Slidev again. The snapshot is keyed on the images' SHA-256
  from `manifest.json`, not on their URLs or ETags, so a deploy doesn't
  throw it away. It also records the app's base: main and a PR preview share
  one saved guest, and each boots fresh over the other's.
- **Browser caches.** After the first start, the page checks each image
  against its SHA-256 and keeps it in the Cache API. The app's service
  worker, `public/coi-sw.js`, serves it from there with Range support, so
  later visits download nothing and skip the in-guest check. The page uses
  the cached image only after a one-byte request shows that the worker
  controlling it serves it. Main and its PR previews share these images, so
  a page drops only images that its own manifest doesn't list, that no
  page has used for 14 days, and that no running guest holds a Web Lock on.
  If a cached image disappears while a guest runs, the worker reads it from
  its network URL instead. The preview's service worker keeps Vite's
  immutable modules (`?v=<hash>`) in the Cache API too, so a restored guest
  serves most of the first slide's modules without a trip through the
  guest.

Measured in headless Chrome 151 on an 8-core Linux machine:

| | Slidev ready | First slide rendered |
|---|---|---|
| First visit, prebuilt guest | about 3.5 s | about 6.5 s |
| Later visits, snapshot restore | about 2.5 s | about 5.5 s |
| Fresh boot, without a prebuilt guest | about 31 s | about 123 s |

These are from a production build served from localhost, so the first
visit's 68 MiB download adds its time on a real connection: about 11 s at
50 Mbit/s. A page boots fresh when no prebuilt guest fits it: a PR preview
(another base), a browser without cross-origin isolation, or a second tab.

After that, an edit reaches the preview by HMR in 1 to 5 s.

## Edit with an agent

An MCP client on your machine, like Claude Code, Claude Desktop or Cursor,
can edit the deck open in your tab. Add the relay once:

```sh
claude mcp add unslidev -- npx -y unslidev-mcp
# from a clone, before it's on npm:
claude mcp add unslidev -- node /path/to/unslidev/mcp/server.ts
```

Then click **Connect agent** in the status bar. The relay is a stdio MCP
server that also listens on `127.0.0.1:7330`. The tab dials it (nothing can
connect to a browser tab), and each tool call goes from the client through
the relay to the tab:

```
claude ── stdio ── unslidev-mcp ── ws://localhost:7330/page ── tab ── editor, preview, VM
```

- **Tools.** `get_slidev_skill` (Slidev's own agent skill, vendored from
  slidevjs/slidev in `src/webmcp/slidev-skill/`, with notes on what differs
  here), `get_deck`, `get_slide`, `update_slide`, `insert_slide`,
  `move_slide`, `remove_slide`, `goto_slide`, `screenshot_slide`, `read_file`, `edit_file`,
  `write_file`, `delete_file`, `read_console` and `list_decks`. Edits to
  `slides.md` go through the editor, so each one is a single Ctrl+Z, and
  `delete_file` asks you in the page first. `screenshot_slide` draws the
  preview's slide to a PNG from its DOM (modern-screenshot, with the theme's
  fonts inlined), so the agent sees what you see without a screen-share prompt. Slidev's own MCP server
  (`/__mcp`) isn't forwarded: it writes `slides.md` in the VM, where an edit
  you haven't synced yet would overwrite it.
- **Several sessions.** Each MCP client starts its own relay. The first one
  holds the port and the others join it, so every session reaches every tab;
  when it exits, another takes the port over and the tabs reconnect.
- **Several tabs.** Each connected tab is listed by `list_decks`; tools take
  an optional `deck` (an id or part of the title) and default to the tab that
  connected last.
- **A remote dev machine.** The tab dials `localhost` on the machine with the
  browser. When the agent runs elsewhere, forward the port to it, like
  `ssh -L 7330:localhost:7330 <host>` or `coder port-forward <workspace>
  --tcp 7330:7330`. For another local port, open unslidev with
  `?agent=ws://localhost:<port>/page` (an https page can't open `ws://` to
  any other host).
- **Who can connect.** The relay listens on 127.0.0.1 only, takes tabs from
  unslidev's origin and localhost, and other relays only from clients that
  send no `Origin` (no web page). `UNSLIDEV_MCP_ORIGINS` adds origins and
  `UNSLIDEV_MCP_PORT` changes the port.

Pages in a browser with WebMCP (`document.modelContext`) also get the same
tools registered there, beside ui-sdk's `snapshot`, `query` and `act`.

## Run it locally

You need Node 24 or later, pnpm, and a browser with WebAssembly JSPI: Chrome
or Edge 137+, Firefox 153+, or Safari 27+.

```sh
pnpm install
pnpm assets          # downloads alpine.erofs from the unkernel release
pnpm image           # builds public/images/slidev.erofs, the prebuilt guests and manifest.json in about 17 min
pnpm snapshot        # rebuilds only the prebuilt guests and manifest.json, in about 9 min
pnpm dev             # http://localhost:5173
```

`pnpm image` needs `libzstd-dev`, `liblz4-dev`, `uuid-dev`, and autotools.
The prebuilt guests need the `zstd` CLI and Google Chrome. Run
`pnpm snapshot` after a change to the guest's boot (`SNAP_FORMAT`), the
sample deck or the unkernel version; the manifest drops a snapshot that no
longer matches. `UNSLIDEV_SNAPSHOT_BASES` picks the bases (default
`"/ /unslidev/"`).

`vite.config.ts` sends the COOP and COEP headers, so the page is
cross-origin isolated and the kernel can use several worker CPUs. Open
`/?mock` to run the UI against a fake guest.

## Deploy to GitHub Pages

`.github/workflows/pages.yml` builds `main` with `UNSLIDEV_BASE=/<repo>/` and
deploys it to Pages on every push. Pages can't send COOP and COEP headers.
`src/coi.ts` registers a service worker, `public/coi-sw.js`, that adds them to
the document and to its workers' scripts. The first visit reloads once to
pick up that worker. The same worker serves the cached disk images on every
host.

The workflow doesn't build the Slidev image. After `pnpm image`, run
`pnpm release-image` to upload the image, the manifest and the prebuilt
guests as a GitHub release, then commit the `image/release.txt` that it
writes. The release is named after the manifest's hash, so new snapshots get
a new one.

Each open pull request also gets a preview at `/<repo>/pr/<number>/`.
`.github/workflows/preview.yml` builds the PR, and `pages.yml` deploys it
next to `main`. A bot comment on the PR links the preview and shows whether
the build is running, failed, or live. Previews share `main`'s images unless
the PR changes `image/release.txt` or `package.json`. A preview has a base of
its own, so no prebuilt guest fits it and it boots fresh. PRs from forks get
no preview.

## Tests

`pnpm test` runs the unit tests (Vitest): the slide operations in
`src/ui/slideOps.ts`, the deck tools in `src/webmcp/` and the relay in `mcp/`. The other tests drive headless Chrome through
Playwright with `channel: "chrome"`.

```sh
node test/ui.e2e.mjs          # editor UI against the mock guest, dev server on :5174
node test/guest.e2e.mjs       # the guest runtime alone, through guest-test.html
node test/cache.e2e.mjs       # the disk, preview and snapshot caches, without a guest
node test/app.e2e.mjs         # the whole app against the real guest, dev server on :5173
node test/prebuilt.e2e.mjs    # the prebuilt guest: first visit, the saved guest after it, the fallback
node test/files.e2e.mjs       # project files against the real guest: <Foo/> from components/Foo.vue
node test/webmcp.e2e.mjs      # the deck tools in the page, against the mock guest, dev server on :5174
node test/agent.e2e.mjs       # Claude Code sessions edit the real guest through unslidev-mcp, dev server on :5173
```

## Limits

- **A fresh boot takes about 2 minutes.** Node, Vite, UnoCSS, and Shiki
  run on an emulated aarch64 CPU. A first visit restores the prebuilt guest
  instead and later visits the saved one, but a deck whose headmatter differs
  from the sample's makes Slidev restart its server after the restore.
- **The snapshot takes about 460 MiB of IndexedDB.**
- **Only the baked-in themes work:** default, apple-basic, bricks, seriph,
  and shibainu. The guest has no network, so themes and addons have to be
  baked into the image through `image/app/package.json`.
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
