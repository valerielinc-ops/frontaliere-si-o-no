#!/usr/bin/env bash
# Shared rebase-retry push helper for data-refresh workflows.
# Survives concurrent pushes from other workflows that also write to main.
#
# Usage:
#   bash scripts/lib/git-push-with-retry.sh [--branch main] [--max-attempts 40] \
#     [--regenerate-cmd "..."] [--regenerate-after-rebase] \
#     [--in-place-resolver-cmd "..."] [--stash-dirty] [--data-integrity-guard] \
#     [--soft-fail-exhausted]
#
# Examples:
#   bash scripts/lib/git-push-with-retry.sh
#   bash scripts/lib/git-push-with-retry.sh --max-attempts 8
#   bash scripts/lib/git-push-with-retry.sh \
#     --regenerate-cmd "node scripts/generate-keyword-pages-config.mjs"
#   bash scripts/lib/git-push-with-retry.sh \
#     --in-place-resolver-cmd "source scripts/lib/resolve-append-conflicts.sh && resolve_append_conflicts && git add -A"
#   bash scripts/lib/git-push-with-retry.sh --stash-dirty
#   bash scripts/lib/git-push-with-retry.sh --soft-fail-exhausted
#
# Behaviour:
#   - Pushes HEAD to origin/<branch>; on rejection, fetches + rebases + retries
#     with linear backoff (capped at 12s) + random jitter added after the cap
#     (min(attempt * 2, 12) + random[0..attempt] s) to desynchronise
#     concurrent retrying workflows (thundering-herd guard).
#   - A push declined by a repository ruleset or protected branch (GH013 /
#     GH006) or refused for a blob over GitHub's 100 MB file limit (GH001), see
#     scripts/lib/git-push-rejection.sh, is not retried: exit 1 at once, also
#     under --soft-fail-exhausted. Both are deterministic; a rebase keeps the
#     same blob and the same identity.
#   - Uses an explicit non-thin pack with delta search disabled. GitHub Actions
#     checkouts are shallow by default, so the default thin-pack delta search
#     can spend most of the job looking for unavailable history (#10319).
#   - Before each rebase, the working tree must be clean or rebase refuses to
#     start ("cannot rebase: You have unstaged changes"). Default: discard any
#     leftover dirty/untracked state with `git reset --hard HEAD` (safe when
#     the caller has already committed everything it cares about, or provides
#     --regenerate-cmd/--in-place-resolver-cmd to recreate it). Pass
#     --stash-dirty instead when a LATER step in the same job still needs
#     files a mid-job checkpoint commit didn't stage (e.g. crawl-events.yml's
#     persist-caches step runs before the tio-agenda per-source slice gets
#     committed) — this stashes the leftover state before rebasing and restores
#     it right after, instead of discarding it. If the rebase changed one of
#     those same generated paths, restoration keeps the stashed working-tree
#     version: preserving the caller's dirty state is the contract of this
#     opt-in mode, and failing the whole writer on a recoverable stash conflict
#     loses the already-created commit.
#   - On rebase conflict, in priority order:
#       1. If --in-place-resolver-cmd is provided: run it INSIDE the rebase
#          (no abort). The command is expected to resolve all conflicts and
#          stage the resolved files (e.g. via `git add -A`). The helper then
#          calls `git rebase --continue`. This path preserves the local
#          commit and is used by the article generator's append-only files.
#       2. Else if --regenerate-cmd is provided: abort the rebase, hard-reset
#          to origin/<branch>, run the regenerate command (which is expected
#          to re-stage produced files), and create a fresh commit reusing the
#          original commit message (ORIG_HEAD).
#       3. Else: abort the rebase and exit 1.
#   - --regenerate-after-rebase opts in to rerunning --regenerate-cmd after a
#     successful conflict-free rebase too. The generated commit is amended only
#     when regeneration stages a changed result.
#   - --clean-regen-budget-seconds N (opzionale, senza valore predefinito) mette
#     un tetto al tempo totale di quelle rigenerazioni: raggiunto il tetto, i
#     tentativi successivi pubblicano i dati già calcolati. Serve solo a chi
#     rigenera più lentamente di quanto avanza main (#19849) e accetta dati
#     calcolati qualche commit prima. Senza opzione si rigenera sempre.
#
# Caller contract:
#   - Caller must have already configured `git config user.email/user.name`,
#     staged the appropriate files, and created the local commit BEFORE
#     invoking this helper.
#   - `--regenerate-cmd` runs in a child Bash with `-e -o pipefail`. Required
#     steps must propagate failure; use explicit `|| true` only for a step the
#     caller intentionally treats as best-effort.
#   - Branch defaults to `main` (the only branch any data-refresh workflow
#     in this repo pushes to). Override with --branch if needed.
#   - --soft-fail-exhausted: on exhausting MAX_ATTEMPTS, warn and exit 0
#     instead of failing the step (default: exit 1, hard failure). Opt-in
#     only — most callers push content that is genuinely lost if the push
#     never lands (e.g. a generated article, issue #3809's "Article is
#     LOST"), so hard failure is the correct default. Use this flag only
#     for a caller whose data is a rolling-window recomputation that will
#     naturally recapture this run's delta on its next invocation (e.g.
#     refresh-thin-promotions.yml, issue #5568: exhausting 40 attempts
#     during the twice-daily crawler-dispatch convoy was raised 4x already
#     — 5->10 (#3784), 10->15 (#4026), 15->25 (#4190), 25->40 (#4562) —
#     without ending the recurrence, because the real defect is treating a
#     missed hourly commit of self-healing data as job-fatal, not an
#     insufficient retry budget).

