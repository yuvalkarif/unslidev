#!/usr/bin/env bash
# Builds the Slidev runtime image that unslidev attaches to the unkernel guest:
# an erofs disk (zstd, the compressor unkernel's kernel decompresses) holding
#   /node   Node.js (unofficial-builds linux-arm64-musl)
#   /lib    libgcc_s and libstdc++ from Alpine (node's shared deps)
#   /app    package.json + node_modules with @slidev/cli for linux/arm64/musl
# The guest mounts it read-only at /opt/slidev (src/guest.ts).
#
#   image/build.sh            -> public/images/slidev.erofs
#
# Needs: node/npm, curl, tar, xz, a C toolchain + libzstd-dev/liblz4-dev/uuid-dev
# (for erofs-utils 1.9.4, built once into image/.build/erofs-utils).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/.." && pwd)"
build="$here/.build"
out="$root/public/images"
NODE_MAJOR="${NODE_MAJOR:-24}"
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
idx="$(curl -sSfL https://unofficial-builds.nodejs.org/download/release/index.json)"
ver="$(node -e 'const j=JSON.parse(process.argv[1]);const r=j.find(r=>r.version.startsWith("v"+process.argv[2]+".")&&r.files.includes("linux-arm64-musl"));console.log(r.version)' "$idx" "$NODE_MAJOR")"
tarball="$build/node-$ver-linux-arm64-musl.tar.xz"
[ -f "$tarball" ] || { echo "== node $ver" >&2; curl -sSfL -o "$tarball" "https://unofficial-builds.nodejs.org/download/release/$ver/node-$ver-linux-arm64-musl.tar.xz"; }

# 3. Alpine's libgcc and libstdc++ (aarch64).
apkdir="$build/apk-$ALPINE" && mkdir -p "$apkdir"
[ -f "$apkdir/APKINDEX" ] || curl -sSfL "https://dl-cdn.alpinelinux.org/alpine/$ALPINE/main/aarch64/APKINDEX.tar.gz" | tar xz -C "$apkdir" APKINDEX
for p in libgcc libstdc++; do
	v="$(awk -v p="$p" '/^P:/{n=substr($0,3)} /^V:/{if(n==p)print substr($0,3)}' "$apkdir/APKINDEX")"
	[ -f "$apkdir/$p-$v.apk" ] || curl -sSfL -o "$apkdir/$p-$v.apk" "https://dl-cdn.alpinelinux.org/alpine/$ALPINE/main/aarch64/$p-$v.apk"
done

# 4. Slidev's node_modules for the guest's platform.
app="$build/app"
mkdir -p "$app"
cp "$here/app/package.json" "$app/package.json"
[ -f "$here/app/package-lock.json" ] && cp "$here/app/package-lock.json" "$app/package-lock.json"
echo "== npm install (linux/arm64/musl)" >&2
(cd "$app" && npm install --os=linux --cpu=arm64 --libc=musl --no-audit --no-fund --ignore-scripts --omit=dev >&2)
cp "$app/package-lock.json" "$here/app/package-lock.json"

# 5. Stage and pack.
stage="$build/root"
rm -rf "$stage" && mkdir -p "$stage/node" "$stage/lib"
tar xJf "$tarball" -C "$stage/node" --strip-components=1
rm -rf "$stage/node/include" "$stage/node/share" "$stage/node/lib/node_modules/corepack"
for a in "$apkdir"/*.apk; do tar xzf "$a" -C "$stage" usr/lib 2>/dev/null || true; done
mv "$stage"/usr/lib/* "$stage/lib/" && rm -rf "$stage/usr"
cp -a "$app" "$stage/app"
rm -rf "$stage/app/node_modules/.package-lock.json"
echo "== mkfs.erofs" >&2
rm -f "$out/slidev.erofs"
"$mkfs" --quiet -zzstd,level=15 -C131072 -Efragments --all-root -T0 -L slidev "$out/slidev.erofs" "$stage"
ls -la "$out/slidev.erofs" >&2
