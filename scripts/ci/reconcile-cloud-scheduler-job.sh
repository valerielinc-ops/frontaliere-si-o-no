#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo '::error::Expected exactly one allowlisted Cloud Scheduler job name.'
  exit 1
fi

job="$1"
case "$job" in
  firebase-schedule-dispatchLoopClock-europe-west6)
    label='Loop Clock'
    ;;
  firebase-schedule-dispatchCrawlerOrchestrator-europe-west6)
    label='Orchestrator'
    ;;
  *)
    echo '::error::Refusing to reconcile an unapproved Cloud Scheduler job.'
    exit 1
    ;;
esac

location='europe-west6'
project='frontaliere-ticino'

describe_job_state() {
  local output_and_status output status
  output_and_status="$(
    if timeout --kill-after=2s 30s gcloud scheduler jobs describe "$job" \
      --location="$location" \
      --project="$project" \
      --format='value(state)' 2>/dev/null; then
      printf '\0340'
    else
      status=$?
      printf '\034%s' "$status"
    fi
  )"

  status="${output_and_status##*$'\034'}"
  output="${output_and_status%$'\034'*}"
  [ "$status" = '0' ] || return "$status"

  # `gcloud ... --format=value(state)` emits one state and one line ending.
  # Preserve the line ending while capturing the exit status so a second line
  # or extra blank output cannot be mistaken for a valid state.
  case "$output" in
    ENABLED|$'ENABLED\n') printf 'ENABLED' ;;
    PAUSED|$'PAUSED\n') printf 'PAUSED' ;;
    DISABLED|$'DISABLED\n') printf 'DISABLED' ;;
    *) return 65 ;;
  esac
}

resume_job() {
  timeout --kill-after=2s 30s gcloud scheduler jobs resume "$job" \
    --location="$location" \
    --project="$project" \
    --quiet >/dev/null 2>&1
}

if ! state="$(describe_job_state)"; then
  echo "::error::$label Cloud Scheduler job is missing or unreadable; refusing to continue."
  exit 1
fi

case "$state" in
  PAUSED)
    if resume_job; then
      action='resumed'
    else
      # A failed resume does not establish why the command failed. Accept only
      # a later describe that proves this exact resource is ENABLED.
      action='enabled-after-resume-error'
    fi
    ;;
  ENABLED)
    action='already-enabled'
    ;;
  *)
    echo "::error::Unexpected $label Cloud Scheduler state; refusing to continue."
    exit 1
    ;;
esac

final_state=''
verify_attempt=1
while [ "$verify_attempt" -le 6 ]; do
  if ! final_state="$(describe_job_state)"; then
    echo "::error::Unable to verify the $label Cloud Scheduler state after reconciliation."
    exit 1
  fi
  case "$final_state" in
    ENABLED)
      break
      ;;
    PAUSED)
      if [ "$state" != 'PAUSED' ] || [ "$verify_attempt" -eq 6 ]; then
        echo "::error::$label Cloud Scheduler job did not reach ENABLED (state='$final_state')."
        exit 1
      fi
      # ResumeJob sets ENABLED on success, but the API does not guarantee
      # read-after-write latency. Retry only stale PAUSED reads, for at most
      # five two-second waits; every other unproven state fails closed.
      sleep 2
      ;;
    *)
      echo "::error::Unexpected $label Cloud Scheduler state after reconciliation."
      exit 1
      ;;
  esac
  verify_attempt=$((verify_attempt + 1))
done

if [ "$final_state" != 'ENABLED' ]; then
  echo "::error::$label Cloud Scheduler job did not reach ENABLED (state='$final_state')."
  exit 1
fi

echo "[$label reconcile] final_state=$final_state action=$action"
