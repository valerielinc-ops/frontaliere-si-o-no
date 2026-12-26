#!/usr/bin/env bash
# THROWAWAY BENCH. The production steps between the build and the publication.
#   checks.sh sitemap | index | rewrite     (deploy.yml, build-locale)
# Every check runs and leaves `CHECK <name> rc=<n> <seconds>s`; none stops the leg.
set -uo pipefail
loc="$BUILD_LOCALE"; dir="$RUNNER_TEMP/checks"; mkdir -p "$dir"
check() {
  local name="$1" start rc=0; start=$(date +%s); shift
  "$@" > "$dir/$name.log" 2>&1 || rc=$?
  echo "CHECK $name rc=$rc $(( $(date +%s) - start ))s" | tee -a "$dir/results.txt"
  tail -n 6 "$dir/$name.log" | cut -c1-400
}
export NODE_OPTIONS=--max-old-space-size=6144 UV_THREADPOOL_SIZE=16
evidence="dist/assets/expired-archive-evidence-$loc.json"
case "$1" in
sitemap)
  if [ "$loc" = it ]; then
    check critical-pages node scripts/validate-critical-dist-pages.mjs
    check full-corpus node scripts/ci/report-jobs-seo-build-metrics.mjs "/tmp/build-$loc.log" --require-full-corpus --markers-out="$dir/markers.txt" --summary-label=bench --wall-seconds=1
  fi
  LIVE_SHARD_SECTIONS="$(node scripts/ci/list-live-shard-sections.mjs --exclude-build-skipped)"; export LIVE_SHARD_SECTIONS
  check sitemap-links node scripts/validate-sitemap-links.mjs --owned-locale="$loc" --manifest-out="$dir/sitemap-manifest.json"
  jq -c 'del(.entries) + {entries: (.entries|length)}' "$evidence" | tee "$dir/evidence.txt"
  # What a reader of the whole site sees: links whose target is not in dist.
  ;;
index)
  check dotfile-html npm run audit:no-dotfile-html
  [ "$loc" != it ] || check jobposting-schema npm run validate:jobposting-schema
  check section-tree node scripts/ci/measure-section-tree-layout-metrics.mjs --dist dist --locale "$loc" --source-run-id 1 --source-run-attempt 1 --source-sha "$GITHUB_SHA" --tree-limit 52428800 --retained ".cache/expired-archive-lists/$loc.txt" --out "$dir/section-tree.json"
  rm -rf .cache/hreflang-index-manifest; mkdir -p .cache/hreflang-index-manifest
  check hreflang-index node scripts/ci/hreflang-index-manifest.mjs dist --manifest-dir .cache/hreflang-index-manifest --dry-run --manifest-only
  ls -la .cache/hreflang-index-manifest
  ;;
rewrite)
  for other in it en de fr; do
    [ "$other" = "$loc" ] || cp -n "$RUNNER_TEMP/hreflang-$other"/* .cache/hreflang-index-manifest/ || echo "CHECK hreflang-exchange-$other rc=1 0s" >> "$dir/results.txt"
  done
  check hreflang-rewrite node scripts/ci/hreflang-index-manifest.mjs dist --manifest-dir .cache/hreflang-index-manifest --require-foreign-manifests
  check evidence-refresh node scripts/ci/shard-content-manifest.mjs refresh-expired-archive-evidence --root dist --locale "$loc" --evidence-manifest "$evidence"
  check jobposting-coverage env JOBPOSTING_COVERAGE_OUT="$dir/coverage.json" node scripts/ci/assert-active-jobposting-coverage.mjs dist
  cp "$evidence" "$dir/evidence.json"
  ;;
esac
exit 0
