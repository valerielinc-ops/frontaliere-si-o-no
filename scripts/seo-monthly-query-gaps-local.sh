#!/bin/bash
# Install a reviewed copy outside the checkout and give launchd its absolute path.
# In scheduled mode the optional third argument selects the report month.
set +x
set -euo pipefail
umask 077
exec >/dev/null 2>&1

workspace=${1:?workspace assoluto}
mode=${2:---dry-run}
[[ "$workspace" == /* ]]
case "$mode" in
  --automatic)
    created_at=${3:-$(date '+%Y-%m-%d')}
    [[ "$created_at" =~ ^[0-9]{4}-(0[1-9]|1[0-2])-2[5-8]$ ]] || exit 0
    ;;
  --dry-run|--scheduled)
    created_at=${3:-$(date -u '+%Y-%m-%dT%H:%M:%SZ')}
    [[ "$created_at" =~ ^[0-9]{4}-(0[1-9]|1[0-2])-[0-9]{2}(T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{3})?Z)?$ ]]
    ;;
  *) exit 1 ;;
esac
month=${created_at:0:7}
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
state="$HOME/.config/frontaliere/seo-monthly-query-gaps"
if [[ ${4:-} != --locked ]]; then
  exec python3 - "$state" "$0" "$workspace" "$mode" "$created_at" <<'PY'
import fcntl
import json
import os
import re
import stat
import sys
import tempfile
import time

directory, runner, workspace, mode, created_at = sys.argv[1:]
try:
    os.mkdir(directory, 0o700)
except FileExistsError:
    pass
metadata = os.lstat(directory)
if not stat.S_ISDIR(metadata.st_mode) or metadata.st_uid != os.getuid() or stat.S_IMODE(metadata.st_mode) != 0o700:
    sys.exit(1)
fd = os.open(os.path.join(directory, '.lock'), os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
metadata = os.fstat(fd)
if not stat.S_ISREG(metadata.st_mode) or metadata.st_uid != os.getuid() or stat.S_IMODE(metadata.st_mode) != 0o600:
    sys.exit(1)
try:
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    try:
        with tempfile.NamedTemporaryFile(mode='w', dir=directory, delete=False) as note:
            note.write('lock_busy ' + time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()) + '\n')
        os.replace(note.name, os.path.join(directory, 'lock-status.txt'))
    except OSError:
        pass
    sys.exit(75)

def reject_non_json_constant(_constant):
    raise ValueError('Invalid JSON constant')

def read_private_json(name):
    handle = os.open(os.path.join(directory, name), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(handle, encoding='utf-8') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o600:
            return {}
        value = json.load(stream, parse_constant=reject_non_json_constant)
        return value if isinstance(value, dict) else {}

if mode != '--dry-run':
    month = created_at[:7]
    try:
        receipt = read_private_json(month + '-ricevuta.json')
        report = read_private_json(month + '.json')
        timestamp = report.get('runCreatedAt')
        comment_id = receipt.get('commentId')
        if (report.get('status') == 'ok' and report.get('month') == receipt.get('month') == month
                and isinstance(timestamp, str) and timestamp.startswith(month + '-')
                and receipt.get('timestamp') == timestamp and isinstance(comment_id, str)
                and re.fullmatch(r'[1-9][0-9]*', comment_id)):
            sys.exit(0)
    except (OSError, ValueError):
        pass
os.set_inheritable(fd, True)
os.execv('/bin/bash', ['/bin/bash', runner, workspace, mode, created_at, '--locked'])
PY
fi

runtime=''
finish() {
  local exit_code=$? status status_file mode_name
  if [[ -n "$runtime" ]]; then rm -rf -- "$runtime" || true; fi
  case "$exit_code" in
    0) status=complete ;;
    2) status=retryable_collection ;;
    3) status=receipt_pending ;;
    *) status=retryable_runner ;;
  esac
  mode_name=scheduled
  if [[ "$mode" == --dry-run ]]; then mode_name=dry; fi
  status_file="$(mktemp "$state/status.XXXXXXXX")"
  printf '%s %s\n' "$status" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" > "$status_file"
  mv -f -- "$status_file" "$state/status-$mode_name.txt"
}
trap finish EXIT

repo="$workspace/frontaliere-si-o-no"
git -C "$repo" fetch --no-tags --no-write-fetch-head origin refs/heads/main:refs/seo-monthly/main
revision="$(git -C "$repo" rev-parse 'refs/seo-monthly/main^{commit}')"
runtime="$(mktemp -d "$state/runtime.XXXXXXXX")"
# Export only the runtime dependencies from the merged ref. The shared index and checkout stay untouched.
git -C "$repo" archive "$revision" scripts/seo-monthly-query-gaps.mjs scripts/lib build-plugins/shared \
  packages/articles/engine/shared data/canton-url-slugs.json data/canton-municipalities.json \
  data/profession-landing-routes.json | tar -xf - -C "$runtime"
ln -s "$repo/node_modules" "$runtime/node_modules"

export WORKSPACE="$workspace"
# A durable report only needs the GitHub receipt. Remote Config must not gate recovery.
if [[ "$mode" == --dry-run || ! -e "$state/$month.json" ]]; then
  node "$workspace/bin/rc-loader-closure.mjs" "$workspace/frontaliere-articles/generator/scripts/load-rc-env.mjs" --check
  if ! . "$workspace/bin/rc-env.sh" >/dev/null 2>&1; then
    exit 1
  fi
fi
options=(--directory "$state" --created-at "$created_at")
if [[ "$mode" != --dry-run ]]; then
  options+=(--scheduled --gh "$workspace/bin/gh-frontaliere")
fi
if [[ "$mode" == --automatic ]]; then options+=(--automatic); fi
node "$runtime/scripts/seo-monthly-query-gaps.mjs" "${options[@]}"
