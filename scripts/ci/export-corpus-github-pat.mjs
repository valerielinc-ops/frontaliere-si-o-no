#!/usr/bin/env node
/**
 * Load the corpus PAT from the server Remote Config namespace named by
 * `scripts/lib/corpus-identity.json` and expose it to the following steps of a
 * GitHub Actions job as `CORPUS_GITHUB_PAT`.
 *
 *   - run  : node scripts/ci/export-corpus-github-pat.mjs
 *   - needs: FIREBASE_SERVICE_ACCOUNT_JSON, or GOOGLE_APPLICATION_CREDENTIALS pointing at it.
 *
 * The token is masked BEFORE it is written to `$GITHUB_ENV`, and never printed.
 * With `--optional` a failure is reported as a warning and the job goes on with
 * an empty token (callers that can degrade); the default is to fail the step.
 */
import { appendFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { CORPUS_PAT_ENV, readCorpusGitHubPat } from '../lib/corpus-github-pat.mjs';

export async function exportCorpusGitHubPat({
  env = process.env,
  optional = false,
  readPat = readCorpusGitHubPat,
  write = (text) => process.stdout.write(text),
  warn = (text) => process.stderr.write(text),
} = {}) {
  let token = '';
  try {
    token = await readPat(env);
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'unknown';
    if (!optional) throw error;
    warn(`::warning::corpus PAT not loaded (${reason}); corpus calls will run without it\n`);
  }
  if (!token) return false;
  if (/[\r\n]/u.test(token)) throw new Error('corpus_pat_malformed');
  write(`::add-mask::${token}\n`);
  if (!env.GITHUB_ENV) throw new Error('GITHUB_ENV is not set; run this inside a GitHub Actions step');
  appendFileSync(env.GITHUB_ENV, `${CORPUS_PAT_ENV}=${token}\n`);
  return true;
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
  exportCorpusGitHubPat({ optional: process.argv.includes('--optional') }).catch((error) => {
    process.stderr.write(`::error::${error instanceof Error ? error.message : 'corpus_pat_export_failed'}\n`);
    process.exitCode = 1;
  });
}
