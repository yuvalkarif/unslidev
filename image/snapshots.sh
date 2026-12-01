#!/usr/bin/env bash
# The prebuilt warm guests (image/snapshot.mjs says what and how), one for
# each app base the editor is served under, from the images already in the
# out directory, then the manifest that lists them. image/build.sh runs it
# after it packs a new image; `pnpm snapshot` runs it alone, to refresh the
# snapshots (after a change to the guest's boot, the sample deck or unkernel)
# without the image build. One at a time: each VM takes 4 CPUs, and Chrome
# loads time out on a starved host.
#
#   image/snapshots.sh [out]                 (default public/images)
#   UNSLIDEV_SNAPSHOT_BASES="/ /unslidev/"   the default: local dev and the
#                                            GitHub Pages deploy (pages.yml's
#                                            UNSLIDEV_BASE); "" builds none
#
# Needs: node, the zstd CLI, Google Chrome (playwright's channel "chrome").
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/.." && pwd)"
out="${1:-$root/public/images}"
bases="${UNSLIDEV_SNAPSHOT_BASES-/ /unslidev/}"
command -v zstd >/dev/null || { echo "image/snapshots.sh needs the zstd CLI" >&2; exit 1; }
for base in $bases; do
	echo "== snapshot for $base" >&2
	node --experimental-wasm-jspi "$here/snapshot.mjs" --base "$base" --out "$out" >/dev/null
done
node "$here/manifest.mjs" "$out"
