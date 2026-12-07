#!/usr/bin/env bash
# Replace vendor/<source> with that source's upstream folder at an exact commit.
# Usage: scripts/vendor.sh <source> <40-char commit sha>
# <source> is a name under `sources` in sync/manifest.json; its `repo`, `path` ("" = whole repository) and
# `commit` (the current pin) come from there. Prints everything bump review needs from the current pin to <sha>:
# name-status, new blob ids (raw diff), and the full patch. The fetched clone is temporary, so this output is the
# only record; redirect it to a file for review.
set -euo pipefail

usage="usage: scripts/vendor.sh <source> <commit sha>"
source="${1:?$usage}"
sha="${2:?$usage}"
[[ "$source" =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]] || { echo "not a source name: $source" >&2; exit 2; }
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { echo "need a full 40-char commit sha" >&2; exit 2; }

root="$(cd "$(dirname "$0")/.." && pwd)"
read_field() { bun -e 'const s=require(process.argv[1]).sources?.[process.argv[2]]; if(!s){console.error("no source "+process.argv[2]+" in sync/manifest.json");process.exit(2)} console.log(s[process.argv[3]])' "$root/sync/manifest.json" "$source" "$1"; }
repo="$(read_field repo)"
path="$(read_field path)"
pin="$(read_field commit)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
spec=("${path:-.}")

git -C "$work" init -q
git -C "$work" remote add origin "$repo"
git -C "$work" fetch -q --depth 1 origin "$sha" "$pin"
mkdir -p "$work/tree"
git -C "$work" archive --format=tar "$sha" "${spec[@]}" | tar -x -C "$work/tree"
mkdir -p "$root/vendor/$source"
rsync -a --delete "$work/tree/${path:+$path/}" "$root/vendor/$source/"

echo "vendored $source ($repo ${path:-(whole repository)}) at $sha"
echo "upstream changes since pin $pin (review each against sources.$source in sync/manifest.json):"
git -C "$work" diff --name-status "$pin" "$sha" -- "${spec[@]}"
echo
echo "blob ids (:oldmode newmode oldblob newblob status path):"
git -C "$work" diff --raw --no-abbrev "$pin" "$sha" -- "${spec[@]}"
echo
echo "full upstream diff:"
git -C "$work" --no-pager diff "$pin" "$sha" -- "${spec[@]}"
