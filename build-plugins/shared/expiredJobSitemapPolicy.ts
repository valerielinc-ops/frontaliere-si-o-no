// expiredJobSitemapPolicy.ts
//
// Which LANGUAGES of an expired job are listed in `sitemap-jobs-expired*.xml`.
//
// Sitemap membership ONLY. The page itself is untouched: same robots
// directive, same HTML, same JSON-LD, same hreflang block, same publication
// in its shard, same 200 (owner decision 2026-12-04: expired jobs without
// demand leave the sitemap, never the site). `expiredJobIndexPolicy.ts` (P1)
// keeps deciding indexability per JOB; this file only narrows the sitemap
// per LANGUAGE.
//
// Why. P1 keeps a job indexable when ANY URL of the job, in ANY language, had
// a Search Console impression, so one impression on the IT page used to list
// the EN/DE/FR `<loc>` too, none of which anyone searches for. A language now
// stays in the sitemap only when
//   - the job expired less than EXPIRED_JOB_INDEX_GRACE_DAYS ago (Google must
//     recrawl the URL to learn that it expired), or
//   - that language's own URL (current path or legacy section path) has a
//     Search Console impression in the last 90 days, or
//   - the evidence cannot be trusted: a DORMANT gate (`active === false`) or an
//     expired job with no recorded `expiredAt` keep every eligible language,
//     exactly as P1 does, so a broken pull can never empty the sitemap.
//
// The per-language verdict IS `isExpiredJobDemandIndexable` evaluated on that
// language's paths: the grace window, the unknown-age rule (#5168) and the
// dormant rule stay defined in one place.

import {
  isExpiredJobDemandIndexable,
  type ExpiredJobDemandEvidence,
} from './expiredJobIndexPolicy';

/**
 * Subset of `eligibleLocales` whose `<loc>` stays in the expired-jobs sitemap.
 *
 * `pathsFor` is called lazily, only for a language that is not already kept by
 * the grace window or by dormant/unknown-age evidence, so the common case does
 * not build any path array.
 */
export function expiredJobSitemapLocales<TLocale extends string>(
  job: { readonly expiredAt?: string | null },
  eligibleLocales: ReadonlySet<TLocale>,
  pathsFor: (locale: TLocale) => readonly string[],
  demand: ExpiredJobDemandEvidence,
  nowMs: number = Date.now(),
): ReadonlySet<TLocale> {
  const kept = new Set<TLocale>();
  for (const locale of eligibleLocales) {
    // `paths` is read by the P1 verdict only when grace, dormancy and unknown
    // age have not already decided, so the array is built on demand.
    const verdict = isExpiredJobDemandIndexable(
      {
        expiredAt: job.expiredAt,
        get paths() { return pathsFor(locale); },
      },
      demand,
      nowMs,
    );
    if (verdict) kept.add(locale);
  }
  return kept;
}
