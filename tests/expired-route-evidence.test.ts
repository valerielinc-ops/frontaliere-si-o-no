// @vitest-environment node
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import {
  buildExpiredEntry,
  localeRouteKeys,
  mergeExpiredRouteEvidence,
  normalizeExpiredAtEntries,
  transferSlugHistory,
} from '../scripts/lib/expired-jobs-archive.mjs';
import { LEGACY_PREV_SLUGS_CAP } from '../scripts/lib/dedicated-crawler-common.mjs';
import {
  resolveExpiredCanonicalRouteClaim,
  resolveExpiredRouteCanton,
} from '../scripts/lib/expired-route-canton.mjs';
import {
  archiveOwnedRoutePath,
  expiredArchiveRouteSweepTasks,
  resolveArchiveRouteCanton,
  resolveExpiredCanonicalRouteForEmission,
  resolveExpiredRouteForEmission,
  expiredRouteLedgerKey,
  expiredRoutePrefix,
  parseExpiredRouteLedgerKey,
} from '../build-plugins/shared/expiredArchiveRoute';
import { buildCanonicalJobDetailPath } from '../build-plugins/shared/jobDetailPath';
import { jobDetailOwnershipRouteClaimsFor } from '../scripts/lib/published-slug-stability.mjs';
import type { ExpiredArchiveRecordWithIdentity } from '../build-plugins/shared/expiredArchiveOwner';
import { writeExpiredCrossLocaleBridgeHtml } from '../build-plugins/shared/expiredCrossLocaleBridge';

const emittedRoutePath = (locale: 'it' | 'en' | 'de' | 'fr', canton: string, slug: string) => (
  buildCanonicalJobDetailPath(locale, canton, slug).replace(/\/+$/, '')
);

