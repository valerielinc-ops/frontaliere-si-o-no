#!/usr/bin/env bash

# Keep production corpus transports closed while the owner-selected replacement
# is qualified. The only paused-mode exception is an isolated regression
# fixture: a bare Git repository and a `gh` stub must both resolve below the
# runner's temporary directory, so neither Git nor the PR helper can reach a
# remote service.
corpus_transport_guard() {
  local label="$1" target_url="$2" site_root="$3"
  local paused gh_path temp_root

  paused="$(node "$site_root/scripts/ci/lib/corpus-account-pause.mjs" --consolato-sync)"
  if [ "$paused" = false ]; then return 0; fi

  gh_path="$(command -v gh || true)"
  temp_root="${TMPDIR:-/tmp}"
  if [ "${CORPUS_TRANSPORT_TEST_FIXTURE:-}" = true ] \
    && [[ "$target_url" == /* ]] && [ -n "$gh_path" ] \
    && node --input-type=module - "$temp_root" "$target_url" "$gh_path" <<'NODE'
import { execFileSync } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';

try {
  const root = realpathSync(process.argv[2]);
  const repository = realpathSync(process.argv[3]);
  const ghStub = realpathSync(process.argv[4]);
  const insideTemp = (candidate) => candidate.startsWith(`${root}${path.sep}`);
  if (!insideTemp(repository) || !insideTemp(ghStub) || !statSync(repository).isDirectory()) process.exit(1);
  if (execFileSync('git', ['--git-dir', repository, 'rev-parse', '--is-bare-repository'], { encoding: 'utf8' }).trim() !== 'true') {
    process.exit(1);
  }
} catch {
  process.exit(1);
}
NODE
  then
    echo "::notice::$label paused; using only the isolated local bare-repository fixture"
    return 0
  fi

  echo "::error::legacy $label transport to the former corpus is paused" >&2
  return 1
}
