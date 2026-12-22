// The archive owner index and the previous-alias observer read one record's
// expired route claims many times per slug variant. Deriving them walks every
// locale × alias route of the record, so re-deriving per variant made the
// per-crawler alias sweep quadratic in the alias history: 1.5-2.5 h per locale
// leg instead of 3 min (deploy 50827401263). These tests pin the cost to one
// derivation per record and prove the shared claims give the same answers.
import { afterEach, describe, expect, it, vi } from 'vitest';

const claimCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock('../scripts/lib/published-slug-stability.mjs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../scripts/lib/published-slug-stability.mjs')>();
  return {
    ...actual,
    jobDetailOwnershipRouteClaimsFor: (...args: Parameters<typeof actual.jobDetailOwnershipRouteClaimsFor>) => {
      claimCalls.count++;
      return actual.jobDetailOwnershipRouteClaimsFor(...args);
    },
  };
});

import { jobDetailOwnershipRouteClaimsFor } from '../scripts/lib/published-slug-stability.mjs';
import { resolveExpiredRouteCanton } from '../scripts/lib/expired-route-canton.mjs';
import { hasExplicitExpiredRouteOwner, verifiedExpiredArchiveRoute } from '../build-plugins/shared/expiredArchiveOwner';
import {
  archiveOwnedRoutePath, resolveArchiveRouteCanton, resolveExpiredCanonicalRouteForEmission, resolveExpiredRouteForEmission,
} from '../build-plugins/shared/expiredArchiveRoute';
import { ExpiredArchiveOwnerIndex, ExpiredSliceOverflow } from '../build-plugins/shared/expiredSliceOverflow';
import { createPreviousJobAliasOwnership } from '../build-plugins/shared/previousJobAliasOwnership';
import { buildCanonicalJobDetailPath } from '../build-plugins/shared/jobDetailPath';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;

type Row = {
  id: string; url: string; slug: string; title: string; location: string; canton: string;
  slugByLocale: Record<string, string>;
  previousSlugsByLocale: Record<string, string[]>;
  previousSlugCantonByLocale?: Record<string, Record<string, string>>;
  routeOwners?: Array<{ locale: string; slug: string; path: string; canton: string }>;
};

/** One Buchs posting with `aliases` history spellings per locale. */
function buchsRow(name: string, canton: 'AG' | 'SG', aliases: number, stem = 'role'): Row {
  const slugByLocale: Record<string, string> = {};
  const previousSlugsByLocale: Record<string, string[]> = {};
  for (const locale of LOCALES) {
    slugByLocale[locale] = `${locale}-${stem}-example-buchs`;
    previousSlugsByLocale[locale] = Array.from({ length: aliases }, (_, n) => `${locale}-${stem}-${n}-example-buchs`);
  }
  return {
    id: `${name}-posting`, url: `https://example.test/jobs/${name}`,
    slug: slugByLocale.it, title: `Role in Buchs ${canton}`, location: 'Buchs', canton,
    slugByLocale, previousSlugsByLocale,
  };
}

const slugsOf = (row: Row): string[] => [
  ...Object.values(row.slugByLocale), ...Object.values(row.previousSlugsByLocale).flat(),
];

/** Index every slug of `rows`, with the previous-alias observer watching all of them. */
function indexWithObserver(rows: Row[]) {
  const leaves = new Set(rows.flatMap(slugsOf));
  const ownership = createPreviousJobAliasOwnership(leaves, () => undefined, leaves);
  const overflow = new ExpiredSliceOverflow<Row>();
  const owners = new ExpiredArchiveOwnerIndex(new Map<string, Row>(), overflow, () => true);
  claimCalls.count = 0;
  owners.add(rows, Infinity, () => 1, () => true, (job, slug, claims) => ownership.observeArchive(job, slug, claims));
  return { owners, ownership, overflow, calls: claimCalls.count };
}

