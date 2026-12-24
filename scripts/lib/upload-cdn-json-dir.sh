#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# scripts/lib/upload-cdn-json-dir.sh — parallel upload of one flat directory of
# JSON files to the Cloudflare R2 CDN, plus listing and removal of the immutable
# generations it created. Sibling of upload-cdn-file.sh (one file, one process):
# the expired-job edge dataset has 2,048 files per locale, and one process per
# file would take about an hour.
#
# Usage:
#   upload-cdn-json-dir.sh copy  <src_dir> <dst_prefix> <cache_control>
#   upload-cdn-json-dir.sh list  <prefix>        print the directories in <prefix>
#   upload-cdn-json-dir.sh purge <prefix>        delete one dataset generation
#
# `purge` accepts only a generation written by a deploy run
# (edge/expired-jobs/v1/<locale>/run-<run id>-<attempt>): no other prefix of the
# production bucket can be removed through this script.
#
# Unlike upload-cdn-file.sh, every failure is a non-zero exit: the caller removes
# static pages on the strength of this upload.
#
# Required env: R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_S3_ENDPOINT, R2_BUCKET.
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail

mode="${1:-}"
case "$mode:$#" in
  copy:4) src_dir="$2"; prefix="${3#/}"; cache_control="$4" ;;
  list:2 | purge:2) prefix="${2#/}" ;;
  *)
    echo "Usage: upload-cdn-json-dir.sh copy <src_dir> <dst_prefix> <cache_control> | list <prefix> | purge <prefix>" >&2
    exit 1
    ;;
esac
prefix="${prefix%/}"
if [ -z "$prefix" ]; then
  echo "::error::[cdn-json-dir] empty prefix" >&2
  exit 1
fi
if [ "$mode" = copy ] && [ ! -d "$src_dir" ]; then
  echo "::error::[cdn-json-dir] source directory not found: $src_dir" >&2
  exit 1
fi
if [ "$mode" = purge ] \
  && ! [[ "$prefix" =~ ^edge/expired-jobs/v1/(it|en|de|fr)/run-[0-9]+-[0-9]+$ ]]; then
  echo "::error::[cdn-json-dir] refusing to purge $prefix: not a dataset generation" >&2
  exit 1
fi
for name in R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_S3_ENDPOINT R2_BUCKET; do
  if [ -z "${!name:-}" ]; then
    echo "::error::[cdn-json-dir] $name is missing" >&2
    exit 1
  fi
done

rtmp="${RUNNER_TEMP:-/tmp}"
if [ -x "$rtmp/rclone-bin/rclone" ]; then
  export PATH="$rtmp/rclone-bin:$PATH"
fi
if ! command -v rclone >/dev/null 2>&1; then
  # Same install as upload-cdn-file.sh: unzip exit 1 is a warning (#7503), the
  # working binary on disk is the contract.
  # Version and hash as in scripts/ci/install-pinned-rclone.sh, repeated because
  # sparse checkouts have this file alone (tests/ci/publish-ui-release.test.ts).
  if curl -fsSL --retry 3 --retry-delay 2 --retry-all-errors --connect-timeout 15 --max-time 120 \
       https://downloads.rclone.org/v1.76.1/rclone-v1.76.1-linux-amd64.zip -o "$rtmp/rclone.zip" \
     && echo "76e009a1d5d9325eeec3f9e0f6140c48f7b06a8cc66cec4d8ce8f1024ffa6c31  $rtmp/rclone.zip" | sha256sum -c - >/dev/null; then
    unzip -q -o -j "$rtmp/rclone.zip" '*/rclone' -d "$rtmp/rclone-bin" || true
    if [ -s "$rtmp/rclone-bin/rclone" ] && chmod +x "$rtmp/rclone-bin/rclone" \
       && timeout -k 5 30 "$rtmp/rclone-bin/rclone" version >/dev/null 2>&1; then
      export PATH="$rtmp/rclone-bin:$PATH"
    fi
  fi
  if ! command -v rclone >/dev/null 2>&1; then
    echo "::error::[cdn-json-dir] rclone install failed" >&2
    exit 1
  fi
fi

RC=(rclone
  --s3-provider=Cloudflare
  --s3-access-key-id="$R2_ACCESS_KEY_ID"
  --s3-secret-access-key="$R2_SECRET_ACCESS_KEY"
  --s3-endpoint="$R2_S3_ENDPOINT"
  --s3-region=auto
  --s3-no-check-bucket
  --contimeout=15s --timeout=60s)
bkt=":s3:$R2_BUCKET"

case "$mode" in
  copy)
    # A generation is new for every run, so nothing on R2 is worth comparing:
    # --ignore-times --no-traverse skips the listing and always writes.
    for try in 1 2; do
      if timeout -k 15 600 "${RC[@]}" copy "$src_dir" "$bkt/$prefix" \
        --include '*.json' --ignore-times --no-traverse --transfers=48 \
        --header-upload 'Content-Type: application/json; charset=utf-8' \
        --header-upload "Cache-Control: $cache_control" \
        --stats=30s --stats-one-line; then
        echo "✅ uploaded directory $src_dir -> $bkt/$prefix"
        exit 0
      fi
      echo "::warning::[cdn-json-dir] upload attempt $try/2 failed for $prefix" >&2
    done
    echo "::error::[cdn-json-dir] upload failed for $prefix" >&2
    exit 1
    ;;
  list)
    timeout -k 10 120 "${RC[@]}" lsf --dirs-only "$bkt/$prefix/"
    ;;
  purge)
    # A generation is 2048 small objects and R2 deletes them one request each:
    # rclone runs as many deleters as --checkers (8 by default, about 100 s per
    # locale leg of the build).
    timeout -k 10 600 "${RC[@]}" purge --checkers=48 "$bkt/$prefix"
    ;;
esac
