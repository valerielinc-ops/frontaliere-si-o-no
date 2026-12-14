#!/usr/bin/env bash
# prefetch-missing-blobs.sh <rev> <path> [remote]
#
# Downloads, in ONE request, every blob of `<rev>:<path>` that a blobless clone does not have.
#
# Why: `git archive <rev> <path>` on a blobless checkout asks the promisor for each missing blob
# on its own, one pack per blob: 729 crawler slices took 446 s on a Cloud Run job (2026-12-14),
# and the 729 packs and loose objects left the checkout in a state where the next
# `git fetch --depth=2000` of the group finalizer ran past its 30 s cap. The ids are listed
# first (metadata only, no lazy fetch) and fetched together with one `git fetch-pack --stdin`, so the
# archive that follows finds everything locally.
#
# Never fatal for the caller's correctness: if this fails, the archive still fetches on demand.
set -euo pipefail

rev="${1:?usage: prefetch-missing-blobs.sh <rev> <path> [remote]}"
path="${2:?usage: prefetch-missing-blobs.sh <rev> <path> [remote]}"
remote="${3:-origin}"

if ! GIT_NO_LAZY_FETCH=1 git cat-file -e "$rev:$path" 2>/dev/null; then
  echo "prefetch-missing-blobs: $rev:$path is not in the local object store; nothing to prefetch"
  exit 0
fi

ids_file="$(mktemp "${TMPDIR:-/tmp}/prefetch-missing-blobs.XXXXXX")"
trap 'rm -f -- "$ids_file"' EXIT
GIT_NO_LAZY_FETCH=1 git rev-list --objects --missing=print "$rev:$path" | sed -n 's/^?//p' > "$ids_file"
count="$(grep -c . "$ids_file" || true)"
if [ "$count" -eq 0 ]; then
  echo "prefetch-missing-blobs: 0 blobs missing under $path"
  exit 0
fi

started="$SECONDS"
# `git fetch <remote> <blob id>` cannot be used: its connectivity check expects commits ("bad revision",
# "did not send all necessary objects"). fetch-pack takes the ids as wants and writes one pack.
url="$(git remote get-url "$remote")"
git fetch-pack --stdin --no-progress "$url" < "$ids_file" > /dev/null
echo "prefetch-missing-blobs: $count blobs under $path fetched in one request in $((SECONDS - started))s"
