#!/usr/bin/env bash
set -euo pipefail

# Wait for one phase inside ${RUNNER_TEMP}/tests-pipeline and emit its log.
# Returns 0 only when the detached phase wrote exit status 0 cleanly; returns
# non-zero (and 124 on timeout) without ever failing open on a missing status.
phase="${1:?phase name is required}"
wait_limit="${2:-1500}"
pipeline_dir="${RUNNER_TEMP}/tests-pipeline"
status_file="$pipeline_dir/${phase}.status"
log_file="$pipeline_dir/${phase}.log"
pid_file="$pipeline_dir/launcher.pid"
pgid_file="$pipeline_dir/launcher.pgid"

waited=0
launcher_gone_reported=0
launcher_pid=""
if [ -s "$pid_file" ]; then
  launcher_pid="$(cat "$pid_file" 2>/dev/null || true)"
fi

while [ ! -s "$status_file" ]; do
  if [ "$waited" -ge "$wait_limit" ]; then
    echo "::error::detached pipeline phase '${phase}' timed out after ${wait_limit}s"
    cat "$log_file" 2>/dev/null || true
    pgid="$(cat "$pgid_file" 2>/dev/null || true)"
    collector_pgid="$(ps -o pgid= -p "$$" 2>/dev/null | tr -d '[:space:]')"
    if [ -n "$launcher_pid" ] && printf '%s\n' "$pgid" | grep -Eq '^[0-9]+$'; then
      node scripts/ci/wait-for-detached-gate.mjs "$launcher_pid" "$pgid" "$collector_pgid" "terminate-now" </dev/null || true
    fi
    exit 124
  fi
  if [ -n "$launcher_pid" ] && ! kill -0 "$launcher_pid" 2>/dev/null; then
    # Allow brief grace for atomic rename into $status_file.
    sleep 1
    if [ -s "$status_file" ]; then
      break
    fi
    if [ "$launcher_gone_reported" -eq 0 ]; then
      echo "::error::detached pipeline launcher exited before publishing '${phase}.status'"
      cat "$log_file" 2>/dev/null || true
      launcher_gone_reported=1
    fi
    exit 1
  fi
  sleep 1
  waited=$((waited + 1))
done

cat "$log_file" 2>/dev/null || true
status="$(cat "$status_file" 2>/dev/null || true)"
case "$status" in
  ''|*[!0-9]*)
    echo "::error::detached pipeline phase '${phase}' wrote invalid exit status '${status}'"
    exit 1
    ;;
esac
exit "$status"
