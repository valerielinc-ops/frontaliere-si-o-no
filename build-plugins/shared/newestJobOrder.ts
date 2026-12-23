import { firstParsableMs } from './firstParsableDate';

export type NewestJobOrderFields = {
  firstSeenAt?: unknown;
  datePosted?: unknown;
  crawledAt?: unknown;
  id?: unknown;
  qualityScore?: unknown;
  slug?: unknown;
};

/**
 * Newest first, for every capped list of active jobs (canton pagination, city,
 * sector, category, company pages). `crawledAt` cannot decide: each run stamps the same
 * instant on every row of a crawler, so ordering by it ranks the crawlers, not
 * the jobs. On 2026-12-23 the 25 pages of Zurich linked 18 of the 209 jobs
 * published in the previous two days, and the crawl never met the others.
 * A job with no known arrival comes after all the others, never as the newest:
 * only among such jobs does the crawl decide. A date still to come is not known.
 */
export function sortNewestJobs<T>(
  rows: readonly T[],
  jobOf: (row: T) => NewestJobOrderFields = (row) => row as NewestJobOrderFields,
): T[] {
  const now = Date.now();
  const past = (value: unknown): number => {
    const ms = firstParsableMs(value);
    return ms > now ? 0 : ms;
  };
  return rows
    .map((row) => {
      const job = jobOf(row);
      const posted = past(job.datePosted);
      const arrived = past(job.firstSeenAt) || posted;
      return {
        row,
        arrived,
        crawled: arrived ? 0 : firstParsableMs(job.crawledAt),
        posted,
        quality: Number(job.qualityScore ?? 0),
        id: String(job.id || job.slug || ''),
      };
    })
    .sort((a, b) => b.arrived - a.arrived
      || b.crawled - a.crawled
      || b.posted - a.posted
      || b.quality - a.quality
      || a.id.localeCompare(b.id))
    .map(({ row }) => row);
}
