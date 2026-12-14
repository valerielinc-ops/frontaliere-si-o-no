#!/usr/bin/env bash
# extract-tree-paths.sh <rev> <dest> <path> [<path>...]
#
# Writes the files of `<rev>` under each <path> into <dest>, keeping their paths: the replacement of
# `git archive --format=tar <rev> <path> | tar -xf - -C <dest>` for the ownership view of the crawler
# commit. On a blobless checkout (Cloud Run, 2026-12-14) `git archive` walks and fetches blobs far
# outside the pathspec, one lazy fetch at a time: `.agents/skills/...`, in tree order, 1,4 GB and
# 446-600 s even with the 730 requested slices already local. Reading the blobs of the listed
# paths only takes 3 s for the same 730 files (549 MB).
#
# Only regular files are written (the ownership view reads JSON slices). A blob that is not local is
# fetched on demand by `git cat-file`; prefetch-missing-blobs.sh normally has made them local.
set -euo pipefail

rev="${1:?usage: extract-tree-paths.sh <rev> <dest> <path> [<path>...]}"
dest="${2:?usage: extract-tree-paths.sh <rev> <dest> <path> [<path>...]}"
shift 2
[ "$#" -gt 0 ] || { echo "usage: extract-tree-paths.sh <rev> <dest> <path> [<path>...]" >&2; exit 2; }

mkdir -p "$dest"
written=0
while IFS= read -r -d '' record; do
  meta="${record%%$'\t'*}"
  file="${record#*$'\t'}"
  read -r mode type oid <<< "$meta"
  [ "$type" = blob ] && [ "$mode" != 120000 ] || continue
  mkdir -p "$dest/$(dirname "$file")"
  git cat-file blob "$oid" > "$dest/$file"
  written=$((written + 1))
done < <(git ls-tree -r -z "$rev" -- "$@")
echo "extract-tree-paths: $written files from $rev written under $dest"
