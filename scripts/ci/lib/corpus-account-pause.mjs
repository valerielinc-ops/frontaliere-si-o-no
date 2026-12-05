/**
 * Single pause switch for residual site-side calls to a temporarily unavailable
 * corpus repository. Keep this file dependency-free so every workflow can read
 * the same state before loading or using a corpus credential.
 *
 * The corpus is live again (account recreated on 2026-12-05), so the constant is `false`.
 * To pause corpus calls again, change ONLY this constant to `true` in a reviewed PR; to
 * resume, change it back. Do not edit the workflow guards to bypass the switch. The loop-clock switch in functions/src/loopClockCorpusPause.js
 * is a separate, already-paused boundary and is intentionally not changed here.
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { CORPUS_FULL_NAME } from '../../lib/corpus-identity.mjs';

export const CORPUS_ACCOUNT_PAUSED = false;

// The verified Consolato mirrors can resume while callers that still use
// the legacy corpus contract remain paused.
export const CONSOLATO_SYNC_PAUSED = false;

// Derived from `scripts/lib/corpus-identity.json`: the only place that names the corpus.
export const CORPUS_REPOSITORY = CORPUS_FULL_NAME;

/**
 * Remove the corpus target from a whitespace/comma-separated rotation list
 * while corpus calls are paused. The site source target is never removed here;
 * the caller still validates that it is present.
 */
export function filterCorpusTargets(raw, paused = CORPUS_ACCOUNT_PAUSED) {
  const targets = String(raw ?? '').split(/[\s,]+/u).filter(Boolean);
  return (paused
    ? targets.filter((target) => target.toLowerCase() !== CORPUS_REPOSITORY.toLowerCase())
    : targets
  ).join(' ');
}

/** Entry-point check that survives `node -` (argv[1] === '-'): see scripts/lib/corpus-identity.mjs. */
function isMainModule() {
  try {
    return Boolean(process.argv[1])
      && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (isMainModule()) {
  const paused = process.argv[2] === '--consolato-sync' ? CONSOLATO_SYNC_PAUSED : CORPUS_ACCOUNT_PAUSED;
  console.log(paused ? 'true' : 'false');
}