describe('expired archive owner claim cost', () => {
  afterEach(() => { claimCalls.count = 0; });

  it('derives a record\'s route claims once per add(), however long its alias history', () => {
    const short = indexWithObserver([buchsRow('short', 'AG', 1)]);
    const long = indexWithObserver([buchsRow('long', 'AG', 24)]);
    try {
      // 4 + 4 × 24 = 100 slug variants, each read several times by the index
      // and by the observer: still one derivation.
      expect(short.calls).toBe(1);
      expect(long.calls).toBe(1);
      expect(long.owners.hasClaim('de-role-23-example-buchs')).toBe(true);
      expect(short.owners.hasClaim('de-role-23-example-buchs')).toBe(false);
    } finally {
      short.overflow.close();
      long.overflow.close();
    }
  });

  it('keeps derivations linear in the records when canton routes collide on every alias', () => {
    // Six AG/SG pairs: every slug of a pair names two canton routes.
    const rows = Array.from({ length: 12 }, (_, n) => buchsRow(`collide-${n}`, n % 2 ? 'SG' : 'AG', 6, `pair${n >> 1}`));
    const { owners, overflow, calls } = indexWithObserver(rows);
    try {
      // Each row, plus at most one prior owner it is compared with per slug
      // collision (a fresh disk or map read is a distinct object).
      expect(calls).toBeLessThanOrEqual(rows.length * 3);
      for (const slug of ['it-pair0-example-buchs', 'it-pair5-3-example-buchs']) {
        expect(owners.pathScopedRoutes(slug).map(({ path }) => path).sort()).toEqual([
          buildCanonicalJobDetailPath('it', 'AG', slug).replace(/^\/+|\/+$/g, ''),
          buildCanonicalJobDetailPath('it', 'SG', slug).replace(/^\/+|\/+$/g, ''),
        ]);
      }
    } finally { overflow.close(); }
  });

  it('reports the same path-scoped routes, in the same order, as a full owner scan', () => {
    const rows = [buchsRow('ag', 'AG', 3), buchsRow('sg', 'SG', 3)];
    const { owners, overflow } = indexWithObserver(rows);
    try {
      const internal = owners as unknown as { pathScopedOwners: Map<string, { slug: string; ambiguous: boolean; path: string }> };
      for (const slug of new Set(rows.flatMap(slugsOf))) {
        const scanned = [...internal.pathScopedOwners.values()]
          .filter((route) => route.slug === slug && !route.ambiguous)
          .map((route) => route.path);
        expect(owners.pathScopedRoutes(slug).map(({ path }) => path)).toEqual(scanned);
      }
      expect(internal.pathScopedOwners.size).toBeGreaterThan(0);
    } finally { overflow.close(); }
  });

  it('observes the same alias owners with the index\'s claims as with its own derivation', () => {
    const rows = [buchsRow('ag', 'AG', 4), buchsRow('sg', 'SG', 4)];
    const viaIndex = indexWithObserver(rows);
    const leaves = new Set(rows.flatMap(slugsOf));
    const direct = createPreviousJobAliasOwnership(leaves, () => undefined, leaves);
    for (const row of rows) for (const slug of slugsOf(row)) direct.observeArchive(row, slug);
    try {
      expect([...viaIndex.ownership.archiveLeaves].sort()).toEqual([...direct.archiveLeaves].sort());
      let probed = 0;
      for (const row of rows) {
        for (const claim of jobDetailOwnershipRouteClaimsFor(row, { expired: true })) {
          if (!claim.path) continue;
          probed++;
          expect(viaIndex.ownership.ownsObservedArchive(claim.path, row)).toBe(direct.ownsObservedArchive(claim.path, row));
          expect(viaIndex.ownership.admitCrossLocaleDestination(claim.locale as 'it', claim.slug, claim.path))
            .toBe(direct.admitCrossLocaleDestination(claim.locale as 'it', claim.slug, claim.path));
        }
      }
      expect(probed).toBeGreaterThan(0);
    } finally { viaIndex.overflow.close(); }
  });

  it('does not reuse claims across add() calls after a record changes', () => {
    const row = buchsRow('moved', 'AG', 2);
    const overflow = new ExpiredSliceOverflow<Row>();
    try {
      const owners = new ExpiredArchiveOwnerIndex(new Map<string, Row>(), overflow, () => true);
      claimCalls.count = 0;
      owners.add([row], Infinity, () => 1);
      expect(claimCalls.count).toBe(1);
      // The plugin compacts rows between passes: a later add() must see them as they are now.
      row.canton = 'SG';
      owners.add([row], Infinity, () => 1);
      expect(claimCalls.count).toBe(2);
    } finally { overflow.close(); }
  });
});

