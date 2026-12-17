#!/usr/bin/env bash
# Configure an explicit owner/App credential for a direct write to this
# repo's GitHub `main`. The repository ruleset rejects the ambient Actions
# `GITHUB_TOKEN` / `github-actions[bot]` identity on those pushes (GH013).
#
# GITHUB_TOKEN / GH_TOKEN are intentionally not fallbacks. Long-lived
# `GITHUB_PAT` is preferred over `APP_TOKEN`: App installation tokens expire
# ~1h and some writers run for hours after minting.
#
# Origin URLs that are not github.com (local test remotes, file:// clones)
# are left alone so in-repo helper tests can still push to a temp bare repo.
set -euo pipefail

origin_url="$(git remote get-url origin 2>/dev/null || true)"
case "$origin_url" in
  *github.com*) ;;
  *) exit 0 ;;
esac

PUSH_TOKEN="${GITHUB_PAT:-${APP_TOKEN:-}}"
if [ -z "$PUSH_TOKEN" ]; then
  echo "::error::Neither GITHUB_PAT nor APP_TOKEN is available for a direct main push. The ambient GITHUB_TOKEN / github-actions[bot] identity is rejected by the main ruleset (GH013). Load Remote Config (GITHUB_PAT) or mint an App token before pushing."
  exit 1
fi

# Target repo: prefer the owner/repo already encoded in the CURRENT origin
# URL over $GITHUB_REPOSITORY. A cross-repo `workflow_call` (e.g. the
# crawler-group-NN-logic.yml reusable workflows physically hosted here but
# invoked from the corpus repo frontaliere-articles, #6537) sees
# $GITHUB_REPOSITORY resolve to the CALLER's repo, not this one — callers
# that explicitly pointed origin at a different repo (e.g. an earlier
# "Bootstrap write auth" step targeting valerielinc-ops/frontaliere-si-o-no)
# had that override silently clobbered back to the ambient repo on the very
# first ensure_git_auth() call, so every push in that context landed in the
# wrong repository (issue #6701: two days of crawler pushes vanished into
# frontaliere-articles instead of updating data/jobs.json here, freezing
# data/jobs-stats-history.json). Falls back to $GITHUB_REPOSITORY only when
# origin has no parseable owner/repo path (e.g. a fresh checkout whose
# origin was never explicitly overridden).
target_repo=""
case "$origin_url" in
  https://*github.com/*/*)
    _path="${origin_url#https://}"
    _path="${_path#*github.com/}"
    _path="${_path%.git}"
    _path="${_path%/}"
    case "$_path" in
      */*/*) ;; # more than one path segment after owner/repo — not parseable
      */*) target_repo="$_path" ;;
    esac
    ;;
esac
if [ -z "$target_repo" ]; then
  target_repo="${GITHUB_REPOSITORY:-}"
fi
if [ -z "$target_repo" ]; then
  echo "::error::Could not determine target owner/repo from origin ('${origin_url}') or \$GITHUB_REPOSITORY; cannot configure origin for a main push."
  exit 1
fi

# Environment channel (MAIN_PUSH_AUTH_CHANNEL=env, set by the crawler runner,
# infra/crawler-runner/crawler-entry.sh): the credential already travels as an
# `http.https://github.com/.extraheader` entry of GIT_CONFIG_COUNT/KEY_n/VALUE_n.
# Never write it into the remote URL: `git remote set-url` puts the token in
# argv, and git's performance trace (GIT_TRACE_PERFORMANCE) records every argv
# and `git remote-https origin <url>` line (the crawler logs uploaded to GCS
# carried the PAT that way). The remote stays credential-less and there is no
# checkout-persisted header to clear in that runner. Fail closed when the
# header is missing so a push never goes out unauthenticated or as another
# identity.
if [ "${MAIN_PUSH_AUTH_CHANNEL:-}" = env ]; then
  env_header=0
  env_count="${GIT_CONFIG_COUNT:-0}"
  case "$env_count" in ''|*[!0-9]*) env_count=0 ;; esac
  env_index=0
  while [ "$env_index" -lt "$env_count" ]; do
    env_key="GIT_CONFIG_KEY_${env_index}"
    env_value="GIT_CONFIG_VALUE_${env_index}"
    case "${!env_key:-}" in
      http.https://github.com/.extraheader)
        case "${!env_value:-}" in [Aa][Uu][Tt][Hh][Oo][Rr][Ii][Zz][Aa][Tt][Ii][Oo][Nn]:*) env_header=1 ;; *) env_header=0 ;; esac
        ;;
    esac
    env_index=$((env_index + 1))
  done
  if [ "$env_header" != 1 ]; then
    echo "::error::MAIN_PUSH_AUTH_CHANNEL=env but GIT_CONFIG_* carries no AUTHORIZATION extraheader for https://github.com/; refusing to push without an explicit credential." >&2
    exit 1
  fi
  git remote set-url origin "https://github.com/${target_repo}.git"
  exit 0
fi

# actions/checkout persists AUTHORIZATION: basic <GITHUB_TOKEN> as an
# extraheader. That header wins over credentials embedded in the remote URL,
# so a rewrite that leaves it in place silently pushes back as
# github-actions[bot]. A plain `--unset-all http.https://github.com/.extraheader`
# only covered checkout <= v5: v6+ keeps the header in an includeIf'd
# git-credentials-*.config, which is how every PAT push to main hit GH013
# after the move to checkout@v7. The helper removes both shapes and fails
# closed if any AUTHORIZATION header for github.com is still effective.
bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/clear-checkout-git-credentials.sh"
git remote set-url origin "https://x-access-token:${PUSH_TOKEN}@github.com/${target_repo}.git"
