#!/usr/bin/env bash
# Upload public/images/slidev.erofs, manifest.json and the prebuilt snapshots
# it lists (their .snap.zst and .preview.pack, from `pnpm image` or
# `pnpm snapshot`) as a GitHub release named after the manifest's hash, and
# record that tag in image/release.txt, which the Pages workflow downloads
# from. The manifest has every file's SHA-256, so a new snapshot on the same
# image gets a new tag too. Commit image/release.txt afterwards.
set -euo pipefail
cd "$(dirname "$0")/.."
dir=public/images
img=$dir/slidev.erofs
man=$dir/manifest.json
[[ -f $img && -f $man ]] || { echo "run pnpm image first" >&2; exit 1; }
mapfile -t snaps < <(node -e 'for (const s of JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).snapshots ?? []) for (const f of [s.file, s.preview?.file]) if (f) console.log(f)' "$man")
for f in "${snaps[@]}"; do [[ -f $dir/$f ]] || { echo "$man lists $f, which is not in $dir: pnpm snapshot" >&2; exit 1; }; done
[[ ${#snaps[@]} -gt 0 ]] || echo "warning: $man lists no snapshots (pnpm snapshot): first visits will boot fresh" >&2
tag="image-$(sha256sum "$man" | cut -c1-12)"
if gh release view "$tag" >/dev/null 2>&1; then
	echo "release $tag exists"
else
	gh release create "$tag" "$img" "$man" "${snaps[@]/#/$dir/}" --title "Slidev image $tag" \
		--notes "The Slidev runtime image (image/build.sh) and its prebuilt snapshots (image/snapshot.mjs) the Pages deploy serves. slidev.erofs $(du -h "$img" | cut -f1), sha256 $(sha256sum "$img" | cut -d' ' -f1); snapshots: ${snaps[*]:-none}."
fi
echo "$tag" > image/release.txt
echo "image/release.txt -> $tag"
