#!/usr/bin/env bash
# THROWAWAY BENCH. wait-artifact.sh <run id|self> <name> <dir> <minutes>
set -uo pipefail
run="$1" name="$2" dir="$3" end=$(( $(date +%s) + $4 * 60 ))
[ "$run" = self ] && run="$GITHUB_RUN_ID"
while :; do
  n="$(gh api -X GET "repos/$GITHUB_REPOSITORY/actions/runs/$run/artifacts" -f name="$name" --jq '[.artifacts[] | select(.expired | not)] | length' 2>/dev/null || echo 0)"
  if [ "${n:-0}" -gt 0 ]; then
    rm -rf "$dir"; mkdir -p "$dir"
    if gh run download "$run" --repo "$GITHUB_REPOSITORY" --name "$name" --dir "$dir"; then echo "[wait] $name from run $run"; exit 0; fi
  fi
  [ "$(date +%s)" -lt "$end" ] || { echo "::error::[wait] $name of run $run never came"; exit 1; }
  sleep 90
done
