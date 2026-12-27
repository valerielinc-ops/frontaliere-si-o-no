#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# scripts/lib/push-locale-shard.sh — Build + force-push ONE locale shard
#
# Extracted verbatim (behaviour-identical) from the deploy.yml step
# "Push locale shards (en/de/fr → frontaliere-{loc} / Pages)" so the matrix
# deploy (one runner per locale) can push a single locale without re-running the
# whole monolithic deploy. The production deploy.yml ran the three locales
# CONCURRENTLY inside a shared `push_shard()` function (background subshells +
# `wait`); here we push EXACTLY ONE locale per invocation — the matrix gives the
# concurrency by fanning out one runner per locale, so the in-script `&`/`wait`
# fan-out is intentionally removed (the only behavioural change). Every integrity
# gate is preserved byte-for-byte.
#
# Usage:
#   push-locale-shard.sh <locale> <dist_dir>
#     <locale>    ∈ {en, de, fr}; the shard subtree is <dist_dir>/<locale>
#     <dist_dir>  build output dir (e.g. "dist"); the original step used "dist"
#
# Required env (read exactly as the workflow does, via indirect expansion):
#   SHARD_<LOCALE>_DEPLOY_KEY  — per-locale SSH deploy key, e.g. SHARD_EN_DEPLOY_KEY.
#                                Missing → use an owner-aware PAT fallback for
#                                a complete full publish; if no matching token
#                                is available, fail closed instead of leaving
#                                a stale shard.
#   SHARD_PUSH_PAT/GITHUB_PAT  — HTTPS fallback token. For a transferred shard
#                                owner, the matching owner-specific PAT is
#                                selected by the shared helper.
# Optional env:
#   RUNNER_TEMP        — scratch dir + success-marker location (GitHub Actions sets
#                        it). Falls back to a mktemp dir if unset (logged).
#   SHARD_HISTORY_CAP  — deploys between forced history flattens (default 50).
#   GITHUB_SHA         — short SHA embedded in the commit message (best-effort).
#   GITHUB_RUN_ID      — run id embedded in the commit message (best-effort).
#   SHARD_PUSH_MODE    — `full` (default, current byte-identical path) or `delta`.
#   SHARD_PUSH_VERIFY  — `1` enables an advisory full-vs-delta tree comparison.
#   SHARD_INCREMENTAL_MANIFEST_DIR — current build manifest directory; defaults
#                                    to .cache/incremental-manifest.
#
# On success writes the marker $RUNNER_TEMP/shard-ok-<locale> (consumed by the
# strip step) and exits 0. A missing deploy key uses the HTTPS fallback when it
# is available; only an absent <dist_dir>/<locale> remains a clean skip. On a
# real build/push failure exits non-zero so the caller decides (the matrix step
# is `continue-on-error: true`, mirroring the original step).
#
# Exit codes:
#   0  — pushed (marker written), or legitimately skipped (no marker)
#   1  — bad usage / real build or push failure
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail

# shard_read_counter / shard_orphan_init / shard_push_with_retry /
# shard_orphan_flatten_and_push — shared with push-section-shard.sh and
# compact-article-shard-history.sh (issue #4881, AGENTS.md #6).
source "$(dirname "${BASH_SOURCE[0]}")/shard-git-helpers.sh"

# Resolve repository-owned inputs from this script, not from the caller's cwd.
# The full-overlay path changes into its staging clone before checking that the
# source tree was indexed; a relative `dist` argument would otherwise be
# resolved under `$stage` and make a valid fallback abort before its push.
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd -- "$script_dir/../.." && pwd)"
SHARD_PUSH_MODE="${SHARD_PUSH_MODE:-full}"
case "$SHARD_PUSH_MODE" in
  full|delta) ;;
  *) echo "::error::unsupported SHARD_PUSH_MODE '$SHARD_PUSH_MODE' (expected full|delta)" >&2; exit 1 ;;
esac
manifest_dir="${SHARD_INCREMENTAL_MANIFEST_DIR:-$repo_root/.cache/incremental-manifest}"
manifest_tool="$repo_root/scripts/ci/shard-manifest-delta.mjs"
verify_tool="$repo_root/scripts/ci/shard-push-verify.mjs"

loc="${1:-}"
dist_dir="${2:-}"

if [ -z "$loc" ] || [ -z "$dist_dir" ]; then
  echo "Usage: push-locale-shard.sh <locale> <dist_dir>" >&2
  exit 1
fi
case "$loc" in
  en|de|fr) ;;
  *) echo "::error::unsupported locale '$loc' (expected en|de|fr)" >&2; exit 1 ;;
