/**
 * Day a job-detail URL was last substantively changed, as a sitemap
 * `<lastmod>` states it. Single source of truth for two consumers:
 *
 *   - build-plugins/shared/jobSitemapLastmod.ts, which renders the job sitemap
 *     `<lastmod>` during the build;
 *   - scripts/lib/indexing-jobs-dataset.mjs, which derives the same day for the
 *     job URLs the Indexing API submitter reads from the published dataset
 *     instead of the sitemaps. Both must agree on the day of a URL that is in
 *     both sources, or the planner would classify it `updated` on a date
 *     Google was never told about.
 *
 * The value is the MOST RECENT of the dates that change only when the listing
 * does: the employer-reported publication date (`datePosted`/`postedDate`,
 * only with `postingDateSource === 'reported'` — see job-posting-date.mjs) and
 * `firstSeenAt`. Crawl heartbeats, assembler stamps and the build clock are
 * excluded; a job with no qualifying date has no lastmod.
 *
 * One more candidate, {@link JOBPOSTING_FALLBACK_RESTORED_AT}, applies only to
 * a job with no employer-reported date that was first seen before it.
 */
import {
  compareValidatedPostingDates,
  resolveFirstSeenPostingDate,
  resolveObservedPostingDate,
  resolveReportedPostingDate,
} from './job-posting-date.mjs';

/**
 * Moment the JobPosting of jobs WITHOUT an employer-reported publication date
 * went live again. PR #11394 (2026-10-04) withheld the JobPosting from every
 * job whose `postingDateSource` is not `reported`; PR #15012 restored it with
 * the first-seen date as fallback, in production from the first successful
 * deploy containing it (finished 2026-10-25T00:55Z). Google kept the
 * JobPosting-less crawl of those pages, and their lastmod (firstSeenAt)
 * predates the change, so it never learned the structured data came back.
 * For such a job first seen before this instant the lastmod is raised to it.
 * Jobs with a reported date, or first seen later, are unaffected; the
 * expired-jobs sitemap uses `expiredAt` and does not read this module.
 */
/*
 * The exact second is the `updatedAt` of the 2026-10-24 21:20Z deploy run,
 * 2026-10-25T00:55:10Z, read with `gh run list`.
 *
 * Pre-existence proof: `firstSeenAt` when present, else the earliest crawler
 * observation (the same chain #15012 uses for datePosted). An observation is
 * only EVIDENCE the job existed before the restoration; it is never the
 * lastmod value itself (crawl heartbeats are excluded, see the header).
 */
export const JOBPOSTING_FALLBACK_RESTORED_AT = '2026-10-25T00:55:10Z';

/** Most recent qualifying ISO date string for a job, or null when none exists. */
export function jobSitemapLastmodSource(job, now = new Date()) {
  if (!job) return null;
  let latest = null;
  const reported = resolveReportedPostingDate(job, now);
  const firstSeen = resolveFirstSeenPostingDate(job, now);
  const existedSince = firstSeen || resolveObservedPostingDate(job, now);
  const restored = !reported && existedSince && compareValidatedPostingDates(existedSince, JOBPOSTING_FALLBACK_RESTORED_AT) < 0
    && compareValidatedPostingDates(JOBPOSTING_FALLBACK_RESTORED_AT, now.toISOString()) <= 0
    ? JOBPOSTING_FALLBACK_RESTORED_AT
    : null;
  for (const candidate of [reported, firstSeen, restored]) {
    if (!candidate) continue;
    if (latest === null || compareValidatedPostingDates(candidate, latest) > 0) latest = candidate;
  }
  return latest;
}

/** `YYYY-MM-DD` (UTC day) of {@link jobSitemapLastmodSource}, or undefined. */
export function jobSitemapLastmodDay(job, now = new Date()) {
  const source = jobSitemapLastmodSource(job, now);
  if (!source) return undefined;
  const ms = Date.parse(source);
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : undefined;
}
