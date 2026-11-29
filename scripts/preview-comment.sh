#!/usr/bin/env bash
# Create or edit the one preview comment on a PR (.github/workflows/preview.yml,
# pages.yml). Usage: preview-comment.sh <pr> <text>. Needs GH_TOKEN and REPO.
set -euo pipefail
pr=$1 text=$2
marker="<!-- pages-preview -->"
body="$marker
$text"
id=$(gh api --paginate "repos/$REPO/issues/$pr/comments" -q ".[] | select(.body | startswith(\"$marker\")) | .id" | head -1)
if [ -z "$id" ]; then
	gh api "repos/$REPO/issues/$pr/comments" -f body="$body" > /dev/null
elif [ "$(gh api "repos/$REPO/issues/comments/$id" -q .body)" != "$body" ]; then
	gh api -X PATCH "repos/$REPO/issues/comments/$id" -f body="$body" > /dev/null
fi
