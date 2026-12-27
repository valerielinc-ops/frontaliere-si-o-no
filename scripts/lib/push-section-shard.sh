#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# scripts/lib/push-section-shard.sh — Build + force-push ONE locale's shard for
# ONE oversized job-board section (ticino, svizzera, zurigo, …).
#
# Generic successor to the Ticino-only push-ticino-shard.sh. The Ticino job
# section was the single largest subtree in the build (~4.2 GB / ~222k pages
# in IT alone — the cross-canton bridge mirrors essentially every active CH
# job under the legacy TI section, and runs independently in every locale, so
# en/de/fr each carried a comparably large Ticino mirror), which is why it was
# the first section carved into its own per-locale Pages repo. When the site
# grew past the 10 GB actions/deploy-pages cap a second time (svizzera/zurigo
# this time — see docs/TICINO-SHARD-RUNBOOK.md), the same mechanism was
# generalized instead of hand-copying the script per section (this repo's
# anti-duplication rule) — section → URL slug now comes from the single
# source of truth scripts/lib/section-shard-slugs.json (shared with
# strip-section-subtree.sh, deploy.yml, and post-deploy-validate-dist.yml).
#
# Sibling of scripts/lib/push-locale-shard.sh (keep the two in lockstep). Each
# (section, locale) subtree gets its OWN shard repo, frontaliere-<section>-<loc>,
# served from origin-<section>-<loc>.frontaliereticino.ch behind the
# locale-router Worker. A single combined repo per section would exceed the
# 10 GB Pages cap itself — this keeps the IT apex AND every en/de/fr locale
# shard under the cap.
#
# GitHub owner defaults to valerielinc-ops; scripts/lib/section-shard-owners.json
# contains the shared per-section overrides. The site-only owner map takes
# precedence when a job shard has been restored independently of the corpus.
#
# Runs per build-locale matrix leg × section (one (section, locale) pair per
# invocation, its own repo → no concurrent-push race, exactly like
# push-locale-shard.sh). Stages the section's subtree for this locale, runs
# the CDN offload on the STAGED copy (so the SPA fetches /data + /assets from
# the CDN, like the apex/locale shards — the shard hosts only HTML), then
# incrementally force-pushes it.
#
# Usage:
#   push-section-shard.sh <section> <locale> <dist_dir>
#     <section>   any key present in scripts/lib/section-shard-slugs.json
#                 (currently: ticino, svizzera, zurigo)
#     <locale>    ∈ {it, en, de, fr}
#     <dist_dir>  build output dir (e.g. "dist")
#
# Required env (per-section-per-locale — GitHub rejects the same deploy key on
# >1 repo, so each frontaliere-<section>-<loc> has its OWN key, exactly like
# the locale shards):
#   SHARD_<SECTION>_<LOCALE>_DEPLOY_KEY  — e.g. SHARD_TICINO_IT_DEPLOY_KEY. The
#                              write deploy key for frontaliere-<section>-<loc>.
#                              Read via indirect expansion. Missing → use
#                              an owner-aware PAT fallback for a complete full
#                              publish; if no matching token is available, fail
#                              closed.
#   SHARD_PUSH_PAT/GITHUB_PAT  — HTTPS fallback token (hydrated from Remote
#                                Config in the deploy workflow). The editorial
#                                articoli* shards use the corpus PAT instead,
#                                through editorial-shard-git-credential.mjs.
# Optional env:
#   RUNNER_TEMP / SHARD_HISTORY_CAP / GITHUB_SHA / GITHUB_RUN_ID — as the locale shard.
#   SHARD_PUSH_MODE — `full` (default, current byte-identical path) or `delta`.
#   SHARD_FAST_OVERLAY_ONLY=1 — fast publisher safety: require a readable
#                  existing remote baseline and refuse orphan/flatten fallback
#                  because the source can be a targeted subset of the shard.
#   SHARD_PUSH_VERIFY — `1` enables an advisory full-vs-delta tree comparison.
#   SHARD_INCREMENTAL_MANIFEST_DIR — current build manifest directory; defaults
#                                   to .cache/incremental-manifest.
#   SHARD_RETAINED_DIR — directory of <locale>.txt lists of archive pages the
#                  build did not render (scripts/ci/shard-retained.mjs). The
#                  build manifest declares the list: if one is there without
#                  the other, or they differ, nothing is published. A shard
#                  with retained pages is published ONLY as a delta over a
#                  readable remote: every fallback that would rebuild the tree
#                  from the staged copy stops instead, and so does a push that
#                  would lose an archive page. Neither list nor declaration:
#                  no effect, except that a page kept by an earlier publication
#                  may only go when the build's manifest says it rendered the
#                  whole archive (`archive.rendered`), or the shard stops.
#   SHARD_DELTA_CDN_REWRITE — `changed` (workflow default) or `off`: in delta
#                  mode, CDN-rewrite only the files the delta reads (changed +
#                  unmanifested overlay + 404.html);
#                  the unchanged ones come from the shard HEAD, already
#                  rewritten. A delta fallback to full rewrites everything
#                  first, as today. The staged copy the pack step tars is
#                  completed in background — see scripts/lib/shard-cdn-rewrite.sh.
#   SHARD_DELTA_RESUME_THRESHOLD — changed paths needed to checkpoint a large
#                  section delta on a non-Pages branch (default 200000).
#   SHARD_DELTA_CHECKPOINT_FILES — maximum changed paths per checkpoint commit
#                  (default 10000).
#
# On success writes $RUNNER_TEMP/shard-ok-<section>-<locale> (consumed by the
# strip step) and exits 0. A missing deploy key uses the HTTPS fallback when it
# is available; only an absent subtree remains a clean skip. Real failure exits
# non-zero (the caller is continue-on-error).
#
# Also writes $RUNNER_TEMP/shard-srcn-<section>-<locale> right after staging,
# holding the staged subtree's file count at THIS moment (issue #6283): the
# caller's "Pack section shard dist" step (deploy.yml) reads it back as an
# independent baseline to detect the staged tree shrinking between this push
# and that later pack step — a shrink that would otherwise be invisible to
# the pack step's own packed_n-vs-recount check, since both of those derive
# from the SAME already-reduced directory.
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail

section="${1:-}"
loc="${2:-}"
dist_dir="${3:-}"
if [ -z "$section" ] || [ -z "$loc" ] || [ -z "$dist_dir" ]; then
  echo "Usage: push-section-shard.sh <section> <locale> <dist_dir>" >&2
  exit 1
fi

# Resolve repository-owned inputs from this script, not from the caller's cwd.
# The caller normally starts in the checkout, but recovery/maintenance paths
# can invoke this publisher from elsewhere.
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd -- "$script_dir/../.." && pwd)"
slugs_json="$repo_root/scripts/lib/section-shard-slugs.json"
SHARD_PUSH_MODE="${SHARD_PUSH_MODE:-full}"
case "$SHARD_PUSH_MODE" in
  full|delta|fast-overlay) ;;
  *) echo "::error::unsupported SHARD_PUSH_MODE '$SHARD_PUSH_MODE' (expected full|delta|fast-overlay)" >&2; exit 1 ;;
esac
manifest_dir="${SHARD_INCREMENTAL_MANIFEST_DIR:-$repo_root/.cache/incremental-manifest}"
manifest_tool="$repo_root/scripts/ci/shard-manifest-delta.mjs"
verify_tool="$repo_root/scripts/ci/shard-push-verify.mjs"
retained_tool="$repo_root/scripts/ci/shard-retained.mjs"
fast_added_tool="$repo_root/scripts/lib/shard-fast-added.mjs"
# shard_read_counter / shard_orphan_init / shard_push_with_retry /
# shard_orphan_flatten_and_push — shared with push-locale-shard.sh and
# compact-article-shard-history.sh (issue #4881, AGENTS.md #6).
source "$(dirname "${BASH_SOURCE[0]}")/shard-git-helpers.sh"
source "$(dirname "${BASH_SOURCE[0]}")/section-shard-resume.sh"
source "$(dirname "${BASH_SOURCE[0]}")/shard-cdn-rewrite.sh"
source "$(dirname "${BASH_SOURCE[0]}")/ticino-tree-fanout.sh"
source "$(dirname "${BASH_SOURCE[0]}")/section-shard-push-cleanup.sh"
offload_script="$repo_root/scripts/offload-generated-images-cdn.mjs"
JOB_OG_DEFERRED_FALLBACKS_FILE="${JOB_OG_DEFERRED_FALLBACKS_FILE:-$repo_root/.cache/og-jobs/.deferred-fallbacks.json}"
export JOB_OG_DEFERRED_FALLBACKS_FILE

# Canonical section path per locale, from the shared single source of truth.
# Keep in lockstep with SECTION_ROUTES in infra/cloudflare-worker/locale-router.js
# (the Worker cannot import this JSON — it must stay a self-contained paste-able
# script per its own header comment — so it mirrors these same literal values).
slug="$(jq -r --arg s "$section" --arg l "$loc" '.[$s][$l] // empty' "$slugs_json" 2>/dev/null)"
if [ -z "$slug" ]; then
  echo "::error::unsupported section '$section' / locale '$loc' (no entry in $slugs_json)" >&2
  exit 1
fi
case "$loc" in
  it) sub="$slug" ;;  # cathedral-allow: canonical legacy section path (bash, cannot import resolveCantonSection)
  en|de|fr) sub="$loc/$slug" ;;
  *) echo "::error::unsupported locale '$loc' (expected it|de|en|fr)" >&2; exit 1 ;;
esac

