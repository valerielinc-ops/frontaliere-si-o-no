import { Worker } from 'node:worker_threads';
import type { CleanedFallbackContent } from '../../services/jobs/canonicalFallback';

export type CanonicalFallbackTuple = { key: string; description: string; requirements: string[] };
export type CanonicalFallbackEntry = { key: string; cleaned: CleanedFallbackContent };

/** The part of `Worker` the pool uses. */
type PoolWorker = Pick<Worker, 'on' | 'postMessage' | 'ref' | 'unref' | 'terminate'>;

type Request = { resolve: (entries: CanonicalFallbackEntry[]) => void; reject: (error: Error) => void };

/**
 * Threads that clean the job descriptions while the render thread writes pages.
 *
 * Cleaning is the longest step of an active job page and a pure function of its
 * text: 385 s of the `en` leg of run 51774198855, with the render thread as the
 * only busy one. The threads stay up between batches, so the TypeScript loader
 * starts once, and hold one batch at a time.
 *
 * An idle thread does not keep the process alive; a failed one rejects the
 * batch it had and every later one, and the caller cleans on its own thread.
 */
export class CanonicalFallbackPool {
  private readonly workers: PoolWorker[];
  private readonly requests = new Map<number, Request>();
  private readonly pendingByWorker = new Map<PoolWorker, number>();
  private nextId = 0;
  private failure?: Error;

  constructor(
    size: number,
    start: () => PoolWorker = () => new Worker(new URL('../canonicalFallbackWorker.mjs', import.meta.url), { execArgv: ['--import', 'tsx'] }),
  ) {
    this.workers = Array.from({ length: size }, () => {
      const worker = start();
      worker.on('message', ({ id, entries, error }: { id: number; entries: CanonicalFallbackEntry[]; error?: string }) => {
        const request = this.requests.get(id);
        if (!request) return;
        this.requests.delete(id);
        this.settle(worker);
        if (error) request.reject(new Error(error));
        else request.resolve(entries);
      });
      worker.on('error', (error: Error) => this.fail(error));
      worker.on('exit', (code: number) => this.fail(new Error(`canonicalFallbackWorker exited with code ${code}`)));
      worker.unref();
      return worker;
    });
  }

  get size(): number { return this.workers.length; }

  /** Every tuple once, in no particular order: the key says which is which. */
  async clean(tuples: readonly CanonicalFallbackTuple[]): Promise<CanonicalFallbackEntry[]> {
    // Dealt one by one: a slice would give one thread all the long texts.
    const shares: CanonicalFallbackTuple[][] = this.workers.map(() => []);
    tuples.forEach((tuple, i) => shares[i % shares.length].push(tuple));
    const results = await Promise.all(shares.map((share, i) => (share.length > 0 ? this.request(this.workers[i], share) : [])));
    return results.flat();
  }

  async close(): Promise<void> {
    this.fail(new Error('canonicalFallbackPool closed'));
    await Promise.all(this.workers.map((worker) => worker.terminate()));
  }

  private request(worker: PoolWorker, tuples: CanonicalFallbackTuple[]): Promise<CanonicalFallbackEntry[]> {
    if (this.failure) return Promise.reject(this.failure);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.requests.set(id, { resolve, reject });
      const pending = this.pendingByWorker.get(worker) ?? 0;
      this.pendingByWorker.set(worker, pending + 1);
      if (pending === 0) worker.ref();
      worker.postMessage({ id, tuples });
    });
  }

  private settle(worker: PoolWorker): void {
    const pending = (this.pendingByWorker.get(worker) ?? 1) - 1;
    this.pendingByWorker.set(worker, pending);
    if (pending === 0) worker.unref();
  }

  private fail(error: Error): void {
    this.failure ??= error;
    for (const request of this.requests.values()) request.reject(this.failure);
    this.requests.clear();
  }
}
