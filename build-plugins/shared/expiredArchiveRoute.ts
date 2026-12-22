// expiredArchiveRoute.ts
//
// Where an expired job's page lives when the archive KNOWS its section.
//
// The registry `data/all-known-job-slugs` keeps one path per slug and locale,
// written the first time the slug is seen and never corrected. The expired
// archive (`data/expired-jobs.json`) carries the job's canton. When the two
// disagree on the SECTION (same slug, other canton), the archive is the
// evidence: the page is emitted at the archive's section, and the registry
// path stops serving a stub (it 404s at the origin, so the Worker's job-canon
// map sends it to the page that exists).
//
// Scope, deliberately narrow:
//   - every locale, IT included: IT already emitted the real page at its
//     route-aware path, but the registry-section stub kept answering 200
//     noindex next to it because IT never entered the ledger (V2-G1-A);
//   - the archive must carry a RECORDED identity (a real title) and a known,
//     non-Ticino canton. A Ticino archive keeps the legacy-section behaviour
//     (the Worker recovers a TI path when the registry has a native canton);
//   - only the SECTION may differ: the slug segment of the registry path must
//     be the slug itself. A localized registry path (another slug) stays an
//     alias handled by the Worker.

import {
  resolveExpiredCanonicalRouteClaim,
  resolveExpiredRouteCanton,
} from '../../scripts/lib/expired-route-canton.mjs';
import type { jobDetailOwnershipRouteClaimsFor } from '../../scripts/lib/published-slug-stability.mjs';
import { AGGREGATE_KEY, resolveKnownJobCanton } from './cantonSection';
import { buildCanonicalJobDetailPath } from './jobDetailPath';

export type ExpiredArchiveRouteLocale = 'it' | 'en' | 'de' | 'fr';
/** An archive's expired route claims: all of them, or every claim of one slug. */
export type ExpiredArchiveRouteClaims = ReadonlyArray<ReturnType<typeof jobDetailOwnershipRouteClaimsFor>[number]>;

export interface ExpiredArchiveRouteSource {
  readonly canton?: unknown;
  readonly previousSlugCantonByLocale?: unknown;
  readonly routeOwners?: unknown;
}

/** One owner row can prove several URLs for the same locale+slug. Keep the
 * renderer work item keyed to each exact canonical path. */
export function expiredArchiveRouteSweepTasks<T>(
  slug: string,
  routes: ReadonlyArray<{ locale: string; path: string; job: T }>,
): Array<{
  slug: string;
  owner: T;
  routePaths: Partial<Record<ExpiredArchiveRouteLocale, string>>;
  pathScoped: true;
}> {
  return routes.map(({ locale, path, job }) => {
    if (!['it', 'en', 'de', 'fr'].includes(locale) || !path.trim()) {
      throw new Error(`expiredArchiveRouteSweepTasks: invalid exact route ${locale}:${path}`);
    }
    return {
      slug,
      owner: job,
      routePaths: { [locale]: `/${path.replace(/^\/+|\/+$/g, '')}` } as Partial<Record<ExpiredArchiveRouteLocale, string>>,
      pathScoped: true as const,
    };
  });
}

/**
 * Canton that names the section of an archived route. A recorded value that is
 * a known code, or a truncated canton name with one unique owner ("Walli"),
 * resolves to its canton. Unknown or ambiguous values stay unresolved.
 */
export function resolveArchiveRouteCanton(
  entry: ExpiredArchiveRouteSource | null | undefined,
  locale: ExpiredArchiveRouteLocale,
  slug: string,
  path?: string,
  routeClaims?: ExpiredArchiveRouteClaims,
): string | undefined {
  const recorded = resolveExpiredRouteCanton(entry, locale, slug, path, routeClaims);
  if (!recorded) return undefined;
  return resolveKnownJobCanton({ canton: recorded }) ?? undefined;
}

export { resolveExpiredCanonicalRouteClaim };

type ExpiredRouteEmissionClaim =
  | { kind: 'missing' }
  | { kind: 'unknown' }
  | {
      kind: 'resolved';
      locale: ExpiredArchiveRouteLocale;
      slug: string;
      path: string;
      canton: string;
    };