describe('precomputed route claims', () => {
  const ti = (slug: string) => buildCanonicalJobDetailPath('it', 'TI', slug).replace(/\/+$/, '');
  const fixtures: Row[] = [
    buchsRow('plain', 'AG', 2),
    { ...buchsRow('mapped', 'AG', 2), previousSlugCantonByLocale: { it: { 'it-role-1-example-buchs': 'SG' } } },
    {
      ...buchsRow('owned', 'AG', 1),
      routeOwners: [{ locale: 'it', slug: 'it-role-example-buchs', path: ti('it-role-example-buchs'), canton: 'TI' }],
    },
    {
      ...buchsRow('unknown-owner', 'AG', 1),
      routeOwners: [{ locale: 'it', slug: 'it-role-0-example-buchs', path: ti('it-role-0-example-buchs'), canton: '' }],
    },
  ];

  it('give the same canton, owner and route answers as deriving them, without deriving', () => {
    let compared = 0;
    for (const row of fixtures) {
      const all = jobDetailOwnershipRouteClaimsFor(row, { expired: true });
      for (const locale of LOCALES) {
        for (const slug of slugsOf(row)) {
          const own = all.filter((claim) => claim.slug === slug);
          const paths = [undefined, ...own.map((claim) => claim.path ?? undefined), ti(slug)];
          for (const path of paths) {
            claimCalls.count = 0;
            const withClaims = [
              resolveExpiredRouteCanton(row, locale, slug, path ?? null, own),
              archiveOwnedRoutePath({ locale, slug, path, archive: row, identityRecorded: true, routeClaims: own }),
              hasExplicitExpiredRouteOwner(row, slug, locale, own),
              verifiedExpiredArchiveRoute(row, slug, locale, false, own),
            ];
            expect(claimCalls.count).toBe(0);
            expect(withClaims).toEqual([
              resolveExpiredRouteCanton(row, locale, slug, path ?? null),
              archiveOwnedRoutePath({ locale, slug, path, archive: row, identityRecorded: true }),
              hasExplicitExpiredRouteOwner(row, slug, locale),
              verifiedExpiredArchiveRoute(row, slug, locale),
            ]);
            compared++;
          }
        }
      }
    }
    expect(compared).toBeGreaterThan(100);
  });
});

