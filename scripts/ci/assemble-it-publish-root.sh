#!/usr/bin/env bash
set -euo pipefail
repo_root="$(cd -- "$(dirname -- "$0")/../.." && pwd)"
plan_dir="$RUNNER_TEMP/it-publish-plan"
results_dir="$RUNNER_TEMP/it-shard-results"
cd "$repo_root"
test -s "$plan_dir/it-shard-group-plan.json"
node scripts/ci/it-shard-group-plan.mjs \
  --validate-plan "$plan_dir/it-shard-group-plan.json"
root_parts_output="$(find "$RUNNER_TEMP/it-publish-root" -maxdepth 1 -type f \
  \( -name 'it-publish-root.part-*.tar.zst' -o -name 'it-publish-root.tar.zst' \) | sort)" || {
  echo '::error::could not list IT root source archive parts' >&2
  exit 1
}
root_parts=()
while IFS= read -r part; do
  [[ -n "$part" ]] && root_parts+=("$part")
done <<< "$root_parts_output"
(( ${#root_parts[@]} > 0 )) || { echo '::error::IT root source archive parts are missing'; exit 1; }
source scripts/lib/parallel-tar.sh
ptar_extract "$repo_root" "${root_parts[@]}"
mkdir -p .cache/incremental-manifest .cache/og-jobs "$RUNNER_TEMP/shard-content-manifests/it"
if [ -d "$plan_dir/incremental-manifest" ]; then
  cp -a "$plan_dir/incremental-manifest/." .cache/incremental-manifest/
fi
if [ -f "$plan_dir/og-jobs/.deferred-fallbacks.json" ]; then
  cp "$plan_dir/og-jobs/.deferred-fallbacks.json" .cache/og-jobs/.deferred-fallbacks.json
fi
cp "$plan_dir/locale-sitemap-manifest-it.json" "$RUNNER_TEMP/locale-sitemap-manifest-it.json"
find "$results_dir" -type f -path '*/shard-content-manifests/it/*.json' -exec cp {} "$RUNNER_TEMP/shard-content-manifests/it/" \; 2>/dev/null || true
# Free space around the tars, like publish_disk_log in the shard jobs.
log_disk() {
  df -Pk "$RUNNER_TEMP" 2>/dev/null | awk -v label="$1" 'NR == 2 {
    printf "[publish-disk] %s avail_gib=%d used_gib=%d size_gib=%d\n", label, $4 / 1048576, $3 / 1048576, $2 / 1048576
  }' || true
}
log_disk it-assemble-before-tars
# The section tars are most of what this runner holds, and nothing below edits
# one in place: a hard link hands them over without reading or writing a byte.
# Only another filesystem falls back to a copy, and a copy that fails is
# removed: a truncated tar must not look like a result.
while IFS= read -r tar_file; do
  [[ -n "$tar_file" ]] || continue
  tar_target="$RUNNER_TEMP/$(basename "$tar_file")"
  if ln -f "$tar_file" "$tar_target" 2>/dev/null || cp "$tar_file" "$tar_target"; then
    continue
  fi
  rm -f "$tar_target"
  echo "::warning::could not hand over $(basename "$tar_file") to the validation batches"
done < <(find "$results_dir" -type f -path '*/it-shard-results/*.tar' 2>/dev/null || true)
log_disk it-assemble-after-tars
find "$results_dir" -type f -name 'shard-ok-*-it' -exec cp {} "$RUNNER_TEMP/" \; 2>/dev/null || true
required_sections_output="$(jq -er '
  .requiredSections
  | select(type == "array" and length > 0 and all(.[]; type == "string" and length > 0))
  | .[]
' "$plan_dir/it-shard-group-plan.json")" || {
  echo '::error::cannot read required IT sections from the publish plan' >&2
  exit 1
}
[[ -n "$required_sections_output" ]] || {
  echo '::error::the source plan contains an empty required IT section set' >&2
  exit 1
}
required_sections=()
while IFS= read -r section; do
  required_sections+=("$section")
done <<< "$required_sections_output"
# Invariant: every IT section listed in the publish plan must have its own
# ok-marker and content manifest here; a missing one fails the whole root
# (there is no per-section skip any more). Evidence that the origins are live
# and the markers are produced: deploy-publish run 47480169150 logged
# "required section manifests=25 ok-markers=25 quarantined=0" and pushed
# articolisvizzera-it to consolatoliechtenstein-art at 05:45:01Z.
# articolifrontaliere-it is BUILD_EMIT_SKIP and is served by the fast-publish,
# not by this full-deploy push.
for section in "${required_sections[@]}"; do
  marker="$RUNNER_TEMP/shard-ok-$section-it"
  manifest="$RUNNER_TEMP/shard-content-manifests/it/$section.json"
  [[ -f "$marker" ]] || { echo "::error::IT publish results are missing the required ok-marker for $section"; exit 1; }
  [[ -s "$manifest" ]] || { echo "::error::IT publish results are missing the required section manifest for $section"; exit 1; }
done
echo "[it-publish] root extracted; required section manifests and ok-markers=${#required_sections[@]}"
