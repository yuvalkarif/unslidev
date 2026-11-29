#!/usr/bin/env bash
# Upload public/images/slidev.erofs and manifest.json (from `pnpm image`) as
# a GitHub release named after the image's hash, and record that tag in
# image/release.txt, which the Pages workflow downloads from. Commit
# image/release.txt afterwards.
set -euo pipefail
cd "$(dirname "$0")/.."
img=public/images/slidev.erofs
man=public/images/manifest.json
[[ -f $img && -f $man ]] || { echo "run pnpm image first" >&2; exit 1; }
tag="image-$(sha256sum "$img" | cut -c1-12)"
if gh release view "$tag" >/dev/null 2>&1; then
	echo "release $tag exists"
else
	gh release create "$tag" "$img" "$man" --title "Slidev image $tag" \
		--notes "The Slidev runtime image (image/build.sh) the Pages deploy serves. $(du -h "$img" | cut -f1), sha256 $(sha256sum "$img" | cut -d' ' -f1)."
fi
echo "$tag" > image/release.txt
echo "image/release.txt -> $tag"
