export interface RelatedJobCandidate {
  readonly slug?: unknown;
  readonly location?: unknown;
}

export interface RelatedJobTraits {
  /** Canton URL group of the page the job lives under. */
  readonly canton: string;
  /** Trade of the job, or null when the source does not say it. */
  readonly sector: string | null;
}

const RELATED_JOB_LIMIT = 6;
// Knuth's multiplicative constant: spreads consecutive picks over the pool, so
// deep listings receive links too instead of the same first jobs every time.
const PICK_STRIDE = 2654435761;

/**
 * Index the active jobs once and pick up to six related jobs per page, nearest
 * first: same canton and sector, then same canton and place, then same canton.
 * Another canton is the last resort, only for the same sector and only when the
 * job's own canton cannot fill the list.
 *
 * Picks probe the shared buckets directly: no per-job candidate array is built,
 * so the cost is a handful of lookups per page whatever the corpus size.
 */
export function createRelatedJobSelector<T extends RelatedJobCandidate>(
  jobs: readonly T[],
  traitsOf: (job: T) => RelatedJobTraits,
) {
  const byCategory = new Map<string, T[]>();
  const byLocation = new Map<string, T[]>();
  const byCanton = new Map<string, T[]>();
  const bySectorAnywhere = new Map<string, T[]>();

  const bucketKeys = (job: T) => {
    const { canton, sector } = traitsOf(job);
    const location = String(job.location ?? '').trim().toLowerCase();
    return {
      canton,
      sector,
      // Jobs without a known trade share one bucket per canton: they are no
      // trade, but without it nothing would link most of them.
      category: `${canton}|${sector ?? ''}`,
      location: location ? `${canton}|${location}` : null,
    };
  };
  const add = (index: Map<string, T[]>, key: string | null, job: T): void => {
    if (key === null) return;
    const bucket = index.get(key);
    if (bucket) bucket.push(job);
    else index.set(key, [job]);
  };

  for (const job of jobs) {
    const keys = bucketKeys(job);
    add(byCategory, keys.category, job);
    add(byLocation, keys.location, job);
    add(byCanton, keys.canton, job);
    add(bySectorAnywhere, keys.sector, job);
  }

  return {
    byCategory,
    byLocation,
    byCanton,
    select(job: T, seed: number): T[] {
      const keys = bucketKeys(job);
      const out: T[] = [];
      const seen = new Set<unknown>([job.slug]);
      const fillFrom = (pool: readonly T[] | undefined): void => {
        if (!pool) return;
        const take = (candidate: T): void => {
          if (seen.has(candidate.slug)) return;
          seen.add(candidate.slug);
          out.push(candidate);
        };
        for (let index = 0; index < RELATED_JOB_LIMIT && out.length < RELATED_JOB_LIMIT; index += 1) {
          take(pool[(seed + index * PICK_STRIDE) % pool.length]);
        }
        for (let index = 0; index < pool.length && out.length < RELATED_JOB_LIMIT; index += 1) {
          take(pool[(seed + index) % pool.length]);
        }
      };
      fillFrom(byCategory.get(keys.category));
      fillFrom(keys.location === null ? undefined : byLocation.get(keys.location));
      fillFrom(byCanton.get(keys.canton));
      fillFrom(keys.sector === null ? undefined : bySectorAnywhere.get(keys.sector));
      return out;
    },
    clear(): void {
      byCategory.clear();
      byLocation.clear();
      byCanton.clear();
      bySectorAnywhere.clear();
    },
  };
}
