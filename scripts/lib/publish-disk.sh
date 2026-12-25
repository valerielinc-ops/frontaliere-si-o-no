#!/usr/bin/env bash
# Free-space readings of the publisher runners. Sourced, never executed.
#
# The section stages, the staged trees and the validation tars share one disk
# with the extracted locale (~27 GB of section tars for `en`, publish run
# 51608154898), and no publisher step ever recorded how much of it was left:
# every idea that moves a tar or skips a delete had to guess the peak.

# publish_disk_avail_kb [path] — free KiB on the filesystem of <path>.
# Prints nothing and returns 1 when the reading is not a plain number.
publish_disk_avail_kb() {
  local target="${1:-${RUNNER_TEMP:-/tmp}}" avail
  avail="$(df -Pk "$target" 2>/dev/null | awk 'NR == 2 { print $4 }')"
  case "$avail" in
    ''|*[!0-9]*) return 1 ;;
  esac
  printf '%s\n' "$avail"
}

# publish_disk_log <label> [path] — one greppable line, never a failure:
#   [publish-disk] <label> avail_gib=41 used_gib=104 size_gib=145
publish_disk_log() {
  local label="${1:-disk}" target="${2:-${RUNNER_TEMP:-/tmp}}"
  df -Pk "$target" 2>/dev/null | awk -v label="$label" 'NR == 2 {
    printf "[publish-disk] %s avail_gib=%d used_gib=%d size_gib=%d\n", label, $4 / 1048576, $3 / 1048576, $2 / 1048576
  }' || true
  return 0
}