describe('expired route evidence', () => {
  it('persists canton in new archive records and carries old locale routes into history', () => {
    const archived = buildExpiredEntry({
      slug: 'canonical',
      canton: 'ZH',
      location: 'Zürich',
      slugByLocale: { it: 'canonical', de: 'current-de' },
    });
    expect(archived.canton).toBe('ZH');

    const survivor: Record<string, any> = {
      slug: 'canonical',
      location: '',
      slugByLocale: { it: 'canonical', de: 'current-de' },
    };
    const historical: Record<string, any> = {
      slug: 'canonical',
      canton: 'ZH',
      location: 'Zürich',
      slugByLocale: { it: 'canonical', de: 'old-de' },
    };

    expect(mergeExpiredRouteEvidence(survivor, historical)).toBe(true);
    expect(survivor.canton).toBe('ZH');
    expect(survivor.location).toBe('Zürich');
    expect(survivor.slugByLocale).toEqual({ it: 'canonical', de: 'current-de' });
    expect(survivor.previousSlugsByLocale?.de).toEqual(['old-de']);
  });

  it('does not overwrite a newer explicit canton context', () => {
    const survivor: Record<string, any> = { slug: 'canonical', canton: 'TI' };
    const historical: Record<string, any> = {
      slug: 'historical-canonical',
      canton: 'ZH',
      slugByLocale: { de: 'old-de' },
    };

    expect(mergeExpiredRouteEvidence(survivor, historical)).toBe(true);

    expect(survivor.canton).toBe('TI');
    expect(survivor.previousSlugsByLocale?.de).toEqual(['old-de']);
  });

  it('keeps the historical canton on a transferred route', () => {
    const survivor: Record<string, any> = {
      slug: 'canonical',
      canton: 'TI',
      slugByLocale: { en: 'new' },
    };
    const historical: Record<string, any> = {
      slug: 'historical-canonical',
      canton: 'ZH',
      slugByLocale: { en: 'old' },
    };

    mergeExpiredRouteEvidence(survivor, historical);

    expect(survivor.previousSlugsByLocale?.en).toEqual(['old']);
    expect(survivor.previousSlugCantonByLocale?.en?.old).toBe('ZH');
    expect(resolveExpiredRouteCanton(survivor, 'en', 'old')).toBe('ZH');
    expect(resolveExpiredRouteCanton(survivor, 'en', 'new')).toBe('TI');
  });

  it('keeps a deep flat legacy route union above the active cap, with canton evidence and a fixed point', () => {
    const survivor: Record<string, any> = {
      slug: 'canonical',
      canton: 'TI',
      slugByLocale: { it: 'canonical' },
      previousSlugs: Array.from({ length: 79 }, (_, index) => `survivor-history-${index}`),
      previousSlugsByLocale: {},
    };
    const historicalRoutes = Array.from({ length: 12 }, (_, index) => `historical-flat-${index}`);
    const historical: Record<string, any> = {
      slug: 'historical-canonical',
      canton: 'ZH',
      slugByLocale: { it: 'historical-canonical' },
      previousSlugs: historicalRoutes,
      previousSlugsByLocale: {},
      previousSlugCantonByLocale: { en: { [historicalRoutes[0]]: 'BE' } },
    };
    const expectedRoutes = new Set([
      ...localeRouteKeys(survivor, { expired: true }),
      ...localeRouteKeys(historical, { expired: true }),
    ]);

    expect(survivor.previousSlugs.length + historical.previousSlugs.length).toBe(91);
    expect(mergeExpiredRouteEvidence(survivor, historical)).toBe(true);
    expect(survivor.previousSlugs).toHaveLength(91);
    const mergedRoutes = localeRouteKeys(survivor, { expired: true });
    expect([...expectedRoutes].filter((route) => !mergedRoutes.has(route))).toEqual([]);
    expect(resolveExpiredRouteCanton(survivor, 'en', historicalRoutes[0])).toBe('BE');
    expect(resolveExpiredRouteCanton(survivor, 'de', historicalRoutes[0])).toBe('ZH');

    const routeBearingFields = (record: Record<string, any>) => ({
      slugByLocale: record.slugByLocale,
      previousSlugs: record.previousSlugs,
      previousSlugsByLocale: record.previousSlugsByLocale,
      previousSlugCantonByLocale: record.previousSlugCantonByLocale,
    });
    const settled = JSON.stringify(routeBearingFields(survivor));
    expect(mergeExpiredRouteEvidence(survivor, historical)).toBe(false);
    expect(JSON.stringify(routeBearingFields(survivor))).toBe(settled);
    expect(localeRouteKeys(survivor, { expired: true })).toEqual(mergedRoutes);
  });

  it('counts route-only history enrichment as backfill work that must be written', () => {
    const backfill = readFileSync(
      new URL('../scripts/backfill-expired-from-history.mjs', import.meta.url),
      'utf8',
    );

    expect(backfill).toContain(
      'if (routeEvidenceChanged || sourceIdentityChanged) recoveredFromHistory++;',
    );
  });

  it('keeps deep locale-attributed archive routes in their original buckets', () => {
    const survivor: Record<string, any> = {
      slug: 'canonical',
      slugByLocale: { it: 'canonical' },
      previousSlugsByLocale: {
        de: Array.from({ length: 21 }, (_, index) => `survivor-de-${index}`),
      },
    };
    const historical: Record<string, any> = {
      slug: 'canonical',
      canton: 'ZH',
      slugByLocale: { it: 'canonical', en: 'historical-en' },
      previousSlugsByLocale: {
        en: Array.from({ length: 22 }, (_, index) => `historical-en-${index}`),
        fr: ['historical-fr'],
      },
      previousSlugCantonByLocale: { en: { 'historical-en-0': 'BE' } },
    };
    const expectedRoutes = new Set([
      ...localeRouteKeys(survivor),
      ...localeRouteKeys(historical),
    ]);

    mergeExpiredRouteEvidence(survivor, historical);

    expect(survivor.previousSlugsByLocale.de).toHaveLength(21);
    expect(survivor.previousSlugsByLocale.en).toEqual([
      'historical-en',
      ...Array.from({ length: 22 }, (_, index) => `historical-en-${index}`),
    ]);
    expect(survivor.previousSlugsByLocale.fr).toEqual(['historical-fr']);
    expect([...expectedRoutes].filter((route) => !localeRouteKeys(survivor).has(route))).toEqual([]);
    expect(resolveExpiredRouteCanton(survivor, 'en', 'historical-en-0')).toBe('BE');
  });

  it('keeps cross-canton owners separate when one locale and slug emit distinct paths', () => {
    const survivor: Record<string, any> = {
      slug: 'canonical',
      canton: 'TI',
      slugByLocale: { it: 'canonical' },
      previousSlugsByLocale: { en: ['shared-flat-route'] },
      previousSlugCantonByLocale: { en: { 'shared-flat-route': 'BE' } },
    };
    const historical: Record<string, any> = {
      slug: 'canonical',
      canton: 'ZH',
      slugByLocale: { it: 'canonical' },
      previousSlugs: ['shared-flat-route'],
      previousSlugsByLocale: {},
    };
    const survivorBefore = structuredClone(survivor);
    const historicalBefore = structuredClone(historical);
    const survivorRoutes = localeRouteKeys(survivor, { expired: true });
    const historicalRoutes = localeRouteKeys(historical, { expired: true });

    expect(mergeExpiredRouteEvidence(survivor, historical)).toBe(false);
    expect(survivor).toEqual(survivorBefore);
    expect(historical).toEqual(historicalBefore);
    expect(survivorRoutes.has(emittedRoutePath('en', 'BE', 'shared-flat-route'))).toBe(true);
    expect(historicalRoutes.has(emittedRoutePath('en', 'ZH', 'shared-flat-route'))).toBe(true);
    expect(survivorRoutes.has(emittedRoutePath('it', 'TI', 'canonical'))).toBe(true);
    expect(historicalRoutes.has(emittedRoutePath('it', 'ZH', 'canonical'))).toBe(true);
    expect(resolveExpiredRouteCanton(survivor, 'en', 'shared-flat-route')).toBe('BE');
    expect(resolveExpiredRouteCanton(historical, 'en', 'shared-flat-route')).toBe('ZH');
  });

  it('merges two proven canton paths for one posting into one idempotent routeOwners record', () => {
    const slug = 'role-buchs-shared';
    const identity = {
      id: 'same-buchs-posting',
      url: 'https://example.test/jobs/same-buchs-posting',
      sourceIdentity: 'url:https://example.test/jobs/same-buchs-posting',
      title: 'Role in Buchs',
      location: 'Buchs',
      slug,
      slugByLocale: { it: slug },
    };
    const survivor: ExpiredArchiveRecordWithIdentity = { ...identity, canton: 'AG' };
    const historical: ExpiredArchiveRecordWithIdentity = { ...identity, canton: 'SG' };
    const agPath = emittedRoutePath('it', 'AG', slug);
    const sgPath = emittedRoutePath('it', 'SG', slug);

    expect(mergeExpiredRouteEvidence(survivor, historical)).toBe(true);
    expect(survivor.canton).toBe('AG');
    expect(survivor.routeOwners).toEqual([{ locale: 'it', slug, path: sgPath, canton: 'SG' }]);
    expect(localeRouteKeys(survivor, { expired: true })).toEqual(new Set([agPath, sgPath]));
    expect(resolveExpiredRouteCanton(survivor, 'it', slug)).toBeUndefined();
    expect(resolveExpiredRouteCanton(survivor, 'it', slug, agPath)).toBe('AG');
    expect(resolveExpiredRouteCanton(survivor, 'it', slug, sgPath)).toBe('SG');

    const settled = JSON.stringify({
      canton: survivor.canton,
      routeOwners: survivor.routeOwners,
      routes: [...localeRouteKeys(survivor, { expired: true })].sort(),
    });
    expect(mergeExpiredRouteEvidence(survivor, historical)).toBe(false);
    expect(JSON.stringify({
      canton: survivor.canton,
      routeOwners: survivor.routeOwners,
      routes: [...localeRouteKeys(survivor, { expired: true })].sort(),
    })).toBe(settled);
  });

  it('resolves each exact archived route to its own canton when one posting has multiple route owners', () => {
    const slug = 'role-buchs-shared';
    const archive = {
      id: 'same-buchs-posting',
      url: 'https://example.test/jobs/same-buchs-posting',
      sourceIdentity: 'url:https://example.test/jobs/same-buchs-posting',
      title: 'Role in Buchs',
      location: 'Buchs',
      slug,
      slugByLocale: { it: slug },
      canton: 'AG',
      routeOwners: [{ locale: 'it', slug, path: emittedRoutePath('it', 'SG', slug), canton: 'SG' }],
    };
    const agPath = emittedRoutePath('it', 'AG', slug);
    const sgPath = emittedRoutePath('it', 'SG', slug);

    expect(archiveOwnedRoutePath({ locale: 'it', slug, path: agPath, archive, identityRecorded: true }))
      .toBe(`${agPath}/`);
    expect(archiveOwnedRoutePath({ locale: 'it', slug, path: sgPath, archive, identityRecorded: true }))
      .toBe(`${sgPath}/`);
  });

  it('selects the verified canonical locale path beside an explicit legacy-TI mirror', () => {
    const slug = 'role-example-zurich';
    const archive = {
      id: 'cross-locale-route-owner',
      url: 'https://example.test/jobs/cross-locale-route-owner',
      sourceIdentity: 'url:https://example.test/jobs/cross-locale-route-owner',
      title: 'Role in Zurich',
      location: 'Zürich',
      slug,
      slugByLocale: { it: slug, en: 'role-example-en-zurich' },
      canton: 'ZH',
      routeOwners: [{
        locale: 'it', slug, path: emittedRoutePath('it', 'TI', slug), canton: 'TI',
      }],
    };
    const canonicalPath = emittedRoutePath('it', 'ZH', slug);
    const mirrorPath = emittedRoutePath('it', 'TI', slug);

    expect(resolveExpiredCanonicalRouteClaim(archive, 'it', slug)).toEqual({
      kind: 'resolved', locale: 'it', slug, path: canonicalPath, canton: 'ZH',
    });
    expect(resolveExpiredRouteCanton(archive, 'it', slug)).toBeUndefined();
    expect(resolveExpiredRouteCanton(archive, 'it', slug, canonicalPath)).toBe('ZH');
    expect(resolveExpiredRouteCanton(archive, 'it', slug, mirrorPath)).toBe('TI');
  });

  it('emits the exact ZH canonical and TI mirror while writing the EN-slug bridge as noindex', async () => {
    const italianSlug = 'ingegnere-example-zurich';
    const englishSlug = 'senior-engineer-example-zurich';
    const archive = {
      id: 'expired-cross-locale-route-owner',
      url: 'https://example.test/careers/expired-cross-locale-route-owner/',
      sourceIdentity: 'url:https://example.test/careers/expired-cross-locale-route-owner/',
      slug: italianSlug,
      slugByLocale: { it: italianSlug, en: englishSlug },
      title: 'Ingegnere senior',
      canton: 'ZH',
      routeOwners: [{
        locale: 'it',
        slug: italianSlug,
        path: buildCanonicalJobDetailPath('it', 'TI', italianSlug).replace(/\/+$/, ''),
        canton: 'TI',
      }],
    };
    const canonicalPath = buildCanonicalJobDetailPath('it', 'ZH', italianSlug);
    const mirrorPath = buildCanonicalJobDetailPath('it', 'TI', italianSlug);
    const bridgePath = buildCanonicalJobDetailPath('it', 'ZH', englishSlug);
    const canonicalClaim = resolveExpiredCanonicalRouteForEmission(archive, 'it', italianSlug);

    expect(canonicalClaim).toEqual({
      kind: 'resolved', locale: 'it', slug: italianSlug, path: canonicalPath, canton: 'ZH',
    });
    expect(resolveArchiveRouteCanton(archive, 'it', italianSlug, canonicalPath)).toBe('ZH');
    expect(resolveArchiveRouteCanton(archive, 'it', italianSlug, mirrorPath)).toBe('TI');

    const routeClaims = jobDetailOwnershipRouteClaimsFor(archive, { expired: true })
      .filter((claim: { locale: string; slug: string; resolved: boolean; path: string | null }) => (
        claim.locale === 'it' && claim.slug === italianSlug && claim.resolved && claim.path
      ));
    const routeTasks = expiredArchiveRouteSweepTasks(italianSlug, routeClaims.map((claim: {
      locale: string;
      path: string;
    }) => ({ locale: claim.locale, path: claim.path, job: archive })));
    expect(routeTasks.map((task) => `${task.routePaths.it}/`)).toEqual(
      expect.arrayContaining([canonicalPath, mirrorPath]),
    );

    const bridgeRoute = resolveExpiredRouteForEmission(archive, 'it', englishSlug);
    expect(bridgeRoute).toEqual({
      kind: 'resolved', locale: 'it', slug: englishSlug, path: bridgePath, canton: 'ZH',
    });
    if (bridgeRoute.kind !== 'resolved') throw new Error('expected a resolved cross-locale bridge route');
    expect(resolveArchiveRouteCanton(archive, 'it', englishSlug, bridgeRoute.path)).toBe('ZH');

    const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'expired-cross-locale-bridge-'));
    try {
      const writtenPaths: string[] = [];
      const baseHtml = '<!doctype html><html><head><meta name="robots" content="index,follow"></head><body>Ingegnere senior</body></html>';
      const bridgeHtml = writeExpiredCrossLocaleBridgeHtml({
        path: bridgeRoute.path,
        baseHtml,
        targetSlug: italianSlug,
        write: (emittedPath, html) => {
          writtenPaths.push(emittedPath);
          const outputFile = path.join(
            outputRoot,
            emittedPath.replace(/^\/+|\/+$/g, ''),
            'index.html',
          );
          fs.mkdirSync(path.dirname(outputFile), { recursive: true });
          fs.writeFileSync(outputFile, html);
        },
      });
      const outputFile = path.join(outputRoot, bridgePath.replace(/^\/+|\/+$/g, ''), 'index.html');
      expect(writtenPaths).toEqual([bridgePath]);
      expect(fs.readFileSync(outputFile, 'utf8')).toBe(bridgeHtml);
      expect(bridgeHtml).toContain(`window.__BRIDGE_TARGET_SLUG__=${JSON.stringify(italianSlug)}`);
      expect(bridgeHtml).toMatch(/<meta name="robots" content="noindex,follow"/i);
    } finally {
      fs.rmSync(outputRoot, { recursive: true, force: true });
    }

    const unresolvedArchive = {
      ...archive,
      routeOwners: [{ locale: 'it', slug: italianSlug, path: mirrorPath, canton: 'ZZ' }],
    };
    expect(resolveExpiredCanonicalRouteForEmission(unresolvedArchive, 'it', italianSlug))
      .toEqual({ kind: 'unknown' });
  });

  it('does not select a canonical locale path when its ownership claim is unresolved', () => {
    const slug = 'role-example-zurich';
    const archive = {
      slug,
      slugByLocale: { it: slug },
      canton: 'ZH',
      routeOwners: [{
        locale: 'it', slug, path: emittedRoutePath('it', 'TI', slug), canton: 'ZZ',
      }],
    };

    expect(resolveExpiredCanonicalRouteClaim(archive, 'it', slug)).toEqual({ kind: 'unknown' });
  });

  it('converts a complete legacy scalar owner to the canonical path-keyed list at archive normalization', () => {
    const legacy: {
      slug: string;
      canton: string;
      location: string;
      expiredAt: string;
      routeOwnerLocale: string;
      routeOwnerSlug: string;
      routeOwnerPath: string;
      routeOwnerCanton: string;
      routeOwners?: Array<{ locale: string; slug: string; path: string; canton: string }>;
    } = {
      slug: 'role-lugano',
      canton: 'ZH',
      location: 'Zürich',
      expiredAt: '2026-11-01T00:00:00.000Z',
      routeOwnerLocale: 'it',
      routeOwnerSlug: 'role-lugano',
      routeOwnerPath: '/cerca-lavoro-ticino/role-lugano',
      routeOwnerCanton: 'TI',
    };
    expect(normalizeExpiredAtEntries([legacy])).toBe(1);
    expect(legacy.routeOwners).toEqual([{
      locale: 'it', slug: 'role-lugano', path: '/cerca-lavoro-ticino/role-lugano', canton: 'TI',
    }]);
    expect(legacy).not.toHaveProperty('routeOwnerPath');
    expect(localeRouteKeys(legacy, { expired: true }).has('/cerca-lavoro-ticino/role-lugano')).toBe(true);
  });

  it('keeps an existing flat route under every locale when new history attributes it', () => {
    const survivor: Record<string, any> = {
      slug: 'canonical',
      canton: 'ZH',
      slugByLocale: { it: 'canonical' },
      previousSlugs: ['shared-flat-route'],
      previousSlugsByLocale: {},
    };
    const historical: Record<string, any> = {
      slug: 'canonical',
      canton: 'ZH',
      slugByLocale: { it: 'canonical' },
      previousSlugsByLocale: { en: ['shared-flat-route'] },
    };
    const expectedRoutes = new Set([
      ...localeRouteKeys(survivor, { expired: true }),
      ...localeRouteKeys(historical, { expired: true }),
    ]);

    mergeExpiredRouteEvidence(survivor, historical);

    const mergedRoutes = localeRouteKeys(survivor, { expired: true });
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      expect(mergedRoutes.has(emittedRoutePath(locale, 'ZH', 'shared-flat-route'))).toBe(true);
    }
    expect([...expectedRoutes].filter((route) => !mergedRoutes.has(route))).toEqual([]);
    expect(survivor.previousSlugs).toContain('shared-flat-route');
    expect(resolveExpiredRouteCanton(survivor, 'en', 'shared-flat-route')).toBe('ZH');
    expect(resolveExpiredRouteCanton(survivor, 'de', 'shared-flat-route')).toBe('ZH');
  });

  it('fails closed before mutating malformed survivor history', () => {
    const survivor: Record<string, any> = {
      slug: 'canonical',
      previousSlugsByLocale: { de: 'not-an-array' },
    };
    const historical: Record<string, any> = { canton: 'ZH', slugByLocale: { de: 'old-de' } };

    expect(() => mergeExpiredRouteEvidence(survivor, historical)).toThrow(/previousSlugsByLocale/);
    expect(survivor.canton).toBeUndefined();
  });

  it('preserves a full legacy route union without dropping the historical route', () => {
    const survivor: Record<string, any> = {
      slug: 'canonical',
      canton: 'TI',
      location: 'Lugano',
      previousSlugs: Array.from({ length: LEGACY_PREV_SLUGS_CAP }, (_, index) => `legacy-${index}`),
      previousSlugsByLocale: {},
    };
    const historical: Record<string, any> = {
      slug: 'canonical',
      canton: 'TI',
      previousSlugs: ['historical-only-route'],
    };
    expect(mergeExpiredRouteEvidence(survivor, historical)).toBe(true);
    expect(survivor.previousSlugs).toHaveLength(LEGACY_PREV_SLUGS_CAP + 1);
    expect(survivor.previousSlugs).toContain('historical-only-route');
  });
});

