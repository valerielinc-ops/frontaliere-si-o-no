#!/usr/bin/env bash
# THROWAWAY BENCH. pages.sh keep <locale> <out dir> | diff <locale> <run:variant A> <run:variant B> <out dir>
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; loc="$2"
if [ "$1" = keep ]; then
  mkdir -p "$3"
  node "$here/pages.mjs" list ".cache/incremental-manifest/$loc.jsonl" "/tmp/manifest-$loc.txt" > "$RUNNER_TEMP/keep.txt"
  tar -C dist --null -cf - -T "$RUNNER_TEMP/keep.txt" | zstd -q -T0 -5 --long=27 -o "$3/pages.tzst"
  cp ".cache/incremental-manifest/$loc.jsonl" "$3/build.jsonl"
  echo "[pages] kept $(tr -cd '\0' < "$RUNNER_TEMP/keep.txt" | wc -c) files, $(du -m "$3/pages.tzst" | cut -f1) MB"
  exit 0
fi
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
get() { gh run download "${1%%:*}" --name "$2-$loc-${1#*:}" --dir "$work/$3"; }
get "$3" pages a; get "$4" pages b; get "$3" variant-manifest ha; get "$4" variant-manifest hb
list=''; if get "$4" archive-build lb && [ -s "$work/lb/expired-archive-lists/$loc.txt" ]; then list="$work/lb/expired-archive-lists/$loc.txt"; fi
echo "== $loc $3 / $4"
node "$here/pages.mjs" diff "$work/a/build.jsonl" "$work/ha/manifest-$loc.txt" "$work/hb/manifest-$loc.txt" "$work/a/pages.tzst" "$work/b/pages.tzst" "$5/$loc" ${list:+"$list"}
