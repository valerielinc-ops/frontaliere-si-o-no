#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -lt 1 ]; then
  echo "PII scan blocked: expected staged or message <file>." >&2
  exit 1
fi

mode="$1"
message_file="${2:-}"
if [ "$mode" != "staged" ] && [ "$mode" != "message" ]; then
  echo "PII scan blocked: unknown scan input." >&2
  exit 1
fi
if [ "$mode" = "message" ] && [ -z "$message_file" ]; then
  echo "PII scan blocked: commit message file is missing." >&2
  exit 1
fi

if [ "${GITHUB_ACTIONS:-}" = "true" ] || [ "${CI:-}" = "true" ]; then
  if [ "$mode" = "staged" ]; then
    git --no-pager diff --cached --no-ext-diff --no-color --unified=0 2>/dev/null \
      | node scripts/ci/check-commit-pii.mjs
  else
    cat -- "$message_file" 2>/dev/null | node scripts/ci/check-commit-pii.mjs
  fi
  exit $?
fi

blocklist="$(git rev-parse --git-path info/pii-blocklist.txt)" || {
  echo "PII scan blocked: could not resolve the local private blocklist." >&2
  exit 1
}
if [ ! -r "$blocklist" ] || [ ! -s "$blocklist" ]; then
  echo "PII scan blocked: local private blocklist is missing, empty, or unreadable." >&2
  exit 1
fi

if [ "$mode" = "staged" ]; then
  set +e
  git --no-pager diff --cached --no-ext-diff --no-color --unified=0 2>/dev/null \
    | grep -q -i -E -f "$blocklist" 2>/dev/null
  pipe_status=("${PIPESTATUS[@]}")
  set -e
  if [ "${pipe_status[0]}" -ne 0 ]; then
    echo "PII scan blocked: could not read the staged diff." >&2
    exit 1
  fi
  grep_status="${pipe_status[1]}"
else
  set +e
  grep -q -i -E -f "$blocklist" -- "$message_file" 2>/dev/null
  grep_status=$?
  set -e
fi

if [ "$grep_status" -eq 0 ]; then
  echo "PII scan blocked: local private blocklist matched. Details are suppressed." >&2
  exit 1
fi
if [ "$grep_status" -ne 1 ]; then
  echo "PII scan blocked: local private blocklist scan failed." >&2
  exit 1
fi

echo "PII scan passed (private local blocklist)."
