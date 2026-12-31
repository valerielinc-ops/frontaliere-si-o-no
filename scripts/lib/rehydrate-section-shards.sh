#!/usr/bin/env bash
set -uo pipefail

# shellcheck source=scripts/lib/rehydrate-trunk-guard.sh
. "$(dirname "${BASH_SOURCE[0]}")/rehydrate-trunk-guard.sh"
. "$(dirname "${BASH_SOURCE[0]}")/ticino-tree-fanout.sh"
# shellcheck source=scripts/lib/rehydrate-provenance.sh
. "$(dirname "${BASH_SOURCE[0]}")/rehydrate-provenance.sh"
# shellcheck source=scripts/lib/rehydrate-tar-member.sh
. "$(dirname "${BASH_SOURCE[0]}")/rehydrate-tar-member.sh"

# Mirrors post-deploy-validate-dist.yml's rehydrate_section(): sections write
# disjoint dist/ subtrees, but their workers are deliberately bounded. Each
# worker still walks all four locales and can hold a shard download, tar
# extraction, clone, and copy at the same time; launching all 27 sections
# together exhausted the runner before the step could report an exit code
# (issue #7421, run 36479391795). The cap uses the shared sliding-window
# driver already proven for the section-shard push fan-outs, so a finished
# worker immediately admits the next section without an unbounded resource
# spike. The fan-out below is locale-first and batch-scoped: sections may
# overlap only within the current locale and the current artifact batch, and
# the next batch starts after that window drains. Keeping both other locales
# and other batch ZIPs out of the same window bounds retained archives as well
# as concurrent extraction, fixing the ENOSPC/host-kill failure that a
# section-only cap still allowed (issue #19102, runs 44030266151 and
# 45054260637). When the caller uses one worker, the same ordering is preserved
# by the serial loop.
# Shared by
# seed-bfs-depth-baseline.yml, seed-orphan-pages-baseline.yml,
# seed-text-html-ratio-baseline.yml, seed-title-baselines.yml — previously
# 4x byte-identical copy-paste of a sequential loop (AGENTS.md #6).
# Requires GH_TOKEN, DEPLOY_RUN_ID, and one <SECTION>_SHARD_LIVE env var per
# entry in section-shard-slugs.json (set by the calling workflow step).
# `SHARD_ARTIFACT_RUN_ID` optionally points at the publisher run that holds
# section artifacts; per-locale overrides take precedence, including for IT.
#
# REPLACE, NOT MERGE — and why that stays true (issue #5327, the class behind
# #5290's incident). Every `rm -rf "dist/$sub"` below (tar/cache/clone paths)
# REPLACES the subtree. For a `*_BUILD_EMIT_SKIP` section the deploy skips
# strip-section-subtree.sh, so the trunk still holds whatever OTHER plugins
# wrote under that prefix, and the replace used to destroy it with no record
# anywhere — immediately before every dist-walking post-deploy audit.
# The merge alternative was rejected on evidence, not taste:
# locale-router.js:1249-1252 routes the WHOLE prefix to the section shard with
# no apex fallback, and push-section-shard.sh force-pushes the complete
# subtree, so the shard is the only truth for those URLs and `dist/$sub` here
# is a model of what the edge serves. A merged-in trunk file is a file nobody
# can fetch: it would have turned #5290 green while 40 URLs kept 404ing.
# What changed is the ACCOUNTING — scripts/lib/rehydrate-trunk-guard.sh
# snapshots the subtree before each replace and reports every trunk file the
# shard did not carry, failing the step when any of them is an indexable page.
#
# deploy-publish.yml uploads section tars BATCHED (~5 sections/artifact per
# scripts/lib/section-shard-batches.json — GitHub Actions doesn't
# parallelize `uses:` steps natively, and background:/wait-all: on
# `uses:` steps broke production twice, PR #4777 reverted by #4779), so
# one artifact download must be shared by every section in the same
# batch instead of one `gh run download` per section. ensure_batch_downloaded()
# below is the single-download choke point: the first concurrent
# rehydrate_section() call for a given batch+locale creates the lock file and
# downloads; every other concurrent call for the same batch+locale polls for
# the "done" marker instead of re-downloading. The lock is a noclobber
# redirect (`set -C`: the shell itself opens with O_CREAT|O_EXCL), not
# `mkdir`: uutils `mkdir` without -p up to 0.8.0 (fix: bf423f388) reports
# success when the directory appears between its own existence check and
# mkdir(2), so two workers could both win and one would `rm -rf` the other's
# download. The subshell keeps noclobber out of the rest of the script.
# Both network edges in this fallback are bounded and retried once, matching
# rehydrate-locale-shards.sh: an unavailable/slow artifact or shard repository
# must reach the existing fail-soft path, not hold all four workers until the
# job-level timeout (#7421).
#
# THE BATCH IS KEPT AS ITS ZIP; NO MEMBER TAR IS EVER WRITTEN TO DISK
# (deploy-publish run 36810296662, cathedral-seo-gates-check run 36810296254,
# both "No space left on device" inside this step on 2026-10-01). This used to
# be `gh run download`, which inflates EVERY member tar of the batch before any
# section reads its own: batch 5 is a ~2.3 GB zip around ~13 GB of tars
# (ticino-dist-en.tar alone is 11 GB on run 36791017459), and its small
# sections race ahead to the next locale, so two or three such inflated
# batches sat beside a logical dist that already ends at 134 of 145 GB
# (green run 36539937776: "/dev/root 145G 134G 11G"). The last ticino
# extraction then needs dist + its own 11 GB tar: the step had no margin left.
# Now the owner fetches the artifact zip as-is (same API pair as
# .github/actions/fetch-pages-artifact) and every section STREAMS its tar out
# of it (`unzip -p … | tar -x`), so the transient cost of a batch is its
# compressed zip, released by batch_zip_release() once the last live section
# of the batch has read it. Each attempt keeps the old 180-second budget
# (30 s resolve + REHYDRATE_ZIP_TIMEOUT, default 150 s, download), and the
# loser wait below is derived from the same value (2 × download + 90 s, i.e.
# 390 s by default) so it still covers both attempts.
BATCH_ZIP="batch.zip"
ensure_batch_downloaded() {
  local batch="$1" loc="$2"
  local dl="$RUNNER_TEMP/shard-batch-$batch-dist-$loc"
  local lock="$dl.lock"
  local done="$dl.done"
  local artifact_run_id
  artifact_run_id="$(rehydrate_artifact_run_id "$loc")"
  local name="shard-batch-$batch-dist-$loc-$artifact_run_id"
  local repo="${GH_REPO:-${GITHUB_REPOSITORY:-}}"
  local id members retry_attempt retry_name candidate
  local -a candidate_names=("$name")
  # 150 s fits the publish run, where the batch zips are fresh and the runner
  # is next to the artifact store; a ticino-sized IT batch (~10 GB) read by a
  # later replay took longer and fell back to a clone of TODAY's shard
  # (replay 39952023039, batch 5). Replays that must not mix raise it.
  local zip_timeout="${REHYDRATE_ZIP_TIMEOUT:-150}"
  case "$zip_timeout" in ''|*[!0-9]*) zip_timeout=150 ;; esac
  if [ -f "$done" ]; then
    return 0
  fi
  if (set -C; : > "$lock") 2>/dev/null; then
    local batch_download_ok=1
    if [ -n "$repo" ]; then
      retry_attempt="$(timeout 30 gh api "repos/$repo/actions/runs/$artifact_run_id" --jq '.run_attempt // empty' 2>/dev/null || true)"
      case "$retry_attempt" in
        ''|*[!0-9]*|0) retry_attempt='' ;;
      esac
      if [ -n "$retry_attempt" ]; then
        retry_name="$name-retry-$retry_attempt"
        candidate_names=("$retry_name" "$name")
      fi
    fi
    for attempt in 1 2; do
      rm -rf "$dl"; mkdir -p "$dl"
      # `.expired==false`: an expired artifact stays LISTED for a while and
      # would only fail later, on the zip, as a 410 (#7392).
      for candidate in "${candidate_names[@]}"; do
        id=""
        if [ -n "$repo" ]; then
          id="$(timeout 30 gh api "repos/$repo/actions/runs/$artifact_run_id/artifacts?name=$candidate&per_page=100" \
                  --jq '[.artifacts[] | select(.expired == false)] | sort_by(.created_at) | reverse | .[0].id // empty' 2>/dev/null)"
        fi
        # The listing goes through a variable, not `unzip -Z1 | grep -q`: under
        # pipefail an early-exiting grep can SIGPIPE the lister and fail a good
        # zip (#9361). `unzip -Z1` reads the central directory, so a truncated
        # download fails here and takes the retry.
        rm -f "$dl/$BATCH_ZIP"
        if [ -n "$id" ] \
            && timeout "$zip_timeout" gh api -H "Accept: application/vnd.github+json" \
                 "repos/$repo/actions/artifacts/$id/zip" > "$dl/$BATCH_ZIP" 2>/dev/null \
            && members="$(unzip -Z1 "$dl/$BATCH_ZIP" 2>/dev/null)" \
            && grep -q -- "-dist-$loc\.tar$" <<< "$members"; then
          batch_download_ok=0
          break
        fi
      done
      [ "$batch_download_ok" -eq 0 ] && break
      if [ "$attempt" -eq 1 ]; then
        echo "[rehydrate] section batch $batch $loc artifact download attempt 1 failed/stalled — retrying"
        sleep 5
      fi
    done
    if [ "$batch_download_ok" -ne 0 ]; then
      rm -rf "$dl"
      echo "[rehydrate] section batch $batch $loc artifact absent after retry — falling back to git clone"
    fi
    touch "$done"
    return 0
  fi
  # Loser: another concurrent section in this batch is already downloading —
  # poll for the marker instead of racing a second download. Capped
  # wait (not an infinite block): if the winner's bounded download fails,
  # every tar-path check below simply misses and falls through to the existing
  # git-clone fallback, same as an absent artifact today.
  local waited=0
  # The owner gets two 180-second attempts plus the five-second backoff above;
  # wait long enough for that bounded operation to finish before starting a
  # duplicate clone from a losing worker.
  while [ ! -f "$done" ] && [ "$waited" -lt $((2 * zip_timeout + 90)) ]; do
    sleep 1
    waited=$((waited + 1))
  done
}

