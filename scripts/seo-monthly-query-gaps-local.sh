#!/bin/bash
# Install a reviewed copy outside the checkout and give launchd its absolute path.
# In scheduled mode the optional third argument selects the report month.
set +x
set -euo pipefail
umask 077
exec >/dev/null 2>&1

workspace=${1:?workspace assoluto}
mode=${2:---dry-run}
# bash 3.2 (macOS /bin/bash) ignores errexit on a failing `[[ ]]`: each check needs its own exit.
[[ "$workspace" == /* ]] || exit 1
case "$mode" in
  --automatic)
    created_at=${3:-$(date '+%Y-%m-%d')}
    [[ "$created_at" =~ ^[0-9]{4}-(0[1-9]|1[0-2])-2[5-8]$ ]] || exit 0
    ;;
  --dry-run|--scheduled)
    created_at=${3:-$(date -u '+%Y-%m-%dT%H:%M:%SZ')}
    [[ "$created_at" =~ ^[0-9]{4}-(0[1-9]|1[0-2])-[0-9]{2}(T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{3})?Z)?$ ]] || exit 1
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
detail=''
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
  printf '%s %s%s\n' "$status" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "${detail:+ $detail}" > "$status_file"
  mv -f -- "$status_file" "$state/status-$mode_name.txt"
}
trap finish EXIT

repo="$workspace/frontaliere-si-o-no"
detail=git_fetch_main_failed
git -C "$repo" fetch --no-tags --no-write-fetch-head origin refs/heads/main:refs/seo-monthly/main
revision="$(git -C "$repo" rev-parse 'refs/seo-monthly/main^{commit}')"
detail=''
runtime="$(mktemp -d "$state/runtime.XXXXXXXX")"
# `git archive` on a blob:none clone downloads every blob it packs. Read the list of runtime files from the
# merged ref, ask the remote for those blobs in a single fetch, then write them out without further network.
# Output goes to /dev/null: the private status file is the only place that can name what failed.
manifest=scripts/seo-monthly-query-gaps.files
detail="git_show_failed $revision:$manifest"
files="$(git -C "$repo" show "$revision:$manifest")"
paths=()
line=0
while IFS= read -r file; do
  line=$((line + 1))
  detail="invalid_path $revision line $line"
  [[ "$file" =~ ^[A-Za-z0-9_][A-Za-z0-9_./-]*$ && "$file" != *..* ]] || exit 1
  paths+=("$file")
done <<< "$files"
detail="git_ls_tree_failed $revision"
listing="$(git -C "$repo" ls-tree "$revision" -- "${paths[@]}")"
modes=()
blobs=()
for file in "${paths[@]}"; do
  detail="missing_file $revision:$file"
  entry="$(awk -F '\t' -v path="$file" '$2 == path { print $1 }' <<< "$listing")"
  read -r mode_bits kind blob <<< "$entry"
  [[ "$kind" == blob ]] || exit 1
  modes+=("$mode_bits")
  blobs+=("$blob")
done
detail="git_fetch_blobs_failed $revision"
printf '%s\n' "${blobs[@]}" | git -C "$repo" -c fetch.negotiationAlgorithm=noop fetch --no-tags \
  --no-write-fetch-head --recurse-submodules=no --stdin origin
for index in "${!paths[@]}"; do
  file=${paths[$index]}
  detail="git_cat_file_failed $revision:$file"
  mkdir -p "$(dirname "$runtime/$file")"
  if [[ "${modes[$index]}" == 120000 ]]; then
    # Read the target first: a failure inside an argument of `ln` would not stop the script.
    target="$(GIT_NO_LAZY_FETCH=1 git -C "$repo" cat-file blob "${blobs[$index]}")" || exit 1
    ln -s -- "$target" "$runtime/$file"
  else
    GIT_NO_LAZY_FETCH=1 git -C "$repo" cat-file blob "${blobs[$index]}" > "$runtime/$file"
  fi
done
# A symlink whose target is not listed would only fail inside node, without a name.
for file in "${paths[@]}"; do
  detail="missing_file $revision:$file"
  [[ -e "$runtime/$file" ]] || exit 1
done
detail=''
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