esac
# Keep the source tree anchored to the checkout after the staging clone changes
# the current directory. Absolute caller paths are preserved for local fixtures.
case "$dist_dir" in
  /*) ;;
  *) dist_dir="$repo_root/$dist_dir" ;;
esac
if [ ! -d "$dist_dir" ]; then
  echo "::error::locale shard source directory '$dist_dir' does not exist" >&2
  exit 1
fi
if ! dist_dir="$(cd -- "$dist_dir" && pwd)"; then
  echo "::error::could not resolve locale shard source directory '$dist_dir'" >&2
  exit 1
fi
SHARD_REPO="${SHARD_REPO_OVERRIDE:-git@github.com:valerielinc-ops/frontaliere-$loc.git}"

# RUNNER_TEMP is set in GitHub Actions; outside it (local runs) fall back to a
# fresh temp dir so the stage dirs, keyfile and ok-marker have a home.
if [ -z "${RUNNER_TEMP:-}" ]; then
  RUNNER_TEMP="$(mktemp -d)"
  echo "ℹ️ RUNNER_TEMP unset — using temp dir $RUNNER_TEMP"
fi

# ── Push ONE locale shard ─────────────────────────────────────────────────────
# Mirrors the original push_shard() body. Returns 0 on push/skip, non-zero only
# on a real failure (the caller decides how to react).
push_shard() {
  local loc="$1"
  local key_var key_val stage keyfile src_n prev_n rc missing_deploy_key fallback_token
  SHARD_PUSH_FAIL_REASON_FILE="${RUNNER_TEMP:-/tmp}/shard-fail-reason-$loc"
  : > "$SHARD_PUSH_FAIL_REASON_FILE" 2>/dev/null || true
  key_var="SHARD_$(echo "$loc" | tr a-z A-Z)_DEPLOY_KEY"
  key_val="${!key_var:-}"
  missing_deploy_key=0
  if [ -z "$key_val" ]; then
    fallback_token="$(shard_push_token_for_repo "$SHARD_REPO")"
    if [ -z "$fallback_token" ]; then
      echo "::error::no $key_var secret and no PAT for $SHARD_REPO — cannot publish $loc shard" >&2
      return 1
    fi
    missing_deploy_key=1
    echo "::warning::no $key_var secret — publishing $loc shard with the PAT fallback; provision or rotate the deploy key"
  fi
  if [ ! -d "$dist_dir/$loc" ]; then
    echo "$dist_dir/$loc absent — skipping $loc shard push"; return 0
  fi
  stage="$RUNNER_TEMP/shard-$loc"
  keyfile="$RUNNER_TEMP/shard_${loc}_key"
  if [ "$missing_deploy_key" = 0 ]; then
    printf '%s\n' "$key_val" > "$keyfile" && chmod 600 "$keyfile"
    # GIT_SSH_COMMAND is exported for this locale's push. One locale per
    # invocation (the matrix runs each locale on its OWN runner), so the deploy
    # keys never clobber one another.
    # Keep long section pushes alive while GitHub is processing multi-GB packs;
    # the PAT fallback still handles a remote that closes the transport.
    export GIT_SSH_COMMAND="ssh -i $keyfile -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=30 -o ServerAliveCountMax=6 -o TCPKeepAlive=yes"
  else
    # There is no SSH credential to use for the clone or push. The full path
    # below reads the public shard over HTTPS and publishes the complete,
    # freshly-built locale with the PAT.
    unset GIT_SSH_COMMAND
  fi
  # Source-of-truth file count + the shard's last-published count, read
  # cheaply (no 2.5 GB clone) — a tiny .shard-filecount marker fetched
  # from raw.githubusercontent. Drive the gate off these so a PARTIAL
  # copy (n < source) or an upstream build regression that emits a much
  # smaller locale (n << last-good) is caught EXACTLY, not just the
  # near-empty case.
  src_n="$(shard_count_files "$dist_dir/$loc")"
  # prev_n is read from the blobless clone itself further below (via
  # shard_read_counter, git-plumbing HEAD:.shard-filecount) instead of a
  # separate raw.githubusercontent.com fetch — see shard-git-helpers.sh
  # header for why the old `[ -f ... ]`-style read was unreliable and why
  # git-plumbing is strictly more robust than the unauthenticated CDN route.
  # Files removed from THIS locale's dist subtree by the "Strip section
  # subtrees" step that ran BEFORE this push — section shards (svizzera /
  # zurigo / ticino) that are now LIVE in their own repos. strip-section-
  # subtree.sh gates the strip on the section shard's push ok-marker, so that
  # content is already verified-live elsewhere; the main shard shrinks by
  # exactly this many files as a PLANNED split, not a build regression. We add
  # it back below to reconstruct the BUILT (pre-strip) size for gate (b), so a
  # section going live no longer trips the >50% shrink guard (incident jul20).
  # Absent marker (local run / no strip) → 0 → identical to the old behaviour.
  stripped_n="$(cat "${RUNNER_TEMP}/shard-stripped-$loc" 2>/dev/null || echo 0)"
  [[ "$stripped_n" =~ ^[0-9]+$ ]] || stripped_n=0
  # EVERYTHING that builds the shard tree AND pushes runs inside one
  # `set -e` subshell with the integrity gates before the push. A failed
  # copy / truncated tree ABORTS before push: a monco tree is never
  # pushed over a good shard, the ok-marker is never written → the strip
  # step skips this locale (stays in main, no 404). The copy is
  # hardlinked when same-filesystem (cp -al) to avoid duplicating
  # ~2.5 GB per locale on a tight runner disk, falling back to cp -r.
  # NB: run the guarded build+push as a STANDALONE subshell and capture
  # its exit ($?), NOT as an `if (...)` condition — bash neuters an
  # inner `set -e` when the subshell runs in a condition/&&/|| context,
  # which would let a failed gate fall through to the push.
  # ── Full/delta push ───────────────────────────────────────────────
  # `full` (the default) keeps the historical complete working-tree overlay
  # byte-identical. `delta` seeds the index from a blobless remote clone and
  # writes only changed/added blobs plus manifest tombstones; unchanged live
  # paths stay as remote index entries. Delta precondition failures fall
  # through to the same full overlay, and a failed delta push gets the
  # existing orphan self-heal.
  #
  # The full overlay remains the fallback for first push, invalid/missing
  # manifests, history-cap compaction, integrity/shrink guard
  # failure, or a delta self-heal request.
  (
    set -e
    rm -rf "$stage"; mkdir -p "$stage"
    # Full mode uses the historical blobless clone + complete overlay. Delta
    # mode performs its index preflight below and skips this block when it can
    # build the final tree without staging the whole payload.
    # SHARD_HISTORY_CAP: deploys between forced history flattens. Each
    # incremental push appends one commit, so the remote .git accumulates
    # superseded-blob packs over time (the published SITE stays the same
    # size — only .git grows). Every Nth deploy we orphan-reset to flatten
    # history back to a single commit, bounding .git growth while keeping
    # the delta benefit on the other N-1 deploys. The counter lives in the
    # committed .shard-deploys marker (read from the cloned tip).
    SHARD_HISTORY_CAP="${SHARD_HISTORY_CAP:-50}"
    incremental=0
    dcount=0
    prev_n=0
    delta_applied=0
    first_push_lease=''
    delta_requested=0
    delta_sidecar=''
    current_manifest=''
    delta_snapshot=''
    delta_fallback_reason=''
    delta_output="$RUNNER_TEMP/shard-delta-$loc"
    verify_ready=0
    verify_snapshot=''
    verify_base_tree=''
    verify_plan_tree=''
    verify_plan_seconds=0
    verify_stage="$RUNNER_TEMP/shard-push-verify-stage-$loc"
    verify_output="$RUNNER_TEMP/shard-push-verify-plan-$loc"

    # A missing deploy key deliberately routes the publish through the PAT
    # full-overlay path. Retain the requested delta inputs so that path can
    # still seed the manifest sidecar for the next publication.
    if [ "$SHARD_PUSH_MODE" = delta ]; then
      delta_requested=1
      delta_sidecar="$(shard_delta_manifest_sidecar "$loc")"
      current_manifest="$manifest_dir/$loc.jsonl"
    fi

    # Full mode keeps the historical push as the source of truth. When the
    # canary is enabled, build the delta index beside it without pushing; the
    # comparison runs only after the full commit has landed.
    if [ "$SHARD_PUSH_MODE" = full ] && [ "${SHARD_PUSH_VERIFY:-}" = 1 ]; then
      delta_sidecar="$(shard_delta_manifest_sidecar "$loc")"
      verify_started="$SECONDS"
      if shard_delta_verify_prepare \
          "$verify_stage" "$SHARD_REPO" "$manifest_dir/$loc.jsonl" "$delta_sidecar" \
          "$loc" "$dist_dir" "$manifest_tool" "$verify_output" \
          "$SHARD_HISTORY_CAP" "$loc shard" \
        && verify_snapshot="$SHARD_VERIFY_SNAPSHOT" \
        && shard_delta_verify_add_service_tree \
            "$verify_stage" "origin-$loc.frontaliereticino.ch" \
            "<!doctype html><meta charset=utf-8><title>frontaliereticino.ch $loc shard</title>" \
            "$dist_dir/$loc.html" "$loc.html" "$dist_dir/404.html" \
            "$verify_snapshot" "$delta_sidecar" \
        && verify_n="$(shard_delta_count_files "$verify_stage" "$loc")" \
        && verify_built_n="$((verify_n + stripped_n))" \
        && verify_dcount="$SHARD_VERIFY_DCOUNT" \
        && shard_delta_add_text "$verify_stage" .shard-filecount "$verify_built_n" 0 \
        && shard_delta_add_text "$verify_stage" .shard-deploys "$((verify_dcount + 1))" 0 \
        && shard_delta_add_text "$verify_stage" .shard-source "$(shard_source_stamp)" 0 \
        && verify_base_tree="$SHARD_VERIFY_BASE_TREE" \
        && verify_plan_tree="$(git -C "$verify_stage" write-tree --missing-ok)"; then
        verify_plan_seconds="$((SECONDS - verify_started))"
        verify_ready=1
        delta_snapshot="$verify_snapshot"
      else
        echo "::warning::[shard-push-verify] $loc shard plan unavailable: ${SHARD_VERIFY_REASON:-advisory preparation failure}"
      fi
    fi

    if [ "$missing_deploy_key" != 1 ] && [ "$delta_requested" = 1 ]; then
      if shard_manifest_snapshot "$current_manifest" "$loc" "$dist_dir" "$manifest_tool" "$delta_output"; then
        delta_snapshot="$delta_output/snapshot.jsonl"
        if shard_delta_clone_and_prepare \
            "$stage" "$SHARD_REPO" "$current_manifest" "$delta_sidecar" \
            "$loc" "$dist_dir" "$manifest_tool" "$delta_output" \
            "$SHARD_HISTORY_CAP" "$loc shard"; then
          delta_apply_ok=1
          if ! shard_delta_check_unchanged_payload_paths \
              "$stage" "$loc" "$delta_output/unchanged-files.txt"; then
            delta_apply_ok=0
            delta_fallback_reason="${SHARD_DELTA_REASON:-delta unchanged payload check failed}"
          fi
          if [ "$delta_apply_ok" = 1 ]; then
            if ! shard_delta_remove_stale_payload_paths \
                "$stage" "$loc" "$delta_output/payload-files.txt" "$delta_output/removed.txt" 1 \
                "$delta_output/manifest-covered-files.txt"; then
              delta_apply_ok=0
              delta_fallback_reason="${SHARD_DELTA_REASON:-delta tombstone application failed}"
            fi
          fi
          if [ "$delta_apply_ok" = 1 ] && ! shard_delta_apply_source_tree \
              "$stage" "$dist_dir/$loc" "$loc" \
              "$delta_output/changed-files.txt" \
              "$delta_output/unmanifested-files.txt" \
              "$delta_output/payload-files.txt"; then
            delta_apply_ok=0
            delta_fallback_reason='delta source application failed'
          fi
          if [ "$delta_apply_ok" = 1 ]; then
            if ! shard_delta_add_text "$stage" .nojekyll ''; then delta_apply_ok=0; fi
            if ! shard_delta_add_text "$stage" CNAME "origin-$loc.frontaliereticino.ch"; then delta_apply_ok=0; fi
            if [ -f "$dist_dir/$loc.html" ]; then
              if ! shard_delta_add_file "$stage" "$dist_dir/$loc.html" "$loc.html"; then delta_apply_ok=0; fi
            elif ! shard_delta_remove_file "$stage" "$loc.html"; then
              delta_apply_ok=0
            fi
            if [ -f "$dist_dir/404.html" ]; then
              if ! shard_delta_add_file "$stage" "$dist_dir/404.html" 404.html; then delta_apply_ok=0; fi
            elif ! shard_delta_remove_file "$stage" 404.html; then
              delta_apply_ok=0
            fi
            if ! shard_delta_add_text "$stage" index.html "<!doctype html><meta charset=utf-8><title>frontaliereticino.ch $loc shard</title>"; then delta_apply_ok=0; fi
            if ! shard_delta_add_file "$stage" "$delta_snapshot" "$delta_sidecar"; then delta_apply_ok=0; fi
          fi
          if [ "$delta_apply_ok" = 1 ]; then
            if ! shard_assert_source_paths_indexed \
                "$stage" "$dist_dir/$loc" "$loc" "$loc shard"; then
              delta_apply_ok=0
              delta_fallback_reason="${SHARD_DELTA_REASON:-delta source path integrity check failed}"
            fi
          fi
          if [ "$delta_apply_ok" = 1 ]; then
            n="$(shard_delta_count_files "$stage" "$loc")"
            built_n="$(( n + stripped_n ))"
            if [ ! -s "$dist_dir/$loc/index.html" ]; then
              delta_apply_ok=0
              delta_fallback_reason='delta source index is empty'
            elif [ "$n" -lt "$src_n" ]; then
              delta_apply_ok=0
              delta_fallback_reason="delta integrity check failed (indexed $n, source $src_n)"
            elif shard_delta_shrink_exceeded "$SHARD_DELTA_PREV_N" "$built_n" "${SHARD_SHRINK_GUARD_PCT:-50}"; then
              delta_apply_ok=0
              delta_fallback_reason="shrink guard would reject $SHARD_DELTA_PREV_N -> $built_n built files (>${SHARD_SHRINK_GUARD_PCT:-50}%)"
            fi
          fi
          if [ "$delta_apply_ok" = 1 ]; then
            dcount="$SHARD_DELTA_DCOUNT"
            prev_n="$SHARD_DELTA_PREV_N"
            incremental=1
            if ! shard_delta_add_text "$stage" .shard-filecount "$built_n" 0; then delta_apply_ok=0; fi
            if ! shard_delta_add_text "$stage" .shard-deploys "$((dcount + 1))" 0; then delta_apply_ok=0; fi
            if ! shard_delta_add_text "$stage" .shard-source "$(shard_source_stamp)" 1; then delta_apply_ok=0; fi
          fi
          if [ "$delta_apply_ok" != 1 ] && [ -z "$delta_fallback_reason" ]; then
            delta_fallback_reason='delta index update failed'
          fi
          if [ "$delta_apply_ok" = 1 ]; then
            delta_applied=1
            echo "$loc shard: delta indexed tree, $n files served / $built_n built (src $src_n, prev $prev_n, changed=$SHARD_DELTA_CHANGED_FILES, unmanifested-overlay=$SHARD_DELTA_UNMANIFESTED_FILES, reused=$SHARD_DELTA_REUSED_FILES, removed=$SHARD_DELTA_REMOVED_FILES, deploys-since-flatten=$((dcount + 1)))"
          fi
        else
          delta_fallback_reason="${SHARD_DELTA_REASON:-remote delta preparation failed}"
        fi
      else
        delta_fallback_reason="${SHARD_DELTA_REASON:-current manifest missing or invalid}"
      fi
      if [ "$delta_applied" != 1 ]; then
        echo "::warning::$loc shard: delta fallback: fallback reason=$delta_fallback_reason — using full overlay"
      fi
    fi

    # Validate independently of the skipped SSH delta preparation. Missing or
    # invalid manifests leave delta_snapshot empty and preserve the historical
    # full-overlay behavior without writing a sidecar.
    if [ "$missing_deploy_key" = 1 ] && [ "$delta_requested" = 1 ] \
       && [ -s "$current_manifest" ] \
       && shard_manifest_snapshot "$current_manifest" "$loc" "$dist_dir" "$manifest_tool" "$delta_output"; then
      delta_snapshot="$delta_output/snapshot.jsonl"
    fi

    if [ "$delta_applied" != 1 ]; then
      if [ "$SHARD_PUSH_MODE" = delta ]; then
        rm -rf "$stage"; mkdir -p "$stage"
      fi
    # --no-checkout is LOAD-BEARING: without it `git clone` materializes
    # HEAD's working tree, which under --filter=blob:none lazily fetches
    # ALL ~2.5 GB of blobs (defeating the bandwidth win — it would just
    # trade a 2.5 GB upload for a 2.5 GB download). With --no-checkout the
    # clone fetches only the commit+tree graph (~no blob bytes); the index
    # remains available for the historical full overlay. The
    # working tree starts EMPTY, so the find-wipe below is a harmless no-op on
    # this path. Note
    # --no-checkout ALSO means no working-tree file is ever materialized,
    # so bookkeeping counters (.shard-deploys / .shard-filecount) must be
    # read via git-plumbing (shard_read_counter), not `[ -f ... ]` — see
    # shard-git-helpers.sh header for the incident this fixes.
    clone_repo="$SHARD_REPO"
    if [ "$missing_deploy_key" = 1 ]; then
      if ! clone_repo="$(shard_https_push_url "$SHARD_REPO")"; then
        echo "::error::$loc shard: deploy key missing and no HTTPS GitHub URL can be derived from '$SHARD_REPO' — refusing the fallback push" >&2
        exit 1
      fi
      echo "$loc shard: deploy key missing — reading the current tree over HTTPS before the PAT fallback"
    fi
    if git clone -q --depth 1 --filter=blob:none --no-checkout --branch main \
         "$clone_repo" "$stage" 2>/dev/null \
       && git -C "$stage" rev-parse --verify HEAD^{commit} >/dev/null 2>&1; then
      # A listed-but-unreadable marker is not a zero: flatten the staged
      # payload to the same orphan path used at the history cap, so a failed
      # lazy-fetch cannot bypass SHARD_HISTORY_CAP.
      if ! dcount="$(shard_read_counter "$stage" .shard-deploys)" \
        || ! prev_n="$(shard_read_counter "$stage" .shard-filecount)"; then
        # With a missing deploy key, an existing HEAD is the only trustworthy
        # proof that this is not a first publish. Never turn an unreadable
        # remote baseline into an orphan seed: the PAT fallback must fail
        # closed before it can bypass the shrink guard.
        if [ "$missing_deploy_key" = 1 ] \
          && git -C "$stage" rev-parse -q --verify HEAD >/dev/null 2>&1; then
          echo "::error::$loc shard: remote HEAD has an unreadable bookkeeping marker — refusing PAT fallback without the remote shrink baseline" >&2
          exit 1
        fi
        echo "::warning::$loc shard: marker lazy-fetch failed — flattening before full overlay"
        rm -rf "$stage"; mkdir -p "$stage"
        shard_orphan_init "$stage"
        dcount=0
        prev_n=0
      elif [ "$dcount" -ge "$SHARD_HISTORY_CAP" ]; then
        # History cap reached → flatten: drop the cloned .git and start a
        # fresh orphan commit (full push), resetting the deploy counter.
        echo "$loc shard: history cap $SHARD_HISTORY_CAP reached (dcount=$dcount) — flattening with orphan force-push"
        rm -rf "$stage"; mkdir -p "$stage"
        shard_orphan_init "$stage"
        dcount=0
      else
        # Wipe the checked-out working tree (keep .git) — we re-materialize
        # the entire shard from the fresh build below, so `git add -A`
        # produces the exact new tree (and stages deletions of gone pages).
        find "$stage" -mindepth 1 -maxdepth 1 ! -name '.git' -exec rm -rf {} + 2>/dev/null || true
        incremental=1
      fi
    else
      if ! published_main="$(shard_git_read "$clone_repo" ls-remote "$clone_repo" refs/heads/main)" \
          || [ -n "$published_main" ]; then
        echo "::error::$loc shard: could not clone published main or prove it absent — refusing to publish without the remote shrink baseline" >&2
        exit 1
      fi
      echo "$loc shard: confirmed main is absent — preparing first publication"
      rm -rf "$stage"; mkdir -p "$stage"
      shard_orphan_init "$stage"
      first_push_lease=absent
    fi
    : > "$stage/.nojekyll"                                  # serve every path verbatim
    printf 'origin-%s.frontaliereticino.ch' "$loc" > "$stage/CNAME"  # shard custom domain
    cp -al "$dist_dir/$loc" "$stage/$loc" 2>/dev/null || cp -r "$dist_dir/$loc" "$stage/$loc"
    if [ -f "$dist_dir/$loc.html" ]; then cp "$dist_dir/$loc.html" "$stage/$loc.html"; fi  # homepage at /{loc}
    # Shard-root SPA-fallback for hard 404s (#5709): GitHub Pages only honours
    # a repo-root 404.html, and prune-locale-shard.mjs now preserves it
    # through the per-locale build's prune step precisely so it survives to
    # here. Without it, any non-prerendered SPA route under /en|/de|/fr (e.g.
    # newsletter preferences) hit GitHub Pages' own generic 404 instead of
    # rebooting the app — the main (it) shard never had this gap because its
    # 404.html already lives at dist's root, which IS the shard root there.
    if [ -f "$dist_dir/404.html" ]; then cp "$dist_dir/404.html" "$stage/404.html"; fi
    printf '<!doctype html><meta charset=utf-8><title>frontaliereticino.ch %s shard</title>' "$loc" > "$stage/index.html"
    if { [ "$SHARD_PUSH_MODE" = delta ] || [ "$verify_ready" = 1 ]; } \
       && [ -n "$delta_snapshot" ] && [ -s "$delta_snapshot" ]; then
      mkdir -p "$stage/$(dirname "$delta_sidecar")"
      cp "$delta_snapshot" "$stage/$delta_sidecar"
    fi
    n="$(shard_count_files "$stage/$loc")"
    # BUILT size = the shard as EMITTED by the build, before the "Strip section
    # subtrees" step removed already-verified-live section subtrees. Gate (b)
    # reasons on THIS (not the smaller served $n) so a populate-then-strip
    # section split — which drops served files but not built files — reads flat
    # instead of as a >50% regression. stripped_n is 0 on a normal (no-strip)
    # run, so built_n == n and the behaviour is identical to before.
    built_n="$(( n + stripped_n ))"
    # (a) copy integrity: the staged subtree must have AT LEAST as many
    #     files as the source — a partial cp (disk-full) lands fewer → abort.
    test -s "$stage/$loc/index.html"
    [ "$n" -ge "$src_n" ]
    # (b) regression guard: refuse a push whose BUILT tree shrank >50% vs its
    #     last-published high-water (a genuine upstream partial-locale build).
    #     Compares built_n (served + section-stripped) so a planned section
    #     split passes while a real partial build is still caught. The recorded
    #     high-water below is likewise the BUILT size, keeping the comparison
    #     consistent across the seed → split transition. First seed → prev_n 0
    #     → skip.
    # Threshold configurable (default 50, unchanged from the previous
    # hardcoded behaviour) + a per-locale override for a VERIFIED intentional
    # shrink — still logged loudly, never silent (AGENTS.md Non-Negotiable
    # #2; mirrors push-section-shard.sh's identical guard, issue #4881).
    SHARD_SHRINK_GUARD_PCT="${SHARD_SHRINK_GUARD_PCT:-50}"
    shrink_override_var="SHARD_SHRINK_GUARD_OVERRIDE_$(echo "$loc" | tr a-z A-Z)"
    if [ "$prev_n" -gt 0 ] && [ "$(( built_n * 100 ))" -lt "$(( prev_n * (100 - SHARD_SHRINK_GUARD_PCT) ))" ]; then
      # A pinned entry under "locale-shard" in section-shard-shrink-acks.json
      # approves one reviewed transition and expires with it. Fails CLOSED: any
      # non-zero exit of the checker leaves shrink_acked=0 and the push is refused.
      shrink_acked=0; ack_msg="$shrink_override_var=true set"
      if [ "${!shrink_override_var:-}" != "true" ]; then
        if ack_msg="$(node "$repo_root/scripts/lib/shrink-ack-check.mjs" \
            --section locale-shard --locale "$loc" --prev "$prev_n" --new "$built_n" 2>&1)"; then
          shrink_acked=1
        fi
      fi
      if [ "${!shrink_override_var:-}" = "true" ] || [ "$shrink_acked" = 1 ]; then
        echo "::warning::$loc shard would shrink $prev_n -> $built_n built files ($n served + $stripped_n section-stripped) (>${SHARD_SHRINK_GUARD_PCT}%) — proceeding with an INTENTIONAL shrink push (verify this was expected): $ack_msg"
      else
        echo "::error::$loc shard would shrink $prev_n -> $built_n built files ($n served + $stripped_n section-stripped) (>${SHARD_SHRINK_GUARD_PCT}%) — refusing push (suspected build regression). Not acknowledged: $ack_msg. If this shrink is verified intentional, add a pinned entry under \"locale-shard\" in scripts/lib/section-shard-shrink-acks.json (preferred) or set $shrink_override_var=true"
        exit 1
      fi
    fi
    printf '%s' "$built_n" > "$stage/.shard-filecount"   # high-water-mark (BUILT size) for the next run's gate (b)
    printf '%s' "$((dcount + 1))" > "$stage/.shard-deploys"  # commits since last flatten (history-cap counter)
    shard_source_stamp > "$stage/.shard-source"
    echo "$loc shard: $(du -sh "$stage" 2>/dev/null | cut -f1), $n files served / $built_n built (src $src_n, section-stripped $stripped_n, prev $prev_n, incremental=$incremental, deploys-since-flatten=$((dcount + 1)))"
    fi

    if [ "$delta_applied" = 1 ]; then
      cd "$stage"
      git config user.email "valerielinc@gmail.com"
      git config user.name "Valerie Linc"
      if [ "$SHARD_DELTA_CONTENT_CHANGES" -eq 0 ]; then
        echo "$loc shard: no content changes vs remote — skipping push (already current)"
      else
        _sha="${GITHUB_SHA:-local}"; _sha="${_sha:0:8}"
        _delta_tree="$(git write-tree --missing-ok)"
        _delta_commit="$(git commit-tree "$_delta_tree" -p HEAD -m "locale shard $loc ${_sha} (run ${GITHUB_RUN_ID:-local}) [delta]")"
        _push_ok=0
        _push_rc=0
        _push_attempted=0
        _tree_rc=0
        shard_report_largest_tree "$stage" "$_delta_commit" "$loc shard" || _tree_rc=$?
        if [ "$_tree_rc" -eq 0 ]; then
          _push_attempted=1
          if shard_push_with_retry "$stage" "$SHARD_REPO" "$_delta_commit:main" "$loc shard"; then
            _push_ok=1
          else
            _push_rc=$?
          fi
        else
          _push_rc="$_tree_rc"
        fi
        if [ "$_push_ok" != 1 ] && [ "$_push_attempted" = 1 ] && [ "$incremental" = 1 ] && [ "$_push_rc" -ne 3 ]; then
          echo "::warning::$loc shard: delta self-heal required after 3 push attempts — flattening to a fresh orphan commit and retrying"
          if git -C "$stage" checkout-index -a; then
            if shard_orphan_flatten_and_push "$stage" "$SHARD_REPO" "locale shard $loc ${_sha} (run ${GITHUB_RUN_ID:-local}) [self-heal flatten]" "$loc shard flatten"; then
              _push_ok=1
            else
              _push_rc=$?
            fi
          fi
        fi
        [ "$_push_ok" = 1 ] || { echo "::error::$loc shard push failed (rc=$_push_rc)"; exit "$_push_rc"; }
      fi
    else
    cd "$stage"
    git config user.email "valerielinc@gmail.com"
    git config user.name "Valerie Linc"
    git add -A
    if ! shard_assert_source_paths_indexed \
        "$stage" "$dist_dir/$loc" "$loc" "$loc shard"; then
      exit 1
    fi
    # Nothing changed since the last deploy → no commit, skip the push
    # entirely (idempotent; the remote already serves this exact tree).
    # The no-change check EXCLUDES the bookkeeping markers (.shard-deploys
    # bumps every run, .shard-filecount could too), but includes .shard-source:
    # a new source build must leave an auditable publication commit even when
    # the served bytes are identical.
    _skip_content_push=0
    if [ "$incremental" = 1 ]; then
      _content_diff_status=0
      shard_index_has_content_changes "$stage" || _content_diff_status=$?
      if [ "$_content_diff_status" -eq 1 ]; then
        _skip_content_push=1
      elif [ "$_content_diff_status" -gt 1 ]; then
        echo "::warning::$loc shard: staged content diff failed — publishing conservatively"
      fi
    fi
    if [ "$_skip_content_push" -eq 1 ]; then
      echo "$loc shard: no content changes vs remote — skipping push (already current)"
    else
      _sha="${GITHUB_SHA:-local}"; _sha="${_sha:0:8}"
      git commit -qm "locale shard $loc ${_sha} (run ${GITHUB_RUN_ID:-local})"
      # The first publication may create main only if it is still absent.
      push_ref=main
      if [ -n "$first_push_lease" ]; then
        push_ref="$(git rev-parse HEAD):refs/heads/main"
      fi
      _push_ok=0
      _push_rc=0
      _push_attempted=0
      _tree_rc=0
      shard_report_largest_tree "$stage" HEAD "$loc shard" || _tree_rc=$?
      if [ "$_tree_rc" -eq 0 ]; then
        _push_attempted=1
        if [ "$missing_deploy_key" = 1 ]; then
          if shard_pat_push "$stage" "$SHARD_REPO" "$push_ref" "$loc shard" 1 "deploy-key missing" "$first_push_lease"; then
            _push_ok=1
          else
            _push_rc=$?
          fi
        elif shard_push_with_retry "$stage" "$SHARD_REPO" "$push_ref" "$loc shard" "$first_push_lease"; then
          _push_ok=1
        else
          _push_rc=$?
        fi
      else
        _push_rc="$_tree_rc"
      fi
      # Self-heal: 3 retries on the SAME incremental base never recover from a
      # corrupted/diverged remote-tracking clone (the "not our ref" / "bad tree
      # object" / "early EOF" failure mode — see scripts/lib/push-section-shard.sh
      # for the incident this mirrors, 2026-07-24 run 30057726623). If this push
      # built on a cloned base (incremental=1, not already a fresh orphan), drop
      # the corrupted local history and retry as a brand-new orphan commit — a
      # full pack that doesn't negotiate against the broken remote graph —
      # before giving up.
      if [ "$_push_ok" != 1 ] && [ "$_push_attempted" = 1 ] && [ "$incremental" = 1 ] && [ "$_push_rc" -ne 3 ]; then
        echo "::warning::$loc shard: 3 incremental push attempts failed — flattening to a fresh orphan commit and retrying"
        if shard_orphan_flatten_and_push "$stage" "$SHARD_REPO" "locale shard $loc ${_sha} (run ${GITHUB_RUN_ID:-local}) [self-heal flatten]" "$loc shard flatten"; then
          _push_ok=1
        else
          _push_rc=$?
        fi
      fi
      [ "$_push_ok" = 1 ] || { echo "::error::$loc shard push failed (rc=$_push_rc)"; exit "$_push_rc"; }
      if [ "$verify_ready" = 1 ]; then
        if actual_tree="$(git -C "$stage" rev-parse 'HEAD^{tree}' 2>/dev/null)"; then
          shard_delta_verify_report \
            "$verify_stage" "$verify_base_tree" "$verify_plan_tree" \
            "$stage" "$actual_tree" "$verify_tool" "$SHARD_REPO" "$verify_plan_seconds"
        else
          echo "::warning::[shard-push-verify] $loc shard actual pushed tree unavailable (advisory)"
        fi
      fi
    fi
    fi
    rm -rf "$verify_stage" "$verify_output"
  )
  rc=$?
  rm -f "$keyfile"
  # $stage (the git-clone-based push staging dir, up to several GB) is never
  # read again after this point — deploy.yml's tar-pack step reads dist_dir
  # directly, not $stage. Leaving it on disk let it accumulate alongside the
  # per-section shard stages within the SAME job, exhausting runner disk on
  # the (heaviest) IT leg and crashing the whole job mid-run with "No space
  # left on device" before it could push its CDN build id — which is what
  # made the downstream de/en/fr locales' cross-shard ordering wait (#2569)
  # time out and skip their own push (issue #4734).
  rm -rf "$stage"
  if [ "$rc" -eq 0 ]; then
    touch "$RUNNER_TEMP/shard-ok-$loc"   # consumed by the strip step
    echo "✅ pushed $loc shard"
  else
    echo "::warning::$loc shard build/push failed (rc=$rc) — $loc will NOT be stripped from main this run"
  fi
  return "$rc"
}

push_shard "$loc"
