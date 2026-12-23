#!/usr/bin/env bash
# Hand the hreflang pre-pass of a non-IT build leg to deploy-publish.yml.
#
#   scripts/ci/hreflang-prepass-handoff.sh <dist> <locale> <cache-dir> <out-dir>
#
# The publish leg finalizes the same pages the pre-pass has already read. With
# its page list and manifest it reads only the pages that carry hreflang, not
# the whole locale tree a second time (fr: 756 s in publish 51237937008).
#
# The list is true only for the tree the pre-pass read, so it is handed over
# only if that tree is the one being packed. <cache-dir>/prepass-start is
# touched before the pre-pass starts: a file written, replaced or renamed later
# has a newer ctime, and a directory that gained or lost an entry has one too.
# Unlike mtime, ctime cannot be set back by cp -p, tar or touch.
#
# Any doubt means no handoff: the publisher then scans dist, as it did before
# this file existed. That is why this script never fails the pack step.
set -uo pipefail

[ $# -eq 4 ] || { echo "usage: $0 <dist> <locale> <cache-dir> <out-dir>" >&2; exit 2; }
dist="$1" locale="$2" cache_dir="$3" out_dir="$4"

skip() {
  rm -rf "$out_dir"
  echo "::warning title=hreflang prepass not handed over (${locale})::$1; the publisher will scan dist"
  exit 0
}

rm -rf "$out_dir"
for file in prepass-start "$locale.pages.jsonl" "$locale.json"; do
  [ -f "$cache_dir/$file" ] || skip "$cache_dir/$file is missing"
done

paths=("$dist/$locale")
[ ! -e "$dist/$locale.html" ] || paths+=("$dist/$locale.html")
changed="$(find "${paths[@]}" -cnewer "$cache_dir/prepass-start" -print -quit 2>&1)" \
  || skip "cannot compare $dist with the start of the prepass: $changed"
[ -z "$changed" ] || skip "$changed changed after the prepass started"

if ! { mkdir -p "$out_dir" && cp "$cache_dir/$locale.pages.jsonl" "$cache_dir/$locale.json" "$out_dir/"; }; then
  skip "cannot copy the prepass to $out_dir"
fi
echo "[hreflang-prepass] ${locale}: page list and manifest handed to the publisher"