# One batch zip is read by every LIVE section of its batch, once per locale.
# Each reader calls this as soon as it no longer needs the zip — on EVERY path:
# subtree already present, tar streamed, member absent, download failed — and
# the last of them deletes the zip. Readers are counted from
# $BATCH_READERS_DIR (written once, before the fan-out), so a section that has
# not started yet still holds the zip it will need.
#
# The release ledger MUST NOT live below the download directory. A section can
# already be complete in the trunk and release before the first other section
# starts `ensure_batch_downloaded()`. That function deliberately `rm -rf`s the
# directory before downloading; putting the early reader marker there loses it
# and leaves the zip alive until the final sweep, defeating the disk bound.
batch_zip_release() {
  local batch="$1" loc="$2" section="$3"
  local dl="$RUNNER_TEMP/shard-batch-$batch-dist-$loc"
  local release_root="${BATCH_RELEASES_DIR:-${RUNNER_TEMP:-/tmp}/shard-batch-releases}"
  local released="$release_root/shard-batch-$batch-dist-$loc"
  local want got
  mkdir -p "$released" 2>/dev/null || true
  : > "$released/$section" 2>/dev/null || true
  want="$(grep -c . "${BATCH_READERS_DIR:-/nonexistent}/$batch" 2>/dev/null || true)"
  got="$(find "$released" -type f 2>/dev/null | wc -l | tr -d ' ')"
  case "$want" in ''|*[!0-9]*) return 0 ;; esac
  if [ "$want" -gt 0 ] && [ "${got:-0}" -ge "$want" ]; then
    rm -rf "$dl" "$released"
  fi
  return 0
}