# Archive pages this build left out of the shard: see SHARD_RETAINED_DIR above.
# The build's own manifest says whether there are any, so a lost list stops
# here. The fast overlay only adds pages, from a build that renders just those.
unset SHARD_RETAINED_LIST
retained_list=0
retained_n=0
# The complete build this one relies on for them or, without a list, is.
archive_run=-
archive_notice="${RUNNER_TEMP:-/tmp}/shard-archive-notice-$section-$loc"
rm -f "$archive_notice"
if [ "${SHARD_FAST_OVERLAY_ONLY:-}" != 1 ]; then
  if ! retained_plan="$(node "$retained_tool" --manifest="$manifest_dir/$loc.jsonl" --dir="${SHARD_RETAINED_DIR:-}" --locale="$loc" --scope="$sub" --notice="$archive_notice")"; then
    echo "::error::$section-$loc shard: unusable retained list — refusing to publish" >&2
    printf 'retained pages: unusable list' > "${RUNNER_TEMP:-/tmp}/shard-fail-reason-$section-$loc" 2>/dev/null || true
    exit 1
  fi
  read -r retained_list retained_n archive_run <<< "$retained_plan"
  if [ "$retained_list" = 1 ]; then export SHARD_RETAINED_LIST="$SHARD_RETAINED_DIR/$loc.txt"; fi
  if [ "$retained_n" -gt 0 ] && [ "$SHARD_PUSH_MODE" != delta ]; then
    echo "::error::$section-$loc shard: $retained_n retained pages need SHARD_PUSH_MODE=delta, not $SHARD_PUSH_MODE — refusing to publish" >&2
    exit 1
  fi
fi

SECTION_UPPER="$(echo "$section" | tr a-z A-Z)"
ORIGIN_HOST="origin-$section-$loc.frontaliereticino.ch"
owners_json="$repo_root/scripts/lib/section-shard-owners.json"
if [ ! -r "$owners_json" ]; then
  echo "::error::cannot resolve section shard owner: missing or unreadable $owners_json" >&2
  exit 1
fi
if ! SHARD_OWNER="$(jq -ers --arg s "$section" '
  add | if has($s) then
    .[$s] | select(type == "string" and length > 0)
  else
    "valerielinc-ops"
  end
' "$owners_json" "$repo_root/scripts/lib/section-shard-site-owners.json" 2>/dev/null)"; then
  echo "::error::cannot resolve section shard owner for '$section' from $owners_json" >&2
  exit 1
fi
# The two editorial sections use public project Pages paths on the new owner.
# Other shards keep their existing custom origins.
# The owner of the editorial shards comes from the corpus identity, not a literal.
ARTICLE_SHARD_OWNER="$(jq -er '.articleShardOwner | select(type == "string" and length > 0)' "$repo_root/scripts/lib/corpus-identity.json" 2>/dev/null)" || {
  echo "::error::cannot resolve the editorial shard owner from scripts/lib/corpus-identity.json" >&2
  exit 1
}
case "$SHARD_OWNER/$section" in
  "$ARTICLE_SHARD_OWNER"/articolifrontaliere|"$ARTICLE_SHARD_OWNER"/articolisvizzera) ORIGIN_HOST='' ;;
esac
SHARD_REPO="${SHARD_REPO_OVERRIDE:-git@github.com:$SHARD_OWNER/frontaliere-$section-$loc.git}"
CDN_BASE_FIXED="https://cdn.frontaliereticino.ch"
if ! shard_guard_legacy_article_shard_write "$section" "$SHARD_REPO"; then
  exit 1
fi

if [ -z "${RUNNER_TEMP:-}" ]; then
  RUNNER_TEMP="$(mktemp -d)"
  echo "ℹ️ RUNNER_TEMP unset — using temp dir $RUNNER_TEMP"
fi

# The historical full, non-fatal CDN rewrite of the whole staged copy.
offload_full_stage() {
  ( cd "$stage_src" && CDN_BASE="$CDN_BASE_FIXED" node "$offload_script" ) \
    || echo "::warning::offload on $loc $section subtree returned non-zero (offload is fail-safe/exit-0; continuing)"
}

# offload_delta_stage <delta_output> — rewrite only the files the delta push
# reads from the staged copy: changed + unmanifested overlay (NUL lists,
# relative to $sub) plus the root 404.html. Returns non-zero when the list
# cannot be built or the strict partial pass fails; the caller then runs the
# full pass (idempotent, so no byte differs from the historical output).
offload_delta_stage() {
  local out="$1" list="$1/cdn-rewrite-files.txt"
  perl -e '
    use strict; use warnings;
    my ($prefix, $dest, @lists) = @ARGV;
    open my $o, ">:raw", $dest or die "open $dest: $!";
    local $/ = "\0";
    for my $f (@lists) {
      open my $i, "<:raw", $f or die "open $f: $!";
      while (defined(my $r = <$i>)) { $r =~ s{\0\z}{}; next if $r eq q{}; print {$o} "$prefix/$r\0"; }
      close $i;
    }
    close $o or die "close $dest: $!";
  ' "$sub" "$list" "$out/changed-files.txt" "$out/unmanifested-files.txt" || return 1
  if [ -f "$stage_src/dist/404.html" ]; then printf '404.html\0' >> "$list" || return 1; fi
  ( cd "$stage_src" && CDN_BASE="$CDN_BASE_FIXED" node "$offload_script" --files-from "$list" )
}

# Per-phase wall clock of one (section, locale) push. The fan-out only reports
# a total per section ([shard-timing]); for ticino that total is ~42 min and the
# log could not say whether it goes to the CDN rewrite, the clone of the
# previous shard, the overlay, `git add` or the push itself (run 37728960699:
# ~22 min before the overlay line, ~20 min from there to "pushed"). One line
# per phase, prefixed with the shard name because sections run in parallel:
#   [shard-phase] ticino-fr git-add 512s
# Measurement only: always returns 0, so it cannot trip the `set -e` subshell.
_shard_phase_t="$SECONDS"
shard_phase() {
  local now="$SECONDS"
  echo "[shard-phase] $section-$loc $1 $((now - _shard_phase_t))s" || true
  _shard_phase_t="$now"
  return 0
}

mark_jobs_fast_history_cap_recovery() {
  local marker="${JOBS_FAST_HISTORY_CAP_MARKER:-}"
  if [ -z "$marker" ]; then
    echo "::error::$section-$loc shard: history-cap recovery marker path is missing" >&2
    return 1
  fi
  if ! mkdir -p "$(dirname "$marker")" || ! : > "$marker"; then
    echo "::error::$section-$loc shard: could not write history-cap recovery marker" >&2
    return 1
  fi
  return 0
}

# A shard with kept pages cannot be rebuilt from the staged copy: stop and leave
# the published tree as it is. Call as `retained_stop <reason>; exit 1`.
retained_stop() {
  local why='pages kept by earlier publications may exist only there'
  if [ "$retained_n" -gt 0 ]; then why="$retained_n pages this build left out exist only there"; fi
  echo "::error::$section-$loc shard: $1 — refusing to replace the published tree: $why" >&2
  printf 'retained pages: %s' "$1" > "${RUNNER_TEMP:-/tmp}/shard-fail-reason-$section-$loc" 2>/dev/null || true
}

# published_unreadable <what> [kept pages]
# The gate could not read <what>. After a build that rendered every archive page
# (its manifest says so, and the count is right) nothing online is missing from
# the tree: publish, as before pages could be kept. After any other, stop.
published_unreadable() {
  local reason
  if [ "$retained_n" -eq 0 ] \
     && reason="$(node "$retained_tool" --manifest="$manifest_dir/$loc.jsonl" --locale="$loc" --scope="$sub" --rendered=1 2>&1)"; then
    echo "::warning::$section-$loc shard: $1 cannot be read — publishing all the same, because this build rendered every archive page (kept so far: ${2:-unknown})"
    return 0
  fi
  if [ "$retained_n" -gt 0 ]; then
    retained_stop "$1 cannot be read"
    return 1
  fi
  echo "::error::$section-$loc shard: $1 cannot be read, and this build does not say it rendered every archive page (${reason##*$'\n'}) — refusing to publish: some may exist only there" >&2
  printf '%s cannot be read, and the build does not say it rendered every archive page' "$1" \
    > "${RUNNER_TEMP:-/tmp}/shard-fail-reason-$section-$loc" 2>/dev/null || true
  return 1
}

# published_file <dir> <commit> <path>
# Content of a bookkeeping file of the published tree; nothing when it has none.
# Fails when the tree or the file cannot be read: that is not "none".
published_file() {
  local entry
  entry="$(shard_git_read "$clone_repo" -C "$1" ls-tree "$2" -- "$3")" || return 1
  if [ -z "$entry" ]; then return 0; fi
  shard_git_read "$clone_repo" -C "$1" show "$2:$3"
}

# archive_next_signature <published signature>
# `.shard-archive-run` once this complete build is online: itself and the one
# before, on which a build already running may rely.
archive_next_signature() {
  local earlier next="$archive_run"
  for earlier in $1; do
    if [ "$earlier" != "$archive_run" ]; then next="$next $earlier"; break; fi
  done
  printf '%s' "$next"
}

# archive_mark_delta <clone>
# Bookkeeping of the archive lane (scripts/lib/expired-archive-lane.mjs). A
# complete build signs the shard and starts a new list of changed pages; one
# that relies on the signature adds to that list. Any other build renders the
# archive without saying what it changed: the signature goes.
archive_mark_delta() {
  local clone="$1" signature
  signature="$(published_file "$clone" HEAD .shard-archive-run)" || return 1
  if [ "$retained_list" = 1 ] && [[ " $signature " = *" $archive_run "* ]]; then
    if [ -s "$delta_output/archive-changed.txt" ]; then
      shard_delta_add_file "$clone" "$delta_output/archive-changed.txt" .shard-archive-changed || return 1
    fi
    return 0
  fi
  if [ "$retained_list" = 0 ] && [ "$archive_run" != - ]; then
    shard_delta_add_text "$clone" .shard-archive-run "$(archive_next_signature "$signature")" || return 1
  elif [ -n "$signature" ]; then
    shard_delta_remove_file "$clone" .shard-archive-run || return 1
  fi
  shard_delta_remove_file "$clone" .shard-archive-changed
}

