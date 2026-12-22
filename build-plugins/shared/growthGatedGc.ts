/**
 * Forced GC for loops, gated on how much the heap has really grown.
 *
 * A full major GC costs time proportional to the LIVE heap, not to the garbage.
 * In the SSG process the live heap is ~4.8 GB (other plugins' data), so one
 * `gc()` stops the world for ~2 s. A loop that collects every N iterations pays
 * that price even when it has produced a few MB: `job-canon-redirect-map` ran
 * ~580 of them per IT leg and spent most of its 1,486 s there (deploy
 * 50744044286), while its own heap grew by less than 100 MB between two calls.
 *
 * `maybeCollect()` keeps the memory bound the loop wants (no more than
 * `minGrowthBytes` of garbage above the last collection) and drops the calls
 * that could not free anything worth the pause. `heapUsed` and `arrayBuffers`
 * are both counted: a loop that streams files grows the second one only.
 */

export const LOOP_GC_MIN_GROWTH_BYTES = 256 * 1024 * 1024;

type MemorySample = { heapUsed: number; arrayBuffers: number };

export interface GrowthGatedGc {
  /** Collect only when memory grew by `minGrowthBytes` since the last collection. */
  maybeCollect(): boolean;
  /** Collect now (phase boundary, large structures just released). */
  collect(): boolean;
  readonly stats: { readonly checks: number; readonly collections: number; readonly wallMs: number };
}

export function createGrowthGatedGc(options: {
  gc: () => boolean;
  minGrowthBytes?: number;
  sample?: () => MemorySample;
  now?: () => number;
}): GrowthGatedGc {
  const minGrowthBytes = options.minGrowthBytes ?? LOOP_GC_MIN_GROWTH_BYTES;
  const sample = options.sample ?? (() => process.memoryUsage());
  const now = options.now ?? (() => performance.now());
  const used = (): number => {
    const memory = sample();
    return memory.heapUsed + memory.arrayBuffers;
  };
  const stats = { checks: 0, collections: 0, wallMs: 0 };
  let baseline = used();

  const collect = (): boolean => {
    const start = now();
    const ran = options.gc();
    if (ran) {
      stats.collections += 1;
      stats.wallMs += now() - start;
    }
    baseline = used();
    return ran;
  };

  return {
    stats,
    collect,
    maybeCollect() {
      stats.checks += 1;
      const current = used();
      // V8 may have collected on its own: follow the baseline down, otherwise
      // the next real growth would be measured from a stale, higher point.
      if (current < baseline) baseline = current;
      if (current - baseline < minGrowthBytes) return false;
      return collect();
    },
  };
}