# The two article sections are published by the corpus straight to R2 and are
# deliberately excluded from the full site build (`*_BUILD_EMIT_SKIP=true`),
# so no run ever holds a section tar for them. Their GitHub shard repos were
# the fallback until the corpus left GitHub (2026-12-15): those repos now
# answer neither the API nor git, the Worker reads R2 only
# (EDITORIAL_SECTIONS in infra/cloudflare-worker/locale-router.js), and every
# clone attempt ended as "8 subtrees without provenance", which stopped each
# replay before its first audit (#19102). There is nothing to rehydrate: record
# the origin and move on. The audits exclude the same URLs through
# scripts/lib/externally-served-paths.mjs, and
# tests/rehydrate-section-shards.test.ts pins that the two lists agree. Every
# other section stays fail-closed when its artifact is missing or corrupt.
externally_served_section() {
  case "$1" in
    articolifrontaliere|articolisvizzera) return 0 ;;
    *) return 1 ;;
  esac
}

rehydrate_section() {
  local section="$1"
  local requested_loc="${2:-}"
  local batch
  batch="$(jq -r --arg s "$section" '.[$s]' scripts/lib/section-shard-batches.json)"
  local locales=(it en de fr)
  if [ -n "$requested_loc" ]; then
    locales=("$requested_loc")
  fi
  for loc in "${locales[@]}"; do
    slug="$(jq -r --arg s "$section" --arg l "$loc" '.[$s][$l] // empty' scripts/lib/section-shard-slugs.json)"
    # section-shard-slugs.json values are the URL slug ONLY (no locale
    # prefix) — same it/en-de-fr branch as push-section-shard.sh and
    # strip-section-subtree.sh. Using the bare slug as `sub` for en/de/fr
    # made every non-IT dist-subtree check look at the wrong path (missing
    # its `$loc/` prefix), so a correctly-packed tar always read back as 0
    # files extracted and the git-clone fallback's dir check failed the
    # same way (run 30238078775).
    # An absent/`null` slug would make `sub` empty and every `rm -rf
    # "dist/$sub"` below expand to `rm -rf "dist/"` (or `rm -rf "dist/$loc/"`)
    # — the whole trunk, not a subtree. Every entry in section-shard-slugs.json
    # carries all four locales today, so this only fires on a malformed/partial
    # edit of that file, which is exactly when it must not be silent.
    # strip-section-subtree.sh:38-41 already refuses an empty slug the same way.
    if [ -z "$slug" ] || [ "$slug" = "null" ]; then
      echo "::warning::no $loc slug for section '$section' in section-shard-slugs.json — skipping (refusing to derive an empty dist subtree)"
      batch_zip_release "$batch" "$loc" "$section"
      continue
    fi
    case "$loc" in
      it) sub="$slug" ;;
      en|de|fr) sub="$loc/$slug" ;;
    esac
    # Completeness, not just existence (issue #4881 Fase 5 audit finding).
    # `[ -d dist/$sub ]` alone is a false positive whenever something OTHER
    # than this section's own push left a non-empty-but-partial directory in
    # place — e.g. legacyRedirectsPlugin.ts independently writes a handful
    # of old-slug redirect-bridge pages under this exact prefix regardless
    # of whether the section's own build-time emit ran (issue #4881 Fase
    # 5's ARTICOLIFRONTALIERE_BUILD_EMIT_SKIP / ARTICOLISVIZZERA_BUILD_EMIT_SKIP,
    # or any section whose own emit is skipped/fails for an unrelated
    # reason). A bare directory check would then wrongly treat the section
    # as fully rehydrated and skip the tar/clone fallback below, so every
    # dist-walking post-deploy audit fails against a genuinely incomplete
    # tree. Mirrors push-section-shard.sh's own `test -s
    # "$stage/$sub/index.html"` liveness assertion: the section's own root
    # index.html only exists once its FULL emit (hub/index page included)
    # has actually run, so checking for it (non-empty) is a reliable
    # completeness signal a bare `-d` check is not.
    if [ -s "dist/$sub/index.html" ]; then
      echo "$section $loc ($sub) present in artifact — skip rehydrate"
      rehydrate_provenance "$sub" trunk "$DEPLOY_RUN_ID"
      batch_zip_release "$batch" "$loc" "$section"
      continue
    fi

    if externally_served_section "$section"; then
      echo "$section $loc ($sub) served from R2 by the corpus — nothing to rehydrate"
      rehydrate_provenance "$sub" external corpus-r2
      batch_zip_release "$batch" "$loc" "$section"
      continue
    fi

    ensure_batch_downloaded "$batch" "$loc"
    dl="$RUNNER_TEMP/shard-batch-$batch-dist-$loc"
    member="$section-dist-$loc.tar"
    members=""
    if [ -s "$dl/$BATCH_ZIP" ]; then
      members="$(unzip -Z1 "$dl/$BATCH_ZIP" 2>/dev/null || true)"
    fi
    if grep -qxF -- "$member" <<< "$members"; then
      mkdir -p "dist/$(dirname "$sub")"
      # Was a bare `rm -rf "dist/$sub"`. Same removal, now recorded first:
      # whatever the trunk still holds here is about to be replaced by the
      # shard's copy, and trunk_replace_end below reports every file the shard
      # did not put back (issue #5327).
      trunk_replace_begin "$section-$loc" "$sub"
      # Completeness, not just existence (#2761 item 2, mirrors the locale
      # rehydrate above): `[ -d dist/$sub ]` alone only proves SOME files
      # landed, not that extraction finished. Compare what the tar itself
      # claims to contain (`tar -tf`, empty on a corrupt header) against
      # what actually landed on disk after extraction — catches a
      # truncated/corrupted tar that a bare directory check would miss.
      # Stream the member once to both tar readers. The helper keeps the
      # listing/extraction counts and unzip CRC verdict independent while
      # avoiding a second full ZIP decompression pass on the hosted runner.
      if ! stream_tar_member "$dl/$BATCH_ZIP" "$member" dist; then
        STREAM_TAR_EXPECTED_N=0
        STREAM_TAR_LIST_RC=2
        STREAM_TAR_UNZIP_RC=2
        STREAM_TAR_TEE_RC=2
        STREAM_TAR_EXTRACT_RC=2
      fi
      expected_n="$STREAM_TAR_EXPECTED_N"
      list_rc="$STREAM_TAR_LIST_RC"
      unzip_rc="$STREAM_TAR_UNZIP_RC"
      tee_rc="$STREAM_TAR_TEE_RC"
      tar_rc="$STREAM_TAR_EXTRACT_RC"
      # This section has read everything it needs from the batch zip.
      batch_zip_release "$batch" "$loc" "$section"
      actual_n=0
      if [ -d "dist/$sub" ]; then
        actual_n=$(find "dist/$sub" -type f | wc -l)
      fi
      # Exact match, not "at least" (issue #6260): `-ge` let a tar that is
      # ITSELF truncated (a corrupt/short header stops `tar -tf`'s listing
      # early, so `expected_n` undercounts) still read as complete whenever
      # extraction happened to land >= that undercount — observed as
      # "rehydrated vallese en from tar artifact: 1012 files (tar listed
      # 316)", 208+ sitemap URLs silently missing their HTML. The upstream
      # pack-side guard (deploy.yml's "Pack section shard dist" step,
      # `packed_n -ne src_n`) cannot catch this either: it compares the tar
      # against the SAME already-short source directory it was packed from,
      # so a short source and its tar always agree with each other. `-eq` is
      # the only check here that treats "extraction produced a different
      # count than the archive claims to hold" as a mismatch instead of a
      # pass, forcing the git-clone fallback below.
      if [ "${unzip_rc:-2}" -eq 0 ] && [ "${list_rc:-2}" -eq 0 ] \
          && [ "${tee_rc:-2}" -eq 0 ] && [ "${tar_rc:-2}" -eq 0 ] \
          && [ -d "dist/$sub" ] && [ "${expected_n:-0}" -gt 0 ] && [ "$actual_n" -eq "$expected_n" ]; then
        echo "rehydrated $section $loc from tar artifact: $actual_n files (tar listed $expected_n)"
        rehydrate_provenance "$sub" artifact "shard-batch-$batch-dist-$loc"
        trunk_replace_end "$section-$loc"
        continue
      fi
      # Only clears the half-extracted tar; the trunk snapshot taken above
      # stays open so the fallback paths below still get reported against the
      # PRE-rehydrate state.
      rm -rf "dist/$sub"
      echo "[rehydrate] $section-$loc tar extraction incomplete (expected $expected_n files, got $actual_n, unzip rc=$unzip_rc) — falling back to git clone"
    else
      batch_zip_release "$batch" "$loc" "$section"
      echo "[rehydrate] $section-$loc artifact absent — falling back to git clone"
    fi

    if [ "${AUDIT_REPLAY_FAIL_CLOSED:-}" = 'true' ]; then
      trunk_replace_end "$section-$loc" || true
      echo "::error::replay shard artifact unavailable for $section $loc — refusing current shard-main fallback"
      return 1
    fi

    # Cross-job clone cache (issue #4881 defect C). The 3 post-deploy-
    # validate-dist.yml jobs (validate-dist-source/-postbuild/-postbuild-bfs)
    # run in PARALLEL with no `needs:` between them, so all 3 reach this same
    # fallback for the same section+locale whenever the tar artifact is
    # missing/corrupt (the same condition trips identically for all 3 — e.g.
    # a shard push failure). SHARD_CLONE_CACHE_DIR is populated by
    # `actions/cache/restore` in the caller BEFORE this script runs and saved
    # by `actions/cache/save` right after — a job that starts this fallback
    # after an earlier job in the SAME run already finished it can reuse that
    # result instead of re-cloning. Best-effort/probabilistic (job start
    # order isn't guaranteed, so a hit isn't guaranteed either) and strictly
    # additive: unset (default) or a miss falls straight through to the
    # unchanged clone path below, so this is never worse than before it
    # existed. Not wired to any (section, locale) content invariant — a
    # missing/stale cache entry just costs the clone it would have cost
    # anyway, it never serves wrong content (each entry is this exact
    # section+locale's own $sub, copied verbatim from a clone made moments
    # earlier in the same run).
    if [ -n "${SHARD_CLONE_CACHE_DIR:-}" ] && [ -d "$SHARD_CLONE_CACHE_DIR/$section-$loc/$sub" ]; then
      mkdir -p "dist/$(dirname "$sub")"
      trunk_replace_begin "$section-$loc" "$sub"
      cp -r "$SHARD_CLONE_CACHE_DIR/$section-$loc/$sub" "dist/$sub"
      echo "rehydrated $section $loc from cross-job clone cache: $(find "dist/$sub" -type f | wc -l) files"
      rehydrate_provenance "$sub" clone-cache "frontaliere-$section-$loc"
      trunk_replace_end "$section-$loc"
      continue
    fi

    if ! owner="$(jq -ers --arg s "$section" '
      if length == 2 and all(.[]; type == "object") then
        add | (if has($s) then .[$s] else "valerielinc-ops" end)
        | select(type == "string" and length > 0)
      else empty end
    ' scripts/lib/section-shard-owners.json scripts/lib/section-shard-site-owners.json)"; then
      echo "::error::cannot resolve rehydrate owner for '$section' from the shared and site shard owner maps" >&2
      return 1
    fi
    # Sul volume di dist/ quando c'e' (scripts/ci/mount-compressed-dist.sh).
    tmp="${REHYDRATE_CLONE_ROOT:-$RUNNER_TEMP}/rehydrate-$section-$loc"
    rm -rf "$tmp"
    # NOTE on partial-clone + sparse-checkout, tried and DELIBERATELY dropped
    # (issue #4881 defect C — documented instead of silently omitted, since
    # it's the first thing anyone re-reading this will reach for): git's cone
    # sparse-checkout mode ALWAYS materializes every root-level file
    # regardless of the configured directory pattern (this is cone mode's
    # documented shape, not a bug) — verified empirically against a local
    # fixture in tests/rehydrate-section-shards.test.ts. Every
    # frontaliere-<section>-<loc> repo's non-$sub content IS exactly those
    # root-level scaffold files (.nojekyll/CNAME/index.html/.shard-deploys/
    # .shard-filecount written by push-section-shard.sh) — there is no OTHER
    # sibling directory to exclude — so `sparse-checkout set --cone "$sub"`
    # here fetches byte-for-byte the same tree a plain clone does. Adding it
    # would be pure risk (new git subcommand, `--filter=blob:none` splitting
    # one negotiation into clone + a second on-demand blob fetch during
    # checkout) for a verified ZERO reduction in transferred bytes on TODAY's
    # repo layout. Left as a plain clone; the real fix for this defect is the
    # cross-job cache above, which needs no change to this command at all.
    clone_ok=1
    for attempt in 1 2; do
      rm -rf "$tmp"
      if timeout 300 git clone --depth 1 --single-branch --branch main \
           "https://github.com/$owner/frontaliere-$section-$loc.git" "$tmp" 2>/dev/null; then
        clone_ok=0
        break
      fi
      echo "[rehydrate] $section-$loc git clone attempt $attempt failed/stalled"
      [ "$attempt" -eq 1 ] && sleep 5
    done
    if [ "$clone_ok" -ne 0 ]; then
      echo "::warning::$section-$loc shard clone failed after retry — validators may flag $loc $section pages missing"
      # report what the tar path already emptied
      trunk_replace_end "$section-$loc"
      rm -rf "$tmp"
      continue
    fi
    if [ -d "$tmp/$sub" ]; then
      if ! section_tree_unfanout_stage "$section" "$tmp/$sub"; then
        echo "::warning::$section-$loc shard tree fan-out could not be restored to canonical paths — leaving $loc $section missing"
        trunk_replace_end "$section-$loc"
        rm -rf "$tmp"
        continue
      fi
      mkdir -p "dist/$(dirname "$sub")"
      trunk_replace_begin "$section-$loc" "$sub"
      # A rename, not `cp -r`: the clone is deleted a few lines below anyway,
      # and on the runner $RUNNER_TEMP and dist/ share one filesystem, so the
      # copy only ever held the shard on disk twice for its duration — the
      # same transient the batch-zip streaming above removes from the tar
      # path (a ticino-sized shard is ~10 GB per locale).
      mv "$tmp/$sub" "dist/$sub"
      echo "rehydrated $section $loc from frontaliere-$section-$loc: $(find "dist/$sub" -type f | wc -l) files"
      rehydrate_provenance "$sub" clone "frontaliere-$section-$loc@$(git -C "$tmp" rev-parse --short HEAD 2>/dev/null || echo unknown)"
      if [ -n "${SHARD_CLONE_CACHE_DIR:-}" ]; then
        mkdir -p "$SHARD_CLONE_CACHE_DIR/$section-$loc/$(dirname "$sub")" 2>/dev/null \
          && cp -r "dist/$sub" "$SHARD_CLONE_CACHE_DIR/$section-$loc/$sub" 2>/dev/null || true
      fi
    else
      echo "::warning::frontaliere-$section-$loc has no $sub subtree — $loc $section left missing"
    fi
    # Covers BOTH branches above, and is a no-op when no snapshot is open —
    # so a future edit that adds another exit path cannot silently drop the
    # accounting the way the bare `rm -rf` dropped the files.
    trunk_replace_end "$section-$loc"
    rm -rf "$tmp"
  done
}

