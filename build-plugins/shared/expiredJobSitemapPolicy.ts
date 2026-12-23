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
//     recrawl the URL to learn that it expired) and the URL is its current
//     address in that language (see «One address per language»), or
//   - that language's own URL (current path or legacy section path) has a
//     Search Console impression in the last 90 days, or
//   - the evidence cannot be trusted: a DORMANT gate (`active === false`) or an
//     expired job with no recorded `expiredAt` (#5168) keep every eligible
//     language, exactly as P1 does, so a broken pull can never empty the sitemap.
//
// One address per language. The registry publishes a page for EVERY slug a job
// ever had, in all four languages, each one self-canonical. Listing them all
// for 7 days made one closure weigh as many sitemap entries as the job had
// slugs: on 2026-12-23, 81,751 entries dated 16-19 December came from 6,922
// closed jobs. Inside the window a language now lists the job's CURRENT address
// (`own`); a former slug (`former`) needs its own Search Console impression,
// the same rule every address already followed after day 7.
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

/** How the paths published for ONE slug relate to the job that owns it. */
export interface ExpiredJobAddresses<TLocale extends string> {
  /** Languages whose path is the job's current address. */
  readonly own: ReadonlySet<TLocale>;
  /** Languages whose path is a slug the job no longer uses, while its current address is published. */
  readonly former: ReadonlySet<TLocale>;
}

const pathLeaf = (path: string): string => path.split('/').filter(Boolean).at(-1) ?? '';

type CurrentSlugs = Pick<ExpiredJobSlugs, 'slug' | 'slugByLocale'> | null | undefined;

const currentSlugOf = (record: CurrentSlugs, locale: string): string => {
  const localized = record?.slugByLocale?.[locale];
  return (typeof localized === 'string' && localized) || record?.slug || '';
};

/**
 * "Does the registry publish this slug in this language?", asked while the
 * expired sweep deletes the registry rows it has finished with. Which rows go
 * depends on the languages the build writes, so reading the live registry alone
 * would give a former slug a different verdict by sweep order and by shard.
 * `remember` runs when the sweep reaches a slug, before its row can go.
 */
export function createRegisteredAddressLookup(
  registry: Readonly<Record<string, Readonly<Partial<Record<string, string>>> | undefined>>,
): {
  remember: (record: CurrentSlugs, slug: string) => void;
  has: (locale: string, slug: string) => boolean;
} {
  const swept = new Set<string>();
  const inRegistry = (locale: string, slug: string): boolean => pathLeaf(registry[slug]?.[locale] ?? '') === slug;
  return {
    remember(record, slug) {
      for (const locale of Object.keys(registry[slug] ?? {})) {
        if (currentSlugOf(record, locale) === slug && inRegistry(locale, slug)) swept.add(`${locale}/${slug}`);
      }
    },
    has: (locale, slug) => swept.has(`${locale}/${slug}`) || inRegistry(locale, slug),
  };
}

/**
 * Compare each path with the slug the record has today in that language. Without
 * a record, or when the current slug has no published address in that language,
 * the path is in neither set and keeps the rule of an ordinary address.
 */
export function expiredJobAddresses<TLocale extends string>(
  record: CurrentSlugs,
  paths: Readonly<Partial<Record<TLocale, string>>>,
  isPublished: (locale: TLocale, slug: string) => boolean,
): ExpiredJobAddresses<TLocale> {
  const own = new Set<TLocale>();
  const former = new Set<TLocale>();
  for (const locale of Object.keys(paths) as TLocale[]) {
    const path = paths[locale];
    const current = currentSlugOf(record, locale);
    if (!path || !current) continue;
    if (pathLeaf(path) === current) own.add(locale);
    else if (isPublished(locale, current)) former.add(locale);
  }
  return { own, former };
}

/**
 * Subset of `eligibleLocales` whose `<loc>` stays in the expired-jobs sitemap.
 *
 * `pathsFor` is called lazily, only for a language that is not already kept by
 * the grace window or by dormant/unknown-age evidence, so the common case does
 * not build any path array.
 */
export function expiredJobSitemapLocales<TLocale extends string>(
  job: { readonly expiredAt?: string | null; readonly formerLocales?: ReadonlySet<TLocale> },
  eligibleLocales: ReadonlySet<TLocale>,
  pathsFor: (locale: TLocale) => readonly string[],
  demand: ExpiredJobDemandEvidence,
  nowMs: number = Date.now(),
): ReadonlySet<TLocale> {
  // Dormant evidence or unknown age keep every eligible language.
  if (!demand.active) return eligibleLocales;
  const expiredMs = Date.parse(String(job.expiredAt ?? ''));
  if (!Number.isFinite(expiredMs)) return eligibleLocales;
  const inWindow = nowMs - expiredMs < EXPIRED_JOB_SITEMAP_GRACE_DAYS * 86_400_000;
  if (inWindow && !job.formerLocales?.size) return eligibleLocales;
  const kept = new Set<TLocale>();
  for (const locale of eligibleLocales) {
    if (inWindow && !job.formerLocales?.has(locale)) kept.add(locale);
    else if (demand.hasImpressions(pathsFor(locale))) kept.add(locale);
  }
  return kept;
}
