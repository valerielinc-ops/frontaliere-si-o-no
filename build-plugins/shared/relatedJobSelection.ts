import { AGGREGATE_KEY } from './cantonSection';

export interface RelatedJobCandidate {
  readonly slug?: unknown;
  readonly location?: unknown;
}

export interface RelatedJobTraits {
  /** Canton URL group of the workplace, or AGGREGATE_KEY when unknown. */
  readonly canton: string;
  /** Trade of the job, or null when the source does not say it. */
  readonly sector: string | null;
}

const RELATED_JOB_LIMIT = 6;
/** Places given to the town of a job without a known sector. */
const UNCLASSIFIED_TOWN_LIMIT = 3;
// Knuth's multiplicative constant: spreads consecutive picks over the pool, so
// deep listings receive links too instead of the same first jobs every time.
const PICK_STRIDE = 2654435761;

/**
 * Index the active jobs once and pick up to six related jobs per page, nearest
 * first: same canton and sector, then same canton and place, then same canton.
 * A job of a known canton never links another canton: when its own cannot fill
 * the list, the list is shorter, and the page keeps the link to the canton's
 * vacancies. A job without a known canton has the whole country as its area: its
 * sector anywhere comes before unrelated jobs that merely share the missing
 * canton.
 *
 * A job without a known sector shares no trade with anyone: it gets its town,
 * then its canton. The canton picks start from the other jobs without a sector,
 * which no sector list ever links: without that start one in three of them
 * would receive no link at all.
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
  const unclassifiedByCanton = new Map<string, T[]>();

  const bucketKeys = (job: T) => {
    const { canton, sector } = traitsOf(job);
    const location = String(job.location ?? '').trim().toLowerCase();
    return {
      canton,
      sector,
      category: sector === null ? null : `${canton}|${sector}`,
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
    if (keys.sector === null) add(unclassifiedByCanton, keys.canton, job);
  }

  return {
    byCategory,
    byLocation,
    byCanton,
    select(job: T, seed: number): T[] {
      const keys = bucketKeys(job);
      const out: T[] = [];
      const seen = new Set<unknown>([job.slug]);
      const fillFrom = (pool: readonly T[] | undefined, limit = RELATED_JOB_LIMIT): void => {
        if (!pool) return;
        const take = (candidate: T): void => {
          if (seen.has(candidate.slug)) return;
          seen.add(candidate.slug);
          out.push(candidate);
        };
        for (let index = 0; index < limit && out.length < limit; index += 1) {
          take(pool[(seed + index * PICK_STRIDE) % pool.length]);
        }
        for (let index = 0; index < pool.length && out.length < limit; index += 1) {
          take(pool[(seed + index) % pool.length]);
        }
      };
      const sameTown = keys.location === null ? undefined : byLocation.get(keys.location);
      const sameSectorAnywhere = keys.sector === null ? undefined : bySectorAnywhere.get(keys.sector);
      if (keys.category === null) {
        fillFrom(sameTown, UNCLASSIFIED_TOWN_LIMIT);
        fillFrom(unclassifiedByCanton.get(keys.canton));
      } else {
        fillFrom(byCategory.get(keys.category));
      }
      fillFrom(sameTown);
      if (keys.canton === AGGREGATE_KEY) fillFrom(sameSectorAnywhere);
      fillFrom(byCanton.get(keys.canton));
      return out;
    },
    clear(): void {
      byCategory.clear();
      byLocation.clear();
      byCanton.clear();
      bySectorAnywhere.clear();
      unclassifiedByCanton.clear();
    },
  };
}
