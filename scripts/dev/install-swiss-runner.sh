#!/bin/bash

# Launch agent of the Swiss runner (scripts/assisted-application/local-runner.mjs) on a Mac whose network
# exit is in Switzerland: every 2 minutes it takes at most one assisted-application run that a portal
# refuses from GitHub's network, and runs it from here (owner decision 2026-11-11).
#
#   bash scripts/dev/install-swiss-runner.sh install [--checkout PATH] [--headed]
#                                                    write and load ~/Library/LaunchAgents/ch.frontaliere.swiss-runner.plist
#   bash scripts/dev/install-swiss-runner.sh print-plist [--checkout PATH] [--headed]
#                                                    print the plist install would write, loading nothing
#   bash scripts/dev/install-swiss-runner.sh run       one cycle (what launchd runs)
#   bash scripts/dev/install-swiss-runner.sh status    launch agent state and the last log lines
#   bash scripts/dev/install-swiss-runner.sh doctor [--json]
#                                                    what is broken, in the order the work flows (swiss-runner-doctor.mjs):
#                                                    exit 0 without blockers, 1 with blockers; read-only
#   bash scripts/dev/install-swiss-runner.sh uninstall unload and remove the plist (the runner stops taking work)
#
# --checkout: the site checkout the runner executes (default: the checkout holding this script). Its root
# and functions package locks are installed into private, hash-keyed trees under the runner's home. Before
# each cycle `run` fast-forwards it to origin/main when it is on `main`. Local changes to tracked DATA files
# (data/, public/data/) are saved as a patch under the runner's state folder (SWISS_RUNNER_STATE_DIR) and
# restored; local changes to CODE are never reset: the runner then takes no work and reports `stale_code` in
# its heartbeat (as when the fast-forward fails). On any other branch it runs the checkout as it is.
# --headed: the agent opens a visible Chrome window on this Mac (ASSISTED_APPLICATION_HEADED=1). Default:
# headless, nothing appears on the owner's screen.
#
# Credentials: the service account in ~/.config/frontaliere/sa-frontaliere-ticino.json (SWISS_RUNNER_SA to
# override); Remote Config is read by the runner itself; Codex uses this Mac's login (~/.codex/auth.json).
# Log: ~/Library/Logs/frontaliere/swiss-runner.log (trimmed to its last lines by `run`).
#
# Bash 3.2 (macOS /bin/bash): no associative arrays, no ${var,,}.

set -u

label=ch.frontaliere.swiss-runner
home_dir=${HOME:-~}
log_dir=${SWISS_RUNNER_LOG_DIR:-$home_dir/Library/Logs/frontaliere}
log_file="$log_dir/swiss-runner.log"
agents_dir=${SWISS_RUNNER_LAUNCH_AGENTS_DIR:-$home_dir/Library/LaunchAgents}
plist="$agents_dir/$label.plist"
sa_file=${SWISS_RUNNER_SA:-$home_dir/.config/frontaliere/sa-frontaliere-ticino.json}
interval=${SWISS_RUNNER_INTERVAL:-120}
max_log_lines=20000

script_dir=$(CDPATH="" cd -- "$(dirname -- "$0")" && pwd -P) || exit 1
default_site=$(CDPATH="" cd -- "$script_dir/../.." && pwd -P) || exit 1
site=${SWISS_RUNNER_SITE:-$default_site}

log() {
  /bin/mkdir -p "$log_dir" 2>/dev/null || return 0
  printf '%s %s\n' "$(/bin/date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*" >>"$log_file"
}

verify_agent_entry_point() {
  output=$(cd "$site" && node --input-type=module -e "await import('./scripts/assisted-application/agent.mjs')" 2>&1)
  status=$?
  if [ "$status" -eq 0 ]; then
    echo '✔ assisted-application agent entry point is available'
    return 0
  fi
  missing_module=$(printf '%s\n' "$output" | /usr/bin/sed -n "s/.*Cannot find package '\([^']*\)'.*/\1/p" | /usr/bin/head -n 1)
  if [ -n "$missing_module" ]; then
    echo "⚠ assisted-application agent entry point unavailable: $missing_module"
  else
    echo '⚠ assisted-application agent entry point unavailable'
  fi
  echo '  The runner will leave requests queued until its dependencies are available.'
  echo '  From the main site checkout, run: npm install && npm --prefix functions install'
  return 0
}

trim_log() {
  [ -f "$log_file" ] || return 0
  lines=$(/usr/bin/wc -l <"$log_file")
  if [ "$lines" -gt "$max_log_lines" ]; then
    /usr/bin/tail -n $((max_log_lines / 2)) "$log_file" >"$log_file.tmp" && /bin/mv "$log_file.tmp" "$log_file"
  fi
}

xml_escape() {
  printf '%s' "$1" | /usr/bin/sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'
}

check_site() {
  if [ ! -f "$1/scripts/assisted-application/local-runner.mjs" ]; then
    echo '✖ checkout is not a site checkout with scripts/assisted-application/local-runner.mjs' >&2
    return 1
  fi
  if [ ! -f "$1/package.json" ] || [ ! -f "$1/package-lock.json" ] \
    || [ ! -f "$1/functions/package.json" ] || [ ! -f "$1/functions/package-lock.json" ]; then
    echo '✖ checkout is missing a root or functions package lock' >&2
    return 1
  fi
}

