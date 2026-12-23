import { firstParsableMs } from './firstParsableDate';

export type NewestJobOrderFields = {
  firstSeenAt?: unknown;
  datePosted?: unknown;
  crawledAt?: unknown;
  id?: unknown;
  qualityScore?: unknown;
  slug?: unknown;
};

/** 0 when neither the crawlers nor the source know when the job appeared. */
const arrivedAt = (job: NewestJobOrderFields): number => firstParsableMs(job.firstSeenAt, job.datePosted);

/**
 * Newest first, for every capped list of active jobs (canton pagination, city,
 * sector, category, company pages). `crawledAt` cannot decide: each run stamps the same
 * instant on every row of a crawler, so ordering by it ranks the crawlers, not
 * the jobs. On 2026-12-23 the 25 pages of Zurich linked 18 of the 209 jobs
 * published in the previous two days, and the crawl never met the others.
 * A job with no known arrival comes after all the others, never as the newest:
 * only among such jobs does the crawl decide.
 */
export function compareNewestJobs(a: NewestJobOrderFields, b: NewestJobOrderFields): number {
  const arrivedA = arrivedAt(a);
  const arrivedB = arrivedAt(b);
  return arrivedB - arrivedA
    || (arrivedA ? 0 : firstParsableMs(b.crawledAt) - firstParsableMs(a.crawledAt))
    || firstParsableMs(b.datePosted) - firstParsableMs(a.datePosted)
    || Number(b.qualityScore ?? 0) - Number(a.qualityScore ?? 0)
    || String(a.id || a.slug || '').localeCompare(String(b.id || b.slug || ''));
}
