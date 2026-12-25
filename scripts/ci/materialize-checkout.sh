#!/usr/bin/env bash
# Fill the working tree of a checkout made without file contents.
#
#   scripts/ci/materialize-checkout.sh [--skip <dir>]...
#
# Use it after actions/checkout with `filter: blob:none` and a sparse-checkout
# of this file only. For CI runners: on a developer clone of the site it would
# write 7 GB.
#
# Why. The repository is 7 GB (1.4 GB packed) and one git fetch gets it at
# ~20 MB/s, whatever the runner: 155 s of the 183 s of a checkout (run
# 51784895339), once in `prep` and once in every build leg. The limit is per
# connection, so the contents are asked over several at once.
#
#   --skip <dir>  a directory the job does not need from git, for example one it
#                 receives from another job. It stays out of the working tree.
#
# A failed chunk does not fail the job here: git asks for whatever is still
# missing while it writes the files, over one connection, and fails if it cannot.
set -euo pipefail

connections="${MATERIALIZE_CONNECTIONS:-8}"
skips=()
while [ $# -gt 0 ]; do
  case "$1" in
    --skip)
      skip="${2:-}"
      skip="${skip#/}"
      skip="${skip%/}"
      [ -n "$skip" ] || { echo "--skip needs a directory" >&2; exit 2; }
      [ "$(git cat-file -t "HEAD:$skip" 2>/dev/null)" = "tree" ] || { echo "--skip $skip: no such directory in HEAD" >&2; exit 2; }
      skips+=("$skip")
      shift 2
      ;;
    *) echo "usage: $0 [--skip <dir>]..." >&2; exit 2 ;;
  esac
done

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# No sizes here: `ls-tree -l` would fetch the blobs one by one to know them.
# Neighbours go to different chunks, so the large directories are spread evenly.
git -c core.quotePath=false ls-tree -r HEAD > "$work/tree"
awk -F '\t' -v skips="${skips[*]+"${skips[*]}"}" -v n="$connections" -v out="$work/chunk." '
  BEGIN { count = split(skips, skip, " ") }
  {
    split($1, meta, " ")
    if (meta[2] != "blob" || seen[meta[3]]) next
    for (i = 1; i <= count; i++) if (index($2, skip[i] "/") == 1) next
    seen[meta[3]] = 1
    print meta[3] > (out (total++ % n))
  }' "$work/tree"

started=$(date +%s)
pids=()
for chunk in "$work"/chunk.*; do
  [ -f "$chunk" ] || continue
  git -c fetch.negotiationAlgorithm=noop -c gc.auto=0 -c maintenance.auto=false \
    fetch --quiet --no-tags --no-write-fetch-head --recurse-submodules=no \
    --filter=blob:none --stdin origin < "$chunk" &
  pids+=("$!")
done
failed=0
for pid in ${pids[@]+"${pids[@]}"}; do wait "$pid" || failed=$((failed + 1)); done
fetched=$(date +%s)
[ "$failed" -eq 0 ] || echo "::warning::[materialize-checkout] $failed of ${#pids[@]} downloads failed: git asks again for what is missing"

if [ "${#skips[@]}" -eq 0 ]; then
  git sparse-checkout disable
else
  patterns=('/*')
  for skip in "${skips[@]}"; do patterns+=("!/$skip/"); done
  git sparse-checkout set --no-cone "${patterns[@]}"
fi
echo "[materialize-checkout] connections=${#pids[@]} download_s=$((fetched - started)) files_s=$(($(date +%s) - fetched)) skipped=${skips[*]+"${skips[*]}"}"
