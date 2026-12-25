/**
 * Walk a dist tree with several threads.
 *
 * A locale's dist is ~1M directories that hold one page each, so a
 * single-threaded walk spends its time waiting for one directory read at a
 * time: 265 s and 338 s on the en leg of run 51710809723. The threads here
 * mostly wait for the disk, so their number is the reads in flight, not the
 * vCPUs.
 *
 * `run(parent, names)` calls the exported function `exportName` of `moduleUrl`
 * in a worker with `(parent, names)` and resolves to what it returns. The
 * function must be synchronous and its result structured-cloneable.
 */
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const WORKER_ROLE = 'parallel-dir-walk';
export const DIR_WALK_WORKERS = 8;
/** Directory names sent to a worker at a time. */
export const DIR_WALK_BATCH = 256;

export function startDirWorkers(moduleUrl, exportName, workers = DIR_WALK_WORKERS) {
  const waiting = [];
  const pool = [];
  let failure = null;

  const fail = (error) => {
    failure ??= error;
    for (const slot of pool) slot.job?.reject(failure);
    for (const job of waiting.splice(0)) job.reject(failure);
  };
  const next = (slot) => {
    slot.job = waiting.shift() ?? null;
    if (slot.job) slot.worker.postMessage([slot.job.parent, slot.job.names]);
  };
  const close = () => Promise.all(pool.map(({ worker }) => worker.terminate()));
  for (let i = 0; i < workers; i++) {
    let worker;
    try {
      worker = new Worker(new URL(import.meta.url), {
        workerData: { role: WORKER_ROLE, moduleUrl, exportName },
      });
    } catch (error) {
      void close();
      throw error;
    }
    const slot = { worker, job: null };
    worker.on('message', ({ value, error }) => {
      if (error !== undefined) { fail(new Error(error)); return; }
      slot.job.resolve(value);
      next(slot);
    });
    worker.on('error', fail);
    // Idle or not: a job sent to an exited worker would never settle.
    worker.on('exit', () => fail(new Error('directory worker exited')));
    pool.push(slot);
  }

  return {
    run(parent, names) {
      if (failure) return Promise.reject(failure);
      return new Promise((resolve, reject) => {
        waiting.push({ parent, names, resolve, reject });
        const idle = pool.find((slot) => !slot.job);
        if (idle) next(idle);
      });
    },
    close,
  };
}

/** The walk ran on one thread after all: right, but slow. Say why in the log. */
export function warnPlainWalk(what, error) {
  console.warn(`::warning title=${what}: single-threaded walk::${error?.message ?? error}`);
}

/** Split `names` into the batches `run` takes. */
export function* dirBatches(names, size = DIR_WALK_BATCH) {
  for (let i = 0; i < names.length; i += size) yield names.slice(i, i + size);
}

if (!isMainThread && workerData?.role === WORKER_ROLE) {
  // Not a top-level await: `moduleUrl` imports this file, so awaiting it here
  // would wait for itself. Messages queue until the listener is attached.
  import(workerData.moduleUrl).then((module) => {
    const visit = module[workerData.exportName];
    parentPort.on('message', ([parent, names]) => {
      try {
        parentPort.postMessage({ value: visit(parent, names) });
      } catch (error) {
        parentPort.postMessage({ error: String(error?.message ?? error) });
      }
    });
  });
}