describe('transferSlugHistory flat-only attribution', () => {
  it('does not store the survivor master bridge as its own expired alias', () => {
    const survivor: Record<string, unknown> = {
      slug: 'shared-master',
      slugByLocale: { it: 'shared-master', de: 'localized-de' },
      canton: 'TI',
    };

    transferSlugHistory(survivor, structuredClone(survivor), 'self-route-test');

    expect(survivor.previousSlugsByLocale).toBeUndefined();
    expect(localeRouteKeys(survivor, { expired: false })
      .has(emittedRoutePath('de', 'TI', 'shared-master'))).toBe(true);
  });

  it.each([false, true])('transfers a flat slug whose only bucket is unsupported (preserveAll=%s)', (preserveAllExpiredRoutes) => {
    const survivor: Record<string, unknown> = { slug: 'ruolo-superstite', canton: 'TI' };
    transferSlugHistory(survivor, {
      slug: 'ruolo-rimosso',
      canton: 'TI',
      previousSlugs: ['ruolo-storico'],
      previousSlugsByLocale: { es: ['ruolo-storico'] },
    }, 'unsupported-locale-test', { preserveAllExpiredRoutes });

    const routes = localeRouteKeys(survivor, { expired: true });
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      expect(routes.has(emittedRoutePath(locale, 'TI', 'ruolo-storico'))).toBe(true);
    }
  });
});

