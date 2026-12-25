/**
 * Thread of `shared/canonicalFallbackPool.ts`: cleans the descriptions of the
 * active jobs with `canonicalizeFallbackCleaned`, a pure function (same text,
 * same result on every thread), so the pages do not depend on who ran it.
 *
 * tsx loader: this file is plain ESM JS (.mjs) so Node can boot it without a TS
 * loader at the entry point. The pool starts it with `--import tsx`, so the
 * dynamic import of the `.ts` implementation resolves.
 */
import { serveRequests } from './shared/serviceThreadHost.mjs';

const implementation = import('../services/jobs/canonicalFallback.ts');

serveRequests(async (tuples) => {
  const { canonicalizeFallbackCleaned } = await implementation;
  return tuples.map(({ key, description, requirements }) => (
    { key, cleaned: canonicalizeFallbackCleaned(description, requirements) }
  ));
});