/** `routeClaims`: the entry's expired route claims (all, or every claim of `slug`), when already derived. */
export function resolveExpiredCanonicalRouteForEmission(
  entry: ExpiredArchiveRouteSource | null | undefined,
  locale: ExpiredArchiveRouteLocale,
  slug: string,
  routeClaims?: ExpiredArchiveRouteClaims,
): ExpiredRouteEmissionClaim {
  const claim = resolveExpiredCanonicalRouteClaim(entry, locale, slug, routeClaims);
  if (claim.kind === 'missing') return { kind: 'missing' };
  if (claim.kind !== 'resolved') return { kind: 'unknown' };
  const path = `/${claim.path.split('/').filter(Boolean).join('/')}/`;
  if (resolveArchiveRouteCanton(entry, locale, slug, path, routeClaims) !== claim.canton) {
    return { kind: 'unknown' };
  }
  return { kind: 'resolved', locale, slug, path, canton: claim.canton };
}

/** `routeClaims`: as in resolveExpiredCanonicalRouteForEmission. */
export function resolveExpiredRouteForEmission(
  entry: ExpiredArchiveRouteSource | null | undefined,
  locale: ExpiredArchiveRouteLocale,
  slug: string,
  routeClaims?: ExpiredArchiveRouteClaims,
): ExpiredRouteEmissionClaim {
  const exact = resolveExpiredCanonicalRouteForEmission(entry, locale, slug, routeClaims);
  if (exact.kind !== 'missing') return exact;
  const canton = resolveArchiveRouteCanton(entry, locale, slug, undefined, routeClaims);
  if (!canton) return { kind: 'unknown' };
  const path = buildCanonicalJobDetailPath(locale, canton, slug);
  if (resolveArchiveRouteCanton(entry, locale, slug, path, routeClaims) !== canton) {
    return { kind: 'unknown' };
  }
  return { kind: 'resolved', locale, slug, path, canton };
}

/**
 * Section-aware path owned by an archive with a recorded identity and a known
 * non-Ticino canton, or `null` when the archive does not own a route of its own.
 */
export function archiveOwnedRoutePath(input: {
  readonly locale: ExpiredArchiveRouteLocale;
  readonly slug: string;
  readonly path?: string;
  readonly archive?: ExpiredArchiveRouteSource | null;
  /** `hasRecordedJobIdentity(archive)` or the recorded identity of the orphan evidence. */
  readonly identityRecorded: boolean;
  /** The archive's expired route claims for `slug`, when the caller already derived them. */
  readonly routeClaims?: ExpiredArchiveRouteClaims;
}): string | null {
  const { locale, slug, archive, identityRecorded } = input;
  if (!identityRecorded || !archive || !slug) return null;
  const routeCanton = resolveArchiveRouteCanton(archive, locale, slug, input.path, input.routeClaims);
  if (!routeCanton) return null;
  // An unknown or conflicting canton is not evidence of a section.
  const known = resolveKnownJobCanton({ canton: routeCanton });
  if (!known || known === 'TI' || known === AGGREGATE_KEY) return null;
  return buildCanonicalJobDetailPath(locale, known, slug);
}

/** `/en/find-jobs-lucerne/slug/` -> `/en/find-jobs-lucerne` (the job-canon prefix). */
export function expiredRoutePrefix(path: string): string {
  const segments = String(path ?? '').split('/').filter(Boolean);
  return `/${segments.slice(0, -1).join('/')}`;
}

/** Key of the ledger handed from the jobs SEO pass to the job-canon map. */
export function expiredRouteLedgerKey(locale: string, slug: string): string {
  return `${locale}\u0000${slug}`;
}

export function parseExpiredRouteLedgerKey(key: string): { locale: string; slug: string } | null {
  const separator = key.indexOf('\u0000');
  if (separator <= 0 || separator === key.length - 1) return null;
  return { locale: key.slice(0, separator), slug: key.slice(separator + 1) };
}