describe('archive-owned expired route', () => {
  it('follows the per-alias canton evidence of a transferred route, not only the top-level canton', () => {
    const survivor: Record<string, any> = {
      slug: 'canonical',
      canton: 'ZH',
      slugByLocale: { en: 'new' },
    };
    const historical: Record<string, any> = {
      slug: 'historical-canonical',
      canton: 'LU',
      slugByLocale: { en: 'old' },
    };
    mergeExpiredRouteEvidence(survivor, historical);

    // The old alias was served under Lucerne, the current slug under Zurich.
    expect(archiveOwnedRoutePath({ locale: 'en', slug: 'old', archive: survivor, identityRecorded: true }))
      .toBe(buildCanonicalJobDetailPath('en', 'LU', 'old'));
    expect(archiveOwnedRoutePath({ locale: 'en', slug: 'new', archive: survivor, identityRecorded: true }))
      .toBe(buildCanonicalJobDetailPath('en', 'ZH', 'new'));
  });

  it('owns no route without identity, canton, or outside non-Ticino sections', () => {
    expect(archiveOwnedRoutePath({ locale: 'de', slug: 'x', archive: { canton: 'LU' }, identityRecorded: false })).toBeNull();
    expect(archiveOwnedRoutePath({ locale: 'de', slug: 'x', archive: {}, identityRecorded: true })).toBeNull();
    expect(archiveOwnedRoutePath({ locale: 'de', slug: 'x', archive: { canton: 'TI' }, identityRecorded: true })).toBeNull();
    expect(archiveOwnedRoutePath({ locale: 'it', slug: 'x', archive: { canton: 'LU' }, identityRecorded: true }))
      .toBe(buildCanonicalJobDetailPath('it', 'LU', 'x'));
    expect(archiveOwnedRoutePath({ locale: 'it', slug: 'x', archive: { canton: 'TI' }, identityRecorded: true })).toBeNull();
  });

  it('owns the route of a canton recorded as a truncated name, but not of an ambiguous or unknown one', () => {
    // Crawler payloads cut the canton name short ("Walli", "Lucer"): the archive
    // still names exactly one canton, so it owns that canton's section.
    expect(archiveOwnedRoutePath({ locale: 'fr', slug: 'x', archive: { canton: 'Walli' }, identityRecorded: true }))
      .toBe(buildCanonicalJobDetailPath('fr', 'VS', 'x'));
    expect(archiveOwnedRoutePath({ locale: 'en', slug: 'x', archive: { canton: 'Lucer' }, identityRecorded: true }))
      .toBe(buildCanonicalJobDetailPath('en', 'LU', 'x'));
    expect(archiveOwnedRoutePath({ locale: 'fr', slug: 'x', archive: { canton: 'Wal' }, identityRecorded: true })).toBeNull();
    expect(archiveOwnedRoutePath({ locale: 'fr', slug: 'x', archive: { canton: 'Nowhere' }, identityRecorded: true })).toBeNull();
    expect(resolveArchiveRouteCanton({ canton: 'Walli' }, 'fr', 'x')).toBe('VS');
    expect(resolveArchiveRouteCanton({ canton: 'Nowhere' }, 'fr', 'x')).toBeUndefined();
    expect(resolveArchiveRouteCanton({ canton: 'TI', previousSlugCantonByLocale: { fr: { x: 'ZZ' } } }, 'fr', 'x')).toBeUndefined();
    expect(resolveArchiveRouteCanton({ canton: 'LU', previousSlugCantonByLocale: { fr: { x: '' } } }, 'fr', 'x')).toBeUndefined();
    expect(resolveArchiveRouteCanton({ canton: 'LU', previousSlugCantonByLocale: { fr: [] } }, 'fr', 'x')).toBeUndefined();
    expect(resolveExpiredRouteCanton({ canton: 'LU', previousSlugCantonByLocale: { fr: { x: 'ZZ' } } }, 'fr', 'x')).toBe('ZZ');
    expect(resolveExpiredRouteCanton({ canton: 'LU', previousSlugCantonByLocale: { fr: { x: '' } } }, 'fr', 'x')).toBeUndefined();
    expect(resolveExpiredRouteCanton({ canton: 'LU', previousSlugCantonByLocale: { fr: [] } }, 'fr', 'x')).toBeUndefined();
    expect(resolveArchiveRouteCanton({}, 'fr', 'x')).toBeUndefined();
  });

  it('round-trips the ledger key and derives the job-canon prefix from the emitted path', () => {
    const key = expiredRouteLedgerKey('fr', 'synthetic-slug');
    expect(parseExpiredRouteLedgerKey(key)).toEqual({ locale: 'fr', slug: 'synthetic-slug' });
    expect(parseExpiredRouteLedgerKey('no-separator')).toBeNull();
    const emitted = buildCanonicalJobDetailPath('fr', 'LU', 'synthetic-slug');
    expect(`${expiredRoutePrefix(emitted)}/synthetic-slug/`).toBe(emitted);
  });
});
