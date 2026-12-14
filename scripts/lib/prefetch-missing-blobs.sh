#!/usr/bin/env bash
# prefetch-missing-blobs.sh <rev> <path> [<path>...]      (remote: $PREFETCH_REMOTE, default origin)
#
# Downloads, in ONE request, every blob of `<rev>:<path>` that a blobless clone does not have, plus the
# `.gitattributes` blobs of the directories above each path.
#
# Why: `git archive <rev> <path>` on a blobless checkout asks the promisor for what it lacks while it
# runs. Measured on a Cloud Run job (2026-12-14): 446-600 s and 1,5 GB of `.git` (15 pack) to extract
# 730 crawler slices that weigh 549 MB, and the same time even after the slices were all present,
# because archive also needs the `.gitattributes` of the parent directories and that one lazy fetch
# pulled the whole 1,4 GB again. Fetched together, the slices are 97 MB of `.git` in 80-103 s, and the
# archive that follows finds everything locally (5 s).
#
# Never fatal for the caller's correctness: if this fails, the archive still fetches on demand.
set -euo pipefail

rev="${1:?usage: prefetch-missing-blobs.sh <rev> <path> [<path>...]}"
shift
[ "$#" -gt 0 ] || { echo "usage: prefetch-missing-blobs.sh <rev> <path> [<path>...]" >&2; exit 2; }
remote="${PREFETCH_REMOTE:-origin}"

ids_file="$(mktemp "${TMPDIR:-/tmp}/prefetch-missing-blobs.XXXXXX")"
trap 'rm -f -- "$ids_file"' EXIT

missing_blob() { ! GIT_NO_LAZY_FETCH=1 git cat-file -e "$1" 2>/dev/null; }

for path in "$@"; do
  if GIT_NO_LAZY_FETCH=1 git cat-file -e "$rev:$path" 2>/dev/null; then
    GIT_NO_LAZY_FETCH=1 git rev-list --objects --missing=print "$rev:$path" | sed -n 's/^?//p' >> "$ids_file"
  else
    # The tree itself is not local (or the path is a blob we lack): the entry id comes from the parent tree.
    entry="$(GIT_NO_LAZY_FETCH=1 git ls-tree "$rev" -- "$path" 2>/dev/null | awk 'NR==1 && $2=="blob" {print $3}')"
    [ -z "$entry" ] || ! missing_blob "$entry" || echo "$entry" >> "$ids_file"
  fi
  # .gitattributes of the root and of every directory above the path: archive reads them.
  dir="$(dirname "$path")"
  while :; do
    attr_path=".gitattributes"; [ "$dir" = "." ] || attr_path="$dir/.gitattributes"
    attr="$(GIT_NO_LAZY_FETCH=1 git ls-tree "$rev" -- "$attr_path" 2>/dev/null | awk '$2=="blob" {print $3}')"
    if [ -n "$attr" ] && missing_blob "$attr"; then echo "$attr" >> "$ids_file"; fi
    [ "$dir" = "." ] && break
    dir="$(dirname "$dir")"
  done
done

sort -u -o "$ids_file" "$ids_file"
count="$(grep -c . "$ids_file" || true)"
if [ "$count" -eq 0 ]; then
  echo "prefetch-missing-blobs: 0 blobs missing under $*"
  exit 0
fi

started="$SECONDS"
# This is the command git itself runs for a batch of missing objects (visible with GIT_TRACE2_EVENT
# during a lazy fetch): the ids go to --stdin and `fetch.negotiationAlgorithm=noop` skips the
# negotiation, which would otherwise try to read the blob ids as commits ("bad revision"). `git
# fetch-pack` is NOT an option: it has no https transport ("protocol 'https' is not supported",
# seen on Cloud Run in C2, 2026-12-14; a file:// fixture hides it).
GIT_NO_LAZY_FETCH=1 git -c fetch.negotiationAlgorithm=noop fetch "$remote" \
  --no-tags --no-write-fetch-head --recurse-submodules=no --filter=blob:none --stdin < "$ids_file" > /dev/null
echo "prefetch-missing-blobs: $count blobs under $* fetched in one request in $((SECONDS - started))s"