set -euo pipefail

BOUNDED_COMMAND_SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/run-bounded-command.mjs"
MAIN_PUSH_GUARD_SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/main-push-guard.mjs"

# The 300-second fetch ceiling is supported by issue 12175's 61.6, 62.6,
# 83.0 and 95.1-second commit-graph measurements. The 180-second push ceiling
# is the refresh policy already in use; this helper has no separate measurement
# for either operation. These GIT_PUSH_WITH_RETRY_* overrides are only for the
# test bench; production keeps the declared defaults.
GIT_PUSH_WITH_RETRY_FETCH_TIMEOUT_SECONDS="${GIT_PUSH_WITH_RETRY_FETCH_TIMEOUT_SECONDS:-300}"
GIT_PUSH_WITH_RETRY_PUSH_TIMEOUT_SECONDS="${GIT_PUSH_WITH_RETRY_PUSH_TIMEOUT_SECONDS:-180}"

run_bounded() {
  local seconds="$1" label="$2"
  shift 2
  node "$BOUNDED_COMMAND_SCRIPT" --timeout-seconds "$seconds" --label "$label" -- "$@"
}

# Register the seo-404 compat-shard merge driver (.gitattributes
# `merge=compat-shard`) so concurrent rebases of data/seo-404-compat/part-*.json
# auto-resolve as a 3-way SET merge (deduped + sorted) instead of git's default
# line merge keeping both sorted rewrites → ~2x duplicate shards (issue #2988
# follow-up). Local config, idempotent; harmless if the files aren't touched.
git config merge.compat-shard.driver 'node scripts/ci/merge-compat-shard.mjs %O %A %B' || true

# Same registration for the canonical slug-registry shards
# (.gitattributes `merge=known-slugs-shard`, data/all-known-job-slugs/part-*.json,
# issue #4248): a 3-way MAP merge instead of git's default line merge, which on
# a re-serialised sorted JSON OBJECT produces duplicate keys rather than bloat.
git config merge.known-slugs-shard.driver 'node scripts/ci/merge-known-slugs-shard.mjs %O %A %B' || true

# Same registration for the enriched-orphan ledger shards
# (.gitattributes `merge=orphan-enriched-shard`, data/orphan-enriched-data/part-*.json,
# issue #4248): a 3-way merge on the record set keyed by (locale, slug) instead
# of git's default line merge, which on a re-serialised sorted JSON ARRAY
# produces duplicate records rather than bloat alone.
git config merge.orphan-enriched-shard.driver 'node scripts/ci/merge-orphan-enriched-shard.mjs %O %A %B' || true

# Same registration for monthly job stats history shards. The driver merges
# concurrent rewrites by date and action-key union instead of line-merging two
# complete JSON serialisations.
git config merge.job-stats-history-shard.driver 'node scripts/ci/merge-job-stats-history-shard.mjs %O %A %B' || true
# ── Clear orphaned .git/index.lock left by a crashed prior git operation ────
# Same class of bug as scripts/lib/git-commit-data.sh (see that file's header
# comment for the full incident writeup: group-06 production failure,
# 2026-07-06). This script has no flock wrapper of its own — but it doesn't
# need one to hit the same hazard: crawl-events.yml invokes this script
# TWICE in one job (once per source, both steps `continue-on-error: true`),
# sharing one working directory and one `.git`. If the first invocation
# crashes mid `git commit`/rebase (OOM, step timeout) and leaves
# `.git/index.lock` behind, the second invocation's `git fetch`/`rebase`/
# `stash`/`reset` calls would all hit git's "Another git process seems to be
# running..." guard and fail too — silently, since both steps swallow errors.
# By the time THIS script starts running, any prior invocation in the same
# job has already fully exited (steps run sequentially, never concurrently),
# so a leftover `.git/index.lock` here can only be a stale crash artifact,
# never a live lock — safe to clear unconditionally before any operation.
if [ -f ".git/index.lock" ]; then
  echo "⚠️ Found stale .git/index.lock (leftover from a crashed earlier git operation in this job) — removing before proceeding."
  rm -f ".git/index.lock"
fi

