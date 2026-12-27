#!/usr/bin/env bash
# THROWAWAY BENCH. Publishes one language of a built dist with the real shard
# publisher, onto LOCAL copies of the real shards: GitHub is only read, over
# anonymous HTTPS, and the publisher runs without any credential.
#   sim-publish.sh <locale> <dist> <manifest dir> <lists dir or ''> <earlier state dir or ''> <out dir>
set -uo pipefail
loc="$1" dist="$(cd "$2" && pwd)" manifests="$(cd "$3" && pwd)" lists="$4" state="$5" out="$6"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$here/../.." && pwd)"
cd "$repo_root" || exit 1
origin="${SIM_ORIGIN:-https://github.com}"
simroot="${SIM_WORK:-$RUNNER_TEMP/sim}"
mkdir -p "$out" "$simroot/remote" "$simroot/home"
out="$(cd "$out" && pwd)"
export GIT_TERMINAL_PROMPT=0
bare() { git -C "$simroot/remote/$1.git" "${@:2}"; }

sim_one() {
  local section="$1" slug sub owner url remote base name temp rc=0 f before
  slug="$(jq -r --arg s "$section" --arg l "$loc" '.[$s][$l] // empty' scripts/lib/section-shard-slugs.json)"
  sub="$slug"; [ "$loc" = it ] || sub="$loc/$slug"
  [ -d "$dist/$sub" ] || { echo "{\"section\":\"$section\",\"skipped\":\"not in dist\"}" > "$out/$section.json"; return 0; }
  owner="$(jq -rs --arg s "$section" 'add | .[$s] // "valerielinc-ops"' scripts/lib/section-shard-owners.json scripts/lib/section-shard-site-owners.json)"
  name="$section-$loc"; url="$origin/$owner/frontaliere-$name"
  remote="$simroot/remote/$name.git"; temp="$simroot/temp-$name"
  rm -rf "$remote" "$temp"; mkdir -p "$temp"
  git init -q --bare -b main "$remote"
  bare "$name" config remote.origin.url "$url"
  bare "$name" config remote.origin.promisor true
  bare "$name" config remote.origin.partialclonefilter blob:none
  bare "$name" config uploadpack.allowFilter true
  bare "$name" config uploadpack.allowAnySHA1InWant true
  bare "$name" config gc.auto 0
  bare "$name" config receive.autogc false
  if [ -n "$state" ] && [ -f "$state/$section.base" ]; then base="$(cat "$state/$section.base")"; else
    base="$(git ls-remote "$url" refs/heads/main | cut -f1)"; fi
  [ -n "$base" ] || { echo "::error::$name: no published commit"; return 1; }
  bare "$name" fetch -q --depth 1 --filter=blob:none origin "$base" || { echo "::error::$name: cannot read $base"; return 1; }
  bare "$name" update-ref refs/heads/main "$base"
  bare "$name" update-ref refs/keep/base "$base"
  if [ -n "$state" ] && [ -f "$state/$section.bundle" ]; then
    bare "$name" fetch -q "$state/$section.bundle" +refs/heads/main:refs/heads/main || { echo "::error::$name: earlier state unreadable"; return 1; }
  fi
  # The same pages were built twice, and the ledger in use is of the other run.
  if [ -n "${SIM_SIGNED_AS:-}" ] && [ -n "$(bare "$name" ls-tree refs/heads/main -- .shard-archive-run)" ]; then
    f="$(printf '%s' "$SIM_SIGNED_AS" | bare "$name" hash-object -w --stdin)"
    f="$( { bare "$name" ls-tree refs/heads/main | grep -v $'\t.shard-archive-run$'; printf '100644 blob %s\t.shard-archive-run\n' "$f"; } | bare "$name" mktree --missing)"
    bare "$name" update-ref refs/heads/main "$(bare "$name" -c user.name=sim -c user.email=sim@example.invalid commit-tree -p refs/heads/main -m 'signed as the run of the ledger' "$f")"
  fi
  before="$(bare "$name" rev-parse refs/heads/main)"
  # The publisher reads these from its clone, which asks this repository.
  bare "$name" ls-tree refs/heads/main | awk '$2=="blob"{print $3}' | while read -r f; do bare "$name" cat-file -p "$f" > /dev/null; done
  bare "$name" cat-file -p "refs/heads/main:.deploy-manifest/v1/$loc.jsonl" > /dev/null 2>&1 || echo "::warning::$name: no published manifest"
  env -i PATH="$PATH" HOME="$simroot/home" LANG=C.UTF-8 RUNNER_TEMP="$temp" TMPDIR="$temp" \
    GIT_NO_LAZY_FETCH=0 GIT_TERMINAL_PROMPT=0 GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0=user.name GIT_CONFIG_VALUE_0=sim GIT_CONFIG_KEY_1=user.email GIT_CONFIG_VALUE_1=sim@example.invalid \
    "SHARD_$(echo "$section" | tr a-z A-Z)_$(echo "$loc" | tr a-z A-Z)_DEPLOY_KEY=simulated" \
    SHARD_REPO_OVERRIDE="file://$remote" SHARD_PUSH_MODE=delta FANOUT_AUTO_THRESHOLD_PCT="${SIM_FANOUT_PCT:-40}" \
    SHARD_DELTA_CDN_REWRITE=changed OFFLOAD_CDN_WORKERS=4 SHARD_STAGE_RM_ASYNC='' SHARD_DELTA_CHECKPOINT_FILES=30000 SHARD_PUSH_RETRY_DELAY=1 \
    SHARD_INCREMENTAL_MANIFEST_DIR="$manifests" SHARD_RETAINED_DIR="$lists" \
    SECTION_TREE_LAYOUT_REGISTRY_TOOL="$here/sim-layout.mjs" SECTION_TREE_LAYOUT_STAGE_TOOL="$here/sim-layout.mjs" SIM_LAYOUT_REGISTRY="$simroot/layout.json" \
    GITHUB_SHA="${GITHUB_SHA:-0000000000000000}" \
    timeout 9000 bash scripts/lib/push-section-shard.sh "$section" "$loc" "$dist" > "$out/$section.log" 2>&1 || rc=$?
  # What reading the whole manifest costs the publisher, once per gate.
  local t0 t1; t0=$(date +%s%N)
  node -e 'process.on("exit",()=>process.stderr.write(`rss_mb=${Math.round(process.resourceUsage().maxRSS/1024)} `));const {loadManifest}=await import(process.argv[2]);const m=await loadManifest(process.argv[3]);process.stderr.write(`entries=${m.entries.size} `)' --input-type=module cost "$repo_root/scripts/ci/incremental-manifest-report.mjs" "$manifests/$loc.jsonl" 2> "$temp/cost.txt" || true
  t1=$(date +%s%N)
  echo "[sim-cost] $name whole-manifest wall_ms=$(( (t1 - t0) / 1000000 )) $(tail -c 60 "$temp/cost.txt") $(grep -oE 'retained-check [0-9]+s' "$out/$section.log" | tr '\n' ' ')"
  # As push-it-shard-group.sh: the receipt the validation after the deploy reads.
  if [ "$rc" = 0 ] && [ -n "${SIM_PAGE_MANIFEST:-}" ]; then
    ( source scripts/lib/shard-cdn-rewrite.sh; RUNNER_TEMP="$temp" shard_cdn_rewrite_wait_all "$temp" ) >> "$out/$section.log" 2>&1 || true
    if node scripts/ci/shard-content-manifest.mjs create-section --root "$temp/$section-src-$loc/dist/$sub" --prefix "$sub" --locale "$loc" --section "$section" \
      --source-run-id "$(jq -r .sourceRunId "$SIM_EVIDENCE")" --source-sha "$(jq -r .sourceSha "$SIM_EVIDENCE")" --artifact-run-id 1 \
      --source-path-layout "$(cat "$temp/shard-tree-layout-$name")" --page-manifest "$SIM_PAGE_MANIFEST" --evidence-manifest "$SIM_EVIDENCE" \
      --out "$out/$section.receipt" >> "$out/$section.log" 2>&1; then
      echo "[sim-receipt] $name pages=$(jq .population "$out/$section.receipt")"
    else echo "::error::[sim-receipt] $name: $(tail -n 1 "$out/$section.log" | cut -c1-300)"; fi
  fi
  node "$here/sim-report.mjs" --section="$section" --sub="$sub" --locale="$loc" --remote="$remote" --before="$before" --dist="$dist" \
    --list="${lists:+$lists/$loc.txt}" --log="$out/$section.log" --rc="$rc" --out="$out" || echo "::error::$name: no report"
  echo "$base" > "$out/$section.base"
  # A shard whose history was dropped does not descend from the base any more, and
  # the pages it keeps are not here: saved as a change to the base, same tree.
  if ! bare "$name" merge-base --is-ancestor refs/keep/base refs/heads/main; then
    bare "$name" update-ref refs/heads/main "$(bare "$name" log -1 --format=%B refs/heads/main | bare "$name" -c user.name=sim -c user.email=sim@example.invalid commit-tree -p refs/keep/base -F - 'refs/heads/main^{tree}')"
  fi
  [ "$rc" = 0 ] || { echo "::group::$name refused"; tail -n 25 "$out/$section.log" | cut -c1-1500; echo "::endgroup::"; }
  GIT_NO_LAZY_FETCH=1 bare "$name" -c pack.window=0 bundle create -q "$out/$section.bundle" refs/heads/main ^refs/keep/base 2> "$temp/bundle.err" || {
    if [ "$(bare "$name" rev-parse refs/heads/main)" = "$base" ]; then :; else echo "::error::$name: state not saved: $(tail -1 "$temp/bundle.err")"; fi
    rm -f "$out/$section.bundle"
  }
  rm -rf "$remote" "$temp"
  return 0
}

[ -s "$simroot/layout.json" ] || node "$here/sim-layout.mjs" save "$simroot/layout.json" || exit 1
source scripts/lib/bounded-parallel.sh
mapfile -t sections < <(jq -r 'to_entries[] | select((.key|startswith("_")|not) and (.key|startswith("articoli")|not)) | .key' scripts/lib/section-shard-slugs.json)
export BP_FAILED_FILE="$simroot/failed.txt"
bp_run_bounded "${SIM_PARALLEL:-3}" sim_one "${sections[@]}" || true
node "$here/sim-report.mjs" --summary="$out" --locale="$loc" --sections="${sections[*]}" || exit 1
# A shard that failed, a page gone without a reason, or a whole push for any
# reason but the history cap: the leg is red.
jq -e '(.failed | length) == 0 and .shards > 0 and .removedUnexplained == 0 and .missingFromDist == 0 and .notInBuild == 0 and ([.fallbacks[] | select(test("history cap") | not)] | length) == 0' "$out/summary.json" > /dev/null \
  || { echo "::error::[sim] $loc: $(jq -c '{failed,fallbacks,removedUnexplained,missingFromDist,notInBuild}' "$out/summary.json" | cut -c1-600)"; exit 1; }