# A serial caller must not interleave locales: doing so retains one compressed
# batch ZIP per locale until the last section in that batch has been visited.
# Keep the bounded worker contract by making each locale the worker item and
# preserving the fail-soft behavior for individual section misses inside it.
rehydrate_locale_sections() {
  local loc="$1"
  local section
  local locale_rc=0
  for section in "${SECTION_NAMES[@]}"; do
    rehydrate_section "$section" "$loc" || locale_rc=1
  done
  return "$locale_rc"
}

# `bp_run_bounded` accepts one item per worker and deliberately has no hidden
# global arguments. Keep the current locale in the caller while the bounded
# section window runs; the background subshells inherit this shell variable and
# therefore cannot accidentally interleave a second locale into the window.
rehydrate_section_for_current_locale() {
  rehydrate_section "$1" "$REHYDRATE_CURRENT_LOCALE"
}

validate_section_shard_batches_manifest() {
  local manifest="scripts/lib/section-shard-batches.json"
  local section

  if ! jq -e '
    type == "object"
    and ([to_entries[] | select(.key | startswith("_") | not) | .value] | length > 0)
    and ([to_entries[] | select(.key | startswith("_") | not) | .value]
      | all(.[]; type == "number" and isfinite and floor == . and . > 0))
  ' "$manifest" >/dev/null; then
    echo "::error::$manifest is malformed or contains an empty/non-positive batch value"
    return 1
  fi

  for section in "${SECTION_NAMES[@]}"; do
    if ! jq -e --arg s "$section" '
      has($s)
      and (.[$s] | type == "number" and isfinite and floor == . and . > 0)
    ' "$manifest" >/dev/null; then
      echo "::error::$manifest has no valid batch for live section $section"
      return 1
    fi
  done
}

