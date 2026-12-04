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
//   - the job expired less than EXPIRED_JOB_SITEMAP_GRACE_DAYS ago (Google must
//     recrawl the URL to learn that it expired), or
//   - that language's own URL (current path or legacy section path) has a
//     Search Console impression in the last 90 days, or
//   - the evidence cannot be trusted: a DORMANT gate (`active === false`) or an
//     expired job with no recorded `expiredAt` (#5168) keep every eligible
//     language, exactly as P1 does, so a broken pull can never empty the sitemap.
//
// The sitemap window (7 days) is deliberately SHORTER than the P1 indexability
// window (EXPIRED_JOB_INDEX_GRACE_DAYS = 30), so a listed `<loc>` is always an
// `index` page: inside 7 days P1 keeps the job indexable by age, and beyond 7
// days a language with its own impression makes the whole job demand-indexable
// in P1. P1 itself (robots, HTML, JSON-LD) is untouched. The invariant is
// asserted in tests/expired-job-sitemap-policy.test.ts.

import type { ExpiredJobDemandEvidence } from './expiredJobIndexPolicy';

/** Age below which an expired job stays in the sitemap in every eligible language. */
export const EXPIRED_JOB_SITEMAP_GRACE_DAYS = 7;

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
  // Dormant evidence or unknown age keep every eligible language.
  if (!demand.active) return eligibleLocales;
  const expiredMs = Date.parse(String(job.expiredAt ?? ''));
  if (!Number.isFinite(expiredMs)) return eligibleLocales;
  if (nowMs - expiredMs < EXPIRED_JOB_SITEMAP_GRACE_DAYS * 86_400_000) return eligibleLocales;
  const kept = new Set<TLocale>();
  for (const locale of eligibleLocales) {
    if (demand.hasImpressions(pathsFor(locale))) kept.add(locale);
  }
  return kept;
}
