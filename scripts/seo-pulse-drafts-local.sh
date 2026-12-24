#!/bin/bash
# Install a reviewed copy outside the checkout. The calendar assumes Europe/Rome.
set +x
set -euo pipefail
umask 077
exec >/dev/null 2>&1

workspace=${1:?absolute workspace}
plan=${2:?absolute private plan}
mode=${3:---scheduled}
[[ "$workspace" == /* && "$plan" == /* ]]
if [[ "$mode" == --scheduled ]]; then
  day="$(date -u '+%Y-%m-%d')"
  if [[ "$day" < 2027-01-04 || "$day" > 2027-02-14 ]]; then exit 0; fi
elif [[ "$mode" != --recover ]]; then
  exit 1
fi

export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
state="$HOME/.config/frontaliere/seo-pulse-drafts"
if [[ ${4:-} != --locked ]]; then
  exec python3 - "$state" "$0" "$workspace" "$plan" "$mode" <<'PY'
import fcntl
import os
import stat
import sys

directory, runner, workspace, plan, mode = sys.argv[1:]
try:
    os.mkdir(directory, 0o700)
except FileExistsError:
    pass
info = os.lstat(directory)
if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700:
    sys.exit(1)
fd = os.open(os.path.join(directory, '.lock'), os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
info = os.fstat(fd)
if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o600:
    sys.exit(1)
try:
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    sys.exit(75)
os.set_inheritable(fd, True)
os.execv('/bin/bash', ['/bin/bash', runner, workspace, plan, mode, '--locked'])
PY
fi

runtime=''
detail=''
finish() {
  local result=$? status status_file
  if [[ -n "$runtime" ]]; then rm -rf -- "$runtime" || true; fi
  case "$result" in
    0) status=complete ;;
    2|75) status=pending ;;
    *) status=retryable_runner ;;
  esac
  status_file="$(mktemp "$state/status.XXXXXXXX")"
  printf '%s %s%s\n' "$status" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "${detail:+ $detail}" > "$status_file"
  mv -f -- "$status_file" "$state/status.txt"
}
trap finish EXIT

repo="$workspace/frontaliere-si-o-no"
git -C "$repo" fetch --no-tags --no-write-fetch-head origin refs/heads/main:refs/seo-pulse/main
revision="$(git -C "$repo" rev-parse 'refs/seo-pulse/main^{commit}')"
runtime="$(mktemp -d "$state/runtime.XXXXXXXX")"
# `git archive` on a blob:none clone downloads the whole tree; `git show` fetches only the blob it prints.
mkdir -p "$runtime/scripts/lib"
for file in scripts/seo-pulse-drafts.mjs scripts/seo-pulse-drafts.schema.json scripts/lib/is-invoked-directly.mjs; do
  # Output goes to /dev/null: the private status file is the only place that can name the file.
  detail="git_show_failed $revision:$file"
  git -C "$repo" show "$revision:$file" > "$runtime/$file"
done
detail=''
ln -s "$repo/node_modules" "$runtime/node_modules"
node "$runtime/scripts/seo-pulse-drafts.mjs" --workspace "$workspace" --directory "$state" \
  --imports "$plan/dati/e3" --dossiers "$state/dossiers"