trunk_guard_init section

# Keep the resource ceiling in one shared implementation. Four is the cap
# already proven for the same runner's section-shard push fan-outs; unlike the
# old PID list this bounds simultaneous clone/copy streams while preserving
# the fail-soft worker contract below.
# shellcheck source=scripts/lib/bounded-parallel.sh
. "$(dirname "${BASH_SOURCE[0]}")/bounded-parallel.sh"

SECTION_NAMES=()
while IFS= read -r section; do
  [ -n "$section" ] || continue
  live_var="$(echo "$section" | tr a-z A-Z)_SHARD_LIVE"
  if [ "${!live_var:-}" = "true" ]; then
    SECTION_NAMES+=("$section")
  fi
done < <(jq -r 'keys[] | select(startswith("_")|not)' scripts/lib/section-shard-slugs.json)

if [ "${#SECTION_NAMES[@]}" -gt 0 ]; then
  # The logical dist is disk-bound, not CPU-bound: each worker can retain a
  # compressed batch ZIP while the extracted site grows toward the runner's
  # capacity. One worker is the safe default after the weekly full audit hit
  # ENOSPC; callers with measured headroom may opt into the bounded cap below.
  rehydrate_max_parallel="${REHYDRATE_MAX_PARALLEL:-1}"
  case "$rehydrate_max_parallel" in
    ''|*[!0-9]*|0)
      echo "::error::REHYDRATE_MAX_PARALLEL must be a positive integer (got '$rehydrate_max_parallel')"
      exit 1
      ;;
  esac
  if [ "$rehydrate_max_parallel" -gt 4 ]; then
    echo "::warning::REHYDRATE_MAX_PARALLEL=$rehydrate_max_parallel exceeds the rehydrate safety cap; using 4"
    rehydrate_max_parallel=4
  fi

  # A malformed manifest must fail before any consumer can turn jq's parse
  # error into an empty stream. Continuing would make the audit inspect a
  # partially rehydrated dist, which is a correctness failure rather than a
  # fail-soft worker miss.
  if ! validate_section_shard_batches_manifest; then
    exit 1
  fi

  # A section window is safe only while it reads one artifact batch. The batch ZIP
  # is shared by its sections, but two different batches can each retain a large
  # compressed archive while their tar streams grow dist/; the old locale-only
  # window allowed exactly that peak (ticino and svizzera were the first two
  # workers). Drain each batch before admitting the next one. Parallelism within
  # the batch remains caller-controlled, so small sections still share the work
  # without reopening the cross-batch disk/memory spike.
  rehydrate_current_locale_in_batches() {
    local max_parallel="$1"
    local batch section section_batch batch_failed_file aggregate_failed_file
    local locale_rc=0
    local -a batch_sections
    aggregate_failed_file="${RUNNER_TEMP:-/tmp}/section-rehydrate-failures.txt"

    while IFS= read -r batch; do
      [ -n "$batch" ] || continue
      batch_sections=()
      for section in "${SECTION_NAMES[@]}"; do
        section_batch="$(jq -r --arg s "$section" '.[$s]' scripts/lib/section-shard-batches.json)"
        [ "$section_batch" = "$batch" ] || continue
        batch_sections+=("$section")
      done
      [ "${#batch_sections[@]}" -gt 0 ] || continue

      batch_failed_file="${RUNNER_TEMP:-/tmp}/section-rehydrate-failures-${REHYDRATE_CURRENT_LOCALE}-${batch}.txt"
      rm -f "$batch_failed_file"
      export BP_FAILED_FILE="$batch_failed_file"
      bp_run_bounded "$max_parallel" rehydrate_section_for_current_locale "${batch_sections[@]}" || locale_rc=1
      if [ -s "$batch_failed_file" ]; then
        cat "$batch_failed_file" >> "$aggregate_failed_file"
      fi
      rm -f "$batch_failed_file"
    done < <(
      for section in "${SECTION_NAMES[@]}"; do
        jq -r --arg s "$section" '.[$s]' scripts/lib/section-shard-batches.json
      done | sort -n -u
    )

    export BP_FAILED_FILE="$aggregate_failed_file"
    return "$locale_rc"
  }

  # Readers of each batch zip, for batch_zip_release(): one line per LIVE
  # section, keyed by its batch number. Written before any worker starts, so
  # the count already includes the sections still waiting for a slot.
  BATCH_READERS_DIR="${RUNNER_TEMP:-/tmp}/shard-batch-readers"
  BATCH_RELEASES_DIR="${RUNNER_TEMP:-/tmp}/shard-batch-releases"
  rm -rf "$BATCH_READERS_DIR" "$BATCH_RELEASES_DIR"
  mkdir -p "$BATCH_READERS_DIR" "$BATCH_RELEASES_DIR"
  for section in "${SECTION_NAMES[@]}"; do
    printf '%s\n' "$section" >> "$BATCH_READERS_DIR/$(jq -r --arg s "$section" '.[$s]' scripts/lib/section-shard-batches.json)"
  done

  # `bp_run_bounded` records worker failures but does not abort the fan-out;
  # that preserves this script's existing fail-soft posture. With one worker,
  # use locale items. With more than one, keep the locale loop in the caller
  # and drain one artifact batch at a time: the section window can overlap
  # within that batch, but never retains ZIPs from different batches while the
  # logical dist grows.
  export BP_FAILED_FILE="${RUNNER_TEMP:-/tmp}/section-rehydrate-failures.txt"
  : > "$BP_FAILED_FILE"
  section_rc=0
  if [ "$rehydrate_max_parallel" -eq 1 ]; then
    bp_run_bounded 1 rehydrate_locale_sections it en de fr || section_rc=$?
  else
    for REHYDRATE_CURRENT_LOCALE in it en de fr; do
      rehydrate_current_locale_in_batches "$rehydrate_max_parallel" || section_rc=1
    done
  fi
  if [ "$section_rc" -ne 0 ]; then
    echo "::warning::one or more section rehydrate workers failed — continuing with the existing fail-soft contract: $(paste -sd, "$BP_FAILED_FILE" 2>/dev/null || true)"
  fi
  # Every reader has released its zips by now; a worker that died mid-way
  # would have left its batch behind for the whole validator run that follows.
  # Nothing reads these after the fan-out.
  rm -rf "${RUNNER_TEMP:-/tmp}"/shard-batch-*-dist-* "$BATCH_READERS_DIR" "$BATCH_RELEASES_DIR" 2>/dev/null || true
else
  echo "no live section shards to rehydrate"
fi
# Blocks AND inodes: the logical dist is ~5.2M files plus one directory per
# job page, so either can be the wall that says "No space left on device".
df -h / | tail -1
df -i / | tail -1

# The ONE new fatal condition in this deliberately fail-soft script, and it is
# a correctness failure rather than an infrastructure one: a missing artifact,
# a failed clone or an absent subtree still degrade with a ::warning:: and a
# zero exit (unchanged), because retrying validation is the right answer there.
# Indexable pages destroyed by the replace are different in kind — the dist/
# the audits are about to walk no longer matches what the edge serves, so every
# result computed from it is unsound. `wait … || true` above swallows a
# subshell's rc, hence the state-dir verdict here (issue #5327).
if ! trunk_guard_verdict "section shard rehydrate"; then
  exit 1
fi