BRANCH="main"
# 25 (raised from 15 by #4190) is no longer enough: main's write volume has
# grown since — the "Topic candidates mining" run that motivated this bump
# measured a steady ~13s median gap between consecutive main commits over a
# 20+min window (orchestrate-crawlers dispatch overlapping the run), losing
# all 25 attempts (issue #4557). Raised to 40 so the retry loop's widening
# jitter (0..attempt, up to 0..40s here) has more chances to land outside the
# convoy's cadence, while still fitting comfortably inside the smallest
# caller timeout that isn't already attempt-count-bound (10min).
MAX_ATTEMPTS=40
REGENERATE_CMD=""
REGENERATE_AFTER_REBASE=""
CLEAN_REGEN_BUDGET_SECONDS=""
IN_PLACE_RESOLVER_CMD=""
STASH_DIRTY=""
DATA_INTEGRITY_GUARD=""
SOFT_FAIL_EXHAUSTED=""
STASHED_WIP_PATHS=()

while [ $# -gt 0 ]; do
  case "$1" in
    --branch) BRANCH="$2"; shift 2 ;;
    --max-attempts) MAX_ATTEMPTS="$2"; shift 2 ;;
    --regenerate-cmd) REGENERATE_CMD="$2"; shift 2 ;;
    --regenerate-after-rebase) REGENERATE_AFTER_REBASE="1"; shift 1 ;;
    --clean-regen-budget-seconds) CLEAN_REGEN_BUDGET_SECONDS="$2"; shift 2 ;;
    --in-place-resolver-cmd) IN_PLACE_RESOLVER_CMD="$2"; shift 2 ;;
    --stash-dirty) STASH_DIRTY="1"; shift 1 ;;
    --data-integrity-guard) DATA_INTEGRITY_GUARD="1"; shift 1 ;;
    --soft-fail-exhausted) SOFT_FAIL_EXHAUSTED="1"; shift 1 ;;
    *) echo "::error::Unknown arg: $1"; exit 2 ;;
  esac
done

if [ -n "$CLEAN_REGEN_BUDGET_SECONDS" ]; then
  if ! [[ "$CLEAN_REGEN_BUDGET_SECONDS" =~ ^[1-9][0-9]*$ ]] || [ -z "$REGENERATE_AFTER_REBASE" ]; then
    echo "::error::--clean-regen-budget-seconds requires a positive integer and --regenerate-after-rebase"
    exit 2
  fi
fi

if [ -n "$REGENERATE_AFTER_REBASE" ]; then
  if [ -z "$REGENERATE_CMD" ]; then
    echo "::error::--regenerate-after-rebase requires --regenerate-cmd"
    exit 2
  fi
  if [ -n "$IN_PLACE_RESOLVER_CMD" ] || [ -n "$STASH_DIRTY" ]; then
    echo "::error::--regenerate-after-rebase cannot be combined with --in-place-resolver-cmd or --stash-dirty"
    exit 2
  fi
fi

# Direct pushes to this repo's `main` must authenticate as GITHUB_PAT or
# APP_TOKEN (ruleset bypass identities). Falling back to the ambient
# GITHUB_TOKEN is how GH013 still landed after the opt-in rewrite: a mint
# with continue-on-error left APP_TOKEN unset and the push retried as
# github-actions[bot]. Fail closed instead. Origin URLs that are not
# github.com (local helper tests) are left alone by the configure script.
bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/configure-main-push-auth.sh"

# shellcheck source=scripts/lib/git-push-rejection.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/git-push-rejection.sh"

old_history_guard_main() {
  [ "$BRANCH" = "main" ] || return 0
  node "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/old-history-guard.mjs" \
    --head HEAD \
    --base refs/remotes/origin/main \
    --refresh-base \
    --remote origin \
    --branch main
}

# Guard non distruttivo prima di qualsiasi reset, rebase o push. Se il checkout
# conserva la storia precedente ma origin/main è già riscritto, il job termina
# qui e non prova a ripubblicarla.
old_history_guard_main

run_regenerate_with_retry() {
  local regenerate_attempt=1
  while true; do
    # This function checks the command's status in an `if` so it can retry an
    # index-lock failure. Bash suppresses errexit for `eval` in that context,
    # which lets a later `git add` hide an earlier generator failure in a
    # semicolon chain. Run the caller's command in its own strict Bash instead:
    # cwd and exported environment are inherited, while only explicitly
    # tolerated failures (`|| true`) remain non-fatal.
    if bash -e -o pipefail -c "$REGENERATE_CMD"; then return 0; fi
    if [ "$regenerate_attempt" -ge 3 ] || [ ! -f ".git/index.lock" ]; then return 1; fi
    echo "::warning::Regenerate hit a transient git index lock; retrying (attempt $((regenerate_attempt + 1))/3)"
    sleep "$regenerate_attempt"
    regenerate_attempt=$((regenerate_attempt + 1))
  done
}

