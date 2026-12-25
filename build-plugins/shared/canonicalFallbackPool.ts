import { Worker } from 'node:worker_threads';
import type { CleanedFallbackContent } from '../../services/jobs/canonicalFallback';
import { ServiceThread, type ServiceWorker } from './serviceThread';

export type CanonicalFallbackTuple = { key: string; description: string; requirements: string[] };
export type CanonicalFallbackEntry = { key: string; cleaned: CleanedFallbackContent };

/**
 * Threads that clean the job descriptions while the render thread writes pages.
 *
 * Cleaning is the longest step of an active job page and a pure function of its
 * text: 385 s of the `en` leg of run 51774198855, with the render thread as the
 * only busy one. The threads stay up between batches, so the TypeScript loader
 * starts once, and hold one batch at a time. A failed thread rejects the batch,
 * and the caller cleans on its own thread.
 */
export class CanonicalFallbackPool {
  private readonly threads: ServiceThread<CanonicalFallbackTuple[], CanonicalFallbackEntry[]>[];

  constructor(
    size: number,
    start: () => ServiceWorker = () => new Worker(new URL('../canonicalFallbackWorker.mjs', import.meta.url), { execArgv: ['--import', 'tsx'] }),
  ) {
    this.threads = Array.from({ length: size }, () => new ServiceThread('canonicalFallbackWorker', start()));
  }

  /** Every tuple once, in no particular order: the key says which is which. */
  async clean(tuples: readonly CanonicalFallbackTuple[]): Promise<CanonicalFallbackEntry[]> {
    // Dealt one by one: a slice would give one thread all the long texts.
    const shares: CanonicalFallbackTuple[][] = this.threads.map(() => []);
    tuples.forEach((tuple, i) => shares[i % shares.length].push(tuple));
    const results = await Promise.all(shares.map((share, i) => (share.length > 0 ? this.threads[i].request(share) : [])));
    return results.flat();
  }

  async close(): Promise<void> {
    await Promise.all(this.threads.map((thread) => thread.close()));
  }
}