# main_push_gate <dir> <tree>
# The one check before anything reaches main, whichever way the tree was built.
# It reads the commit online now (`main_tip`), not the one this publication
# started from. If pages were kept there, or this build keeps some, every one of
# them must be in <tree>, and the push may only replace that same commit:
# `main_lease` holds it. Otherwise `main_lease` is empty and the push is the
# ordinary one.
main_push_gate() {
  local dir="$1" tree="$2" tip='' reader="$1" base="${delta_base_sha:-$remote_base_sha}" assumed=0 carried previous fast archive_signature rc=0
  local tip_file="$RUNNER_TEMP/shard-tip-$section-$loc.txt"
  local -a check
  if shard_git_read "$clone_repo" ls-remote "$clone_repo" refs/heads/main > "$tip_file"; then
    read -r tip _ < "$tip_file" || true
    rm -f "$tip_file"
    if [ -z "$tip" ]; then
      main_tip=''
      main_lease=''
      if [ "$retained_n" -eq 0 ]; then return 0; fi
      retained_stop 'the repository is empty'
      return 1
    fi
  else
    rm -f "$tip_file"
    if [ -z "$base" ] || ! GIT_NO_LAZY_FETCH=1 git -C "$dir" cat-file -e "$base^{commit}" 2>/dev/null; then
      published_unreadable 'the published branch'
      return
    fi
    # Check against the commit this publication read at the start: the push
    # replaces that one or fails.
    tip="$base"
    assumed=1
  fi
  if ! GIT_NO_LAZY_FETCH=1 git -C "$dir" cat-file -e "$tip^{commit}" 2>/dev/null; then
    reader="$RUNNER_TEMP/shard-tip-$section-$loc"
    rm -rf "$reader"
    if ! shard_git_read "$clone_repo" clone -q --bare --depth 1 --filter=tree:0 --single-branch --branch main "$clone_repo" "$reader" \
       || ! tip="$(git -C "$reader" rev-parse HEAD)"; then
      published_unreadable 'the published commit'
      return
    fi
  fi
  main_tip="$tip"
  if ! carried="$(published_file "$reader" "$tip" .shard-carried)"; then
    # The fast lane only adds to the commit it read: a lease on it is enough.
    if [ "$fast_overlay" != 1 ]; then
      published_unreadable 'the count of pages kept by the last publication'
      return
    fi
    carried=unknown
  fi
  if [ "${carried:-0}" = 0 ] && [ "$retained_list" = 0 ]; then
    main_lease=''
    if [ "$assumed" = 1 ]; then main_lease="$tip"; fi
    return 0
  fi
  main_lease="$tip"
  # A tree built as changes to a commit replaces that commit only. The fast
  # overlay is one too.
  if { [ "$delta_applied" = 1 ] || [ "$fast_overlay" = 1 ]; } && [ "$tip" != "$delta_base_sha" ]; then
    retained_stop 'another publication arrived in the meantime'
    return 1
  fi
  # It only adds pages, and lists the ones it wrote for the next publication.
  if [ "$fast_overlay" = 1 ]; then return 0; fi
  previous="$RUNNER_TEMP/shard-retained-previous-$section-$loc.jsonl"
  check=(--manifest="$manifest_dir/$loc.jsonl" --dir="${SHARD_RETAINED_DIR:-}" --locale="$loc" --scope="$sub"
    --previous="$previous" --stage="$dir" --tree="$tree" --notice="$archive_notice")
  if [ "$delta_applied" = 1 ]; then
    if ! archive_signature="$(published_file "$reader" "$tip" .shard-archive-run)"; then
      published_unreadable 'the signature of the published complete build' "$carried"
      return
    fi
    check+=(--payload="$delta_output/payload-files.txt" --base="$tip" --signature="$archive_signature" --changed="$delta_output/archive-changed-before.txt")
    fast="$delta_output/fast-pages.txt"
    if [ -f "$fast" ]; then check+=(--fast="$fast"); fi
  fi
  published_file "$reader" "$tip" "$(shard_delta_manifest_sidecar "$loc")" > "$previous" || rm -f "$previous"
  node "$retained_tool" "${check[@]}" || rc=$?
  rm -f "$previous"
  shard_phase retained-check
  case "$rc" in
    0) return 0 ;;
    3) published_unreadable 'the published manifest' "$carried" ;;
    *) retained_stop 'published archive pages would be lost'; return 1 ;;
  esac
}

# publish_main <commit|resumable|pat|flatten> <label or message> [seed]
# Every push of this script to main. Returns the push's own code; a refusal of
# the gate ends the shard, so no retry can go around it.
publish_main() {
  local kind="$1" text="$2" object="${3:-HEAD}" label="$section-$loc shard" checked="$main_lease" checked_tip="$main_tip" tree rc=0
  tree="$(git -C "$stage" rev-parse --verify "$object^{tree}")" || return 1
  if [ "$kind" != flatten ]; then
    # A tree too large for the remote is no failed push: nothing to retry.
    shard_report_largest_tree "$stage" "$tree" "$label" || rc=$?
    shard_phase largest-tree
    [ "$rc" -eq 0 ] || return "$rc"
    _push_attempted=1
  fi
  main_push_gate "$stage" "$tree" || exit 1
  if [ -n "$main_lease" ] && [ "$kind" != resumable ]; then
    object="$(git -C "$stage" rev-parse --verify "$object")" || return 1
  fi
  case "$kind" in
    commit)
      if [ -n "$main_lease" ]; then
        shard_push_with_retry "$stage" "$SHARD_REPO" "$object:refs/heads/main" "$label" "$main_lease"
      elif [ "$object" = HEAD ]; then
        shard_push_with_retry "$stage" "$SHARD_REPO" main "$label"
      else
        shard_push_with_retry "$stage" "$SHARD_REPO" "$object:main" "$label"
      fi
      ;;
    resumable)
      # Only ever advances main from its base, so a moved tip refuses it.
      section_shard_publish_resumable \
        "$stage" "$SHARD_REPO" "$delta_base_sha" "$object" \
        "$delta_checkpoint_ref" "$text" "$label" \
        "${SHARD_DELTA_CHECKPOINT_FILES:-10000}" "$4"
      ;;
    pat)
      if [ -n "$main_lease" ]; then
        shard_pat_push "$stage" "$SHARD_REPO" "$object:refs/heads/main" "$label" 1 "$text" "$main_lease"
      else
        shard_pat_push "$stage" "$SHARD_REPO" main "$label" 1 "$text"
      fi
      ;;
    flatten)
      # A second try: not over a commit that arrived since the first one.
      if [ -n "$checked$main_lease" ] && [ "$checked_tip" != "$main_tip" ]; then
        retained_stop 'another publication arrived in the meantime'
        exit 1
      fi
      shard_orphan_flatten_and_push "$stage" "$SHARD_REPO" "$text" "$label flatten" "$main_lease"
      ;;
  esac
}

# retained_drop_history <stage> <published_commit> <message>
# Replace the commit just published with one that has the same tree and no
# parents. `--thin` makes git treat what the remote already has as known, and
# window 0 keeps it from reading old blobs as delta bases: without them a push
# from a blob-less clone first downloads every blob of the shard. Lazy fetches
# are refused, so a git that ignores `--thin` fails here instead. The content
# is already online: a failure only leaves the history for the next push.
retained_drop_history() {
  local dir="$1" published="$2" message="$3" commit
  if shard_delta_add_text "$dir" .shard-deploys 1 0 \
     && commit="$(git -C "$dir" commit-tree "$(git -C "$dir" write-tree --missing-ok)" -m "$message")" \
     && GIT_NO_LAZY_FETCH=1 git -C "$dir" -c pack.window=0 push -q --thin \
          --force-with-lease="refs/heads/main:$published" "$SHARD_REPO" "$commit:refs/heads/main"; then
    echo "$section-$loc shard: history cap $SHARD_HISTORY_CAP reached (dcount=$dcount) — same tree republished without history"
    vacancy_terminal_commit="$commit"
  else
    echo "::warning::$section-$loc shard: published, but its history could not be dropped — retrying at the next push"
  fi
}

