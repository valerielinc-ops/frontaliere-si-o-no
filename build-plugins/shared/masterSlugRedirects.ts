// The old address of a posting under its untranslated `slug`, when no physical
// copy of the page is written there. One list, computed once per build: the SEO
// self-heal leaves those addresses unwritten and the job-canon map publishes a
// redirect for each of them. A path skipped without its redirect is a 404.

import fs from 'node:fs';
import path from 'node:path';
import { activeJobEmittedRouteSlugsForLocale } from '../../scripts/lib/active-job-route-slug.mjs';
import { parseJsonNoDuplicates } from '../../scripts/lib/json-no-duplicates.mjs';
import { buildCanonicalJobDetailPath } from './jobDetailPath';
import { loadExactVacancyClaims } from './jobCanonExactVacancyPaths';
import { explicitCantonScope } from './jobCanonActiveOwners';
import { JOB_CANON_LOCALES, type ActiveJobSlugMapRow, type JobCanonLocale } from './jobCanonBridgePaths';

export interface MasterSlugRedirect { locale: JobCanonLocale; slug: string; targetPath: string }

export const masterSlugRedirectKey = (locale: string, slug: string): string => `${locale}\u0000${slug}`;

/** Slugs a configured route policy already owns: a second redirect would conflict. */
export function routePolicySlugs(rootDir: string): Set<string> {
  const slugs = new Set(loadExactVacancyClaims(rootDir).map((claim) => claim.sourceSlug));
  const file = path.join(rootDir, 'data', 'job-canonical-overrides.json');
  if (!fs.existsSync(file)) return slugs;
  const { cantonRootRedirects } = parseJsonNoDuplicates(fs.readFileSync(file, 'utf8'), 'job-canonical-overrides.json') as
    { cantonRootRedirects?: Array<{ slug?: unknown }> };
  for (const row of cantonRootRedirects ?? []) if (typeof row?.slug === 'string') slugs.add(row.slug);
  return slugs;
}

const names = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((name): name is string => typeof name === 'string') : [];

export function planMasterSlugRedirects(
  jobs: readonly ActiveJobSlugMapRow[],
  { admitsPhysicalBridge, admits, isRendered, isExcluded }: {
    admitsPhysicalBridge: (route: string, job: unknown) => boolean;
    admits: (locale: JobCanonLocale, slug: string, target: string) => boolean;
    isRendered: (route: string) => boolean;
    isExcluded: (locale: JobCanonLocale, slug: string) => boolean;
  },
): Map<string, MasterSlugRedirect> {
  const redirects = new Map<string, MasterSlugRedirect>();
  const owners = new Map<string, ActiveJobSlugMapRow>();
  for (const job of jobs) {
    const canton = explicitCantonScope(job.canton);
    if (!canton) continue;
    for (const locale of JOB_CANON_LOCALES) {
      const routes = activeJobEmittedRouteSlugsForLocale(job, locale);
      const slug = routes.find((route) => route.kind === 'master-slug-bridge')?.slug;
      if (!slug) continue;
      // A copy of the page is written there: nothing to redirect.
      if (admitsPhysicalBridge(buildCanonicalJobDetailPath(locale, job, slug, canton), job) !== false) continue;
      const targetPath = buildCanonicalJobDetailPath(locale, job, routes[0].slug, canton);
      if (!isRendered(targetPath) || isExcluded(locale, slug) || !admits(locale, slug, targetPath)) continue;
      const key = masterSlugRedirectKey(locale, slug);
      redirects.set(key, { locale, slug, targetPath });
      owners.set(key, job);
    }
  }
  // A name another posting also uses, now or before, proves no single destination.
  for (const job of jobs) {
    for (const locale of JOB_CANON_LOCALES) {
      const used = [
        ...activeJobEmittedRouteSlugsForLocale(job, locale).map((route) => route.slug),
        ...names(job.previousSlugsByLocale?.[locale]),
        ...names(job.previousSlugs),
      ];
      for (const name of used) {
        const key = masterSlugRedirectKey(locale, name);
        const owner = owners.get(key);
        if (owner && owner !== job) redirects.delete(key);
      }
    }
  }
  return redirects;
}
