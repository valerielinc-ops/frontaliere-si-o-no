/**
 * Shared pause switches for residual site-side calls to the former corpus and
 * its legacy article shard destinations. Keep this file dependency-free so
 * workflows can read the state before loading or using credentials.
 *
 * The former GitHub corpus is unavailable by owner decision. Keep both switches
 * on until the Forgejo source, private transport, and shared-claim consumer are
 * qualified. Do not edit workflow guards to bypass these switches.
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { CORPUS_FULL_NAME } from '../../lib/corpus-identity.mjs';

export const CORPUS_ACCOUNT_PAUSED = true;

// No legacy transport to the former corpus account is permitted during this
// replacement. This boundary covers both direct syncs and mirror workflows.
export const CONSOLATO_SYNC_PAUSED = true;

// Article Pages shard repositories still resolve to the former corpus owner.
// Keep their legacy GitHub writer path permanently closed while the Forgejo
// release publisher is qualified; this is independent of corpus read pauses.
export const LEGACY_ARTICLE_SHARD_WRITES_PAUSED = true;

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
  const paused = process.argv[2] === '--consolato-sync'
    ? CONSOLATO_SYNC_PAUSED
    : process.argv[2] === '--legacy-article-shard-writes'
      ? LEGACY_ARTICLE_SHARD_WRITES_PAUSED
      : CORPUS_ACCOUNT_PAUSED;
  console.log(paused ? 'true' : 'false');
}
