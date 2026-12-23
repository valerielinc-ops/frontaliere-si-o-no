import { firstParsableMs } from './firstParsableDate';

export type NewestJobOrderFields = {
  firstSeenAt?: unknown;
  datePosted?: unknown;
  crawledAt?: unknown;
  id?: unknown;
  qualityScore?: unknown;
  slug?: unknown;
};

const newSince = (job: NewestJobOrderFields): number => firstParsableMs(job.firstSeenAt, job.datePosted, job.crawledAt);

/**
 * Newest first, for every capped list of active jobs (canton pagination, city,
 * sector, category, company pages). `crawledAt` cannot decide: each run stamps the same
 * instant on every row of a crawler, so ordering by it ranks the crawlers, not
 * the jobs. On 2026-12-23 the 25 pages of Zurich linked 18 of the 209 jobs
 * published in the previous two days, and the crawl never met the others.
 */
export function compareNewestJobs(a: NewestJobOrderFields, b: NewestJobOrderFields): number {
  return newSince(b) - newSince(a)
    || firstParsableMs(b.datePosted) - firstParsableMs(a.datePosted)
    || Number(b.qualityScore ?? 0) - Number(a.qualityScore ?? 0)
    || String(a.id || a.slug || '').localeCompare(String(b.id || b.slug || ''));
}
