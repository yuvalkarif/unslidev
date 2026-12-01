#!/usr/bin/env bash
# Builds the Slidev runtime image that unslidev attaches to the unkernel guest:
# an erofs disk (zstd, the compressor unkernel's kernel decompresses) holding
#   /node   Node.js (unofficial-builds linux-arm64-musl)
#   /lib    libgcc_s and libstdc++ from Alpine (node's shared deps)
#   /app    package.json + node_modules (npm ci) with @slidev/cli and a few official
#           themes for linux/arm64/musl, patched (image/patch.mjs) and
#           trimmed (step 5)
# The guest mounts it read-only at /opt/slidev (src/guest/index.ts), with
# /app as the lower layer of its writable /work. A warm-up run bakes Vite's
# optimized deps and Node's compile cache into /app (step 6). Then the
# prebuilt warm guests, snapshots a first visit restores (step 8).
#
#   image/build.sh            -> public/images/slidev.erofs, manifest.json, and
#                                slidev-<base>.{snap.zst,preview.pack,snap.json}
#   SKIP_WARM=1 image/build.sh   (no warm-up run)
#   UNSLIDEV_SNAPSHOT_BASES="" image/build.sh   (no snapshots; image/snapshots.sh)
#
# Needs: node/npm, curl, tar, xz, a C toolchain + libzstd-dev/liblz4-dev/uuid-dev
# (for erofs-utils 1.9.4, built once into image/.build/erofs-utils); for the
# snapshots, the zstd CLI and Google Chrome (playwright's channel "chrome").
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/.." && pwd)"
build="$here/.build"
out="${OUT:-$root/public/images}"   # OUT=dir: build elsewhere (e.g. to try it beside the served one)
distro="$root/public/images/alpine.erofs"
# Node.js for the guest, pinned (unofficial-builds linux-arm64-musl), and its tarball's SHA-256.
NODE_VERSION=v24.22.3
NODE_SHA256=8f4a3003252ea38c48465ebffd61432f7e4f34e4574c4edd6d07fe4293ae00b0
ALPINE="${ALPINE:-v3.24}"
EROFS_UTILS_VERSION=1.9.4
mkdir -p "$build" "$out"

# 1. erofs-utils with zstd (distro mkfs.erofs is often too old for zstd).
mkfs="$build/erofs-utils/mkfs/mkfs.erofs"
if [ ! -x "$mkfs" ]; then
	echo "== building erofs-utils $EROFS_UTILS_VERSION" >&2
	rm -rf "$build/erofs-utils" && mkdir -p "$build/erofs-utils"
	curl -sSfL "https://git.kernel.org/pub/scm/linux/kernel/git/xiang/erofs-utils.git/snapshot/erofs-utils-$EROFS_UTILS_VERSION.tar.gz" \
		| tar xz -C "$build/erofs-utils" --strip-components=1
	(cd "$build/erofs-utils" && ./autogen.sh >/dev/null && ./configure --enable-lz4 --with-libzstd --disable-fuse >/dev/null && make -j"$(nproc)" >/dev/null)
fi

# 2. Node.js for arm64 musl.
tarball="$build/node-$NODE_VERSION-linux-arm64-musl.tar.xz"
[ -f "$tarball" ] || { echo "== node $NODE_VERSION" >&2; curl -sSfL -o "$tarball.part" "https://unofficial-builds.nodejs.org/download/release/$NODE_VERSION/node-$NODE_VERSION-linux-arm64-musl.tar.xz" && mv "$tarball.part" "$tarball"; }
echo "$NODE_SHA256  $tarball" | sha256sum -c --quiet - || { echo "$tarball: SHA-256 mismatch" >&2; exit 1; }

# 3. Alpine's libgcc and libstdc++ (aarch64).
apkdir="$build/apk-$ALPINE" && mkdir -p "$apkdir"
[ -f "$apkdir/APKINDEX" ] || curl -sSfL "https://dl-cdn.alpinelinux.org/alpine/$ALPINE/main/aarch64/APKINDEX.tar.gz" | tar xz -C "$apkdir" APKINDEX
for p in libgcc libstdc++; do
	v="$(awk -v p="$p" '/^P:/{n=substr($0,3)} /^V:/{if(n==p)print substr($0,3)}' "$apkdir/APKINDEX")"
	[ -f "$apkdir/$p-$v.apk" ] || curl -sSfL -o "$apkdir/$p-$v.apk" "https://dl-cdn.alpinelinux.org/alpine/$ALPINE/main/aarch64/$p-$v.apk"
done