describe('route claims of one slug', () => {
  const ti = (slug: string) => buildCanonicalJobDetailPath('it', 'TI', slug).replace(/\/+$/, '');
  type ClaimRecord = Record<string, unknown> & { slug?: string };
  const records: Array<[string, ClaimRecord]> = [
    ['localized history', buchsRow('plain', 'AG', 3)],
    ['a slug shared by every locale', {
      ...buchsRow('shared', 'AG', 1),
      previousSlugsByLocale: Object.fromEntries(LOCALES.map((locale) => [locale, ['shared-example-buchs']])),
    }],
    ['unattributed flat aliases', {
      ...buchsRow('flat', 'AG', 2),
      previousSlugs: ['flat-role-example-buchs', 'it-role-1-example-buchs', '', null],
    }],
    ['a mapped and an invalid alias canton', {
      ...buchsRow('mapped', 'AG', 2),
      previousSlugCantonByLocale: { it: { 'it-role-0-example-buchs': 'SG', 'it-role-1-example-buchs': '' } },
    }],
    ['no canton', { ...buchsRow('unknown', 'AG', 1), canton: undefined }],
    ['explicit, conflicting and malformed route owners', {
      ...buchsRow('owned', 'AG', 1),
      routeOwners: [
        { locale: 'it', slug: 'it-role-example-buchs', path: ti('it-role-example-buchs'), canton: 'TI' },
        { locale: 'it', slug: 'it-role-0-example-buchs', path: ti('it-role-0-example-buchs'), canton: 'SG' },
        { locale: 'it', slug: 'owner-only-example-buchs', path: ti('owner-only-example-buchs'), canton: 'TI' },
        { locale: 'de', slug: '', path: '/de/x/', canton: 'AG' },
        null,
      ],
    }],
    ['a former scalar route owner', {
      ...buchsRow('scalar', 'AG', 1),
      routeOwnerLocale: 'it', routeOwnerSlug: 'scalar-example-buchs',
      routeOwnerPath: ti('scalar-example-buchs'), routeOwnerCanton: 'TI',
    }],
    ['a master slug distinct from the localized one', { ...buchsRow('master', 'AG', 1), slug: 'master-example-buchs' }],
  ];

  it.each(records)('equal the full list filtered by that slug: %s', (_name, record) => {
    let claimed = 0;
    for (const expired of [true, false, null]) {
      const all = jobDetailOwnershipRouteClaimsFor(record, { expired });
      for (const slug of new Set([...all.map((claim) => claim.slug), 'absent-example-buchs', ''])) {
        const own = jobDetailOwnershipRouteClaimsFor(record, { expired, slug });
        expect(own).toEqual(all.filter((claim) => claim.slug === slug));
        claimed += own.length;
      }
    }
    expect(claimed).toBeGreaterThan(0);
  });

  // The render sweep of the expired pages visits every alias on its own, and an
  // overflow record is a fresh object at each visit: nothing can be memoized by
  // record. Deriving the whole record per question made the sweep quadratic in
  // the alias history (about 20 pages/s instead of 250, deploy 50907065987).
  it('cost the sweep the same per slug, however long the record\'s alias history', () => {
    // Every route derivation reads the record's canton: count those reads.
    const cantonReads = (aliases: number, ask: (row: Row, slug: string) => unknown, change: Partial<Row> = {}): number => {
      let reads = 0;
      const row = { ...buchsRow('sweep', 'AG', aliases), ...change };
      Object.defineProperty(row, 'canton', { enumerable: true, get: () => { reads++; return 'AG'; } });
      ask(row, 'it-role-1-example-buchs');
      return reads;
    };
    const path = buildCanonicalJobDetailPath('it', 'AG', 'it-role-1-example-buchs');
    const questions: Array<[string, (row: Row, slug: string) => unknown, Partial<Row>?]> = [
      ['hasExplicitExpiredRouteOwner', (row, slug) => hasExplicitExpiredRouteOwner(row, slug, 'it')],
      // An unverified municipality falls through to the explicit route owners.
      ['verifiedExpiredArchiveRoute', (row, slug) => verifiedExpiredArchiveRoute(row, slug, 'it'), { location: 'Unknown place' }],
      ['resolveArchiveRouteCanton', (row, slug) => resolveArchiveRouteCanton(row, 'it', slug, path)],
      ['resolveExpiredCanonicalRouteForEmission', (row, slug) => resolveExpiredCanonicalRouteForEmission(row, 'it', slug)],
      ['resolveExpiredRouteForEmission', (row, slug) => resolveExpiredRouteForEmission(row, 'it', slug)],
      ['archiveOwnedRoutePath', (row, slug) => archiveOwnedRoutePath({ locale: 'it', slug, path, archive: row, identityRecorded: true })],
      ['observeArchive', (row, slug) => createPreviousJobAliasOwnership(new Set([slug])).observeArchive(row, slug)],
    ];
    for (const [name, ask, change] of questions) {
      const short = cantonReads(2, ask, change);
      expect(short, name).toBeGreaterThan(0);
      expect(cantonReads(200, ask, change), name).toBe(short);
    }
  });
});