# Restore the WIP saved by --stash-dirty. A build can update the same tracked
# generated file on origin/main while this commit is being rebased; plain
# `git stash pop` then leaves an unmerged path and returns 1 even though the
# caller explicitly asked us to preserve the WIP. In this mode the stashed
# version is authoritative for conflicted paths: the later job steps need the
# files produced by this run, while those files remain outside the history
# commit being pushed. Keep the stash if the conflict is not a normal path
# conflict (for example, an untracked file would be overwritten), because
# there is no safe generic resolution for that case.
restore_stashed_wip() {
  local stash_output
  stash_output="$(mktemp)"
  if git stash pop >"$stash_output" 2>&1; then
    cat "$stash_output"
    rm -f -- "$stash_output"
    return 0
  fi

  cat "$stash_output"
  if grep -qiE 'untracked (working tree )?files? would be overwritten|could not restore untracked|would be overwritten by checkout' "$stash_output"; then
    rm -f -- "$stash_output"
    echo "::error::Stashed working tree includes an untracked path that could not be restored; stash left in stack"
    return 1
  fi
  rm -f -- "$stash_output"

  local conflicted
  conflicted="$(git diff --name-only --diff-filter=U || true)"
  if [ -z "$conflicted" ]; then
    echo "::error::Failed to restore stashed working tree; no resolvable unmerged paths were reported, stash left in stack"
    return 1
  fi

  echo "::warning::Stash restoration conflicted on generated paths; keeping the stashed version for: $(printf '%s' "$conflicted" | tr '\n' ' ')"
  # fd 9, not stdin: the git commands in the body must not consume the list (#7777).
  while IFS= read -r -u 9 path; do
    [ -n "$path" ] || continue
    git checkout --theirs -- "$path"
    git add -- "$path"
    # `git stash pop` normally restores WIP as an unstaged change. The add
    # above is required to clear the unmerged index entry; reset the path back
    # to HEAD so generated output keeps that same later-step contract.
    git reset --quiet HEAD -- "$path"
  done 9<<< "$conflicted"

  if [ -n "$(git diff --name-only --diff-filter=U || true)" ]; then
    echo "::error::Failed to resolve every stashed working-tree conflict; stash left in stack"
    return 1
  fi
  git stash drop
  echo "Stashed working tree restored after resolving generated-file conflicts"
}

path_is_listed() {
  local needle="$1"
  local paths="$2"
  local path
  while IFS= read -r path; do
    if [ "$path" = "$needle" ]; then
      return 0
    fi
  done <<< "$paths"
  return 1
}

stashed_index_matches_wip() {
  local stash_ref="$1"
  local untracked_tree="$2"
  local path="$3"
  # Compare the resolver's index with every stash tree. Absence is meaningful:
  # a WIP deletion has no index entry after `git add -A`, but it still must be
  # kept out of the rebased commit and restored after the rebase.
  if [ -z "$(git ls-files --stage -- "$path")" ] \
    && ! git cat-file -e "${stash_ref}^1:${path}" 2>/dev/null; then
    # A new untracked path that the resolver did not stage is already safe in
    # the working tree; `git restore --staged` cannot address it by pathspec.
    return 1
  fi
  if git diff --quiet --cached "$stash_ref" -- "$path"; then return 0; fi
  if git diff --quiet --cached "${stash_ref}^2" -- "$path"; then return 0; fi
  if [ -n "$untracked_tree" ] && git diff --quiet --cached "$untracked_tree" -- "$path"; then return 0; fi
  if git diff --quiet --cached "${stash_ref}^1" -- "$path"; then return 0; fi
  return 1
}

# Apply the stashed worktree before an in-place resolver, or restore it after
# the rebase, without asking Git to rewrite the index. A rebase conflict already
# has unmerged index entries, so `git stash apply` can fail even when the WIP is
# on a different path. The stash commit records the worktree in its own tree
# and staged-only changes in its second parent; merge both path sets and restore
# each path from its source.
apply_stashed_wip_for_resolver() {
  local excluded_paths="${1:-}"
  local stash_ref="stash@{0}"
  local worktree_paths
  local index_paths
  local untracked_tree=""
  local untracked_paths=""
  local all_paths
  local path
  local source_tree
  STASHED_WIP_PATHS=()
  if ! worktree_paths="$(git diff-tree --no-commit-id --name-only -r "${stash_ref}^1" "$stash_ref")"; then
    echo "::error::Failed to list paths from the stashed worktree tree"
    return 1
  fi
  if ! index_paths="$(git diff-tree --no-commit-id --name-only -r "${stash_ref}^1" "${stash_ref}^2")"; then
    echo "::error::Failed to list paths from the stashed index tree"
    return 1
  fi
  if untracked_tree="$(git rev-parse --verify "${stash_ref}^3" 2>/dev/null)"; then
    if ! untracked_paths="$(git ls-tree -r --name-only "$untracked_tree")"; then
      echo "::error::Failed to list untracked paths from the stashed working tree"
      return 1
    fi
  fi

  all_paths="$(printf '%s\n%s\n%s\n' "$worktree_paths" "$index_paths" "$untracked_paths" | sort -u)"
  # fd 9, not stdin: the git commands in the body must not consume the list (#7777).
  while IFS= read -r -u 9 path; do
    [ -n "$path" ] || continue
    if [ -n "$excluded_paths" ] && path_is_listed "$path" "$excluded_paths"; then
      continue
    fi
    STASHED_WIP_PATHS+=("$path")
    if [ -n "$untracked_tree" ] && path_is_listed "$path" "$untracked_paths"; then
      source_tree="$untracked_tree"
    elif path_is_listed "$path" "$worktree_paths"; then
      if git cat-file -e "${stash_ref}:${path}" 2>/dev/null; then
        source_tree="$stash_ref"
      else
        # Worktree membership is authoritative: absence from its tree is an
        # explicit WIP deletion, even when the stash index parent still has
        # staged content for the same path.
        rm -f -- "$path"
        continue
      fi
    elif path_is_listed "$path" "$index_paths" \
      && git cat-file -e "${stash_ref}^2:${path}" 2>/dev/null; then
      # A staged-only path can be absent from the stash's worktree tree. Its
      # content lives in the stash index parent and must still be restored.
      source_tree="${stash_ref}^2"
    elif path_is_listed "$path" "$worktree_paths" \
      || path_is_listed "$path" "$index_paths"; then
      rm -f -- "$path"
      continue
    else
      continue
    fi
    if ! git restore --source="$source_tree" --worktree -- "$path"; then
      echo "::error::Failed to restore stashed path before in-place conflict resolver: $path"
      return 1
    fi
  done 9<<< "$all_paths"
}

