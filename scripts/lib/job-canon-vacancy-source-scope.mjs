import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalJobCanonExactVacancyPaths, exactVacancyPath } from './job-canon-exact-vacancy-paths.mjs';
import { JOB_CANON_VACANCY_SHARD_PROOF } from '../../infra/cloudflare-worker/job-canon-vacancy-proof.js';

const canonicalRun = /^[1-9][0-9]*$/;

/** Publish only the already resolved exact source rows to the private build handoff. */
export function writeVacancySourceScope({ output, rows, manifestBytes, generation, sourceRunId, sourceRunAttempt, sourceCommit }) {
  if (!output || !rows.length) return false;
  if (typeof sourceRunId !== 'string' || !canonicalRun.test(sourceRunId)
    || typeof sourceRunAttempt !== 'string' || !canonicalRun.test(sourceRunAttempt)
    || typeof generation !== 'string' || !/^[0-9]{13}$/.test(generation)
    || typeof sourceCommit !== 'string' || !/^[a-f0-9]{40}$/.test(sourceCommit)) {
    throw new Error('Missing canonical vacancy source generation');
  }

  const bySource = new Map();
  for (const { source, ...claim } of rows) {
    const { slug } = exactVacancyPath(source);
    const resolved = canonicalJobCanonExactVacancyPaths({ [source]: claim }, slug)[source];
    if (resolved.proof !== JOB_CANON_VACANCY_SHARD_PROOF || bySource.has(source)) {
      throw new Error('Duplicate or unsupported exact vacancy source');
    }
    bySource.set(source, resolved);
  }
  const scope = {
    kind: 'job-canon-vacancy-source-scope-v1', sourceRunId, sourceRunAttempt, generation, sourceCommit,
    manifestSha256: createHash('sha256').update(manifestBytes).digest('hex'),
    claims: [...bySource.keys()].sort().map(source => ({ source, ...bySource.get(source) })),
  };
  mkdirSync(path.dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(scope) + '\n', { mode: 0o600, flag: 'wx' });
  return true;
}
