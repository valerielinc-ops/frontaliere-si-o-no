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
// Which groups may list a language at all is decided first, by
// `expiredJobListableLocales`.
//
// Which ADDRESS may be listed is decided last, by `expiredJobAddressLocales`
// (owner decision 2026-12-24): a closed job is listed at the address it has
// today, never at one it had before (about 12 former addresses per job were
// listed). Sitemap membership again: the page at the former address and its
// link in the expired archive stay. It needs no Search Console evidence, so
// dormant evidence does not bring a former address back.
//
// The sitemap window (7 days) is deliberately SHORTER than the P1 indexability
// window (EXPIRED_JOB_INDEX_GRACE_DAYS = 30), so a listed `<loc>` is always an
// `index` page: inside 7 days P1 keeps the job indexable by age, and beyond 7
// days a language with its own impression makes the whole job demand-indexable
// in P1. P1 itself (robots, HTML, JSON-LD) is untouched. The invariant is
// asserted in tests/expired-job-sitemap-policy.test.ts.

import type { ExpiredJobDemandEvidence } from './expiredJobIndexPolicy';
import type { ExpiredJobSlugs } from './expiredSlugVariants';

/** Age below which an expired job stays in the sitemap in every eligible language. */
export const EXPIRED_JOB_SITEMAP_GRACE_DAYS = 7;

/**
 * Languages whose path is the address the job has today. The registry publishes
 * one group of paths per slug a job ever had, so most groups hold former slugs.
 */
export function expiredJobCurrentLocales<TLocale extends string>(
  record: Pick<ExpiredJobSlugs, 'slug' | 'slugByLocale'> | null | undefined,
  paths: Readonly<Partial<Record<TLocale, string>>>,
): ReadonlySet<TLocale> {
  const current = new Set<TLocale>();
  for (const locale of Object.keys(paths) as TLocale[]) {
    const slug = record?.slugByLocale?.[locale] || record?.slug;
    if (slug && paths[locale]?.split('/').filter(Boolean).at(-1) === slug) current.add(locale);
  }
  return current;
}

/**
 * Languages of one group whose path is not a former address. A path that is not
 * today's (`current`, from `expiredJobCurrentLocales`) is a former one only when
 * the record names the job's slug IN THAT LANGUAGE. The main `slug` does not
 * settle it: on 2026-12-24 some records without `slugByLocale[locale]` had a
 * `slug` address that answered 301 in that language. Such a path is unknown,
 * not former, and stays as before.
 */
export function expiredJobAddressLocales<TLocale extends string>(
  record: Pick<ExpiredJobSlugs, 'slugByLocale'> | null | undefined,
  locales: ReadonlySet<TLocale>,
  current: ReadonlySet<TLocale>,
): ReadonlySet<TLocale> {
  return new Set([...locales].filter((locale) => current.has(locale) || !record?.slugByLocale?.[locale]));
}

/**
 * Languages of one group the sitemap may list, before the window and demand rule.
 * A group with an indexable Italian page may list all its indexable languages.
 * Without one it used to list nothing, and so left out the current English,
 * German or French address of the job: the slug is not Italian, so the group has
 * no Italian page. That address, and only that one, no longer needs the anchor.
 */
export function expiredJobListableLocales<TLocale extends string>(group: {
  readonly itAnchored: boolean;
  /** Languages whose page is `index`. */
  readonly indexable: ReadonlySet<TLocale>;
  /** Languages whose path this archive publishes (not a bridge, not an active page). */
  readonly candidates: ReadonlySet<TLocale>;
  readonly current: ReadonlySet<TLocale>;
}): ReadonlySet<TLocale> {
  if (group.itAnchored) return group.indexable;
  return new Set([...group.indexable].filter((locale) => group.current.has(locale) && group.candidates.has(locale)));
}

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