# 4. Slidev's node_modules for the guest's platform, exactly as image/app's
#    lockfile says (npm ci, in a fresh directory). The lockfile is generated
#    with the linux/arm64/musl flags below, and its URLs are on
#    registry.npmjs.org (npm fetches them from the configured registry). To
#    change a version: edit image/app/package.json, then in image/app run
#      npm install --package-lock-only --os=linux --cpu=arm64 --libc=musl --omit=dev
#    and check that no "resolved" URL points at another registry.
lock="$here/app/package-lock.json"
if bad="$(grep -o '"resolved": "[^"]*"' "$lock" | grep -v '"https://registry.npmjs.org/' | head -3)" && [ -n "$bad" ]; then
	echo "$lock: resolved URLs off registry.npmjs.org:" >&2; echo "$bad" >&2; exit 1
fi
app="$build/app"
rm -rf "$app" && mkdir -p "$app"
cp "$here/app/package.json" "$lock" "$app/"
echo "== npm ci (linux/arm64/musl)" >&2
(cd "$app" && npm ci --os=linux --cpu=arm64 --libc=musl --no-audit --no-fund --ignore-scripts --omit=dev >&2)

# 5. Stage and pack.
stage="$build/root"
rm -rf "$stage" && mkdir -p "$stage/node" "$stage/lib"
tar xJf "$tarball" -C "$stage/node" --strip-components=1
rm -rf "$stage/node/include" "$stage/node/share" "$stage/node/lib/node_modules/corepack"
for a in "$apkdir"/*.apk; do tar xzf "$a" -C "$stage" usr/lib 2>/dev/null || true; done
mv "$stage"/usr/lib/* "$stage/lib/" && rm -rf "$stage/usr"
cp -a "$app" "$stage/app"
rm -rf "$stage/app/node_modules/.package-lock.json"

# 5a. Patch Slidev's defaults and startup (image/patch.mjs says what and why).
#     On the staged copy: npm install would not undo a patch in $app.
node "$here/patch.mjs" "$stage/app"

# 5b. Trim what nothing in the guest reads: source maps, Markdown, and the
#     builds Slidev does not load. Kept on purpose: monaco-editor's esm/ (the
#     build Slidev imports), mermaid's esm and core builds, pdf-lib's es/ and
#     cjs/ (the /export page), and every type declaration. A deck's code can
#     import any installed package, and both twoslash and Monaco's type
#     loader (monacoTypesSource: "local", which follows each package's
#     dependencies) read its .d.ts files and its dependencies' from
#     node_modules. They add about 2 MB to the packed image. Markdown under
#     @slidev/ stays: the CLI copies template.md, and themes ship example.md.
nm="$stage/app/node_modules"
before="$(du -sm "$nm" | cut -f1)"
find "$nm" -type f -name '*.map' -delete
find "$nm" -type f -iname '*.md' ! -path "$nm/@slidev/*" -delete
rm -rf "$nm/monaco-editor/dev" "$nm/monaco-editor/min" \
	"$nm/mermaid/dist/mermaid.js" "$nm/mermaid/dist/mermaid.min.js" "$nm/mermaid/dist/mermaid.esm.min.mjs" "$nm/mermaid/dist/chunks/mermaid.esm.min" \
	"$nm/pdf-lib/dist" "$nm/pdf-lib/src" "$nm/pdf-lib/ts3.4" \
	"$nm/typescript/lib/_tsc.js" "$nm/typescript/lib/_tsserver.js" "$nm/typescript/lib/_typingsInstaller.js" \
	"$nm/typescript/lib/tsserver.js" "$nm/typescript/lib/typingsInstaller.js" "$nm/typescript/lib/watchGuard.js"
find "$nm/typescript/lib" -mindepth 1 -maxdepth 1 -type d -exec rm -rf {} +   # its message translations
# monaco-editor's CommonJS entry (main, exports' require) was min/, removed above.
node -e 'const f=process.argv[1],p=JSON.parse(require("fs").readFileSync(f,"utf8"));if(!p.main?.startsWith("./min/")||!p.exports["."].require?.startsWith("./min/"))throw new Error(f+": main or require no longer in min/");delete p.main;delete p.exports["."].require;require("fs").writeFileSync(f,JSON.stringify(p,null,2)+"\n")' "$nm/monaco-editor/package.json"
echo "== trimmed node_modules: $before MB -> $(du -sm "$nm" | cut -f1) MB" >&2
pack() { rm -f "$2"; "$mkfs" --quiet -zzstd,level=15 -C131072 -Efragments --all-root -T0 -L slidev "$2" "$1"; }

# 6. Warm-up (SKIP_WARM=1 leaves it out): boot the image in unkernel under Node,
#    run Slidev on the editor's sample deck and crawl its page (image/warm.mjs),
#    then bake what that run wrote into /app: Vite's optimized deps
#    (node_modules/.vite) and Node's compile cache (.cache/node, the guest's
#    NODE_COMPILE_CACHE). The first start in the browser then skips the
#    dependency scan and bundling, and compiles less JavaScript.
if [ "${SKIP_WARM:-}" != 1 ]; then
	[ -f "$distro" ] || { echo "public/images/alpine.erofs is missing: pnpm assets" >&2; exit 1; }
	echo "== warm-up run in unkernel" >&2
	pack "$stage" "$build/slidev-cold.erofs"
	rm -f "$build/warm.tar"
	node --experimental-wasm-jspi "$here/warm.mjs" "$build/slidev-cold.erofs" "$distro" "$root/src/ui/sample.md" "$build/warm.tar"
	tar -xf "$build/warm.tar" -C "$stage/app"
	rm -f "$build/slidev-cold.erofs"
fi

echo "== mkfs.erofs" >&2
pack "$stage" "$build/slidev.erofs.new"
ls -la "$build/slidev.erofs.new" >&2

# 7. In place at once (a renamed file: a server never sends half of one), then
#    the manifest the guest checks the disk bytes against (size, MD5, SHA-256).
[ "$out" = "$root/public/images" ] || cp -f "$distro" "$out/alpine.erofs"
mv -f "$build/slidev.erofs.new" "$out/slidev.erofs"
node "$here/manifest.mjs" "$out"

# 8. The prebuilt warm guests, one per app base (image/snapshots.sh, which
#    writes the manifest again with them). The one above drops the snapshots of
#    the previous image, so a failure here leaves none rather than stale ones.
"$here/snapshots.sh" "$out"