# Tracked files under these prefixes are data kept by cron workflows (crawler adapters, ledgers, road events...),
# never runner code: a local change there is noise, not work, and must not freeze the runner on old code.
is_data_path() {
  case "$1" in
    data/*|public/data/*) return 0 ;;
    *) return 1 ;;
  esac
}

# Set by update_checkout: «stale_code» when the checkout cannot follow origin/main (the runner then takes no work).
code_state=''

# Keep the checkout on origin/main between cycles, never touching a branch.
# - Local changes to DATA files (is_data_path): saved as a patch in the runner's state folder, then restored.
# - Local changes to anything else (code): no reset; the runner is stopped (stale_code, no lease taken).
# - A fast-forward that fails while origin/main is ahead: stale_code too.
update_checkout() {
  code_state=''
  branch=$(git -C "$site" symbolic-ref --quiet --short HEAD 2>/dev/null) || branch=''
  if [ "$branch" != 'main' ]; then
    log "checkout not on main (${branch:-detached}): running it as it is"
    return 0
  fi
  dirty=$(git -C "$site" -c core.quotepath=off diff --name-only HEAD 2>/dev/null)
  if [ -n "$dirty" ]; then
    code_dirty=''
    data_dirty=''
    while IFS= read -r changed; do
      [ -n "$changed" ] || continue
      if is_data_path "$changed"; then data_dirty="$data_dirty$changed
"; else code_dirty="$code_dirty$changed
"; fi
    done <<EOF_DIRTY
$dirty
EOF_DIRTY
    if [ -n "$code_dirty" ]; then
      log "checkout has local CODE changes ($(printf '%s' "$code_dirty" | /usr/bin/wc -l | /usr/bin/tr -d ' ') file(s)): not resetting them; runner stopped as stale_code"
      code_state=stale_code
      return 0
    fi
    state_dir=${SWISS_RUNNER_STATE_DIR:-$home_dir/.config/frontaliere/swiss-runner}
    backup_dir="$state_dir/data-backups"
    stamp=$(/bin/date -u '+%Y%m%dT%H%M%SZ')
    /bin/mkdir -p "$backup_dir" || { log 'cannot create the data backup folder: runner stopped as stale_code'; code_state=stale_code; return 0; }
    if ! git -C "$site" diff --binary HEAD >"$backup_dir/data-$stamp.patch" 2>/dev/null; then
      log 'data backup failed: not resetting; runner stopped as stale_code'
      code_state=stale_code
      return 0
    fi
    restored=0
    while IFS= read -r changed; do
      [ -n "$changed" ] || continue
      if git -C "$site" checkout HEAD -- "$changed" 2>/dev/null; then restored=$((restored + 1)); else log "could not restore data file $changed"; fi
    done <<EOF_DATA
$data_dirty
EOF_DATA
    log "restored $restored tracked data file(s); backup $backup_dir/data-$stamp.patch"
  fi
  # At most one fetch every 15 minutes, not one per 2-minute cycle.
  fetch_head=$(git -C "$site" rev-parse --path-format=absolute --git-path FETCH_HEAD 2>/dev/null) || fetch_head=''
  fetched_at=0
  [ -n "$fetch_head" ] && [ -f "$fetch_head" ] && fetched_at=$(/usr/bin/stat -f '%m' "$fetch_head" 2>/dev/null || echo 0)
  if [ $(( $(/bin/date +%s) - fetched_at )) -ge 900 ] && ! git -C "$site" fetch --quiet origin main 2>/dev/null; then
    log 'fetch of origin/main failed: running the checkout as it is'
    return 0
  fi
  if ! git -C "$site" merge --ff-only --quiet origin/main 2>/dev/null; then
    behind=$(git -C "$site" rev-list --count HEAD..origin/main 2>/dev/null || echo 0)
    if [ "${behind:-0}" -gt 0 ]; then
      log "fast-forward to origin/main failed ($behind commit(s) behind): runner stopped as stale_code"
      code_state=stale_code
    else
      log 'fast-forward to origin/main failed: running the checkout as it is'
    fi
  fi
}

# Parse the install options and write the plist to $1 (validated with plutil).
write_plist() {
  out=$1
  shift
  headed=''
  prepare_deps=''
  while [ $# -gt 0 ]; do
    case "$1" in
      --checkout) site=$(CDPATH="" cd -- "${2:-}" && pwd -P) || { echo "✖ checkout not found: ${2:-}" >&2; return 1; }; shift 2 ;;
      --headed) headed=1; shift ;;
      --prepare-deps) prepare_deps=1; shift ;;
      *) echo "✖ unknown option: $1" >&2; return 1 ;;
    esac
  done
  check_site "$site" || return 1
  if [ ! -f "$sa_file" ]; then
    echo "✖ service account not found: $sa_file" >&2
    return 1
  fi
  node_bin=$(node -p 'process.execPath' 2>/dev/null) || { echo '✖ node not found in PATH' >&2; return 1; }
  if [ -n "$prepare_deps" ] && ! "$node_bin" "$site/scripts/assisted-application/local-runner.mjs" --prepare-deps >/dev/null; then
    echo '✖ private Swiss runner dependencies could not be prepared from the package locks' >&2
    return 1
  fi
  node_dir=$(/usr/bin/dirname "$node_bin")
  git_dir=''
  for known_git in "$home_dir"/.local/git-*/bin/git "$home_dir/.local/bin/git"; do
    [ -x "$known_git" ] || continue
    if node "$script_dir/../lib/git-no-lazy.mjs" --supports "$known_git"; then
      git_dir=$(/usr/bin/dirname "$known_git")
      break
    fi
  done
  runner_path="$home_dir/.local/bin"
  if [ -n "$git_dir" ] && [ "$git_dir" != "$home_dir/.local/bin" ]; then
    runner_path="$runner_path:$git_dir"
  fi
  runner_path="$runner_path:$node_dir:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin"
  headed_env=''
  if [ -n "$headed" ]; then
    headed_env="    <key>SWISS_RUNNER_HEADED</key><string>1</string>"
  fi
  tmp="$out.tmp.$$"
  cat >"$tmp" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>$(xml_escape "$site/scripts/dev/install-swiss-runner.sh")</string>
    <string>run</string>
  </array>
  <key>WorkingDirectory</key><string>$(xml_escape "$site")</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$(xml_escape "$runner_path")</string>
    <key>HOME</key><string>$(xml_escape "$home_dir")</string>
    <key>SWISS_RUNNER_SITE</key><string>$(xml_escape "$site")</string>
    <key>GOOGLE_APPLICATION_CREDENTIALS</key><string>$(xml_escape "$sa_file")</string>
$headed_env
  </dict>
  <key>StartInterval</key><integer>$interval</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>$(xml_escape "$log_file")</string>
  <key>StandardErrorPath</key><string>$(xml_escape "$log_file")</string>
</dict>
</plist>
EOF
  "${SWISS_RUNNER_PLUTIL:-/usr/bin/plutil}" -lint "$tmp" >/dev/null || { /bin/rm -f "$tmp"; echo '✖ invalid plist' >&2; return 1; }
  /bin/mv "$tmp" "$out"
}

