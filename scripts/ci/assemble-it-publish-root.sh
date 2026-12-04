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
find "$results_dir" -type f -path '*/it-shard-results/*.tar' -exec cp {} "$RUNNER_TEMP/" \; 2>/dev/null || true
find "$results_dir" -type f -name 'shard-ok-*-it' -exec cp {} "$RUNNER_TEMP/" \; 2>/dev/null || true
find "$results_dir" -type f -name 'shard-quarantine-staged-*-it' -exec cp {} "$RUNNER_TEMP/" \; 2>/dev/null || true
source "$repo_root/scripts/lib/section-origin-quarantine.sh"
quarantined_count=0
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
for section in "${required_sections[@]}"; do
  marker="$RUNNER_TEMP/shard-ok-$section-it"
  manifest="$RUNNER_TEMP/shard-content-manifests/it/$section.json"
  if [[ ! -f "$marker" ]] && section_origin_quarantined "$section" it \
    && [[ -f "$(section_origin_quarantine_marker "$RUNNER_TEMP" "$section" it)" ]]; then
    # Not published. The staged tar must still reach the validation batches.
    [[ -s "$RUNNER_TEMP/$section-dist-it.tar" ]] || { echo "::error::quarantined section $section-it has no recoverable tar"; exit 1; }
    jq -e '.publication == "quarantined-not-published"' "$manifest" >/dev/null 2>&1 \
      || { echo "::error::quarantined section $section-it has no quarantine-marked manifest"; exit 1; }
    # The copy above tolerates failures: prove this is the tar that was hashed.
    node -e '
      const fs = require("node:fs");
      const hash = require("node:crypto").createHash("sha256");
      fs.createReadStream(process.argv[1]).on("data", (chunk) => hash.update(chunk)).on("end", () => {
        process.exit(hash.digest("hex") === JSON.parse(fs.readFileSync(process.argv[2], "utf8")).tarSha256 ? 0 : 1);
      });
    ' "$RUNNER_TEMP/$section-dist-it.tar" "$manifest" \
      || { echo "::error::quarantined section $section-it tar does not match its manifest"; exit 1; }
    echo "::warning title=Origin quarantine::IT root assembled WITHOUT publishing $section-it (content kept in its validation tar)"
    quarantined_count=$((quarantined_count + 1))
    continue
  fi
  [[ -f "$marker" ]] || { echo "::error::IT publish results are missing the required ok-marker for $section"; exit 1; }
  [[ -s "$manifest" ]] || { echo "::error::IT publish results are missing the required section manifest for $section"; exit 1; }
done
echo "[it-publish] root extracted; required section manifests=${#required_sections[@]} ok-markers=$(( ${#required_sections[@]} - quarantined_count )) quarantined=$quarantined_count"