# --no-verify: skip the .githooks/pre-push sibling-patterns gate. Every caller
# of this helper is a data-refresh workflow pushing generated content to main —
# not a pre-PR dev push, which is what the gate exists for (issue #3809).
# npm ci's `prepare` script activates core.hooksPath=.githooks in CI too, and
# since 2026-07-08 the strict gate deterministically rejected every article
# push (run 29090019854: 13 generated files → 10871 sibling candidates →
# exit 1 → 10/10 push attempts failed → "Article is LOST"), zeroing article
# production. The hook also costs ~4 min per attempt on this repo, longer
# than the interval between concurrent crawler commits to main, so even an
# exit-0 hook would turn every push into a guaranteed-loss race.
attempt=1
clean_regen_seconds=0
generated_base=""
# Actions checkouts are shallow. A complete pack with no delta-window search
# keeps generated-data pushes bounded instead of making Git walk history that
# is not present locally (issue #10319).
#
# git's stderr (the push transcript) is kept in a file so a declined push can
# be classified, then re-emitted on stderr: callers keep reading it from the
# same stream as before.
PUSH_STDERR_FILE="$(mktemp)"
trap 'rm -f -- "$PUSH_STDERR_FILE"' EXIT
PUSH_GUARD_FAILED=0
push_head() {
  local status=0
  local lease_base_sha=""
  PUSH_GUARD_FAILED=0

  if [ "$BRANCH" = "main" ]; then
    if ! lease_base_sha="$(git rev-parse --verify "refs/remotes/origin/${BRANCH}^{commit}")"; then
      echo "❌ main push guard: cannot resolve refs/remotes/origin/${BRANCH} for the push lease" >"$PUSH_STDERR_FILE"
      PUSH_GUARD_FAILED=1
      cat -- "$PUSH_STDERR_FILE" >&2
      return 1
    fi
    local candidate_sha=""
    if ! candidate_sha="$(git rev-parse --verify HEAD^{commit})"; then
      echo "❌ main push guard: cannot resolve HEAD for the guarded candidate" >"$PUSH_STDERR_FILE"
      PUSH_GUARD_FAILED=1
      cat -- "$PUSH_STDERR_FILE" >&2
      return 1
    fi
    if [ -n "$DATA_INTEGRITY_GUARD" ]; then
      local ancestry_status=0
      git merge-base --is-ancestor "$lease_base_sha" "$candidate_sha" || ancestry_status=$?
      if [ "$ancestry_status" -eq 0 ]; then
        local data_violations=""
        if ! data_violations="$(node scripts/ci/guard-data-integrity.mjs --fail-closed "$lease_base_sha" "$candidate_sha")"; then
          echo "❌ data integrity guard: could not inspect candidate ${candidate_sha} against ${lease_base_sha}" >"$PUSH_STDERR_FILE"
          PUSH_GUARD_FAILED=1
          cat -- "$PUSH_STDERR_FILE" >&2
          return 1
        fi
        if [ "$data_violations" != "[]" ]; then
          echo "❌ data integrity guard rejected candidate ${candidate_sha}: ${data_violations}" >"$PUSH_STDERR_FILE"
          PUSH_GUARD_FAILED=1
          cat -- "$PUSH_STDERR_FILE" >&2
          return 1
        fi
        echo "✅ data integrity guard accepted final candidate ${candidate_sha} against ${lease_base_sha}"
      elif [ "$ancestry_status" -eq 1 ]; then
        # A concurrent main push can make the lease base newer than this
        # candidate. Let the existing push guard classify it as a stale-base
        # race; the integrity check runs after the helper rebases the candidate.
        echo "⏳ data integrity guard waits for the stale candidate ${candidate_sha} to rebase onto ${lease_base_sha}"
      else
        echo "❌ data integrity guard: cannot prove candidate ancestry ${lease_base_sha} -> ${candidate_sha}" >"$PUSH_STDERR_FILE"
        PUSH_GUARD_FAILED=1
        cat -- "$PUSH_STDERR_FILE" >&2
        return 1
      fi
    fi
    run_bounded "$GIT_PUSH_WITH_RETRY_PUSH_TIMEOUT_SECONDS" \
      "guarded git push --no-thin origin <commit>:refs/heads/${BRANCH}" \
      node "$MAIN_PUSH_GUARD_SCRIPT" \
      --repo "$PWD" \
      --base "$lease_base_sha" \
      --candidate "$candidate_sha" \
      --branch "$BRANCH" \
      --timeout-seconds "$GIT_PUSH_WITH_RETRY_PUSH_TIMEOUT_SECONDS" \
      --push \
      2>"$PUSH_STDERR_FILE" || status=$?
    # A candidate that is no longer a descendant of the refreshed local
    # origin/main is a normal stale-base race: old_history_guard_main has
    # already checked that this is not the retired-history rewrite, so the
    # retry loop must fetch/rebase instead of treating the race as a
    # destructive candidate. Keep actual integrity/proof failures fatal.
    if [ "$status" -ne 0 ] && grep -qiE \
      'candidate tree collapse|cannot resolve commit|cannot inspect tree|cannot prove ancestry' \
      "$PUSH_STDERR_FILE"; then
      PUSH_GUARD_FAILED=1
    fi
    cat -- "$PUSH_STDERR_FILE" >&2
    return "$status"
  fi
  run_bounded "$GIT_PUSH_WITH_RETRY_PUSH_TIMEOUT_SECONDS" "git push --no-thin origin HEAD:${BRANCH}" \
    git -c pack.window=0 -c pack.threads=1 push --no-thin --no-verify \
    origin "HEAD:${BRANCH}" 2>"$PUSH_STDERR_FILE" || status=$?
  cat -- "$PUSH_STDERR_FILE" >&2
  if [ "$status" -ne 0 ] && grep -q 'MAIN_TREE_GUARD_FATAL:' "$PUSH_STDERR_FILE"; then
    echo '::error::Guarded main push failed on an integrity or permanent remote error; refusing to retry or soft-fail.'
    exit 1
  fi
  return "$status"
}