cmd_install() {
  /bin/mkdir -p "$agents_dir" "$log_dir" || return 1
  write_plist "$plist" --prepare-deps "$@" || return 1
  uid=$(/usr/bin/id -u)
  /bin/launchctl bootout "gui/$uid/$label" >/dev/null 2>&1 || true
  /bin/launchctl bootstrap "gui/$uid" "$plist" || { echo "✖ launchctl bootstrap failed for $plist" >&2; return 1; }
  /bin/launchctl enable "gui/$uid/$label" >/dev/null 2>&1 || true
  verify_agent_entry_point
  echo "✔ $label installed: checkout $site, every ${interval}s, log $log_file${headed:+, headed}"
}

cmd_run() {
  trim_log
  check_site "$site" || { log "checkout unusable: $site"; return 1; }
  update_checkout
  cd "$site" || return 1
  SWISS_RUNNER_CODE_STATE=$code_state exec node "$site/scripts/assisted-application/local-runner.mjs" --once
}

cmd_status() {
  uid=$(/usr/bin/id -u)
  if [ -f "$plist" ]; then echo "plist: $plist"; else echo 'plist: not installed'; fi
  /bin/launchctl print "gui/$uid/$label" 2>/dev/null | /usr/bin/grep -E '^\s*(state|last exit code|run interval|pid) =' || echo 'launch agent: not loaded'
  [ -f "$log_file" ] && /usr/bin/tail -n 20 "$log_file"
  return 0
}

cmd_doctor() {
  command -v node >/dev/null 2>&1 || { echo '✖ node non trovato nel PATH' >&2; return 1; }
  exec node "$script_dir/swiss-runner-doctor.mjs" --site "$site" --sa "$sa_file" --log "$log_file" --plist "$plist" --label "$label" "$@"
}

cmd_uninstall() {
  uid=$(/usr/bin/id -u)
  /bin/launchctl bootout "gui/$uid/$label" >/dev/null 2>&1 || true
  /bin/rm -f "$plist"
  echo "✔ $label removed: no Swiss runner takes work from this Mac (queued orders are held for the owner after 20 minutes)"
}

case "${1:-}" in
  install) shift; cmd_install "$@" ;;
  print-plist) shift; out=$(/usr/bin/mktemp -d)/plist && write_plist "$out" "$@" && /bin/cat "$out" && /bin/rm -rf "$(/usr/bin/dirname "$out")" ;;
  run) cmd_run ;;
  status) cmd_status ;;
  doctor) shift; cmd_doctor "$@" ;;
  uninstall) cmd_uninstall ;;
  *) echo "usage: $0 install [--checkout PATH] [--headed] | print-plist [...] | run | status | doctor [--json] | uninstall" >&2; exit 2 ;;
esac