push_section_shard() {
  local key_var key_val stage stage_src keyfile src_n prev_n rc missing_deploy_key fallback_token editorial_server_auth=0 source_path_layout manifest_path_layout
  local private_tmp previous_tmpdir
  _shard_phase_t="$SECONDS"
  SHARD_PUSH_FAIL_REASON_FILE="${RUNNER_TEMP:-/tmp}/shard-fail-reason-$section-$loc"
  : > "$SHARD_PUSH_FAIL_REASON_FILE" 2>/dev/null || true
  LOC_UPPER="$(echo "$loc" | tr a-z A-Z)"
  # Per-section-per-locale deploy key via indirect expansion (mirrors push-locale-shard.sh).
  key_var="SHARD_${SECTION_UPPER}_${LOC_UPPER}_DEPLOY_KEY"
  key_val="${!key_var:-}"
  missing_deploy_key=0
  if shard_uses_editorial_server_auth "$SHARD_REPO"; then
    editorial_server_auth=1
  elif [ -z "$key_val" ]; then
    fallback_token="$(shard_push_token_for_repo "$SHARD_REPO")"
    if [ -z "$fallback_token" ]; then
      echo "::error::no $key_var secret and no PAT for $SHARD_REPO — cannot publish $loc $section shard" >&2
      return 1
    fi
    if [ "$retained_n" -gt 0 ]; then
      retained_stop "no $key_var secret, and the PAT path publishes a full overlay"
      return 1
    fi
    missing_deploy_key=1
    echo "::warning::no $key_var secret — publishing $loc $section shard with the PAT fallback; provision or rotate the deploy key"
  fi
  if [ ! -d "$dist_dir/$sub" ]; then
    echo "$dist_dir/$sub absent — skipping $loc $section shard push"; return 0
  fi

  # The durable registry is the publisher's source of truth. A failed read
  # must stop before selecting a canonical layout for this locale.
  if ! section_tree_load_layout_registry; then return 1; fi
  # The durable registry names the target layout, but it does not prove that
  # this shard's remote HEAD has already been migrated. Keep delta mode until
  # the remote tree is inspected below; a newly registered section must retain
  # its resumable canonical-to-hash migration path.
  if section_tree_uses_hash_fanout "$section" && [ "${SHARD_PUSH_VERIFY:-}" = 1 ]; then
    echo "::notice::$section-$loc shard: skipping advisory delta verifier for the existing hash-v1 layout"
    SHARD_PUSH_VERIFY=0
  fi
  source_path_layout="$(section_tree_layout "$section")" || return 1

  if section_tree_uses_hash_fanout "$section" && ! section_tree_require_worker_layout "$section" "$sub"; then
    return 1
  fi

  # Place generic helper scratch files (notably git-push retry transcripts)
  # under a section-scoped directory that the timeout trap can remove.
  previous_tmpdir="${TMPDIR:-}"
  private_tmp="$RUNNER_TEMP/section-shard-push-tmp-$section-$loc"
  mkdir -p "$private_tmp" || return 1
  export TMPDIR="$private_tmp"

  # ── Stage subtree + offload (CDN refs) on the STAGED copy ────────────────
  # Hardlink the RAW subtree into <stage_src>/<sub> (offload needs it under a
  # dir literally named "dist"), then run the canonical offload with a FIXED
  # CDN_BASE. Offloading a separate copy (not the in-dist one) means it is
  # offloaded EXACTLY ONCE — no double window.__CDN_DATA_BASE__ injection even
  # though this leg's own offload also runs over the real dist.
  stage_src="$RUNNER_TEMP/${section}-src-$loc"
  rm -rf "$stage_src"; mkdir -p "$stage_src/dist/$(dirname "$sub")"
  cp -al "$dist_dir/$sub" "$stage_src/dist/$sub" 2>/dev/null || cp -r "$dist_dir/$sub" "$stage_src/dist/$sub"
  if [ "$loc" = "it" ] && [ -f "$dist_dir/404.html" ]; then
    cp "$dist_dir/404.html" "$stage_src/dist/404.html"
  fi
  shard_phase stage-source
  # SHARD_DELTA_CDN_REWRITE=changed (delta mode only): defer the rewrite until
  # the delta plan says which staged files the push will actually read.
  rm -f "$RUNNER_TEMP/shard-cdn-partial-$section-$loc" "$RUNNER_TEMP/shard-cdn-done-$section-$loc"
  cdn_rewrite_deferred=0
  if shard_cdn_rewrite_enabled "$SHARD_PUSH_MODE"; then
    cdn_rewrite_deferred=1
    echo "$section-$loc shard: SHARD_DELTA_CDN_REWRITE=changed — CDN rewrite deferred to the delta plan"
  else
    offload_full_stage
  fi
  shard_phase cdn-rewrite

  src_n="$(shard_count_files "$stage_src/dist/$sub")"
  printf '%s' "$src_n" > "$RUNNER_TEMP/shard-srcn-$section-$loc"
  shard_phase count-source

  stage="$RUNNER_TEMP/shard-$section-$loc"
  keyfile="$RUNNER_TEMP/shard_${section}_${loc}_key"
  if [ "$editorial_server_auth" = 1 ]; then
    unset GIT_SSH_COMMAND
  elif [ "$missing_deploy_key" = 0 ]; then
    printf '%s\n' "$key_val" > "$keyfile" && chmod 600 "$keyfile"
    # Keep long section pushes alive while GitHub is processing multi-GB packs;
    # the PAT fallback still handles a remote that closes the transport.
    export GIT_SSH_COMMAND="ssh -i $keyfile -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=30 -o ServerAliveCountMax=6 -o TCPKeepAlive=yes"
  else
    # There is no SSH credential to use for the clone or push. The full path
    # below reads the public shard over HTTPS and publishes the complete,
    # freshly-built subtree with the PAT.
    unset GIT_SSH_COMMAND
  fi

  # Guarded build+push in ONE `set -e` subshell (see push-locale-shard.sh for
  # the full rationale: standalone subshell + captured $?; explicit full/delta
  # modes with an orphan force-push fail-safe; history cap to bound .git
  # growth).
  (
    set -e
    if [ "$editorial_server_auth" = 1 ]; then
      SHARD_REPO="$(shard_https_push_url "$SHARD_REPO")"
      shard_use_editorial_https_credentials
    fi
    rm -rf "$stage"; mkdir -p "$stage"
    SHARD_HISTORY_CAP="${SHARD_HISTORY_CAP:-50}"
    incremental=0
    dcount=0
    prev_n=0
    remote_base_sha=''
    # Set by main_push_gate when the push must replace exactly that commit.
    main_lease=''
    main_tip=''
    clone_repo="$SHARD_REPO"
    archive_published=''
    remote_layout_fanned=0
    delta_path_layout=canonical
    layout_migration=0
    delta_applied=0
    SECTION_TREE_LAYOUT_MOVE_COUNT=0
    SHARD_DELTA_LAYOUT_MOVED_PATHS=0
    delta_requested=0
    delta_sidecar=''
    current_manifest=''
    delta_snapshot=''
    delta_fallback_reason=''
    delta_output="$RUNNER_TEMP/shard-delta-$section-$loc"
    delta_kept_files="$delta_output/payload-files.txt"
    delta_history_cap="$SHARD_HISTORY_CAP"
    if [ "$retained_n" -gt 0 ]; then
      delta_kept_files="$delta_output/kept-files.txt"
      # At the cap this shard publishes as usual, then retained_drop_history.
      delta_history_cap=2147483647
    fi
    verify_ready=0
    verify_snapshot=''
    verify_base_tree=''
    verify_plan_tree=''
    verify_plan_seconds=0
    verify_stage="$RUNNER_TEMP/shard-push-verify-stage-$section-$loc"
    verify_output="$RUNNER_TEMP/shard-push-verify-plan-$section-$loc"
    cdn_rewrite_partial=0
    delta_base_sha=''
    delta_checkpoint_ref=''
    fast_overlay=0

    vacancy_terminal_mode=''
    vacancy_terminal_commit=''

    # Preserve the caller's requested mode: hash-v1 detection may switch the
    # effective mode to full, and a missing deploy key deliberately skips the
    # SSH delta clone, but both fallbacks still need the current manifest
    # snapshot to bootstrap the next delta publication.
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
          "$sub" "$stage_src/dist" "$manifest_tool" "$verify_output" \
          "$SHARD_HISTORY_CAP" "$section-$loc shard" \
        && verify_snapshot="$SHARD_VERIFY_SNAPSHOT" \
        && shard_delta_verify_add_service_tree \
            "$verify_stage" "$ORIGIN_HOST" \
            "<!doctype html><meta charset=utf-8><title>frontaliereticino.ch $section-$loc shard</title>" \
            '' '' "$([ "$loc" = it ] && printf '%s' "$stage_src/dist/404.html" || true)" \
            "$verify_snapshot" "$delta_sidecar" \
        && verify_n="$(shard_count_files "$stage_src/dist/$sub")" \
        && verify_dcount="$SHARD_VERIFY_DCOUNT" \
        && shard_delta_add_text "$verify_stage" .shard-filecount "$verify_n" 0 \
        && shard_delta_add_text "$verify_stage" .shard-deploys "$((verify_dcount + 1))" 0 \
        && shard_delta_add_text "$verify_stage" .shard-source "$(shard_source_stamp)" 0 \
        && verify_base_tree="$SHARD_VERIFY_BASE_TREE" \
        && verify_plan_tree="$(git -C "$verify_stage" write-tree --missing-ok)"; then
        verify_plan_seconds="$((SECONDS - verify_started))"
        verify_ready=1
        delta_snapshot="$verify_snapshot"
      else
        echo "::warning::[shard-push-verify] $section-$loc plan unavailable: ${SHARD_VERIFY_REASON:-advisory preparation failure}"
      fi
      shard_phase verify-plan
    fi

    if [ "$missing_deploy_key" != 1 ] && [ "$delta_requested" = 1 ]; then
      if shard_delta_clone_and_prepare \
          "$stage" "$SHARD_REPO" "$current_manifest" "$delta_sidecar" \
          "$sub" "$stage_src/dist" "$manifest_tool" "$delta_output" \
          "$delta_history_cap" "$section-$loc shard" "${SHARD_DELTA_FULL_REWRITE_THRESHOLD:-0.9}" \
          "$sub" "$source_path_layout"; then
        delta_snapshot="$delta_output/snapshot.jsonl"
        delta_base_sha="$(git -C "$stage" rev-parse HEAD)"
        delta_checkpoint_ref="refs/heads/shard-resume/$section-$loc-$delta_base_sha"
        remote_layout_fanned="$SHARD_DELTA_REMOTE_LAYOUT_FANNED"
        delta_path_layout="$SHARD_DELTA_PATH_LAYOUT"
        delta_apply_ok=1
        # Pages the fast lane added that this build does not have yet: their
        # absence from the payload is no removal (scripts/lib/shard-fast-added.mjs).
        rm -f "$delta_output/fast-added-before.txt" "$delta_output/fast-added.txt"
        if [ -n "$(git -C "$stage" ls-tree HEAD -- .shard-fast-added)" ]; then
          if git -C "$stage" show HEAD:.shard-fast-added > "$delta_output/fast-added-before.txt" \
             && node "$fast_added_tool" --ledger="$delta_output/fast-added-before.txt" \
                  --payload="$delta_output/payload-files.txt" --kept="$delta_kept_files" --out="$delta_output"; then
            delta_kept_files="$delta_output/kept-with-fast.txt"
          else
            delta_apply_ok=0
            delta_fallback_reason='list of the pages the fast lane added unreadable'
          fi
        fi
        if [ "$SHARD_DELTA_FULL_REWRITE" = 1 ]; then
          echo "$section-$loc shard: manifest delta selected full-rewrite fast path"
          if [ "$cdn_rewrite_deferred" = 1 ]; then
            offload_full_stage
            cdn_rewrite_deferred=0
            cdn_rewrite_partial=0
          fi
          if ! shard_delta_remove_stale_payload_paths \
              "$stage" "$sub" "$delta_kept_files" "$delta_output/removed.txt" 1 \
              "$delta_output/manifest-covered-files.txt" "$delta_path_layout"; then
            delta_apply_ok=0
            delta_fallback_reason="${SHARD_DELTA_REASON:-full rewrite tombstone check failed}"
          fi
        else
          if [ "$cdn_rewrite_deferred" = 1 ]; then
            if offload_delta_stage "$delta_output"; then
              cdn_rewrite_partial=1
            else
              echo "::warning::$section-$loc shard: partial CDN rewrite failed — rewriting the whole staged copy"
              offload_full_stage
              cdn_rewrite_deferred=0
            fi
          fi
          if ! shard_delta_check_unchanged_payload_paths \
              "$stage" "$sub" "$delta_output/unchanged-files.txt" "$delta_path_layout"; then
            delta_apply_ok=0
            delta_fallback_reason="${SHARD_DELTA_REASON:-delta unchanged payload check failed}"
          fi
          if [ "$delta_apply_ok" = 1 ] && ! shard_delta_remove_stale_payload_paths \
              "$stage" "$sub" "$delta_kept_files" "$delta_output/removed.txt" 1 \
              "$delta_output/manifest-covered-files.txt" "$delta_path_layout"; then
            delta_apply_ok=0
            delta_fallback_reason="${SHARD_DELTA_REASON:-delta tombstone application failed}"
          fi
        fi
        if [ "$delta_apply_ok" = 1 ] && ! shard_delta_apply_source_tree \
            "$stage" "$stage_src/dist/$sub" "$sub" \
            "$delta_output/changed-files.txt" \
            "$delta_output/unmanifested-files.txt" \
            "$delta_output/payload-files.txt" "$SHARD_DELTA_WRITE_ALL" "$delta_path_layout"; then
          delta_apply_ok=0
          delta_fallback_reason='delta source application failed'
        fi
        if [ "$delta_apply_ok" = 1 ]; then
          if ! shard_delta_add_text "$stage" .nojekyll ''; then delta_apply_ok=0; fi
          if ! shard_delta_sync_cname "$stage" "$ORIGIN_HOST"; then delta_apply_ok=0; fi
          if [ -f "$stage_src/dist/404.html" ]; then
            if ! shard_delta_add_file "$stage" "$stage_src/dist/404.html" 404.html; then delta_apply_ok=0; fi
          elif ! shard_delta_remove_file "$stage" 404.html; then
            delta_apply_ok=0
          fi
          if ! shard_delta_add_text "$stage" index.html "<!doctype html><meta charset=utf-8><title>frontaliereticino.ch $section-$loc shard</title>"; then delta_apply_ok=0; fi
          if ! shard_delta_add_file "$stage" "$delta_snapshot" "$delta_sidecar"; then delta_apply_ok=0; fi
        fi
        if [ "$delta_apply_ok" = 1 ]; then
          if ! shard_assert_source_paths_indexed \
              "$stage" "$stage_src/dist/$sub" "$sub" "$section-$loc shard" "$delta_path_layout"; then
            delta_apply_ok=0
            delta_fallback_reason="${SHARD_DELTA_REASON:-delta source path integrity check failed}"
          fi
        fi
        if [ "$delta_apply_ok" = 1 ]; then
          n="$(shard_delta_count_files "$stage" "$sub")"
          if [ ! -s "$stage_src/dist/$sub/index.html" ]; then
            delta_apply_ok=0
            delta_fallback_reason='delta source index is empty'
          elif [ "$n" -lt "$src_n" ]; then
            delta_apply_ok=0
            delta_fallback_reason="delta integrity check failed (indexed $n, source $src_n)"
          elif shard_delta_shrink_exceeded "$SHARD_DELTA_PREV_N" "$n" "${SHARD_SHRINK_GUARD_PCT:-50}"; then
            delta_apply_ok=0
            delta_fallback_reason="shrink guard would reject $SHARD_DELTA_PREV_N -> $n files (>${SHARD_SHRINK_GUARD_PCT:-50}%)"
          fi
        fi
        if [ "$delta_apply_ok" = 1 ]; then
          dcount="$SHARD_DELTA_DCOUNT"
          prev_n="$SHARD_DELTA_PREV_N"
          incremental=1
          if ! shard_delta_add_text "$stage" .shard-filecount "$n" 0; then delta_apply_ok=0; fi
          if ! shard_delta_add_text "$stage" .shard-deploys "$((dcount + 1))" 0; then delta_apply_ok=0; fi
          if ! shard_delta_add_text "$stage" .shard-source "$(shard_source_stamp)" 1; then delta_apply_ok=0; fi
          if ! carried_n="$(shard_read_counter "$stage" .shard-carried)" \
             || ! IFS= read -r carried_now < "$delta_output/carried.txt"; then
            delta_apply_ok=0
            delta_fallback_reason='kept page counter unreadable'
          else
            if [ "$carried_now" -gt 0 ]; then
              if ! shard_delta_add_text "$stage" .shard-carried "$carried_now" 0; then delta_apply_ok=0; fi
            elif [ "$carried_n" -gt 0 ]; then
              if ! shard_delta_remove_file "$stage" .shard-carried; then delta_apply_ok=0; fi
            fi
            # Pages of the fast lane this build replaced or removed leave its list.
            if [ -s "$delta_output/fast-kept.txt" ]; then
              if ! shard_delta_add_file "$stage" "$delta_output/fast-kept.txt" .shard-fast-pages; then delta_apply_ok=0; fi
            elif [ -f "$delta_output/fast-pages.txt" ]; then
              if ! shard_delta_remove_file "$stage" .shard-fast-pages; then delta_apply_ok=0; fi
            fi
            if [ -s "$delta_output/fast-added.txt" ]; then
              if ! shard_delta_add_file "$stage" "$delta_output/fast-added.txt" .shard-fast-added; then delta_apply_ok=0; fi
            elif [ -f "$delta_output/fast-added-before.txt" ]; then
              if ! shard_delta_remove_file "$stage" .shard-fast-added; then delta_apply_ok=0; fi
            fi
            if ! archive_mark_delta "$stage"; then delta_apply_ok=0; fi
          fi
        fi
        if [ "$delta_apply_ok" != 1 ] && [ -z "$delta_fallback_reason" ]; then
          delta_fallback_reason='delta index update failed'
        fi
        if [ "$delta_apply_ok" = 1 ]; then
          delta_applied=1
          echo "$section-$loc shard: delta indexed tree, $n files (src $src_n, prev $prev_n, changed=$SHARD_DELTA_CHANGED_FILES, unmanifested-overlay=$SHARD_DELTA_UNMANIFESTED_FILES, reused=$SHARD_DELTA_REUSED_FILES, removed=$SHARD_DELTA_REMOVED_FILES, full-rewrite=$SHARD_DELTA_FULL_REWRITE, deploys-since-flatten=$((dcount + 1)))"
        fi
      else
        if [ "${SHARD_DELTA_REMOTE_LAYOUT_FANNED:-0}" = 1 ]; then
          remote_layout_fanned=1
          echo "::notice::$section-$loc shard: remote HEAD already uses the hash-v1 layout — using a full canonical overlay"
          SHARD_PUSH_MODE=full
          rm -rf "$stage"; mkdir -p "$stage"
          delta_fallback_reason="${SHARD_DELTA_REASON:-remote layout already hash-fanned}"
        else
          delta_fallback_reason="${SHARD_DELTA_REASON:-remote delta preparation failed}"
        fi
      fi
      if [ "$delta_applied" != 1 ] && [ "$retained_n" -gt 0 ]; then
        # The staged files are hardlinks into dist/: let the caller complete
        # their CDN rewrite, as after any other failed push.
        if [ "$cdn_rewrite_deferred" = 1 ]; then
          printf '%s\n%s\n%s\n' "$stage_src" "$offload_script" "$CDN_BASE_FIXED" \
            > "$RUNNER_TEMP/shard-cdn-partial-$section-$loc"
        fi
        retained_stop "delta not possible ($delta_fallback_reason)"
        exit 1
      fi
      if [ "$delta_applied" != 1 ]; then
        if [ -z "$delta_snapshot" ] && [ -s "$current_manifest" ] \
            && shard_manifest_snapshot "$current_manifest" "$sub" "$stage_src/dist" "$manifest_tool" "$delta_output"; then
          delta_snapshot="$delta_output/snapshot.jsonl"
        fi
        echo "::warning::$section-$loc shard: delta fallback: fallback reason=$delta_fallback_reason — using full overlay"
      fi
      shard_phase delta-plan
    fi

    # The PAT path cannot perform the SSH delta clone. It still publishes a
    # complete overlay, so seed that tree with a sidecar only when the current
    # source manifest independently validates against the staged payload.
    if [ "$missing_deploy_key" = 1 ] && [ "$delta_requested" = 1 ] \
       && [ -s "$current_manifest" ] \
       && shard_manifest_snapshot "$current_manifest" "$sub" "$stage_src/dist" "$manifest_tool" "$delta_output"; then
      delta_snapshot="$delta_output/snapshot.jsonl"
    fi

    if [ "$delta_applied" != 1 ]; then
      if [ "$SHARD_PUSH_MODE" = delta ]; then
        rm -rf "$stage"; mkdir -p "$stage"
      fi
      # Full fallback reads EVERY staged file: complete the deferred rewrite
      # first (idempotent over the files a partial pass already rewrote).
      if [ "$cdn_rewrite_deferred" = 1 ]; then
        echo "$section-$loc shard: delta fell back to full — rewriting the whole staged copy"
        offload_full_stage
        cdn_rewrite_deferred=0
        cdn_rewrite_partial=0
        shard_phase cdn-rewrite-after-fallback
      fi
      if [ "$missing_deploy_key" = 1 ]; then
        if ! clone_repo="$(shard_https_push_url "$SHARD_REPO")"; then
          echo "::error::$section-$loc shard: deploy key missing and no HTTPS GitHub URL can be derived from '$SHARD_REPO' — refusing the fallback push" >&2
          exit 1
        fi
        echo "$section-$loc shard: deploy key missing — reading the current tree over HTTPS before the PAT fallback"
      fi
      if git clone -q --depth 1 --filter=blob:none --no-checkout \
           "$clone_repo" "$stage" 2>/dev/null \
         && [ -d "$stage/.git" ]; then
        if git -C "$stage" rev-parse -q --verify HEAD >/dev/null 2>&1; then
          remote_base_sha="$(git -C "$stage" rev-parse HEAD)"
          archive_published="$(published_file "$stage" HEAD .shard-archive-run || true)"
          remote_layout_probe_rc=0
          shard_probe_remote_layout "$stage" "$sub" || remote_layout_probe_rc=$?
          case "$remote_layout_probe_rc" in
            1) remote_layout_fanned=1 ;;
            2) echo "::warning::$section-$loc shard: remote layout probe unreadable — keeping the full overlay" >&2 ;;
          esac
          if [ "$remote_layout_fanned" -ge 1 ] \
             && [ "$source_path_layout" != canonical ] \
             && [ "$SHARD_PUSH_MODE" = delta ]; then
            echo "::notice::$section-$loc shard: remote HEAD already uses the hash-v1 layout — using a full canonical overlay"
            SHARD_PUSH_MODE=full
          fi
        fi
        # git-plumbing reads (git show HEAD:<path>), NOT working-tree file
        # checks — --no-checkout NEVER materializes a working-tree file, so a
        # `[ -f "$stage/.shard-deploys" ]` check here was always false (see
        # scripts/lib/shard-git-helpers.sh header for the full incident).
        # A listed-but-unreadable marker is not a zero: flatten the staged
        # payload to the same orphan path used at the history cap, so a failed
        # lazy-fetch cannot bypass SHARD_HISTORY_CAP.
        if ! dcount="$(shard_read_counter "$stage" .shard-deploys)" \
          || ! prev_n="$(shard_read_counter "$stage" .shard-filecount)"; then
          # With a missing deploy key, an existing HEAD is the only
          # trustworthy proof that this is not a first publish. Never turn an
          # unreadable remote baseline into an orphan seed: the PAT fallback
          # must fail closed before it can bypass the shrink guard.
          if [ "$missing_deploy_key" = 1 ] \
            && git -C "$stage" rev-parse -q --verify HEAD >/dev/null 2>&1; then
            echo "::error::$section-$loc shard: remote HEAD has an unreadable bookkeeping marker — refusing PAT fallback without the remote shrink baseline" >&2
            exit 1
          fi
          if [ "${SHARD_FAST_OVERLAY_ONLY:-}" = 1 ]; then
            echo "::error::$section-$loc shard: fast overlay requires readable remote bookkeeping; refusing orphan fallback" >&2
            exit 1
          fi
          echo "::warning::$section-$loc shard: marker lazy-fetch failed — flattening before full overlay"
          rm -rf "$stage"; mkdir -p "$stage"
          shard_orphan_init "$stage"
          dcount=0
          prev_n=0
        # The fast overlay may take the last slot (dcount reaches the cap): the
        # threshold that stops it must be the one that makes a full push flatten.
        elif [ "${SHARD_FAST_OVERLAY_ONLY:-}" = 1 ] \
          && [ "$dcount" -ge "$SHARD_HISTORY_CAP" ]; then
          mark_jobs_fast_history_cap_recovery
          echo "::error::$section-$loc shard: fast overlay reached history cap; refusing orphan flatten" >&2
          exit 1
        elif [ "$dcount" -ge "$SHARD_HISTORY_CAP" ]; then
          echo "$section-$loc shard: history cap $SHARD_HISTORY_CAP reached (dcount=$dcount) — flattening with orphan force-push"
          rm -rf "$stage"; mkdir -p "$stage"
          shard_orphan_init "$stage"
          dcount=0
        else
          incremental=1
          if [ "${SHARD_FAST_OVERLAY_ONLY:-}" = 1 ] && [ "$SHARD_PUSH_MODE" = fast-overlay ]; then
            fast_overlay=1
          else
            find "$stage" -mindepth 1 -maxdepth 1 ! -name '.git' -exec rm -rf {} + 2>/dev/null || true
          fi
        fi
      else
        if [ "$missing_deploy_key" = 1 ]; then
          echo "::error::$section-$loc shard: HTTPS read failed while the deploy key is missing — refusing to publish without the remote shrink baseline" >&2
          exit 1
        fi
        if [ "${SHARD_FAST_OVERLAY_ONLY:-}" = 1 ]; then
          echo "::error::$section-$loc shard: fast overlay could not read the existing remote; refusing first-push/orphan fallback" >&2
          exit 1
        fi
        echo "$section-$loc shard: no prior clone (first push / transient) — full orphan push"
        shard_orphan_init "$stage"
      fi
      shard_phase clone-previous

      if [ "$fast_overlay" = 1 ]; then
        fast_overlay_receipt="$RUNNER_TEMP/fast-overlay-$section-$loc.json"
        rm -f "$fast_overlay_receipt"
        if ! node "$repo_root/scripts/ci/shard-fast-overlay.mjs" \
          --stage "$stage" \
          --source "$stage_src/dist/$sub" \
          --section "$section" \
          --sub "$sub" \
          --previous-count "$prev_n" \
          --source-count "$src_n" \
          --next-deploy-count "$((dcount + 1))" \
          --source-sha "$(shard_source_stamp)" \
          --out "$fast_overlay_receipt"; then
          echo "::error::$section-$loc shard: append-only overlay failed" >&2
          exit 1
        fi
        n="$(jq -er '.fileCount | numbers' "$fast_overlay_receipt")"
        fast_changed="$(jq -er '.contentChanges | numbers' "$fast_overlay_receipt")"
        fast_tree="$(jq -er '.tree | strings' "$fast_overlay_receipt")"
        [ "$n" -ge "$prev_n" ] || {
          echo "::error::$section-$loc shard: append-only overlay unexpectedly shrank $prev_n -> $n files" >&2
          exit 1
        }
        if ! shard_assert_source_paths_indexed \
          "$stage" "$stage_src/dist/$sub" "$sub" "$section-$loc shard" "$source_path_layout"; then
          exit 1
        fi
        delta_base_sha="$(git -C "$stage" rev-parse HEAD)"
        delta_checkpoint_ref="refs/heads/shard-resume/$section-$loc-$delta_base_sha"
        SHARD_DELTA_CONTENT_CHANGES="$fast_changed"
        SHARD_DELTA_CHANGED_FILES="$fast_changed"
        SHARD_DELTA_REMOVED_FILES=0
        SHARD_DELTA_DCOUNT="$dcount"
        SHARD_DELTA_PREV_N="$prev_n"
        delta_applied=1
        echo "$section-$loc shard: append-only fast overlay, source=$src_n changed=$fast_changed files=$n tree=$fast_tree"
        shard_phase fast-overlay
      else
      : > "$stage/.nojekyll"
      if [ -n "$ORIGIN_HOST" ]; then
        printf '%s' "$ORIGIN_HOST" > "$stage/CNAME"
      else
        rm -f -- "$stage/CNAME" || exit 1
      fi
      if [ -f "$stage_src/dist/404.html" ]; then cp "$stage_src/dist/404.html" "$stage/404.html"; fi
      printf '<!doctype html><meta charset=utf-8><title>frontaliereticino.ch %s-%s shard</title>' "$section" "$loc" > "$stage/index.html"
      # Copy the offloaded subtree at its canonical path (hardlink when same-fs).
      mkdir -p "$stage/$(dirname "$sub")"
      cp -al "$stage_src/dist/$sub" "$stage/$sub" 2>/dev/null || cp -r "$stage_src/dist/$sub" "$stage/$sub"
      shard_phase overlay-copy
      # A delta request may switch SHARD_PUSH_MODE to full when the remote is
      # already hash-fanned. The validated current snapshot is still the safe
      # baseline for the next publish, so persist it during that full overlay
      # instead of forcing every later run through the same fallback again.
      if [ -n "$delta_sidecar" ] \
         && [ -n "$delta_snapshot" ] && [ -s "$delta_snapshot" ]; then
        mkdir -p "$stage/$(dirname "$delta_sidecar")"
        cp "$delta_snapshot" "$stage/$delta_sidecar"
      fi

      n="$(shard_count_files "$stage/$sub")"
      test -s "$stage/$sub/index.html"
      [ "$n" -ge "$src_n" ]
      # Shrink guard (defect A, issue #4881): refuse a push whose tree lost
    # more than SHARD_SHRINK_GUARD_PCT% of its previous file count — the
    # data-loss hazard this guards against is a future change that stops
    # emitting this section into dist/ while the section still exists on its
    # shard: this early-return ("$dist_dir/$sub absent") would otherwise let
    # a caller reach here with a near-empty tree and force-push it, wiping
    # the shard. Threshold is configurable (default 50, unchanged from the
    # previous hardcoded behaviour); SHARD_SHRINK_GUARD_OVERRIDE_<SECTION>_
    # <LOCALE>=true allows a verified INTENTIONAL shrink to proceed — still
    # logged loudly (never silent), per AGENTS.md Non-Negotiable #2 (never
    # downgrade a real regression to a silent pass).
    # A refused shrink is self-perpetuating: the push never lands, so
    # .shard-filecount never advances and the NEXT deploy re-trips identically.
    # Only a human ends it — either with the env override below (break-glass,
    # unpinned) or with a pinned entry in section-shard-shrink-acks.json, which
    # matches one exact prev->new transition and goes inert once it lands
    # (issues #5220/#5221/#5222 — giura fr/en/de refused the same legitimate
    # 4948->1259 correction on every deploy while serving fabricated pages).
    SHARD_SHRINK_GUARD_PCT="${SHARD_SHRINK_GUARD_PCT:-50}"
    shrink_override_var="SHARD_SHRINK_GUARD_OVERRIDE_${SECTION_UPPER}_${LOC_UPPER}"
    if [ "$prev_n" -gt 0 ] && [ "$(( n * 100 ))" -lt "$(( prev_n * (100 - SHARD_SHRINK_GUARD_PCT) ))" ]; then
      shrink_acked=0; ack_msg="override not set; acks not consulted"
      if [ "${!shrink_override_var:-}" != "true" ]; then
        # Fails CLOSED: any non-zero exit (no entry, moved baseline, below the
        # floor, unreadable file) leaves shrink_acked=0 and the push is refused.
        if ack_msg="$(node "$repo_root/scripts/lib/shrink-ack-check.mjs" \
            --section "$section" --locale "$loc" --prev "$prev_n" --new "$n" 2>&1)"; then
          shrink_acked=1
        fi
      fi
      if [ "${!shrink_override_var:-}" = "true" ] || [ "$shrink_acked" = 1 ]; then
        echo "::warning::$section-$loc shard would shrink $prev_n -> $n files (>${SHARD_SHRINK_GUARD_PCT}%) — proceeding with an INTENTIONAL shrink push (verify this was expected): $ack_msg"
      else
        echo "::error::$section-$loc shard would shrink $prev_n -> $n files (>${SHARD_SHRINK_GUARD_PCT}%) — refusing push (suspected build regression). Not acknowledged: $ack_msg. If this shrink is verified intentional, add a pinned entry to scripts/lib/section-shard-shrink-acks.json (preferred) or set $shrink_override_var=true"
        # Hand the REAL cause to report-shard-push-failure.mjs so the filed issue
        # leads with it instead of a generic checklist that starts at auth.
        printf 'shrink guard refused: %s -> %s files (>%s%%)' "$prev_n" "$n" "$SHARD_SHRINK_GUARD_PCT" \
          > "${RUNNER_TEMP:-/tmp}/shard-fail-reason-$section-$loc" 2>/dev/null || true
        exit 1
      fi
    fi
    printf '%s' "$n" > "$stage/.shard-filecount"
    printf '%s' "$((dcount + 1))" > "$stage/.shard-deploys"
    shard_source_stamp > "$stage/.shard-source"
    # A whole tree carries only what is written here: without this the shard is unsigned.
    if [ "$retained_list" = 0 ] && [ "$archive_run" != - ]; then
      archive_next_signature "$archive_published" > "$stage/.shard-archive-run"
    fi
    shard_phase count-and-guards
    echo "$section-$loc shard: $(du -sh "$stage" 2>/dev/null | cut -f1), $n files (src $src_n, prev $prev_n, incremental=$incremental, deploys-since-flatten=$((dcount + 1)))"
    shard_phase disk-usage
      fi
    fi

    # Measure the canonical representation before mutating the stage. The
    # route probe above records an initial Worker confirmation; the stage
    # helper revalidates the live route after this measurement and only then
    # lets the tool rewrite the filesystem or index.
    if [ "$delta_applied" = 1 ]; then
      if ! section_tree_evaluate_and_apply "$section" "$loc" "$stage" "$sub" index "$section-$loc shard"; then
        echo "::error::$section-$loc shard: automatic tree fan-out staging failed" >&2
        exit 1
      fi
      SHARD_DELTA_LAYOUT_MOVED_PATHS="$SECTION_TREE_LAYOUT_MOVE_COUNT"
    else
      if ! section_tree_evaluate_and_apply "$section" "$loc" "$stage" "$sub" filesystem "$section-$loc shard"; then
        echo "::error::$section-$loc shard: automatic tree fan-out staging failed" >&2
        exit 1
      fi
    fi
    if [ "$incremental" = 1 ] && [ "$remote_layout_fanned" = 0 ] \
       && section_tree_uses_hash_fanout "$section"; then
      layout_migration=1
      if [ -z "$delta_base_sha" ]; then delta_base_sha="$remote_base_sha"; fi
      if [ -z "$delta_checkpoint_ref" ] && [ -n "$delta_base_sha" ]; then
        delta_checkpoint_ref="refs/heads/shard-resume/$section-$loc-$delta_base_sha"
      fi
      if [ "$verify_ready" = 1 ]; then
        echo "::notice::$section-$loc shard: skipping advisory verifier because the target tree layout changed"
        verify_ready=0
      fi
    fi
    source_path_layout="$(section_tree_layout "$section")" || exit 1
    manifest_path_layout="$(section_tree_manifest_layout "$section")" || exit 1
    printf '%s' "$manifest_path_layout" > "$RUNNER_TEMP/shard-tree-layout-$section-$loc"
    shard_phase tree-fanout

    if [ "$delta_applied" = 1 ] && [ "$cdn_rewrite_partial" = 1 ]; then
      # Records how to complete this staged copy, so the pack-step barrier can
      # re-run the full pass synchronously if the background one fails.
      printf '%s\n%s\n%s\n' "$stage_src" "$offload_script" "$CDN_BASE_FIXED" \
        > "$RUNNER_TEMP/shard-cdn-partial-$section-$loc"
    fi
    if [ "$retained_list" = 1 ] && [ "$delta_applied" = 1 ]; then
      if [ "$retained_n" -gt 0 ] && [ "$SHARD_DELTA_LAYOUT_MOVED_PATHS" -gt 0 ]; then
        retained_stop 'the tree layout is changing'
        exit 1
      fi
      # Each failed retained_drop_history leaves one more commit. Past twice the
      # cap stop, so it becomes a failed shard and its issue, not a warning.
      if [ "$retained_n" -gt 0 ] && [ "$dcount" -ge $((SHARD_HISTORY_CAP * 2)) ]; then
        retained_stop "$dcount publications without dropping the history (cap $SHARD_HISTORY_CAP)"
        exit 1
      fi
    fi
    if [ "$delta_applied" = 1 ]; then
      cd "$stage"
      git config user.email "valerielinc@gmail.com"
      git config user.name "Valerie Linc"
      if [ "$SHARD_DELTA_CONTENT_CHANGES" -eq 0 ] && [ "$SHARD_DELTA_LAYOUT_MOVED_PATHS" -eq 0 ]; then
        echo "$section-$loc shard: no content changes vs remote — skipping push (already current)"
        vacancy_terminal_mode=unchanged
        if [ -n "$delta_checkpoint_ref" ]; then
          section_shard_checkpoint_cleanup "$stage" "$SHARD_REPO" "$delta_checkpoint_ref" "$section-$loc shard" || true
        fi
      else
        _sha="${GITHUB_SHA:-local}"; _sha="${_sha:0:8}"
        _delta_tree="$(git write-tree --missing-ok)"
        _delta_message="$section-$loc shard ${_sha} (run ${GITHUB_RUN_ID:-local})"
        _push_ok=0
        _push_rc=0
        _push_attempted=0
        _resume_threshold="${SHARD_DELTA_RESUME_THRESHOLD:-200000}"
        _resume_seed_mode=base
        if [ "$SHARD_DELTA_LAYOUT_MOVED_PATHS" -gt 0 ]; then _resume_seed_mode=empty; fi
        case "$_resume_threshold" in
          ''|*[!0-9]*|0)
            echo "::error::$section-$loc shard: SHARD_DELTA_RESUME_THRESHOLD must be a positive integer" >&2
            exit 1
            ;;
        esac
        _resume_path_count=$((SHARD_DELTA_CHANGED_FILES + SHARD_DELTA_REMOVED_FILES + SHARD_DELTA_LAYOUT_MOVED_PATHS * 2))
        _resumable_active=0
        if [ -n "$delta_checkpoint_ref" ] \
           && { [ "$SHARD_DELTA_LAYOUT_MOVED_PATHS" -gt 0 ] || [ "$_resume_path_count" -ge "$_resume_threshold" ]; }; then
          _resumable_active=1
          echo "$section-$loc shard: resumable delta enabled for $_resume_path_count changed paths (threshold $_resume_threshold, chunk size ${SHARD_DELTA_CHECKPOINT_FILES:-10000})"
          if publish_main resumable "$_delta_message" "$_delta_tree" "$_resume_seed_mode"; then
            _push_ok=1
            vacancy_terminal_commit="${SECTION_SHARD_ACCEPTED_MAIN_COMMIT:-}"
            vacancy_terminal_mode=resumable
          else
            _push_rc=$?
          fi
          if [ "$layout_migration" = 1 ]; then
            shard_phase resumable-layout-migration
          else
            shard_phase resumable-git-push
          fi
        else
          _delta_commit="$(git commit-tree "$_delta_tree" -p HEAD -m "$_delta_message [delta]")"
          shard_phase git-commit
          if publish_main commit '' "$_delta_commit"; then
            _push_ok=1
            vacancy_terminal_commit="$_delta_commit"
            vacancy_terminal_mode=delta
          else
            _push_rc=$?
          fi
          shard_phase git-push
        fi
        # The fast overlay never flattens: its stage holds only the appended
        # files on top of the remote index, so a failed push stays a failure.
        # Nor does a shard with pages that exist only on the remote.
        if [ "$_push_ok" != 1 ] && [ "$_push_attempted" = 1 ] && [ "$_resumable_active" != 1 ] && [ "$incremental" = 1 ] && [ "$_push_rc" -ne 3 ] \
          && [ "${SHARD_FAST_OVERLAY_ONLY:-}" != 1 ] && [ "$retained_n" = 0 ]; then
          echo "::warning::$section-$loc shard: delta self-heal required after 3 push attempts — flattening to a fresh orphan commit and retrying"
          if git -C "$stage" checkout-index -a; then
            if publish_main flatten "$section-$loc shard ${_sha} (run ${GITHUB_RUN_ID:-local}) [self-heal flatten]" "$_delta_commit"; then
              _push_ok=1
              vacancy_terminal_commit=''
              vacancy_terminal_mode=flatten
            else
              _push_rc=$?
            fi
          fi
        fi
        [ "$_push_ok" = 1 ] || { echo "::error::$section-$loc shard push failed (rc=$_push_rc)"; exit "$_push_rc"; }
        if [ "$retained_n" -gt 0 ] && [ "$dcount" -ge "$SHARD_HISTORY_CAP" ] && [ -n "$vacancy_terminal_commit" ]; then
          retained_drop_history "$stage" "$vacancy_terminal_commit" "$_delta_message [history dropped]"
          shard_phase drop-history
        fi
        if [ "$_resumable_active" != 1 ] && [ -n "$delta_checkpoint_ref" ]; then
          section_shard_checkpoint_cleanup "$stage" "$SHARD_REPO" "$delta_checkpoint_ref" "$section-$loc shard" || true
        fi
      fi
    else
      cd "$stage"
      git config user.email "valerielinc@gmail.com"
      git config user.name "Valerie Linc"
      git add -A
      if ! shard_assert_source_paths_indexed \
          "$stage" "$stage_src/dist/$sub" "$sub" "$section-$loc shard" "$source_path_layout"; then
        exit 1
      fi
      shard_phase git-add
      _skip_content_push=0
      if [ "$incremental" = 1 ]; then
        _content_diff_status=0
        shard_index_has_content_changes "$stage" || _content_diff_status=$?
        if [ "$_content_diff_status" -eq 1 ]; then
          _skip_content_push=1
        elif [ "$_content_diff_status" -gt 1 ]; then
          echo "::warning::$section-$loc shard: staged content diff failed — publishing conservatively"
        fi
        shard_phase content-diff
      fi
      if [ "$_skip_content_push" -eq 1 ]; then
        echo "$section-$loc shard: no content changes vs remote — skipping push (already current)"
        vacancy_terminal_mode=unchanged
      else
      _sha="${GITHUB_SHA:-local}"; _sha="${_sha:0:8}"
      _push_ok=0
      _push_rc=0
      _push_attempted=0
      if [ "$layout_migration" = 1 ] && [ -n "$delta_checkpoint_ref" ]; then
        _target_tree="$(git write-tree --missing-ok)"
        if publish_main resumable "$section-$loc shard ${_sha} (run ${GITHUB_RUN_ID:-local})" "$_target_tree" empty; then
          _push_ok=1
          vacancy_terminal_commit="${SECTION_SHARD_ACCEPTED_MAIN_COMMIT:-}"
          vacancy_terminal_mode=resumable
        else
          _push_rc=$?
        fi
        shard_phase resumable-layout-migration
      else
        git commit -qm "$section-$loc shard ${_sha} (run ${GITHUB_RUN_ID:-local})"
        shard_phase git-commit
        if [ "$missing_deploy_key" = 1 ]; then
          if publish_main pat 'deploy-key missing'; then
            _push_ok=1
            vacancy_terminal_mode=regular
          else
            _push_rc=$?
          fi
        elif publish_main commit ''; then
          _push_ok=1
          vacancy_terminal_mode=regular
        else
          _push_rc=$?
        fi
        shard_phase git-push
      fi
      # Self-heal: 3 retries on the SAME incremental base never recover from a
      # corrupted/diverged remote-tracking clone (the "not our ref" / "bad tree
      # object" / "early EOF" failure mode — incident 2026-07-24, run
      # 30057726623: svizzera-it push failed 3x against a broken shallow clone,
      # leaving the whole section stuck in the apex until the NEXT deploy
      # happened to retry from a fresh clone). If this push built on a cloned
      # base (incremental=1, not already a fresh orphan), drop the corrupted
      # local history and retry as a brand-new orphan commit — a full pack that
      # doesn't negotiate against the broken remote graph — before giving up.
      if [ "$_push_ok" != 1 ] && [ "$_push_attempted" = 1 ] && [ "$incremental" = 1 ] && [ "$_push_rc" -ne 3 ] \
        && [ "${SHARD_FAST_OVERLAY_ONLY:-}" != 1 ] && [ "$retained_n" = 0 ]; then
        echo "::warning::$section-$loc shard: 3 incremental push attempts failed — flattening to a fresh orphan commit and retrying"
        if publish_main flatten "$section-$loc shard ${_sha} (run ${GITHUB_RUN_ID:-local}) [self-heal flatten]"; then
          _push_ok=1
          vacancy_terminal_commit=''
          vacancy_terminal_mode=flatten
        else
          _push_rc=$?
        fi
        shard_phase self-heal-flatten
      fi
      [ "$_push_ok" = 1 ] || { echo "::error::$section-$loc shard push failed (rc=$_push_rc)"; exit "$_push_rc"; }
      if [ "$verify_ready" = 1 ]; then
        if [ "$layout_migration" = 1 ]; then
          actual_tree="$_target_tree"
        elif actual_tree="$(git -C "$stage" rev-parse 'HEAD^{tree}' 2>/dev/null)"; then
          :
        else
          actual_tree=''
        fi
        if [ -n "$actual_tree" ]; then
          shard_delta_verify_report \
            "$verify_stage" "$verify_base_tree" "$verify_plan_tree" \
            "$stage" "$actual_tree" "$verify_tool" "$SHARD_REPO" "$verify_plan_seconds"
        else
          echo "::warning::[shard-push-verify] $section-$loc actual pushed tree unavailable (advisory)"
        fi
      fi
      fi
    fi
    if [ -n "${JOB_CANON_VACANCY_POST_PUSH_ADMISSION:-}" ]; then
      case "$vacancy_terminal_mode" in
        unchanged|regular|flatten)
          vacancy_terminal_commit="$(git -C "$stage" rev-parse --verify HEAD 2>/dev/null || true)"
          ;;
      esac
      if ! node "$repo_root/scripts/ci/job-canon-vacancy-post-push.mjs" \
          "$stage" "$section" "$loc" "$manifest_path_layout" "$SHARD_REPO" \
          "$vacancy_terminal_mode" "$vacancy_terminal_commit"; then
        # Stock shard and pack receipts remain independent. The late scoped
        # publisher must require its own custody file before adding an anchor.
        echo "::notice::$section-$loc exact vacancy proof held at native commit capture"
      fi
    fi
    rm -rf "$verify_stage" "$verify_output"
  )
  rc=$?
  rm -f "$keyfile"
  # NOTE: stage_src is intentionally NOT removed here. It holds the already
  # CDN-offloaded copy of this (section, locale) subtree — byte-identical to
  # what was just force-pushed to the shard repo. The caller (deploy.yml,
  # "Pack section shard dist" step) packs it into a same-run tar artifact for
  # post-deploy-validate-dist's rehydrate fast path (mirrors the locale-shard
  # tar artifact), then removes it. Runners are ephemeral — leaving it behind
  # when the caller doesn't consume it is a no-op cleanup-wise.
  #
  # $stage (the git-clone-based push staging dir, up to ~5-6 GB for ticino)
  # is DIFFERENT from stage_src: nothing downstream ever reads it again, so
  # unlike stage_src it is pure leaked disk. Three sections × up to ~8 GB
  # combined accumulating unfreed within the SAME job — on top of stage_src
  # and the IT-only OG-image generation — exhausted runner disk on the IT
  # leg and crashed the job with "No space left on device" before it could
  # push its CDN build id, which is what made the downstream de/en/fr
  # locales' cross-shard ordering wait (#2569) time out (issue #4734).
  # SHARD_STAGE_RM_ASYNC=1: the staging dir is never read again, so on the
  # critical path we only pay a rename; the delete runs in the background
  # (ticino-it: 177 s, ticino-de: 255 s of `rm -rf` before this push could
  # return its slot; 165 s for a 270k-file stage on bench run 40074671144).
  # Same filesystem → the rename is O(1); if it fails, the historical
  # synchronous delete runs. Unset → synchronous, as before.
  if [ "${SHARD_STAGE_RM_ASYNC:-}" = 1 ] && [ -d "$stage" ] \
     && mv "$stage" "$stage.rm.$$" 2>/dev/null; then
    ( rm -rf "$stage.rm.$$" >/dev/null 2>&1 ) </dev/null >/dev/null 2>&1 &
  else
    rm -rf "$stage"
  fi
  if [ -n "$previous_tmpdir" ]; then
    export TMPDIR="$previous_tmpdir"
  else
    unset TMPDIR
  fi
  rm -rf -- "$private_tmp"
  # Partial rewrite pushed: complete the staged copy for the pack step in
  # background (the pack steps wait for it — scripts/lib/shard-cdn-rewrite.sh).
  # On a failed push the pack skips this section anyway (no ok-marker), but the
  # staged files are hardlinked to dist/<sub>, which then stays in the apex:
  # complete it too, so no step after this one sees a half-rewritten subtree.
  if [ -e "$RUNNER_TEMP/shard-cdn-partial-$section-$loc" ]; then
    shard_cdn_rewrite_launch "$RUNNER_TEMP" "$section" "$loc" "$stage_src" "$offload_script" "$CDN_BASE_FIXED"
  fi
  if [ "$rc" -eq 0 ]; then
    touch "$RUNNER_TEMP/shard-ok-$section-$loc"   # consumed by the strip step
    echo "✅ pushed $section-$loc shard"
  else
    echo "::warning::$section-$loc shard build/push failed (rc=$rc) — $loc $section will NOT be stripped this run"
  fi
  return "$rc"
}

trap 'section_shard_push_timeout_trap TERM "$RUNNER_TEMP" "$section" "$loc"' TERM
trap 'section_shard_push_timeout_trap INT "$RUNNER_TEMP" "$section" "$loc"' INT
trap 'section_shard_push_timeout_trap HUP "$RUNNER_TEMP" "$section" "$loc"' HUP
push_section_shard
