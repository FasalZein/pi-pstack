#!/usr/bin/env bash
# Replace vendor/pstack with cursor/plugins pstack/ at an exact commit.
# Usage: scripts/vendor.sh <40-char commit sha>
# Prints everything bump review needs from the current pin to <sha>: name-status,
# new blob ids (raw diff), and the full patch. The fetched clone is temporary, so
# this output is the only record; redirect it to a file for review.
set -euo pipefail

sha="${1:?usage: scripts/vendor.sh <commit sha>}"
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { echo "need a full 40-char commit sha" >&2; exit 2; }

root="$(cd "$(dirname "$0")/.." && pwd)"
pin="$(bun -e 'console.log(require(process.argv[1]).upstream.commit)' "$root/sync/manifest.json")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

git -C "$work" init -q
git -C "$work" remote add origin https://github.com/cursor/plugins
git -C "$work" fetch -q --depth 1 origin "$sha" "$pin"
git -C "$work" archive --format=tar "$sha" pstack | tar -x -C "$work"
mkdir -p "$root/vendor/pstack"
rsync -a --delete "$work/pstack/" "$root/vendor/pstack/"

echo "vendored pstack/ at $sha"
echo "upstream changes since pin $pin (review each against sync/manifest.json):"
git -C "$work" diff --name-status "$pin" "$sha" -- pstack
echo
echo "blob ids (:oldmode newmode oldblob newblob status path):"
git -C "$work" diff --raw --no-abbrev "$pin" "$sha" -- pstack
echo
echo "full upstream diff:"
git -C "$work" --no-pager diff "$pin" "$sha" -- pstack
