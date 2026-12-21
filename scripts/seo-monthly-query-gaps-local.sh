#!/bin/bash
# Install a reviewed copy outside the checkout and give launchd its absolute path.
# The third argument is optional and allows replay using the original UTC instant.
set +x
set -euo pipefail
umask 077
exec >/dev/null 2>&1

workspace=${1:?workspace assoluto}
mode=${2:---dry-run}
created_at=${3:-$(date -u '+%Y-%m-%dT%H:%M:%SZ')}
[[ "$workspace" == /* && ( "$mode" == --dry-run || "$mode" == --scheduled ) ]]
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
state="$HOME/.config/frontaliere/seo-monthly-query-gaps"
if [[ ${4:-} != --locked ]]; then
  exec python3 - "$state" "$0" "$workspace" "$mode" "$created_at" <<'PY'
import fcntl
import os
import stat
import sys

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
    sys.exit(75)
os.set_inheritable(fd, True)
os.execv('/bin/bash', ['/bin/bash', runner, workspace, mode, created_at, '--locked'])
PY
fi

repo="$workspace/frontaliere-si-o-no"
git -C "$repo" fetch --no-tags --no-write-fetch-head origin refs/heads/main:refs/seo-monthly/main
revision="$(git -C "$repo" rev-parse 'refs/seo-monthly/main^{commit}')"
runtime="$(mktemp -d "$state/runtime.XXXXXXXX")"
trap 'rm -rf -- "$runtime"' EXIT
# Export only the runtime dependencies from the merged ref. The shared index and checkout stay untouched.
git -C "$repo" archive "$revision" scripts/seo-monthly-query-gaps.mjs scripts/lib build-plugins/shared \
  packages/articles/engine/shared data/canton-url-slugs.json data/canton-municipalities.json \
  data/profession-landing-routes.json | tar -xf - -C "$runtime"
ln -s "$repo/node_modules" "$runtime/node_modules"

export WORKSPACE="$workspace"
node "$workspace/bin/rc-loader-closure.mjs" "$workspace/frontaliere-articles/generator/scripts/load-rc-env.mjs" --check
if ! . "$workspace/bin/rc-env.sh" >/dev/null 2>&1; then
  exit 1
fi
options=(--directory "$state" --created-at "$created_at")
if [[ "$mode" == --scheduled ]]; then
  options+=(--scheduled --gh "$workspace/bin/gh-frontaliere")
fi
node "$runtime/scripts/seo-monthly-query-gaps.mjs" "${options[@]}"