# A compat-shard merge driver can resolve the 16 path sets cleanly while the
# tiny manifest remains from only one side of the rebase. Recompute that
# metadata from the validated candidate before every push; never infer a count
# from the diff or repair a partial/corrupt store.
repair_compat_manifest_before_push() {
  local touched
  touched="$(git diff-tree --no-commit-id --name-only -r HEAD -- 'data/seo-404-compat/part-*.json' \
    | grep -E '^data/seo-404-compat/part-[0-9]+\.json$' || true)"
  [ -n "$touched" ] || return 0

  if [ -n "$(git status --porcelain -- data/seo-404-compat)" ]; then
    echo "::error::Cannot repair seo-404-compat manifest while its working tree is dirty"
    return 1
  fi

  if ! node "$(dirname "$0")/../ci/repair-compat-manifest.mjs" "$PWD"; then
    echo "::error::Compat manifest repair failed; refusing to commit or push the candidate" >&2
    return 1
  fi
  if ! git diff --quiet -- data/seo-404-compat/manifest.json; then
    git add -- data/seo-404-compat/manifest.json
    git commit --amend --no-edit
  fi
}

repair_compat_manifest_before_push || exit 1
until push_head; do
  if [ "$PUSH_GUARD_FAILED" -eq 1 ]; then
    echo "::error::Main push guard rejected the candidate; refusing to retry a potentially destructive write"
    exit 1
  fi
  # A ruleset / protected-branch decline is not a ref race: the rebase below
  # cannot change the verdict, and --soft-fail-exhausted does not apply (it
  # covers a lost race whose delta the next run recaptures, while a declined
  # identity is declined on every run).
  push_rejection_output="$(cat -- "$PUSH_STDERR_FILE")"
  if git_push_rejection_is_permanent "$push_rejection_output"; then
    if git_push_rejection_is_file_size "$push_rejection_output"; then
      echo "::error::Push to ${BRANCH} refused at attempt ${attempt}: $(git_push_rejection_reason "$push_rejection_output")."
    else
      echo "::error::Push to ${BRANCH} declined by a repository rule (GH013/GH006): not a ref race, rebasing cannot change the verdict. Check the pushing identity (scripts/lib/configure-main-push-auth.sh) or the ruleset."
    fi
    exit 1
  fi
  if [ "$attempt" -ge "$MAX_ATTEMPTS" ]; then
    if [ -n "$SOFT_FAIL_EXHAUSTED" ]; then
      echo "::warning::Failed to push after $MAX_ATTEMPTS attempts (soft-fail: this run's delta will be recaptured by the next invocation)"
      exit 0
    fi
    echo "::error::Failed to push after $MAX_ATTEMPTS attempts"
    exit 1
  fi
  echo "Push rejected (attempt $attempt/$MAX_ATTEMPTS); rebasing onto origin/${BRANCH}..."
  run_bounded "$GIT_PUSH_WITH_RETRY_FETCH_TIMEOUT_SECONDS" "git fetch origin ${BRANCH}" \
    git fetch origin "$BRANCH"
  old_history_guard_main
  stashed=0
  if [ -n "$STASH_DIRTY" ]; then
    # Preserve leftover dirty/untracked state instead of discarding it — a
    # later step in this same job still needs it (see --stash-dirty doc
    # above). Every conflict strategy below must preserve this stash until
    # the last abort/reset that can discard the working tree has completed.
    if [ -n "$(git status --porcelain)" ]; then
      git stash push -u -m "git-push-with-retry-wip"
      stashed=1
    fi
  else
    # Defensive: drop any unstaged changes left behind by pre-commit scripts
    # (assemble-jobs-dataset.mjs and similar produce untracked/working-tree
    # state). The commit we want to push is already in HEAD, so working-tree
    # state is garbage. Without this, `git rebase` aborts BEFORE starting with
    # "cannot rebase: You have unstaged changes" — and then `git rebase --abort`
    # in the regen branch errors with "no rebase in progress" (run 25308928460).
    git reset --hard HEAD
  fi
  if ! git rebase "origin/${BRANCH}"; then
    if [ -n "$IN_PLACE_RESOLVER_CMD" ]; then
      echo "Rebase conflict; resolving in place via: $IN_PLACE_RESOLVER_CMD"
      resolver_conflict_paths="$(git diff --name-only --diff-filter=U || true)"
      # The in-place resolver intentionally sees the leftover WIP so it can
      # resolve conflicts with the files produced by this run. Keep the stash
      # on the stack while the rebase is still abortable: if the resolver
      # fails, the abort can discard the applied WIP and restore_stashed_wip
      # can recover it safely afterward.
      if [ "$stashed" = "1" ] && ! apply_stashed_wip_for_resolver; then
        echo "::error::Failed to apply stashed working tree before in-place conflict resolver"
        git rebase --abort 2>/dev/null || true
        restore_stashed_wip || exit 1
        exit 1
      fi
      resolver_wip_stashed=0
      # GIT_EDITOR=: stops `git rebase --continue` from spawning an editor
      # for the conflict-resolution commit message — CI runs with EDITOR
      # unset on a dumb terminal and would otherwise fail with
      # "Terminal is dumb, but EDITOR unset" (run 25166528796).
      # `:` is the POSIX no-op shell builtin; rebase reuses the existing
      # commit message verbatim, which is exactly what we want.
      if eval "$IN_PLACE_RESOLVER_CMD"; then
        # Protect the original WIP separately from the resolver's index. A
        # resolver may use `git add -A`, which stages WIP paths together with
        # its conflict fixes. Only unstage paths whose index state still
        # matches the original stash (including tracked deletions, excluding
        # paths that were rebase conflicts), then stash those paths without
        # preserving the existing index; all resolver staging stays in the
        # index for `git rebase --continue`.
        if [ "$stashed" = "1" ]; then
          resolver_wip_stashed=0
          resolver_wip_paths=()
          resolver_untracked_tree="$(git rev-parse --verify "stash@{0}^3" 2>/dev/null || true)"
          for path in "${STASHED_WIP_PATHS[@]}"; do
            if path_is_listed "$path" "$resolver_conflict_paths"; then
              continue
            fi
            if stashed_index_matches_wip "stash@{0}" "$resolver_untracked_tree" "$path"; then
              resolver_wip_paths+=("$path")
            fi
          done
          if [ "${#resolver_wip_paths[@]}" -gt 0 ]; then
            if ! git restore --staged --source=HEAD -- "${resolver_wip_paths[@]}"; then
              echo "::error::Failed to separate stashed working tree from resolver index"
              git rebase --abort 2>/dev/null || true
              restore_stashed_wip || exit 1
              exit 1
            fi
            resolver_stash_before="$(git rev-parse --verify refs/stash 2>/dev/null || true)"
            if ! git stash push -u -m "git-push-with-retry-resolver-wip" -- "${resolver_wip_paths[@]}"; then
              echo "::error::Failed to protect stashed working tree before rebase continue"
              git rebase --abort 2>/dev/null || true
              restore_stashed_wip || exit 1
              exit 1
            fi
            resolver_stash_after="$(git rev-parse --verify refs/stash 2>/dev/null || true)"
            if [ -n "$resolver_stash_after" ] && [ "$resolver_stash_after" != "$resolver_stash_before" ]; then
              resolver_wip_stashed=1
            else
              resolver_wip_stashed=0
            fi
          fi
        fi

        if GIT_EDITOR=: git rebase --continue; then
          # The rebase is complete now. The resolver stash is only a temporary
          # copy used to keep its index clean; drop it, restore every WIP path
          # from the original recovery stash (including paths that were also
          # rebase conflicts), and drop that original only after the path-aware
          # restoration succeeds.
          if [ "$resolver_wip_stashed" = "1" ]; then
            git stash drop
          fi
          if [ "$stashed" = "1" ]; then
            apply_stashed_wip_for_resolver || exit 1
            git stash drop
          fi
        else
          echo "::error::In-place conflict resolver failed"
          # Any stash copy is still available. Abort first, then restore the
          # original copy on the non-rebasing tree so abort cannot discard the
          # WIP. The temporary resolver copy is discarded only after abort;
          # the original is dropped only after path-aware restoration,
          # including paths that overlapped the conflict set.
          git rebase --abort 2>/dev/null || true
          if [ "$resolver_wip_stashed" = "1" ]; then
            git stash drop
          fi
          if [ "$stashed" = "1" ]; then
            apply_stashed_wip_for_resolver || exit 1
            git stash drop
          fi
          exit 1
        fi
      else
        echo "::error::In-place conflict resolver failed"
        # The stash was kept on the stack while the resolver ran. Abort first,
        # then pop it on the non-rebasing tree so the abort cannot discard it.
        git rebase --abort 2>/dev/null || true
        if [ "$stashed" = "1" ]; then
          restore_stashed_wip || exit 1
        fi
        exit 1
      fi
    elif [ -n "$REGENERATE_CMD" ]; then
      echo "Rebase conflict; regenerating data on top of new base via: $REGENERATE_CMD"
      # Tolerate "no rebase in progress" (when rebase failed to start at all,
      # e.g. due to unstaged changes that the defensive reset above missed).
      git rebase --abort 2>/dev/null || true
      git reset --hard "origin/${BRANCH}"
      # The abort/reset above is the last destructive operation in this path.
      # Restore the WIP before regeneration so it remains available to both
      # the command and the later steps of the same job.
      if [ "$stashed" = "1" ]; then
        restore_stashed_wip || exit 1
      fi
      run_regenerate_with_retry
      generated_base="$(git rev-parse "origin/${BRANCH}")"
      # Commit only if the regen command produced staged changes; otherwise
      # there is nothing left to push (a no-op rebase outcome is fine).
      if ! git diff --cached --quiet; then
        git commit --reuse-message=ORIG_HEAD || git commit -m "chore: auto-regenerate after rebase conflict"
      else
        echo "No changes after regeneration; nothing to push."
        exit 0
      fi
    else
      echo "::error::Rebase conflict and no resolver provided"
      # Abort first. Restoring the stash while the rebase is still active can
      # make a successful stash restoration disappear again when the abort
      # resets the worktree, losing the WIP that --stash-dirty promised to
      # preserve.
      git rebase --abort 2>/dev/null || true
      if [ "$stashed" = "1" ]; then
        restore_stashed_wip || exit 1
      fi
      exit 1
    fi
  elif [ -n "$REGENERATE_AFTER_REBASE" ]; then
    if [ -n "$CLEAN_REGEN_BUDGET_SECONDS" ] && [ "$clean_regen_seconds" -ge "$CLEAN_REGEN_BUDGET_SECONDS" ]; then
      commits_behind="$(git rev-list --count "${generated_base}..origin/${BRANCH}")"
      echo "::warning::Rigenerazione dopo rebase puliti: ${clean_regen_seconds} s cumulati. Riprovo il push con dati calcolati sulla base di ${commits_behind} commit prima."
      repair_compat_manifest_before_push || exit 1
      attempt=$((attempt + 1))
      continue
    fi
    echo "Rebase succeeded cleanly; regenerating data on top of new base via: $REGENERATE_CMD"
    regen_started_at="$(date +%s)"
    run_regenerate_with_retry
    regen_finished_at="$(date +%s)"
    clean_regen_seconds=$((clean_regen_seconds + regen_finished_at - regen_started_at))
    generated_base="$(git rev-parse "origin/${BRANCH}")"
    if ! git diff --cached --quiet; then
      git commit --amend --no-edit
    else
      echo "No changes after regeneration; keeping the rebased commit."
    fi
  elif [ "$stashed" = "1" ]; then
    # Rebase succeeded cleanly — restore the leftover state for later steps.
    restore_stashed_wip || exit 1
  fi
  repair_compat_manifest_before_push || exit 1
  attempt=$((attempt + 1))
  # Cap the linear-backoff base at 12s (not the total sleep) so late attempts
  # don't consume the job-timeout budget, while the jitter term is added
  # AFTER the cap so it never gets swallowed by it: capping the total sum
  # (base+jitter) collapsed every sleep to a deterministic 12s from attempt 6
  # onward (attempt*2 already >=12), eliminating the thundering-herd guard
  # exactly when concurrent-workflow contention is highest (review round 1,
  # issue #4183). Without the base cap the formula grows to 30–45 s by
  # attempt 15, burning all of the retry window even though the 10-min job
  # timeout has headroom left (observed: run 29331598384 exhausted 15
  # attempts in 5 min, still 5 min left on the clock).
  _base=$(( attempt * 2 ))
  [ "$_base" -gt 12 ] && _base=12
  _s=$(( _base + RANDOM % (attempt + 1) ))
  sleep "$_s"
done
echo "Push successful (attempt $attempt)"
