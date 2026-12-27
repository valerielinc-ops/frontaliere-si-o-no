#!/usr/bin/env bash
# extract-tree-paths.sh <rev> <dest> <path> [<path>...]
#
# Writes the files of `<rev>` under each <path> into <dest>, keeping their paths: the replacement of
# `git archive --format=tar <rev> <path> | tar -xf - -C <dest>` for the ownership view of the crawler
# commit. On a blobless checkout (Cloud Run, 2026-12-14) `git archive` walks and fetches blobs far
# outside the pathspec, one lazy fetch at a time: `.agents/skills/...`, in tree order, 1,4 GB and
# 446-600 s even with the 730 requested slices already local. Reading the blobs of the listed
# paths takes a few seconds for the same 730 files (549 MB).
#
# FAIL CLOSED: the ownership view is a guard, so a view that is partial or hides an owner must not be
# accepted. The helper exits non-zero (and the caller refuses the view) when
#   - `git ls-tree` fails, even after partial output (the listing is completed and checked first);
#   - a selected entry is not a regular file (a symlink, mode 120000, which `git archive` used to
#     extract, or a submodule): it cannot be read as a slice;
#   - a blob cannot be read, or the number of files written differs from the number listed.
# A blob that is not local is fetched on demand by `git cat-file`; prefetch-missing-blobs.sh normally
# has made them local.
set -euo pipefail

rev="${1:?usage: extract-tree-paths.sh <rev> <dest> <path> [<path>...]}"
dest="${2:?usage: extract-tree-paths.sh <rev> <dest> <path> [<path>...]}"
shift 2
[ "$#" -gt 0 ] || { echo "usage: extract-tree-paths.sh <rev> <dest> <path> [<path>...]" >&2; exit 2; }

listing="$(mktemp "${TMPDIR:-/tmp}/extract-tree-paths.XXXXXX")"
trap 'rm -f -- "$listing"' EXIT
# Not a process substitution: its exit status would be lost and a failed scan would look like an empty view.
if ! git ls-tree -r -z "$rev" -- "$@" > "$listing"; then
  echo "extract-tree-paths: git ls-tree failed for $rev: ownership view refused" >&2
  exit 3
fi

mkdir -p "$dest"
listed=0
written=0
while IFS= read -r -d '' -u 9 record; do
  meta="${record%%$'\t'*}"
  file="${record#*$'\t'}"
  read -r mode type oid <<< "$meta"
  listed=$((listed + 1))
  if [ "$type" != blob ] || [ "$mode" = 120000 ]; then
    echo "extract-tree-paths: $file is not a regular file in $rev (mode $mode, type $type): ownership view refused" >&2
    exit 4
  fi
  mkdir -p "$dest/$(dirname "$file")"
  git cat-file blob "$oid" > "$dest/$file"
  written=$((written + 1))
done 9< "$listing"

if [ "$written" -ne "$listed" ]; then
  echo "extract-tree-paths: $written files written out of $listed listed: ownership view refused" >&2
  exit 5
fi
echo "extract-tree-paths: $written files from $rev written under $dest"
