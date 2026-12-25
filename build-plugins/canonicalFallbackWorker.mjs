/**
 * Thread of `shared/canonicalFallbackPool.ts`: cleans the descriptions of the
 * active jobs with `canonicalizeFallbackCleaned`, a pure function (same text,
 * same result on every thread), so the pages do not depend on who ran it.
 *
 * tsx loader: this file is plain ESM JS (.mjs) so Node can boot it without a TS
 * loader at the entry point. The pool starts it with `--import tsx`, so the
 * dynamic import of the `.ts` implementation resolves.
 */
import { parentPort } from 'node:worker_threads';

if (!parentPort) {
  throw new Error('[canonicalFallbackWorker] must be spawned via worker_threads');
}

const implementation = import('../services/jobs/canonicalFallback.ts');

parentPort.on('message', async ({ id, tuples }) => {
  try {
    const { canonicalizeFallbackCleaned } = await implementation;
    const entries = tuples.map(({ key, description, requirements }) => (
      { key, cleaned: canonicalizeFallbackCleaned(description, requirements) }
    ));
    parentPort.postMessage({ id, entries });
  } catch (error) {
    parentPort.postMessage({ id, entries: [], error: error instanceof Error ? error.message : String(error) });
  }
});
