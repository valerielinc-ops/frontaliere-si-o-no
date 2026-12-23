/**
 * `classifyRetranslation` over the whole assembled dataset, on worker threads.
 *
 * Why: the verdict reads every locale slot of every job (language detection,
 * repetition profile, list structure) and depends on that one job only. On the
 * 33.7k-job dataset it was most of the 158-193 s of the last housekeeping
 * phase in the deploy `prep` (runs of 2026-12-23), on one core out of four.
 *
 * Same output as the serial loop, by construction: workers only compute
 * `getRetranslationLocales`, and the main thread applies the verdicts to its
 * own records in array order, after ALL of them have arrived. If a worker
 * fails nothing has been applied yet, and the serial loop runs instead: a
 * record the predicate cannot judge then throws exactly as it did before.
 */
import os from 'node:os';
import { Worker } from 'node:worker_threads';
import { applyRetranslationLocales, classifyRetranslation } from './translation-incomplete.mjs';

const MAX_WORKERS = 4;
// Below this a slice or a scoped run is faster inline than four module loads.
const MIN_JOBS_FOR_WORKERS = 2000;
// Small enough to balance uneven records, and to keep few copies alive at once.
const BATCH_SIZE = 200;
const WORKER_URL = new URL('./retranslation-classify-worker.mjs', import.meta.url);

/** `JOBS_CLASSIFY_WORKERS=1` forces the serial loop; an invalid value is ignored. */
export function resolveClassifyWorkerCount(jobCount, env = process.env) {
  const override = Number.parseInt(env.JOBS_CLASSIFY_WORKERS || '', 10);
  if (Number.isFinite(override) && override > 0) return Math.min(override, 16);
  if (jobCount < MIN_JOBS_FOR_WORKERS) return 1;
  return Math.min(MAX_WORKERS, os.availableParallelism());
}

/** Verdicts index-aligned with `jobs`. Rejects on the first worker failure. */
async function collectVerdicts(jobs, workerCount, workerUrl) {
  const verdicts = new Array(jobs.length);
  const workers = [];
  let next = 0;
  try {
    await Promise.all(Array.from({ length: workerCount }, () => new Promise((resolve, reject) => {
      const worker = new Worker(workerUrl);
      workers.push(worker);
      let pending = 0;
      const send = () => {
        if (next >= jobs.length) {
          if (pending === 0) resolve();
          return;
        }
        const start = next;
        next += BATCH_SIZE;
        pending += 1;
        worker.postMessage({ start, jobs: jobs.slice(start, start + BATCH_SIZE) });
      };
      worker.on('message', ({ start, locales }) => {
        try {
          const expected = Math.min(BATCH_SIZE, jobs.length - start);
          if (!Array.isArray(locales) || locales.length !== expected) {
            throw new Error(`batch ${start}: ${locales?.length} verdicts for ${expected} jobs`);
          }
          for (let i = 0; i < expected; i++) verdicts[start + i] = locales[i];
          pending -= 1;
          send();
        } catch (error) {
          reject(error);
        }
      });
      worker.once('error', reject);
      worker.once('exit', (code) => reject(new Error(`retranslation-classify-worker exited early (code ${code})`)));
      // Two batches in flight: the next one is ready while a verdict travels back.
      send();
      send();
    })));
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
  return verdicts;
}

/**
 * Classify every job in place, like `for (const job of jobs) classifyRetranslation(job)`.
 *
 * @param {object[]} jobs
 * @param {{ workerCount?: number, workerUrl?: URL }} [options]
 * @returns {Promise<{ workers: number }>} threads used; 1 is the serial loop
 */
export async function classifyRetranslationInParallel(
  jobs,
  { workerCount = resolveClassifyWorkerCount(jobs.length), workerUrl = WORKER_URL } = {},
) {
  if (workerCount > 1) {
    try {
      const verdicts = await collectVerdicts(jobs, workerCount, workerUrl);
      jobs.forEach((job, index) => applyRetranslationLocales(job, verdicts[index]));
      return { workers: workerCount };
    } catch (error) {
      console.warn(`::warning::retranslation classify workers failed, classifying serially: ${error?.message || error}`);
    }
  }
  for (const job of jobs) classifyRetranslation(job);
  return { workers: 1 };
}
