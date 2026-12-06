// expiredDemandRoutes.ts
//
// Which URLs are asked for Search Console demand when an expired job's
// indexability (P1, expiredJobIndexPolicy.ts) and its sitemap languages
// (expiredJobSitemapPolicy.ts) are decided.
//
// Until now the probe covered `tracking[slug][locale]` (the path the job is
// emitted at) and the legacy Ticino section. A job indexed under ANOTHER
// section (same locale, same slug) never contributed its impressions, so the
// page that now lives at the archive's section went `noindex` although its old
// URL had demand.
//
// This module only widens the SET OF PATHS. The policies themselves (grace
// days, `isExpiredJobDemandIndexable`, the 7-day sitemap window) are untouched.
// A path joins the set only when no other record emits that exact path: slugs
// shared between sections (G2) must not lend demand to each other.

import type { GscDemandEvidence } from './trafficEvidenceFilter';

export type ExpiredDemandRouteEvidence = Pick<GscDemandEvidence, 'active' | 'impressedRoutePaths'>;

/** `/a/b/` -> `/a/b` (the shape of the evidence index). */
export function normalizeDemandRoutePath(path: string): string {
  const trimmed = String(path ?? '').trim().replace(/[?#].*$/, '').replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/');
  return `/${trimmed}`;
}

/** Last segment of a path, `''` when there is none. */
export function demandRouteSlug(path: string): string {
  const segments = String(path ?? '').split('/').filter(Boolean);
  return segments.length > 1 ? segments[segments.length - 1] : '';
}

export function demandRouteKey(locale: string, path: string): string {
  return `${locale}\u0000${path}`;
}

type RegistryRows = Readonly<Record<string, Partial<Record<string, string>> | undefined>>;

/**
 * Registry keys other than the asking slug that name one of the candidate
 * paths as their own. One pass over the registry, bounded by the candidate
 * set (a few thousand paths), not by the registry size.
 *
 * Returned map: `demandRouteKey(locale, normalizedPath)` -> registry keys.
 */
export function collectRegistryOwnersOfCandidates(
  tracking: RegistryRows,
  locales: readonly string[],
  candidates: ReadonlySet<string>,
): Map<string, Set<string>> {
  const owners = new Map<string, Set<string>>();
  if (candidates.size === 0) return owners;
  for (const key in tracking) {
    if (!Object.prototype.hasOwnProperty.call(tracking, key)) continue;
    const row = tracking[key];
    if (!row) continue;
    for (const locale of locales) {
      const value = row[locale];
      if (!value) continue;
      const candidateKey = demandRouteKey(locale, normalizeDemandRoutePath(value));
      if (!candidates.has(candidateKey)) continue;
      let keys = owners.get(candidateKey);
      if (!keys) {
        keys = new Set<string>();
        owners.set(candidateKey, keys);
      }
      keys.add(key);
    }
  }
  return owners;
}

export interface ExpiredDemandRouteInput {
  readonly locales: readonly string[];
  /** Slug segment of the path this job emits in the locale; `undefined` = locale not emitted. */
  readonly slugForLocale: (locale: string) => string | undefined;
  /** Normalised paths already probed for this job. */
  readonly ownPaths: ReadonlySet<string>;
  readonly evidence: ExpiredDemandRouteEvidence;
  /** The path is a job detail URL under a canton section of the locale. */
  readonly isJobRoutePath: (locale: string, normalizedPath: string) => boolean;
  /** Another record, active or expired, emits (or would emit) this exact path. */
  readonly emittedByAnotherRecord: (locale: string, normalizedPath: string) => boolean;
}

/** Extra demand probes per locale (normalised paths, no trailing slash). */
export function expiredDemandRoutePaths(input: ExpiredDemandRouteInput): Partial<Record<string, string[]>> {
  const result: Partial<Record<string, string[]>> = {};
  if (!input.evidence.active || !input.evidence.impressedRoutePaths) return result;
  for (const locale of input.locales) {
    const slug = input.slugForLocale(locale);
    if (!slug) continue;
    for (const candidate of input.evidence.impressedRoutePaths(locale, slug)) {
      if (input.ownPaths.has(candidate)) continue;
      if (!input.isJobRoutePath(locale, candidate)) continue;
      if (input.emittedByAnotherRecord(locale, candidate)) continue;
      (result[locale] ??= []).push(candidate);
    }
  }
  return result;
}
