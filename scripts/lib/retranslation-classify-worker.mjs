/**
 * Worker of `classifyRetranslationInParallel` (retranslation-classify-pool.mjs).
 *
 * Message in:  `{ start, jobs }`, a contiguous batch of the caller's array.
 * Message out: `{ start, locales }`, one `getRetranslationLocales(job)` verdict
 * per job, in batch order. It never sends jobs back and never writes: the main
 * thread owns the records and applies the verdicts itself.
 */
import { parentPort } from 'node:worker_threads';
import { getRetranslationLocales } from './translation-incomplete.mjs';

if (!parentPort) {
  throw new Error('[retranslation-classify-worker] must be spawned via worker_threads');
}

parentPort.on('message', ({ start, jobs }) => {
  parentPort.postMessage({ start, locales: jobs.map(getRetranslationLocales) });
});
