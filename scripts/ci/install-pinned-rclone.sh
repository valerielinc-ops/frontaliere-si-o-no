#!/usr/bin/env bash
# Install one known rclone and put it first in PATH for the next steps.
#
# Used by .github/workflows/ui-fast-publish.yml, whose jobs write the live
# interface: the binary holds the R2 credentials, so its bytes are pinned. To
# update, take both values from https://downloads.rclone.org/<version>/SHA256SUMS.
set -euo pipefail

VERSION=v1.76.1
SHA256=76e009a1d5d9325eeec3f9e0f6140c48f7b06a8cc66cec4d8ce8f1024ffa6c31

dir="$(mktemp -d "${RUNNER_TEMP:?}/rclone.XXXXXX")"
curl -fsSL --retry 3 --retry-delay 2 --retry-all-errors --connect-timeout 15 --max-time 120 \
  "https://downloads.rclone.org/$VERSION/rclone-$VERSION-linux-amd64.zip" -o "$dir/rclone.zip"
printf '%s  %s\n' "$SHA256" "$dir/rclone.zip" | sha256sum --check --strict
# unzip exits 1 on warnings with the member extracted (#7503): the binary decides.
unzip -q -o -j "$dir/rclone.zip" '*/rclone' -d "$dir/bin" || true
chmod +x "$dir/bin/rclone"
timeout -k 5 30 "$dir/bin/rclone" version
echo "$dir/bin" >> "${GITHUB_PATH:?}"
