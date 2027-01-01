import { describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertNoDuplicateRoutesWithin,
  assertNoOverlappingJobs,
  auditExpiredArchiveRouteOverlaps,
  introducedDuplicateRoutes,
  ISSUE_6759_COVERAGE,
  ISSUE_6797_SHARED_BOARD_TRANSFERS,
  localeRouteKeys,
  mergeRetiredCrawlerJobs,
  mergeRetiredCrawlerArchive,
  reconcileExpiredArchive,
  RETIREMENTS,
  run,
  SHARED_BOARD_TRANSFERS,
  sweepExpiredArchiveSlices,
  transferSlugHistory,
  transferOwnedJobs,
  transferOverlappingJobs,
  withFileRollback,
} from '../scripts/reconcile-crawler-company-ownership.mjs';
import {
  DEFAULT_PREV_SLUG_CAP,
  getPreviousSlugsForLocale,
  isLegacyRouteCapRefusal,
  LEGACY_PREV_SLUGS_CAP,
  LegacyRouteCapError,
  promotePreviousSlugToLegacy,
} from '../scripts/lib/dedicated-crawler-common.mjs';
import {
  archiveRemovedJobsToSlice,
  buildExpiredEntry,
  collapseDuplicateRouteEntries,
} from '../scripts/lib/expired-jobs-archive.mjs';
import {
  jobDetailOwnershipPathsFor,
  jobDetailOwnershipRouteClaimsFor,
  preserveActiveRouteOwnersInExpiredEntry,
} from '../scripts/lib/published-slug-stability.mjs';
import { COMPANY_HQ } from '../scripts/lib/crawler-location-config.mjs';
import { resolveBrandCanonical } from '../build-plugins/shared/brandCanonicalMap.mjs';
import { SKIP_LIVE_DATA } from './helpers/live-data';

describe('issue #9963 Swiss Post ownership transfer', () => {
  it('passes the complete job record to multi-field ownership classification', () => {
    const source = readFileSync(
      new URL('../scripts/reconcile-crawler-company-ownership.mjs', import.meta.url),
      'utf8',
    );

    expect(source).toContain('dedicatedPostOwner(job) === item.dedicated');
    expect(source).not.toContain('dedicatedPostOwner(job.company)');
  });
});

interface FixtureJob {
  id: string;
  company: string;
  companyKey: string;
  companyDomain: string;
  url: string;
  slug: string;
  canton: string;
  slugByLocale: Record<string, string>;
  previousSlugs: string[];
  previousSlugsByLocale: Record<string, string[]>;
}

function job(key: string, id: string, slug: string): FixtureJob {
  return {
    id: `${key}-${id}`,
    company: key,
    companyKey: key,
    companyDomain: `${key}.ch`,
    url: `https://jobs.example/${id}/00000000-0000-4000-8000-${id.padStart(12, '0')}`,
    slug,
    canton: 'TI',
    slugByLocale: { it: slug, de: `${slug}-de` },
    previousSlugs: [`${slug}-legacy`],
    previousSlugsByLocale: { de: [`${slug}-alt-de`] },
  };
}

const routeKey = (locale: string, slug: string, canton = 'TI') =>
  jobDetailOwnershipPathsFor(locale, slug, {
    slug,
    slugByLocale: { [locale]: slug },
    canton,
    expiredAt: '2026-09-01T00:00:00.000Z',
  }, { expired: true })?.paths[0];

describe('issue #6759 reconciliation', () => {
  it('covers all 18 live duplicate pairs exactly once', () => {
    expect(RETIREMENTS).toHaveLength(10);
    expect(SHARED_BOARD_TRANSFERS).toHaveLength(8);
    expect(ISSUE_6759_COVERAGE).toHaveLength(18);
    const pairs = ISSUE_6759_COVERAGE.map((entry) =>
      entry.retired ? `${entry.retired}->${entry.canonical}` : `${entry.broad}->${entry.dedicated}`,
    );
    expect(new Set(pairs).size).toBe(18);
  });

  it('keeps every retired company hub as an alias of the canonical hub', () => {
    for (const { retired, canonical } of RETIREMENTS) {
      expect(resolveBrandCanonical(retired)).toBe(canonical);
    }
  });

  // Dato vivo: l'elenco tracciato di data/jobs-crawler-summaries/by-crawler/**, riscritto dai cron dei crawler.
  it.skipIf(SKIP_LIVE_DATA)('does not leave retired summary slices discoverable by crawler health', () => {
    const trackedSummaries = new Set(
      execFileSync('git', ['ls-files', 'data/jobs-crawler-summaries/by-crawler/*.json'], {
        encoding: 'utf8',
      }).trim().split('\n').filter(Boolean),
    );
    for (const { retired } of RETIREMENTS) {
      expect(trackedSummaries.has(`data/jobs-crawler-summaries/by-crawler/${retired}.json`)).toBe(false);
    }
  });

  // Dato vivo: la presenza delle slice attive data/jobs/by-crawler/**, che un cron puo' ricreare.
  it.skipIf(SKIP_LIVE_DATA)('does not leave retired active slices available to stale data writers', () => {
    for (const { retired } of RETIREMENTS) {
      expect(existsSync(`data/jobs/by-crawler/${retired}.json`)).toBe(false);
    }
  });

  it('does not register retired aliases as runnable writers or HQ identities', () => {
    const roster = JSON.parse(readFileSync('scripts/ci/crawler-generation-roster.json', 'utf8'));
    const groupedCrawlerIds = new Set(Object.values(roster.groups).flat());
    const workflowFiles = execFileSync(
      'git',
      ['ls-files', '.github/workflows/crawler-group-*-logic.yml'],
      { encoding: 'utf8' },
    ).trim().split('\n').filter(Boolean);
    const workflowSource = workflowFiles.map((file) => readFileSync(file, 'utf8')).join('\n');
    for (const { retired } of RETIREMENTS) {
      expect(groupedCrawlerIds.has(retired)).toBe(false);
      expect(Object.hasOwn(roster.primarySlices, retired)).toBe(false);
      expect(existsSync(`scripts/update-${retired}-jobs.mjs`)).toBe(false);
      expect(existsSync(`scripts/lib/${retired}-job-parser.mjs`)).toBe(false);
      expect(Object.hasOwn(COMPANY_HQ, retired)).toBe(false);
      expect(workflowSource).not.toMatch(
        new RegExp(`data/jobs/by-crawler/${retired}\\.json(?:\\s|$)`),
      );
    }
  });

  // Dato vivo: gli archivi data/jobs/expired/by-crawler/**, riscritti dall'archiviazione automatica dei job scaduti.
  it.skipIf(SKIP_LIVE_DATA)('keeps retired expired archives absent and canonical archives route-unique', () => {
    // Nessuna eccezione. La lista `KNOWN_CONTAMINATED_ROUTES` che stava qui era
    // cresciuta due volte in un giorno: l'invariante non tornava verde perché il
    // difetto spariva, ma perché l'elenco degli offender si allungava. La causa
    // stava nello SCRITTORE — `archiveRemovedJobsToSlice` dedupava per `slug`
    // corrente, quindi due voci con `previousSlugs` sovrapposti passavano
    // entrambe e finivano a possedere la stessa rotta. Ora il collasso è per
    // rotta di locale (`collapseDuplicateRouteEntries`) e i dieci archivi
    // canonici sono stati riscritti una volta con `--apply`.
    for (const { retired, canonical } of RETIREMENTS) {
      expect(existsSync(`data/jobs/expired/by-crawler/${retired}.json`)).toBe(false);
      const canonicalJobs = JSON.parse(
        readFileSync(`data/jobs/expired/by-crawler/${canonical}.json`, 'utf8'),
      );
      const resolvedRouteOwners = new Map<string, number>();
      const unresolvedRouteOwners = new Map<string, Set<number>>();
      canonicalJobs.forEach((entry: FixtureJob, index: number) => {
        expect(entry.companyKey).toBe(canonical);
        for (const claim of jobDetailOwnershipRouteClaimsFor(entry, { expired: true })) {
          if (!claim.resolved || !claim.path) {
            expect(claim.path, `${canonical}:${claim.locale}:${claim.slug}`).toBeNull();
            const key = JSON.stringify([claim.locale, claim.slug]);
            const owners = unresolvedRouteOwners.get(key) || new Set<number>();
            owners.add(index);
            unresolvedRouteOwners.set(key, owners);
            continue;
          }
          expect(resolvedRouteOwners.has(claim.path), `${canonical}:${claim.path}`).toBe(false);
          resolvedRouteOwners.set(claim.path, index);
        }
      });
      expect(resolvedRouteOwners.size, `${canonical}: resolved routes remain served`).toBeGreaterThan(0);
      if (canonical === 'soh-solothurner-spitaeler') {
        expect(unresolvedRouteOwners.get(JSON.stringify([
          'en',
          'informatica-informatica-in-formazione-f-m-d-solothurner-spitaler-ag-soh-solothurn',
        ]))?.size).toBe(2);
      }
    }
  });

  it('collapses archive entries that share a locale route, and never loses one', () => {
    const entry = (slug: string, expiredAt: string, previousSlugs: string[] = []) => ({
      slug,
      companyKey: 'acme',
      canton: 'TI',
      expiredAt,
      slugByLocale: { it: slug, de: `${slug}-de` },
      previousSlugs,
      previousSlugsByLocale: {} as Record<string, string[]>,
    });

    // Two DIFFERENT current slugs sharing one historical slug: the exact shape
    // a slug-keyed dedup lets through.
    const collapsed = collapseDuplicateRouteEntries([
      entry('fachfrau-gesundheit-hoch', '2026-08-01T00:00:00.000Z', ['fachfrau-gesundheit-kssg-ch']),
      entry('fachfrau-gesundheit-80-100', '2026-09-01T00:00:00.000Z', ['fachfrau-gesundheit-kssg-ch']),
    ]);
    expect(collapsed.entries).toHaveLength(1);
    expect(collapsed.collapsed).toBe(1);
    // The most recently expired payload survives…
    expect(collapsed.entries[0].slug).toBe('fachfrau-gesundheit-80-100');
    // …and still serves the route of the record it absorbed.
    const served = new Set(collapsed.entries[0] ? [...localeRouteKeys(collapsed.entries[0])] : []);
    expect(served.has(routeKey('it', 'fachfrau-gesundheit-hoch')!)).toBe(true);
    expect(served.has(routeKey('de', 'fachfrau-gesundheit-hoch-de')!)).toBe(true);
    expect(served.has(routeKey('it', 'fachfrau-gesundheit-kssg-ch')!)).toBe(true);

    // Distinct routes are never merged, and a different company is never
    // collapsed into this one even when the slug collides (issue #3734 class).
    const untouched = collapseDuplicateRouteEntries([
      entry('a', '2026-09-01T00:00:00.000Z'),
      entry('b', '2026-09-02T00:00:00.000Z'),
      { ...entry('a', '2026-09-03T00:00:00.000Z'), companyKey: 'other' },
    ]);
    expect(untouched.entries).toHaveLength(3);
    expect(untouched.collapsed).toBe(0);
  });

  it('collapses the hoch-health previous-slug collision without an allowlist', () => {
    const sharedHistory = 'praktikum-zusatzmodul-a-hebamme-80-100-kssg-ch';
    const older = {
      companyKey: 'hoch-health',
      canton: 'TI',
      slug: 'case-manager-in-gestione-del-paziente-centrale-80-100-hoch-health',
      expiredAt: '2026-09-04T00:00:00.000Z',
      slugByLocale: {
        it: 'case-manager-in-gestione-del-paziente-centrale-80-100-hoch-health',
        de: 'case-manager-in-zentrales-patientenmanagement-80-100-hoch-health',
      },
      previousSlugs: [sharedHistory],
      previousSlugsByLocale: { it: [sharedHistory], de: [sharedHistory] },
    };
    const newer = {
      companyKey: 'hoch-health',
      canton: 'TI',
      slug: 'case-manager-gestione-centrale-dei-pazienti-80-100-kssg-hoch-festanstellung',
      expiredAt: '2026-09-15T00:00:00.000Z',
      slugByLocale: {
        it: 'case-manager-gestione-centrale-dei-pazienti-80-100-kssg-hoch-festanstellung',
        de: 'case-manager-zentrales-patientenmanagement-80-100-kssg-hoch-festanstellung',
      },
      previousSlugs: [sharedHistory],
      previousSlugsByLocale: { it: [sharedHistory], de: [sharedHistory] },
    };

    const result = collapseDuplicateRouteEntries([older, newer], { source: 'test/hoch-health' });

    expect(result.collapsed).toBe(1);
    expect(result.entries).toHaveLength(1);
    const routes = localeRouteKeys(result.entries[0]);
    expect(routes.has(routeKey('it', sharedHistory)!)).toBe(true);
    expect(routes.has(routeKey('de', sharedHistory)!)).toBe(true);
  });

  it('keeps distinct source postings separate when their history exceeds the merge cap', () => {
    const sharedHistory = 'fachfrau-fachmann-betriebsunterhalt-in-ausbildung-w-m-d-soh-solothurner-spitaeler';
    const newer = {
      companyKey: 'soh-solothurner-spitaeler',
      canton: 'TI',
      sourceIdentity: 'url:https://jobs.example.test/soh/newer',
      url: 'https://jobs.example.test/soh/newer',
      slug: 'newer-posting',
      expiredAt: '2026-11-07T00:00:00.000Z',
      slugByLocale: { it: 'newer-posting', de: 'newer-posting-de' },
      previousSlugs: [sharedHistory],
      previousSlugsByLocale: { it: [sharedHistory] },
    };
    const older = {
      companyKey: 'soh-solothurner-spitaeler',
      canton: 'TI',
      sourceIdentity: 'url:https://jobs.example.test/soh/older',
      url: 'https://jobs.example.test/soh/older',
      slug: 'older-posting',
      expiredAt: '2026-10-17T00:00:00.000Z',
      slugByLocale: { it: 'older-posting', de: 'older-posting-de' },
      previousSlugs: Array.from({ length: LEGACY_PREV_SLUGS_CAP }, (_, index) => (
        index === 0 ? sharedHistory : `older-history-${index}`
      )),
      previousSlugsByLocale: { it: [sharedHistory] },
    };

    const result = collapseDuplicateRouteEntries([older, newer], { source: 'test/issue-17512' });

    expect(result.entries).toHaveLength(2);
    expect(result.collapsed).toBe(0);
    expect(result.repairedRoutes).toBe(1);
    expect(result.repairDetails).toHaveLength(1);
    expect(result.repairDetails[0]).toMatch(
      new RegExp(`^/cerca-lavoro-ticino/${sharedHistory} → /cerca-lavoro-ticino/${sharedHistory}-[0-9a-f]{8}$`),
    );
    expect(result.capRefused).toBe(0);
    expect(result.finalCapRefused).toBe(0);
    expect(older.previousSlugsByLocale.it[0]).toMatch(new RegExp(`^${sharedHistory}-[0-9a-f]{8}$`));
    expect(() => assertNoDuplicateRoutesWithin(result.entries, 'issue #17512')).not.toThrow();

    const repeat = collapseDuplicateRouteEntries(result.entries, { source: 'test/issue-17512' });
    expect(repeat.repairedRoutes).toBe(0);
    expect(repeat.entries).toEqual(result.entries);
  });

  it('persists a distinct-source repair even when the archive writer receives no new rows', () => {
    const dir = mkdtempSync(join(tmpdir(), 'issue-17512-archive-writer-'));
    try {
      const sharedHistory = 'same-title-company-lugano';
      const file = join(dir, 'soh.json');
      writeFileSync(file, JSON.stringify([
        {
          companyKey: 'soh',
          canton: 'TI',
          sourceIdentity: 'url:https://jobs.example.test/soh/newer',
          url: 'https://jobs.example.test/soh/newer',
          slug: 'newer-posting',
          expiredAt: '2026-11-07T00:00:00.000Z',
          slugByLocale: { it: 'newer-posting' },
          previousSlugs: [sharedHistory],
        },
        {
          companyKey: 'soh',
          canton: 'TI',
          sourceIdentity: 'url:https://jobs.example.test/soh/older',
          url: 'https://jobs.example.test/soh/older',
          slug: 'older-posting',
          expiredAt: '2026-10-17T00:00:00.000Z',
          slugByLocale: { it: 'older-posting' },
          previousSlugs: [sharedHistory],
        },
      ]));

      expect(archiveRemovedJobsToSlice([], 'soh', { dir })).toBe(0);
      const persisted = JSON.parse(readFileSync(file, 'utf8'));
      expect(persisted).toHaveLength(2);
      expect(new Set(persisted.flatMap((entry: FixtureJob) => [...localeRouteKeys(entry)])).size)
        .toBe(persisted.flatMap((entry: FixtureJob) => [...localeRouteKeys(entry)]).length);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('audits exact emitted paths across slices and keeps different canton routes distinct', () => {
    const make = (companyKey: string, slug: string, canton: string, file: string) => ({
      file,
      jobs: [{
        slug,
        companyKey,
        canton,
        expiredAt: '2026-09-01T00:00:00.000Z',
        slugByLocale: { it: slug },
        previousSlugsByLocale: { de: ['shared-previous-route'] },
      }],
    });

    const report = auditExpiredArchiveRouteOverlaps([
      make('grouped-company', 'first', 'TI', 'group-a.json'),
      make('grouped-company', 'second', 'ZH', 'group-b.json'),
      make('other-company', 'third', 'TI', 'group-c.json'),
    ]);

    expect(report.crossSliceDuplicateRoutes).toHaveLength(1);
    expect(report.crossSliceDuplicateRoutes[0]).toMatchObject({
      route: '/de/jobs-im-tessin/shared-previous-route',
      files: ['group-a.json', 'group-c.json'],
    });
  });

  it('fails closed when an unknown canton can overlap a known emitted route', () => {
    const make = (file: string, canton?: string) => ({
      file,
      jobs: [{
        slug: `posting-${file}`,
        companyKey: 'same-company',
        ...(canton ? { canton } : {}),
        expiredAt: '2026-09-01T00:00:00.000Z',
        slugByLocale: { it: `posting-${file}` },
        previousSlugsByLocale: { de: ['shared-route'] },
      }],
    });

    const report = auditExpiredArchiveRouteOverlaps([
      make('unknown.json'),
      make('known.json', 'TI'),
    ]);

    expect(report.crossSliceDuplicateRoutes).toHaveLength(1);
    expect(report.crossSliceDuplicateRoutes[0]).toMatchObject({
      route: 'unresolved:["de","shared-route"]',
      files: ['known.json', 'unknown.json'],
    });
  });

  it('normalizes a canonical archive even when no retired archive is merged', () => {
    const result = reconcileExpiredArchive(
      [{
        slug: 'canonical',
        companyKey: 'canonical',
        expiredAt: 'not-a-date',
        slugByLocale: { it: 'canonical' },
      }],
      [],
      'canonical',
    );

    expect(result).toMatchObject({ canonicalCollapsed: 0, repaired: 1, needsWrite: true });
    expect(Number.isFinite(Date.parse(result.jobs[0].expiredAt))).toBe(true);
  });

  it('sweeps every expired slice with route preservation and persists only repairs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'expired-route-sweep-'));
    const first = {
      slug: 'older',
      companyKey: 'sweep-company',
      canton: 'TI',
      expiredAt: '2026-08-01T00:00:00.000Z',
      slugByLocale: { it: 'older' },
      previousSlugsByLocale: { de: ['shared-route'] },
    };
    const second = {
      slug: 'newer',
      companyKey: 'sweep-company',
      canton: 'TI',
      expiredAt: '2026-09-01T00:00:00.000Z',
      slugByLocale: { it: 'newer' },
      previousSlugsByLocale: { de: ['shared-route'] },
    };
    const file = join(dir, 'sweep-company.json');
    writeFileSync(file, JSON.stringify([first, second]));
    try {
      const report = sweepExpiredArchiveSlices({ dir, apply: true });
      const written = JSON.parse(readFileSync(file, 'utf8'));
      expect(report).toMatchObject({ filesScanned: 1, filesChanged: 1, collapsed: 1 });
      expect(written).toHaveLength(1);
      expect(written[0].slug).toBe('newer');
      expect([...localeRouteKeys(written[0])]).toEqual(expect.arrayContaining([
        routeKey('it', 'older'),
        routeKey('it', 'newer'),
        routeKey('de', 'shared-route'),
      ]));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('converges a route overlap across expired slices without losing history', () => {
    const dir = mkdtempSync(join(tmpdir(), 'expired-cross-slice-overlap-'));
    const first = [{
      slug: 'first',
      companyKey: 'same-company',
      canton: 'TI',
      expiredAt: '2026-09-01T00:00:00.000Z',
      slugByLocale: { it: 'first' },
      previousSlugsByLocale: { de: ['shared-route'] },
    }];
    const second = [{
      slug: 'second',
      companyKey: 'same-company',
      canton: 'TI',
      expiredAt: '2026-08-01T00:00:00.000Z',
      slugByLocale: { it: 'second' },
      previousSlugsByLocale: { de: ['shared-route'] },
    }];
    const firstFile = join(dir, 'same-company-a.json');
    const secondFile = join(dir, 'same-company-b.json');
    writeFileSync(firstFile, JSON.stringify(first));
    writeFileSync(secondFile, JSON.stringify(second));
    try {
      const dryRun = sweepExpiredArchiveSlices({ dir, apply: false });
      expect(dryRun).toMatchObject({
        crossSliceDuplicatesBefore: 1,
        crossSliceDuplicatesAfter: 0,
        crossSliceCollapsed: 1,
        filesChanged: 2,
      });
      expect(JSON.parse(readFileSync(firstFile, 'utf8'))).toEqual(first);
      expect(JSON.parse(readFileSync(secondFile, 'utf8'))).toEqual(second);

      const report = sweepExpiredArchiveSlices({ dir, apply: true });
      expect(report).toMatchObject({
        crossSliceDuplicatesBefore: 1,
        crossSliceDuplicatesAfter: 0,
        crossSliceCollapsed: 1,
        filesChanged: 2,
      });
      const writtenFirst = JSON.parse(readFileSync(firstFile, 'utf8'));
      const writtenSecond = JSON.parse(readFileSync(secondFile, 'utf8'));
      expect(writtenFirst).toHaveLength(1);
      expect(writtenSecond).toEqual([]);
      expect([...localeRouteKeys(writtenFirst[0])]).toEqual(expect.arrayContaining([
        routeKey('it', 'first'),
        routeKey('it', 'second'),
        routeKey('de', 'shared-route'),
      ]));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('repairs a file that still holds a historical cross-company overlap (#17631, run 50604869129)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'expired-historical-overlap-'));
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const entry = (companyKey: string, slug: string, expiredDaysAgo: number, alias: string) => ({
      slug,
      companyKey,
      canton: 'TI',
      expiredAt: daysAgo(expiredDaysAgo),
      slugByLocale: { it: slug },
      previousSlugsByLocale: { de: [alias] },
    });
    const agency = [
      entry('agency', 'agency-old', 20, 'agency-own-route'),
      entry('agency', 'agency-new', 10, 'agency-own-route'),
      entry('agency', 'agency-other', 15, 'published-by-both'),
    ];
    const sister = [entry('sister', 'sister-only', 5, 'published-by-both')];
    writeFileSync(join(dir, 'agency.json'), JSON.stringify(agency));
    writeFileSync(join(dir, 'sister.json'), JSON.stringify(sister));
    try {
      const report = sweepExpiredArchiveSlices({ dir, apply: true });
      expect(report).toMatchObject({
        filesChanged: 1,
        collapsed: 1,
        crossSliceDuplicatesBefore: 1,
        crossSliceDuplicatesAfter: 1,
        crossSliceDuplicatesProven: 1,
        duplicatesIntroduced: 0,
      });
      const written = JSON.parse(readFileSync(join(dir, 'agency.json'), 'utf8'));
      expect(written.map((job: { slug: string }) => job.slug).sort()).toEqual(['agency-new', 'agency-other']);
      expect(JSON.parse(readFileSync(join(dir, 'sister.json'), 'utf8'))).toEqual(sister);

      // The weekly verification runs the same sweep on what was persisted.
      expect(sweepExpiredArchiveSlices({ dir, apply: false })).toMatchObject({
        filesChanged: 0,
        crossSliceDuplicatesAfter: 1,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('separates a proven overlap from a record whose path is unknown', () => {
    const row = (companyKey: string, extra: object) => ({
      companyKey,
      slug: `${companyKey}-it`,
      expiredAt: '2026-09-01T00:00:00.000Z',
      slugByLocale: { it: `${companyKey}-it` },
      previousSlugsByLocale: { de: ['shared-route'] },
      ...extra,
    });
    const proven = (jobs: object[][]) => auditExpiredArchiveRouteOverlaps(
      jobs.map((rows, index) => ({ file: `slice-${index}.json`, jobs: rows })),
    ).crossSliceDuplicateRoutes.map((overlap) => overlap.proven);
    expect(proven([[row('a', { canton: 'TI' })], [row('b', { canton: 'TI' })]])).toEqual([true]);
    expect(proven([[row('a', {})], [row('b', { canton: 'TI' })]])).toEqual([false]);
    expect(proven([[row('a', { canton: 'ZH' })], [row('b', { canton: 'TI' })]])).toEqual([]);
  });

  it('reports only the duplicates that a change creates, wherever the records are stored', () => {
    const row = (slug: string, aliases: string[] = [], canton: string | undefined = 'TI') => ({
      slug,
      companyKey: 'acme',
      ...(canton ? { canton } : {}),
      expiredAt: '2026-09-01T00:00:00.000Z',
      slugByLocale: { it: slug },
      previousSlugsByLocale: { de: aliases },
    });
    const a = row('a', ['shared']);
    const b = row('b', ['shared']);
    const other = row('other', ['taken']);

    // Same two owners, now in two files instead of one: nothing new.
    expect(introducedDuplicateRoutes(
      [{ before: [a, b], after: [a] }, { before: [], after: [b] }],
      [{ jobs: [a] }, { jobs: [b] }],
    )).toEqual([]);
    // A new address with a single owner is not a duplicate.
    const renamed = row('a', ['shared', 'fresh']);
    expect(introducedDuplicateRoutes(
      [{ before: [a], after: [renamed] }],
      [{ jobs: [renamed] }, { jobs: [other] }],
    )).toEqual([]);
    // An address that an untouched file already owns is.
    const clashing = row('a', ['shared', 'taken']);
    expect(introducedDuplicateRoutes(
      [{ before: [a], after: [clashing] }],
      [{ jobs: [clashing] }, { jobs: [other] }],
    )).toEqual([routeKey('de', 'taken')]);
    // The same slug in another canton is another address.
    const otherCanton = row('other', ['taken'], 'ZH');
    expect(introducedDuplicateRoutes(
      [{ before: [a], after: [clashing] }],
      [{ jobs: [clashing] }, { jobs: [otherCanton] }],
    )).toEqual([]);
    // A record of unknown canton merged into one that has it: the address was
    // already suspect and as many records claim its slug as before.
    const unknownCanton = row('old', ['taken'], '');
    const merged = row('a', ['shared', 'taken', 'old']);
    expect(introducedDuplicateRoutes(
      [{ before: [a, unknownCanton], after: [merged] }],
      [{ jobs: [merged] }, { jobs: [other] }],
    )).toEqual([]);
  });

  it('processes each overlapping company group without cloning unrelated archives', () => {
    const dir = mkdtempSync(join(tmpdir(), 'expired-cross-slice-groups-'));
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const entry = (companyKey: string, slug: string, expiredDaysAgo: number) => ({
      slug,
      companyKey,
      canton: 'TI',
      expiredAt: daysAgo(expiredDaysAgo),
      slugByLocale: { it: slug },
      previousSlugsByLocale: { de: [`${companyKey}-shared-route`] },
    });
    const files = [
      ['company-a-old.json', [entry('company-a', 'a-old', 20)]],
      ['company-a-new.json', [entry('company-a', 'a-new', 10)]],
      ['company-b-old.json', [entry('company-b', 'b-old', 30)]],
      ['company-b-new.json', [entry('company-b', 'b-new', 5)]],
      ['unrelated.json', [entry('company-c', 'c-only', 1)]],
    ] as const;
    for (const [file, jobs] of files) writeFileSync(join(dir, file), JSON.stringify(jobs));

    try {
      const report = sweepExpiredArchiveSlices({ dir, apply: true });
      expect(report).toMatchObject({
        crossSliceCollapsed: 2,
        crossSliceDuplicatesAfter: 0,
        filesChanged: 4,
      });
      expect(JSON.parse(readFileSync(join(dir, 'company-a-new.json'), 'utf8'))).toHaveLength(1);
      expect(JSON.parse(readFileSync(join(dir, 'company-a-old.json'), 'utf8'))).toEqual([]);
      expect(JSON.parse(readFileSync(join(dir, 'company-b-new.json'), 'utf8'))).toHaveLength(1);
      expect(JSON.parse(readFileSync(join(dir, 'company-b-old.json'), 'utf8'))).toEqual([]);
      expect(JSON.parse(readFileSync(join(dir, 'unrelated.json'), 'utf8'))).toEqual(files[4][1]);
      for (const [file] of files) {
        const persisted = JSON.parse(readFileSync(join(dir, file), 'utf8'));
        expect(JSON.stringify(persisted)).not.toContain('__sweepSourceFile');
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns entries in expiredAt-descending order, so the callers that cap keep the most recent', () => {
    // The survivor carries the NEWEST payload but is pushed at the position of
    // the OLDEST member of its component. `assemble-jobs-dataset` and
    // `cleanup-jobs` then `slice(0, EXPIRED_JOBS_CAP)` and document that cut as
    // "the 5000 most recent": without the re-sort, entries that belong inside
    // the window fall past it and their soft landings disappear. The invariant
    // has to hold at the LAST consumer, not at the function's exit.
    const entry = (slug: string, expiredAt: string, previousSlugs: string[] = []) => ({
      slug,
      companyKey: 'acme',
      canton: 'TI',
      expiredAt,
      slugByLocale: { it: slug },
      previousSlugs,
      previousSlugsByLocale: {} as Record<string, string[]>,
    });
    const result = collapseDuplicateRouteEntries([
      entry('oldest', '2026-01-01T00:00:00.000Z', ['shared-history']),
      entry('middle', '2026-05-01T00:00:00.000Z'),
      entry('newest', '2026-09-01T00:00:00.000Z', ['shared-history']),
    ]);
    expect(result.entries.map((e) => e.slug)).toEqual(['newest', 'middle']);
    // …and no two survivors own the same route, including the ones a merge
    // widened: promoting a slug to flat `previousSlugs` serves it under every
    // locale prefix, so a survivor can reach routes neither original entry had.
    const owners = new Set<string>();
    for (const e of result.entries) {
      for (const route of localeRouteKeys(e)) {
        const key = `${e.companyKey}::${route}`;
        expect(owners.has(key), key).toBe(false);
        owners.add(key);
      }
    }
  });

  it('refuses a merge that would drop a route instead of throwing inside the cron', () => {
    // `promotePreviousSlugToLegacy` caps the unattributed legacy bucket, so a
    // pair of very deep histories cannot be merged without losing routes. The
    // writer must leave those entries alone — a duplicated route is ambiguous,
    // a lost one is a 404 on an indexed URL — and never abort the archival step.
    const deep = (slug: string, expiredAt: string, from: number) => ({
      slug,
      companyKey: 'acme',
      canton: 'TI',
      expiredAt,
      slugByLocale: { it: slug },
      previousSlugs: ['shared-history-slug', ...Array.from({ length: 90 }, (_, i) => `legacy-${from + i}`)],
      previousSlugsByLocale: {} as Record<string, string[]>,
    });
    const before = [deep('deep-a', '2026-08-01T00:00:00.000Z', 0), deep('deep-b', '2026-09-01T00:00:00.000Z', 500)];
    const requiredRoutes = new Set(before.flatMap((e) => [...localeRouteKeys(e)]));

    const result = collapseDuplicateRouteEntries(before);
    expect(result.unmergeable).toBe(1);
    // …e il rifiuto e' contato come rifiuto del CAP, non come guasto generico.
    expect(result.capRefused).toBe(1);
    expect(result.entries).toHaveLength(2);
    const served = new Set(result.entries.flatMap((e) => [...localeRouteKeys(e)]));
    for (const route of requiredRoutes) expect(served.has(route), route).toBe(true);
  });

  it('limits shared-identity repair to the component whose merge hit the cap', () => {
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const capSourceIdentity = 'source:cap-refused';
    const capEntry = (slug: string, expiredDaysAgo: number) => ({
      slug,
      companyKey: 'acme',
      canton: 'TI',
      sourceIdentity: capSourceIdentity,
      expiredAt: daysAgo(expiredDaysAgo),
      slugByLocale: { it: slug },
      previousSlugs: [
        'cap-shared-route',
        ...Array.from({ length: 79 }, (_, index) => `${slug}-history-${index}`),
      ],
      previousSlugsByLocale: {} as Record<string, string[]>,
    });
    const capNewer = capEntry('cap-newer', 1);
    const capOlder = capEntry('cap-older', 2);

    // This named component is rejected for the route-union/heldByOthers guard:
    // moving `held-evicted-0` from the full `fr` bucket to flat legacy history
    // would also serve it under `de`, where the unnamed third-party entry owns
    // the route. It is not a cap refusal and must remain byte-for-byte route
    // stable when the cap component elsewhere triggers repair mode.
    const sharedSourceIdentity = 'source:held-by-third-party';
    const heldNewest = {
      slug: 'held-newest',
      companyKey: 'acme',
      canton: 'TI',
      sourceIdentity: sharedSourceIdentity,
      expiredAt: daysAgo(3),
      slugByLocale: { it: 'held-newest' },
      previousSlugs: [],
      previousSlugsByLocale: {
        it: ['held-bridge'],
        fr: Array.from({ length: DEFAULT_PREV_SLUG_CAP }, (_, index) => `held-evicted-${index}`),
      },
    };
    const heldOlder = {
      slug: 'held-older',
      companyKey: 'acme',
      canton: 'TI',
      sourceIdentity: sharedSourceIdentity,
      expiredAt: daysAgo(4),
      slugByLocale: { it: 'held-older' },
      previousSlugs: [],
      previousSlugsByLocale: {
        it: ['held-bridge'],
        fr: ['held-extra'],
      },
    };
    const thirdParty = {
      slug: 'third-party',
      companyKey: 'acme',
      canton: 'TI',
      expiredAt: daysAgo(5),
      slugByLocale: { it: 'third-party', de: 'held-evicted-0' },
      previousSlugs: [],
      previousSlugsByLocale: {},
    };
    const heldRoutesBefore = new Map([
      [heldNewest.slug, [...localeRouteKeys(heldNewest)].sort()],
      [heldOlder.slug, [...localeRouteKeys(heldOlder)].sort()],
    ]);

    const result = collapseDuplicateRouteEntries([
      heldOlder,
      thirdParty,
      capOlder,
      heldNewest,
      capNewer,
    ], { source: 'test/cap-refused-scope' });

    expect(result.capRefused).toBe(1);
    expect(result.repairedRoutes).toBeGreaterThan(0);
    expect(result.entries.filter((entry) => entry.sourceIdentity === capSourceIdentity)).toHaveLength(2);
    expect(result.entries.filter((entry) => entry.sourceIdentity === sharedSourceIdentity)).toHaveLength(2);
    expect(result.entries.find((entry) => entry.slug === 'cap-older')?.previousSlugs)
      .not.toContain('cap-shared-route');
    for (const entry of [heldNewest, heldOlder]) {
      expect([...localeRouteKeys(entry)].sort()).toEqual(heldRoutesBefore.get(entry.slug));
    }
    expect([...localeRouteKeys(thirdParty)].sort()).toEqual([
      routeKey('de', 'held-evicted-0'),
      routeKey('it', 'third-party'),
    ].sort());
  });

  it('leaves a cap-refused sweep slice unchanged, including its order', () => {
    const dir = mkdtempSync(join(tmpdir(), 'expired-cap-refusal-'));
    const entries = [
      {
        slug: 'deep-a',
        companyKey: 'acme',
        canton: 'TI',
        expiredAt: '2026-08-01T00:00:00.000Z',
        slugByLocale: { it: 'deep-a' },
        previousSlugs: ['shared-history-slug', ...Array.from({ length: 90 }, (_, i) => `legacy-a-${i}`)],
        previousSlugsByLocale: {},
      },
      {
        slug: 'deep-b',
        companyKey: 'acme',
        canton: 'TI',
        expiredAt: '2026-09-01T00:00:00.000Z',
        slugByLocale: { it: 'deep-b' },
        previousSlugs: ['shared-history-slug', ...Array.from({ length: 90 }, (_, i) => `legacy-b-${i}`)],
        previousSlugsByLocale: {},
      },
    ];
    const file = join(dir, 'cap-refused.json');
    const serialized = JSON.stringify(entries);
    writeFileSync(file, serialized);
    try {
      const dryRun = sweepExpiredArchiveSlices({ dir, apply: false });
      expect(dryRun).toMatchObject({ filesChanged: 0, collapsed: 0, capRefused: 1 });
      expect(dryRun.report[0]).toMatchObject({ changed: false, capRefused: 1 });
      expect(readFileSync(file, 'utf8')).toBe(serialized);

      const apply = sweepExpiredArchiveSlices({ dir, apply: true });
      expect(apply).toMatchObject({ filesChanged: 0, collapsed: 0, capRefused: 1 });
      expect(readFileSync(file, 'utf8')).toBe(serialized);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not adopt a mixed cross-slice result when one component hits the cap', () => {
    const dir = mkdtempSync(join(tmpdir(), 'expired-mixed-cap-refusal-'));
    const capEntries = [
      {
        slug: 'deep-a',
        companyKey: 'same-company',
        canton: 'TI',
        expiredAt: '2026-09-01T00:00:00.000Z',
        slugByLocale: { it: 'deep-a' },
        previousSlugs: ['cap-route', ...Array.from({ length: 90 }, (_, i) => `legacy-a-${i}`)],
        previousSlugsByLocale: {},
      },
      {
        slug: 'deep-b',
        companyKey: 'same-company',
        canton: 'TI',
        expiredAt: '2026-09-04T00:00:00.000Z',
        slugByLocale: { it: 'deep-b' },
        previousSlugs: ['cap-route', ...Array.from({ length: 90 }, (_, i) => `legacy-b-${i}`)],
        previousSlugsByLocale: {},
      },
    ];
    const safeEntries = [
      {
        slug: 'safe-a',
        companyKey: 'same-company',
        canton: 'TI',
        expiredAt: '2026-09-03T00:00:00.000Z',
        slugByLocale: { it: 'safe-a' },
        previousSlugsByLocale: { de: ['safe-route'] },
      },
      {
        slug: 'safe-b',
        companyKey: 'same-company',
        canton: 'TI',
        expiredAt: '2026-09-02T00:00:00.000Z',
        slugByLocale: { it: 'safe-b' },
        previousSlugsByLocale: { de: ['safe-route'] },
      },
    ];
    const files = [
      [join(dir, 'cap-a.json'), [capEntries[0]]],
      [join(dir, 'cap-b.json'), [capEntries[1]]],
      [join(dir, 'safe-a.json'), [safeEntries[0]]],
      [join(dir, 'safe-b.json'), [safeEntries[1]]],
    ] as const;
    const serialized = new Map<string, string>();
    for (const [file, entries] of files) {
      const value = JSON.stringify(entries);
      serialized.set(file, value);
      writeFileSync(file, value);
    }
    try {
      const dryRun = sweepExpiredArchiveSlices({ dir, apply: false });
      expect(dryRun).toMatchObject({
        filesChanged: 0,
        crossSliceCollapsed: 0,
        capRefused: 1,
      });
      const apply = sweepExpiredArchiveSlices({ dir, apply: true });
      expect(apply).toMatchObject({
        filesChanged: 0,
        crossSliceCollapsed: 0,
        capRefused: 1,
      });
      for (const [file, value] of serialized) expect(readFileSync(file, 'utf8')).toBe(value);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('types the legacy-cap refusal, so its message is not the contract', () => {
    // `collapseDuplicateRouteEntries` assorbe SOLO il rifiuto del cap e rilancia
    // tutto il resto. Finche' quella distinzione si faceva con una regex sul
    // messaggio, le due meta' del contratto stavano in file diversi e nessun
    // gate le legava: riformulare il testo (o aggiungere un secondo cap con un
    // testo suo) trasformava ogni rifiuto legittimo in un abort dell'intero
    // step di archiviazione, e un guasto qualunque il cui messaggio combaciasse
    // finiva degradato a `unmergeable` silenzioso.
    const job = {
      id: 'acme-deep-history',
      canton: 'TI',
      slugByLocale: { it: 'active-route' },
      previousSlugs: Array.from({ length: LEGACY_PREV_SLUGS_CAP }, (_, i) => `legacy-${i}`),
      previousSlugsByLocale: {},
    };
    let thrown: unknown;
    try {
      promotePreviousSlugToLegacy(job, 'one-slug-too-many');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(LegacyRouteCapError);
    expect((thrown as { code?: string }).code).toBe('LEGACY_PREV_SLUGS_CAP');
    expect(isLegacyRouteCapRefusal(thrown)).toBe(true);
    // Il cap ha rifiutato: la voce non e' stata scritta oltre il limite.
    expect(job.previousSlugs).toHaveLength(LEGACY_PREV_SLUGS_CAP);
    expect(localeRouteKeys(job, { expired: false }).has(routeKey('it', 'active-route')!)).toBe(true);

    // Un guasto qualunque con lo STESSO messaggio non e' un rifiuto del cap.
    const impostor = new Error((thrown as Error).message);
    expect(isLegacyRouteCapRefusal(impostor)).toBe(false);
    expect(isLegacyRouteCapRefusal(new TypeError('x is not a function'))).toBe(false);
  });

  it('propagates a non-cap failure instead of degrading the component to unmergeable', () => {
    // Il guasto (qui `previousSlugs` che non e' un array, quindi `.filter`
    // esplode dentro `transferSlugHistory`) deve arrivare al chiamante: un
    // `unmergeable` silenzioso e' indistinguibile da un rifiuto legittimo e
    // invisibile nel log del cron.
    const entry = (slug: string, expiredAt: string) => ({
      slug,
      companyKey: 'acme',
      canton: 'TI',
      expiredAt,
      slugByLocale: { it: slug },
      previousSlugs: ['shared-history-slug'],
      previousSlugsByLocale: {} as Record<string, string[]>,
    });
    const broken = {
      ...entry('broken', '2026-08-01T00:00:00.000Z'),
      previousSlugs: 'shared-history-slug' as unknown as string[],
      previousSlugsByLocale: { it: ['shared-history-slug'] },
    };

    expect(() => collapseDuplicateRouteEntries([
      broken,
      entry('survivor', '2026-09-01T00:00:00.000Z'),
    ])).toThrow('transferSlugHistory: removed.previousSlugs must be an array');

    const brokenLocale = {
      ...entry('broken-locale', '2026-08-01T00:00:00.000Z'),
      previousSlugsByLocale: { it: 'shared-history-slug' } as unknown as Record<string, string[]>,
    };
    expect(() => collapseDuplicateRouteEntries([
      brokenLocale,
      entry('survivor-locale', '2026-09-01T00:00:00.000Z'),
    ])).toThrow('transferSlugHistory: removed.previousSlugsByLocale.it must be an array');
  });

  it('does not let a merge steal a route from an entry further down the input', () => {
    // L'indice delle rotte era costruito INCREMENTALMENTE dentro il loop: al
    // momento del check anti-furto conosceva solo le voci gia' processate. Un
    // survivor che, per overflow del cap, vede una rotta promossa a
    // `previousSlugs` flat — e quindi servita sotto OGNI prefisso di locale —
    // la trovava libera se il vero proprietario stava piu' a valle nell'input,
    // e se la prendeva: quell'URL indicizzato finiva a 301 sull'annuncio
    // sbagliato. Qui `a-middle` fonde con `b-newest` facendo tracimare il
    // bucket `fr`, lo slug sfrattato diventa legacy piatto e reclama
    // `de:fr-b-0`, che appartiene a `c-oldest` — l'ultima voce dell'input.
    const withFrHistory = (slug: string, expiredAt: string, fr: string[]) => ({
      slug,
      companyKey: 'acme',
      canton: 'TI',
      expiredAt,
      slugByLocale: { it: slug } as Record<string, string>,
      previousSlugsByLocale: { fr, it: ['bridge'] } as Record<string, string[]>,
    });
    const input = () => [
      withFrHistory('b-newest', '2026-09-03T00:00:00.000Z', Array.from({ length: DEFAULT_PREV_SLUG_CAP }, (_, i) => `fr-b-${i}`)),
      withFrHistory('a-middle', '2026-09-02T00:00:00.000Z', ['ghost-route']),
      {
        slug: 'c-oldest',
        companyKey: 'acme',
        canton: 'TI',
        expiredAt: '2026-09-01T00:00:00.000Z',
        slugByLocale: { it: 'c-oldest', de: 'fr-b-0' } as Record<string, string>,
        previousSlugsByLocale: {} as Record<string, string[]>,
      },
    ];

    const forward = collapseDuplicateRouteEntries(input());
    // La fusione avrebbe portato via una rotta di terzi: va rifiutata, non
    // applicata. `c-oldest` resta una voce sua e continua a servire la rotta.
    expect(forward.unmergeable).toBe(1);
    expect(forward.collapsed).toBe(0);
    expect(forward.entries.map((e) => e.slug).sort()).toEqual(['a-middle', 'b-newest', 'c-oldest']);
    const stolen = forward.entries.filter((e) => [...localeRouteKeys(e)].includes(routeKey('de', 'fr-b-0')!));
    expect(stolen.map((e) => e.slug)).toEqual(['c-oldest']);

    // E l'esito non dipende da dove le voci stanno nell'input: l'insieme delle
    // rotte servite e' lo stesso a input invertito.
    const reversed = collapseDuplicateRouteEntries(input().reverse());
    const routesOf = (result: { entries: Array<Record<string, unknown>> }) => [...new Set(
      result.entries.flatMap((e) => [...localeRouteKeys(e)].map((r) => `${e.companyKey}::${r}`)),
    )].sort();
    expect(routesOf(reversed)).toEqual(routesOf(forward));
    expect(reversed.entries.map((e) => e.slug).sort()).toEqual(forward.entries.map((e) => e.slug).sort());
    expect(reversed.collapsed).toBe(forward.collapsed);
    expect(reversed.unmergeable).toBe(forward.unmergeable);
  });

  it('refuses the ambiguous SOH stale-writer route without changing the archive', () => {
    const file = 'data/jobs/expired/by-crawler/soh-solothurner-spitaeler.json';
    const alias = 'informatica-informatica-in-formazione-f-m-d-solothurner-spitaler-ag-soh-solothurn';
    const before = readFileSync(file, 'utf8');
    const jobs = JSON.parse(before) as FixtureJob[];
    const aliasOwners = jobs.filter((entry) => entry.previousSlugs?.includes(alias)
      || Object.values(entry.previousSlugsByLocale || {}).some((slugs) => slugs.includes(alias)));
    expect(aliasOwners).toHaveLength(2);
    for (const owner of aliasOwners) {
      expect(jobDetailOwnershipRouteClaimsFor(owner, { expired: true }).find((claim) => (
        claim.locale === 'en' && claim.slug === alias
      ))).toMatchObject({ resolved: false, path: null });
    }

    let failure: unknown;
    try {
      assertNoDuplicateRoutesWithin(jobs, 'soh-solothurner-spitaeler archive merge');
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain(
      `route unresolved:${JSON.stringify(['en', alias])} is owned by more than one job`,
    );
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('rolls back the SOH active merge when its expired alias is ambiguous', () => {
    const root = mkdtempSync(join(tmpdir(), 'soh-ambiguous-route-apply-'));
    const activeDir = join(root, 'active');
    const expiredDir = join(root, 'expired');
    mkdirSync(activeDir, { recursive: true });
    mkdirSync(expiredDir, { recursive: true });
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

    const canonicalActive = {
      ...job('soh-solothurner-spitaeler', 'shared-owner', 'soh-active-master'),
      id: 'soh-active-owner',
      url: '',
      canton: 'SO',
      slugByLocale: { it: 'soh-active-master', en: 'soh-active-en' },
      previousSlugs: [],
      previousSlugsByLocale: {},
    };
    const retiredActive = {
      ...canonicalActive,
      slug: 'retired-active-master',
      slugByLocale: { it: 'retired-active-master', en: 'retired-active-en' },
      previousSlugs: [],
      previousSlugsByLocale: {},
    };
    const alias = 'informatica-informatica-in-formazione-f-m-d-solothurner-spitaler-ag-soh-solothurn';
    const fixtureOnlySentinel = 'soh-fixture-only-ambiguous-it-route';
    const ambiguousCookingArchive = {
      company: 'SOH',
      companyKey: 'soh-solothurner-spitaeler',
      slug: 'kochin-koch-efz-in-ausbildung-w-m-d-soh-ch-2-b8288da8',
      title: 'Köchin / Koch in Ausbildung (w/m/d)',
      expiredAt: daysAgo(3),
      slugByLocale: { it: 'kochin-koch-efz-in-ausbildung-w-m-d-soh-ch-2-b8288da8' },
      previousSlugs: [alias],
      previousSlugsByLocale: { it: [fixtureOnlySentinel] },
      sourceIdentity: 'url:https://jobs.so-h.ch/offene-stellen/koechin-koch-in-ausbildung-w-m-d/f7f54bde-b2c2-43a7-a455-f1901531e2f7',
    };
    const ambiguousInformaticsArchive = {
      company: 'SOH',
      companyKey: 'soh-solothurner-spitaeler',
      slug: 'informatico-in-formazione-f-m-d-solothurner-spitaler-ag-soh-solothurn-5e02c396',
      title: 'Informatikerin / Informatiker in Ausbildung (w/m/d)',
      expiredAt: daysAgo(4),
      slugByLocale: { it: 'informatico-in-formazione-f-m-d-solothurner-spitaler-ag-soh-solothurn-5e02c396' },
      previousSlugs: [alias],
      previousSlugsByLocale: {
        it: [fixtureOnlySentinel],
        en: [alias],
        de: [alias],
        fr: [alias],
      },
    };
    const retiredArchive = {
      company: 'SOH',
      companyKey: 'solothurner-spitaeler',
      slug: 'retired-soh-archive-record',
      title: 'Distinct retired SOH posting',
      expiredAt: daysAgo(5),
      slugByLocale: { it: 'retired-soh-archive-record' },
      previousSlugs: [],
      previousSlugsByLocale: {},
    };

    const canonicalActiveFile = join(activeDir, 'soh-solothurner-spitaeler.json');
    const retiredActiveFile = join(activeDir, 'solothurner-spitaeler.json');
    const canonicalExpiredFile = join(expiredDir, 'soh-solothurner-spitaeler.json');
    const retiredExpiredFile = join(expiredDir, 'solothurner-spitaeler.json');
    const targets = new Map([
      [canonicalActiveFile, JSON.stringify([canonicalActive])],
      [retiredActiveFile, JSON.stringify([retiredActive])],
      [canonicalExpiredFile, JSON.stringify([ambiguousCookingArchive, ambiguousInformaticsArchive])],
      [retiredExpiredFile, JSON.stringify([retiredArchive])],
    ]);
    for (const [file, bytes] of targets) writeFileSync(file, bytes);
    const activeMutations: Array<{ operation: 'write' | 'delete'; file: string }> = [];
    const originalRenameSync = fs.renameSync;
    const originalRmSync = fs.rmSync;
    const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementation((source, destination) => {
      if (String(destination) === canonicalActiveFile) {
        activeMutations.push({ operation: 'write', file: String(destination) });
      }
      return originalRenameSync(source, destination);
    });
    const removeSpy = vi.spyOn(fs, 'rmSync').mockImplementation((file, options) => {
      if (String(file) === retiredActiveFile) {
        activeMutations.push({ operation: 'delete', file: String(file) });
      }
      return originalRmSync(file, options);
    });

    try {
      const aliasClaims = [ambiguousCookingArchive, ambiguousInformaticsArchive]
        .flatMap((entry) => jobDetailOwnershipRouteClaimsFor(entry, { expired: true }))
        .filter((claim) => claim.locale === 'en' && claim.slug === alias);
      expect(aliasClaims).toHaveLength(2);
      expect(aliasClaims.every((claim) => claim.resolved === false)).toBe(true);

      // This unique conflict proves the error came from the injected archive
      // files; the tracked corpus also has the SOH alias, but cannot claim this slug.
      expect(() => run({ apply: true, slicesDir: activeDir, expiredSlicesDir: expiredDir }))
        .toThrow(`solothurner-spitaeler->soh-solothurner-spitaeler archive merge: route unresolved:${JSON.stringify(['it', fixtureOnlySentinel])} is owned by more than one job`);

      expect(activeMutations).toEqual([
        { operation: 'write', file: canonicalActiveFile },
        { operation: 'delete', file: retiredActiveFile },
      ]);
      for (const [file, bytes] of targets) expect(readFileSync(file, 'utf8')).toBe(bytes);
      const restoredActiveOwner = JSON.parse(readFileSync(canonicalActiveFile, 'utf8'))[0];
      const expectedOwnerRoute = jobDetailOwnershipRouteClaimsFor(canonicalActive, { expired: false })
        .find((claim) => claim.locale === 'de' && claim.slug === 'soh-active-master');
      const restoredOwnerRoute = jobDetailOwnershipRouteClaimsFor(restoredActiveOwner, { expired: false })
        .find((claim) => claim.locale === 'de' && claim.slug === 'soh-active-master');
      expect(expectedOwnerRoute).toMatchObject({ resolved: true });
      expect(restoredOwnerRoute).toEqual(expectedOwnerRoute);
    } finally {
      renameSpy.mockRestore();
      removeSpy.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  });

  describe('a canonical archive whose own rows already share an unresolved route', () => {
    const sharedAlias = 'shared-alias-of-two-rows-without-canton';
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const row = (slug: string, source: string, days: number) => ({
      company: 'SOH',
      companyKey: 'soh-solothurner-spitaeler',
      slug,
      title: slug,
      expiredAt: daysAgo(days),
      slugByLocale: { it: slug },
      previousSlugs: [],
      previousSlugsByLocale: { en: [sharedAlias] },
      sourceIdentity: `url:https://jobs.so-h.ch/offene-stellen/${source}`,
    });
    const withArchive = (rows: object[], check: (file: string, runApply: () => unknown) => void) => {
      const root = mkdtempSync(join(tmpdir(), 'soh-already-reconciled-'));
      const activeDir = join(root, 'active');
      const expiredDir = join(root, 'expired');
      mkdirSync(activeDir, { recursive: true });
      mkdirSync(expiredDir, { recursive: true });
      const file = join(expiredDir, 'soh-solothurner-spitaeler.json');
      writeFileSync(file, JSON.stringify(rows));
      try {
        check(file, () => run({ apply: true, slicesDir: activeDir, expiredSlicesDir: expiredDir }));
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    };

    it('does not stop the run when the retired slice is gone and the merge writes nothing', () => {
      withArchive([row('first-row', 'a', 3), row('second-row', 'b', 4)], (file, runApply) => {
        const before = readFileSync(file, 'utf8');
        const report = runApply() as Array<{ retired?: string; archive?: { skipped?: string } }>;

        expect(report.find((item) => item.retired === 'solothurner-spitaeler')?.archive?.skipped)
          .toContain('already absent');
        // The later retirements are reached too.
        expect(report.filter((item) => item.retired)).toHaveLength(RETIREMENTS.length);
        expect(readFileSync(file, 'utf8')).toBe(before);
      });
    });

    it('still refuses to write that archive when a repair would rewrite it', () => {
      const unparsableDate = { ...row('second-row', 'b', 4), expiredAt: 'not-a-date' };
      withArchive([row('first-row', 'a', 3), unparsableDate], (file, runApply) => {
        const before = readFileSync(file, 'utf8');

        expect(runApply).toThrow(
          `archive merge: route unresolved:${JSON.stringify(['en', sharedAlias])} is owned by more than one job`,
        );
        expect(readFileSync(file, 'utf8')).toBe(before);
      });
    });
  });

  it('merges expired aliases by locale route without losing soft landings', () => {
    const canonical = job('canonical', '1', 'canonical-current');
    canonical.previousSlugs = [];
    canonical.previousSlugsByLocale = { de: ['shared-route'] };
    const retiredDuplicate = job('retired', '9', 'retired-current');
    retiredDuplicate.previousSlugs = [];
    retiredDuplicate.previousSlugsByLocale = { de: ['shared-route'], fr: ['retired-fr-history'] };
    const retiredUnique = job('retired', '10', 'retired-unique');
    const beforeRoutes = new Set([
      ...localeRouteKeys(canonical),
      ...localeRouteKeys(retiredDuplicate),
      ...localeRouteKeys(retiredUnique),
    ]);

    const result = mergeRetiredCrawlerArchive(
      [canonical],
      [retiredDuplicate, retiredUnique],
      'canonical',
    );
    const afterRoutes = new Set(result.jobs.flatMap((entry) => [...localeRouteKeys(entry)]));

    expect(result).toMatchObject({ collapsed: 1, rehomed: 1 });
    expect([...beforeRoutes].filter((route) => !afterRoutes.has(route))).toEqual([]);
    expect(result.jobs.every((entry) => entry.companyKey === 'canonical')).toBe(true);
  });

  it('keeps distinct source postings separate when their archive routes collide', () => {
    const canonical = {
      ...job('canonical', '1', 'same'),
      expiredAt: '2026-10-02T00:00:00.000Z',
      slugByLocale: { it: 'same' },
      previousSlugs: [],
      previousSlugsByLocale: {},
      sourceIdentity: 'source:A',
    };
    const retired = {
      ...job('retired', '2', 'same'),
      expiredAt: '2026-10-01T00:00:00.000Z',
      slugByLocale: { it: 'same' },
      previousSlugs: [],
      previousSlugsByLocale: {},
      sourceIdentity: 'source:B',
    };

    const result = mergeRetiredCrawlerArchive([canonical], [retired], 'canonical');

    expect(result).toMatchObject({
      jobs: expect.any(Array),
      collapsed: 0,
      repairedRoutes: 1,
    });
    expect(result.jobs).toHaveLength(2);
    expect(() => assertNoDuplicateRoutesWithin(result.jobs, 'distinct archive sources')).not.toThrow();
    expect(result.jobs.map((entry) => entry.sourceIdentity).sort()).toEqual(['source:A', 'source:B']);
  });

  it('keeps distinct source postings separate when disjoint source identity histories collide', () => {
    const canonical = {
      ...job('canonical', '1', 'same'),
      expiredAt: '2026-10-02T00:00:00.000Z',
      slugByLocale: { it: 'same' },
      previousSlugs: [],
      previousSlugsByLocale: {},
      sourceIdentityHistory: [
        { sourceIdentity: 'source:A-current' },
        { sourceIdentity: 'source:A-prior' },
      ],
    };
    const retired = {
      ...job('retired', '2', 'same'),
      expiredAt: '2026-10-01T00:00:00.000Z',
      slugByLocale: { it: 'same' },
      previousSlugs: [],
      previousSlugsByLocale: {},
      sourceIdentityHistory: [
        { sourceIdentity: 'source:B-current' },
        { sourceIdentity: 'source:B-prior' },
      ],
    };

    const result = mergeRetiredCrawlerArchive([canonical], [retired], 'canonical');

    expect(result).toMatchObject({ collapsed: 0, repairedRoutes: 1 });
    expect(result.jobs).toHaveLength(2);
    expect(() => assertNoDuplicateRoutesWithin(result.jobs, 'distinct archive source histories')).not.toThrow();
    expect(result.jobs.map((entry) => entry.sourceIdentityHistory).sort((a, b) => (
      String(a?.[0]?.sourceIdentity).localeCompare(String(b?.[0]?.sourceIdentity))
    ))).toEqual([
      [{ sourceIdentity: 'source:A-current' }, { sourceIdentity: 'source:A-prior' }],
      [{ sourceIdentity: 'source:B-current' }, { sourceIdentity: 'source:B-prior' }],
    ]);
  });

  it('keeps a cap-refused legacy archive route-unique without losing routes', () => {
    const sharedHistory = 'shared-history-route';
    const deep = (companyKey: string, slug: string, expiredAt: string, prefix: string) => ({
      companyKey,
      slug,
      canton: 'TI',
      expiredAt,
      slugByLocale: { it: slug },
      previousSlugs: [
        sharedHistory,
        ...Array.from({ length: 79 }, (_, index) => `${prefix}-${index}`),
      ],
      previousSlugsByLocale: {},
    });
    const canonical = deep('canonical', 'canonical-newer', '2026-11-07T00:00:00.000Z', 'canonical-history');
    const retired = deep('retired', 'retired-older', '2026-10-17T00:00:00.000Z', 'retired-history');
    const beforeRoutes = new Set([
      ...localeRouteKeys(canonical),
      ...localeRouteKeys(retired),
    ]);

    const result = mergeRetiredCrawlerArchive([canonical], [retired], 'canonical');
    const afterRoutes = new Set(result.jobs.flatMap((entry) => [...localeRouteKeys(entry)]));

    expect(result.capRefused).toBe(1);
    expect(result.repairedRoutes).toBeGreaterThan(0);
    expect(result.jobs).toHaveLength(2);
    expect([...beforeRoutes].filter((route) => !afterRoutes.has(route))).toEqual([]);
    expect(() => assertNoDuplicateRoutesWithin(result.jobs, 'cap-refused archive')).not.toThrow();
  });

  it('repairs a cap-refused archive collision when both rows name the same posting', () => {
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const sharedSourceIdentity = 'source:same-posting';
    const deep = (slug: string, expiredDaysAgo: number) => ({
      companyKey: 'canonical',
      slug,
      canton: 'TI',
      expiredAt: daysAgo(expiredDaysAgo),
      slugByLocale: { it: slug },
      previousSlugs: [
        'shared-history-route',
        ...Array.from({ length: 79 }, (_, index) => `${slug}-history-${index}`),
      ],
      previousSlugsByLocale: {},
      sourceIdentity: sharedSourceIdentity,
    });
    const canonical = deep('canonical-newer', 10);
    const retired = deep('retired-older', 20);
    const beforeRoutes = new Set([
      ...localeRouteKeys(canonical),
      ...localeRouteKeys(retired),
    ]);

    const result = mergeRetiredCrawlerArchive([canonical], [retired], 'canonical');
    const afterRoutes = new Set(result.jobs.flatMap((entry) => [...localeRouteKeys(entry)]));

    expect(result.capRefused).toBe(1);
    expect(result.repairedRoutes).toBeGreaterThan(0);
    expect(result.jobs).toHaveLength(2);
    expect([...beforeRoutes].filter((route) => !afterRoutes.has(route))).toEqual([]);
    expect(() => assertNoDuplicateRoutesWithin(result.jobs, 'shared-identity cap-refused archive')).not.toThrow();

    const writerResult = collapseDuplicateRouteEntries([
      deep('writer-newer', 10),
      deep('writer-older', 20),
    ], { source: 'shared-identity-cap-refused-writer' });
    expect(writerResult.capRefused).toBe(1);
    expect(writerResult.repairedRoutes).toBeGreaterThan(0);
    expect(() => assertNoDuplicateRoutesWithin(
      writerResult.entries,
      'shared-identity cap-refused writer',
    )).not.toThrow();
  });

  it('repairs a shared-identity collision left outside the cap-refused component', () => {
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const row = (slug: string, expiredDaysAgo: number, extra: Record<string, unknown> = {}) => ({
      companyKey: 'canonical',
      slug,
      canton: 'TI',
      expiredAt: daysAgo(expiredDaysAgo),
      slugByLocale: { it: slug },
      previousSlugs: [] as string[],
      previousSlugsByLocale: {} as Record<string, string[]>,
      sourceIdentity: 'source:same-posting',
      ...extra,
    });
    // Two histories too deep to merge, then a third row that merges into one of
    // them: the merged survivor is a new object, outside the refused component.
    const deep = (slug: string, expiredDaysAgo: number) => row(slug, expiredDaysAgo, {
      previousSlugs: [
        'shared-history-route',
        ...Array.from({ length: 60 }, (_, index) => `${slug}-history-${index}`),
      ],
    });
    const input = [
      deep('deep-older', 20),
      deep('deep-newer', 10),
      row('late-alias', 30, { previousSlugsByLocale: { it: ['deep-older'] } }),
    ];
    const beforeRoutes = new Set(input.flatMap((entry) => [...localeRouteKeys(entry)]));

    const result = mergeRetiredCrawlerArchive(structuredClone(input), [], 'canonical');
    const afterRoutes = new Set(result.jobs.flatMap((entry) => [...localeRouteKeys(entry)]));

    expect(result.capRefused).toBe(1);
    expect(result.canonicalCollapsed).toBe(1);
    expect([...beforeRoutes].filter((route) => !afterRoutes.has(route))).toEqual([]);
    expect(() => assertNoDuplicateRoutesWithin(result.jobs, 'outside cap scope')).not.toThrow();
  });

  it('collapses matching aliases while preserving active and historical routes', () => {
    const canonical = job('canonical', '1', 'canonical-slug');
    const retired = job('retired', '1', 'retired-slug');
    const result = mergeRetiredCrawlerJobs([canonical], [retired], 'canonical');

    expect(result.jobs).toHaveLength(1);
    expect(result.collapsed).toBe(1);
    expect(result.jobs[0].previousSlugs).toEqual(expect.arrayContaining([
      'retired-slug',
      'retired-slug-de',
      'retired-slug-legacy',
      'retired-slug-alt-de',
    ]));
  });

  it('preserves flat legacy routes under every locale prefix', () => {
    const canonical = job('canonical', '1', 'canonical-slug');
    const retired = job('retired', '1', 'retired-slug');
    retired.previousSlugs = ['unattributed-legacy-slug'];
    retired.previousSlugsByLocale = {};
    const result = mergeRetiredCrawlerJobs([canonical], [retired], 'canonical');

    for (const locale of ['it', 'en', 'de', 'fr']) {
      expect(getPreviousSlugsForLocale(result.jobs[0], locale)).toContain('unattributed-legacy-slug');
    }
  });

  it('keeps same-locale slug owners in distinct cantons separate across reconciliation consumers', () => {
    const ag = { ...job('canonical', 'same', 'shared-route'), canton: 'AG' };
    const sg = { ...job('retired', 'same', 'shared-route'), canton: 'SG' };
    ag.url = 'https://jobs.example/shared/one';
    sg.url = ag.url;
    ag.id = 'same-owner';
    sg.id = 'same-owner';

    const expectedPaths = [
      jobDetailOwnershipPathsFor('it', 'shared-route', ag, { expired: true })?.paths[0],
      jobDetailOwnershipPathsFor('it', 'shared-route', sg, { expired: true })?.paths[0],
    ];
    expect(expectedPaths[0]).not.toBe(expectedPaths[1]);

    const retired = mergeRetiredCrawlerJobs([ag], [sg], 'canonical');
    expect(retired.jobs).toHaveLength(2);
    expect(retired.collapsed).toBe(0);
    expect(retired.rehomed).toBe(1);
    expect(retired.jobs.map((entry) => entry.canton)).toEqual(['AG', 'SG']);

    const overlapping = transferOverlappingJobs([sg], [ag]);
    expect(overlapping.sourceJobs).toEqual([sg]);
    expect(overlapping.targetJobs).toHaveLength(1);
    expect(overlapping.targetJobs[0].canton).toBe('AG');
    expect(overlapping.moved).toBe(0);

    const owned = transferOwnedJobs([sg], [ag], 'canonical', () => true);
    expect(owned.sourceJobs).toEqual([sg]);
    expect(owned.targetJobs).toHaveLength(1);
    expect(owned.targetJobs[0].canton).toBe('AG');
    expect(owned.moved).toBe(0);
  });

  it('keeps unresolved canton owners separate without aborting reconciliation consumers', () => {
    const known = { ...job('canonical', 'same', 'shared-route'), canton: 'AG', location: 'Buchs' };
    const unknown = { ...job('retired', 'same', 'shared-route'), canton: '??', location: 'Buchs' };
    known.id = 'shared-posting';
    unknown.id = 'shared-posting';
    known.url = 'https://jobs.example/shared/one';
    unknown.url = known.url;

    const retired = mergeRetiredCrawlerJobs([known], [unknown], 'canonical');
    expect(retired.jobs).toHaveLength(2);
    expect(retired.collapsed).toBe(0);
    expect(retired.rehomed).toBe(1);
    expect(retired.jobs.map((entry) => entry.canton)).toEqual(['AG', '??']);
    expect(localeRouteKeys(retired.jobs[0])).toContain(routeKey('it', 'shared-route', 'AG'));
    expect(localeRouteKeys(retired.jobs[1])).toContain('unresolved:["it","shared-route"]');

    const overlapping = transferOverlappingJobs([unknown], [known]);
    expect(overlapping.sourceJobs).toEqual([unknown]);
    expect(overlapping.targetJobs).toEqual([known]);
    expect(overlapping.moved).toBe(0);

    const owned = transferOwnedJobs([unknown], [known], 'canonical', () => true);
    expect(owned.sourceJobs).toEqual([unknown]);
    expect(owned.targetJobs).toEqual([known]);
    expect(owned.moved).toBe(0);
  });

  it('keeps unresolved expired-route components separate and reports them apart from cap refusals', () => {
    const first = { ...job('canonical', 'same', 'shared-route'), canton: '??', location: 'Buchs' };
    const second = { ...job('retired', 'same', 'shared-route'), canton: 'XX', location: 'Buchs' };

    const result = mergeRetiredCrawlerArchive([first], [second], 'canonical');
    expect(result.jobs).toHaveLength(2);
    expect(result.routeOwnershipRefused).toBe(1);
    expect(result.capRefused).toBe(0);
    expect(result.jobs.map((entry) => entry.canton)).toEqual(['??', 'XX']);
    expect(result.jobs.every((entry) => [...localeRouteKeys(entry)].every((route) => route.startsWith('unresolved:')))).toBe(true);
  });

  it('keeps a retired archive component split when one locale slug has distinct canton paths', () => {
    const ag = {
      ...job('canonical', 'same', 'shared-route'),
      canton: 'AG',
      slugByLocale: { it: 'shared-route', de: 'shared-anchor' },
    };
    const sg = {
      ...job('retired', 'same', 'shared-route'),
      canton: 'SG',
      slugByLocale: { it: 'shared-route', de: 'shared-anchor' },
    };

    const result = mergeRetiredCrawlerArchive([ag], [sg], 'canonical');
    expect(result.jobs).toHaveLength(2);
    expect(result.routeOwnershipRefused).toBe(1);
    expect(result.capRefused).toBe(0);
    expect(new Set(result.jobs.map((entry) => entry.canton))).toEqual(new Set(['AG', 'SG']));
    expect(result.jobs.flatMap((entry) => [...localeRouteKeys(entry)])).toEqual(
      expect.arrayContaining([
        routeKey('it', 'shared-route', 'AG'),
        routeKey('it', 'shared-route', 'SG'),
      ]),
    );
  });

  it('models the active renderer master mirror even when slugByLocale.it diverges', () => {
    const jobA = { slug: 'legacy-slug', slugByLocale: { it: 'nuovo-slug-a' }, canton: 'ZH', url: 'https://jobs.example.test/a' };
    const jobB = { slug: 'legacy-slug', slugByLocale: { it: 'nuovo-slug-b' }, canton: 'GE', url: 'https://jobs.example.test/b' };

    const sharedRoutes = [...localeRouteKeys(jobA, { expired: false })]
      .filter((route) => localeRouteKeys(jobB, { expired: false }).has(route));
    expect(sharedRoutes).toEqual(['/cerca-lavoro-ticino/legacy-slug']);
  });

  it('still keeps the legacy slug as an it route when slugByLocale.it is absent', () => {
    const legacyOnly = { slug: 'legacy-only-slug', slugByLocale: {}, canton: 'TI', url: 'https://jobs.example.test/legacy' };

    expect(localeRouteKeys(legacyOnly, { expired: false }).has(routeKey('it', 'legacy-only-slug')!)).toBe(true);
  });

  it('keeps locale-route parity when a merged history exceeds a locale cap', () => {
    const canonical = job('canonical', '1', 'canonical-slug');
    canonical.previousSlugs = [];
    canonical.previousSlugsByLocale = {
      it: Array.from({ length: 20 }, (_, index) => `canonical-it-${index}`),
    };
    const removed = job('retired', '1', 'retired-slug');
    removed.slugByLocale = Object.fromEntries(
      ['it', 'en', 'de', 'fr'].map((locale) => [locale, `retired-active-${locale}`]),
    );
    removed.previousSlugs = ['retired-flat-legacy'];
    removed.previousSlugsByLocale = Object.fromEntries(
      ['it', 'en', 'de', 'fr'].map((locale) => [locale, [`retired-history-${locale}`]]),
    );
    const locales = ['it', 'en', 'de', 'fr'];
    const expected = Object.fromEntries(locales.map((locale) => [locale, new Set([
      canonical.slugByLocale[locale],
      ...getPreviousSlugsForLocale(canonical, locale),
      removed.slugByLocale[locale],
      ...getPreviousSlugsForLocale(removed, locale),
    ])]));

    transferSlugHistory(canonical, removed);

    for (const locale of locales) {
      const actual = new Set([
        canonical.slugByLocale[locale],
        ...getPreviousSlugsForLocale(canonical, locale),
      ]);
      expect([...expected[locale]].filter((route) => !actual.has(route))).toEqual([]);
      expect(canonical.previousSlugsByLocale[locale].length).toBeLessThanOrEqual(20);
    }
    expect(canonical.previousSlugs.length).toBeLessThanOrEqual(80);
  });

  it('rehomes alias-only jobs without changing their active slug', () => {
    const result = mergeRetiredCrawlerJobs(
      [job('canonical', '1', 'canonical-slug')],
      [job('retired', '2', 'indexed-retired-slug')],
      'canonical',
    );
    expect(result.rehomed).toBe(1);
    expect(result.jobs[1]).toMatchObject({
      companyKey: 'canonical',
      company: 'canonical',
      slug: 'indexed-retired-slug',
    });
  });

  it('moves shared-board duplicates to the dedicated owner and transfers slugs', () => {
    const broad = job('broad', '1', 'broad-slug');
    const dedicated = job('dedicated', '1', 'dedicated-slug');
    const result = transferOverlappingJobs([broad], [dedicated]);

    expect(result.sourceJobs).toEqual([]);
    expect(result.targetJobs).toHaveLength(1);
    expect(result.targetJobs[0].previousSlugs).toContain('broad-slug');
  });

  it('fails loud instead of merging jobs identified only by slug', () => {
    const weakIdentity = {
      ...job('retired', '1', 'shared-slug'),
      id: '',
      url: '',
    };

    expect(() => mergeRetiredCrawlerJobs([], [weakIdentity], 'canonical'))
      .toThrow('ownership identity reached unsafe slug fallback: shared-slug');
  });

  it('treats a falsy-but-real id (numeric 0) as a valid identity instead of the unsafe slug fallback', () => {
    // Distinct URLs so the url-derived identity branches (checked before
    // `.id` in ownershipIdentity) can't accidentally collapse these two —
    // only a shared `id: 0` should match them.
    const canonical = { ...job('canonical', '1', 'canonical-slug'), id: 0, url: '' };
    const retired = { ...job('retired', '2', 'canonical-slug'), id: 0, url: '' };

    const result = mergeRetiredCrawlerJobs([canonical], [retired], 'canonical');
    expect(result.jobs).toHaveLength(1);
    expect(result.collapsed).toBe(1);
  });

  it('rolls back every captured file when a later mutation fails', () => {
    const root = mkdtempSync(join(tmpdir(), 'crawler-ownership-rollback-'));
    const slicesDir = join(root, 'active');
    mkdirSync(slicesDir, { recursive: true });
    const { retired, canonical } = RETIREMENTS[0];
    const canonicalFile = join(slicesDir, `${canonical}.json`);
    const retiredFile = join(slicesDir, `${retired}.json`);
    const canonicalBefore = `${JSON.stringify([job(canonical, '1', 'canonical-slug')], null, 2)}\n`;
    const retiredBefore = `${JSON.stringify([job(retired, '2', 'retired-slug')], null, 2)}\n`;
    writeFileSync(canonicalFile, canonicalBefore);
    writeFileSync(retiredFile, retiredBefore);

    try {
      expect(() => withFileRollback((capture) => {
        capture(canonicalFile);
        writeFileSync(canonicalFile, 'partially changed\n');
        capture(retiredFile);
        rmSync(retiredFile);
        throw new Error('injected failure after partial persistence');
      })).toThrow('injected failure after partial persistence');

      expect(readFileSync(canonicalFile, 'utf8')).toBe(canonicalBefore);
      expect(readFileSync(retiredFile, 'utf8')).toBe(retiredBefore);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('flags two distinct jobs left owning the same locale route after a RETIREMENTS merge', () => {
    const a = { slug: 'shared-slug', slugByLocale: { it: 'shared-slug', de: 'shared-slug' }, canton: 'TI', url: 'https://jobs.example.test/a' };
    const b = { slug: 'other-slug', slugByLocale: { it: 'other-slug', de: 'shared-slug' }, canton: 'TI', url: 'https://jobs.example.test/b' };

    expect(() => assertNoDuplicateRoutesWithin([a, b], 'canonical merge'))
      .toThrow(`canonical merge: route ${routeKey('de', 'shared-slug')} is owned by more than one job`);
    expect(() => assertNoDuplicateRoutesWithin([a], 'canonical merge')).not.toThrow();
  });

  it('asserts that shared-board transfer leaves no supplier identity in both slices', () => {
    const broad = job('broad', '1', 'broad-slug');
    const dedicated = job('dedicated', '1', 'dedicated-slug');
    const result = transferOverlappingJobs([broad], [dedicated]);

    expect(() => assertNoOverlappingJobs(
      result.sourceJobs,
      result.targetJobs,
      'broad->dedicated',
    )).not.toThrow();
    expect(() => assertNoOverlappingJobs([broad], [dedicated], 'broad->dedicated'))
      .toThrow('broad->dedicated: 1 shared ownership identities remain');
  });

  it('rehomes predicate-owned unique shared-board jobs without changing their route', () => {
    const broad = job('broad', '2', 'indexed-broad-slug');
    const result = transferOwnedJobs(
      [broad],
      [job('dedicated', '1', 'dedicated-slug')],
      'dedicated',
      () => true,
    );

    expect(result.sourceJobs).toEqual([]);
    expect(result.rehomed).toBe(1);
    expect(result.targetJobs[1]).toMatchObject({
      companyKey: 'dedicated',
      company: 'dedicated',
      slug: 'indexed-broad-slug',
    });
  });
});

describe('issue #6797 reconciliation', () => {
  it('registers the SMN umbrella to Obach ownership transfer separately', () => {
    expect(ISSUE_6797_SHARED_BOARD_TRANSFERS).toEqual([expect.objectContaining({
      broad: 'swiss-medical-network',
      dedicated: 'privatklinik-obach',
    })]);
  });

  it('preserves every locale route while collapsing the shared posting', () => {
    const broad = job('swiss-medical-network', '146478439', 'smn-route');
    broad.slugByLocale = { en: 'smn-route-en', it: 'smn-route-it' };
    broad.previousSlugs = [];
    broad.previousSlugsByLocale = {};
    const dedicated = job('privatklinik-obach', '146478439', 'obach-route');
    dedicated.slugByLocale = {
      de: 'obach-route-de',
      en: 'obach-route-en',
      fr: 'obach-route-fr',
      it: 'obach-route-it',
    };

    const before = [broad, dedicated];
    const result = transferOverlappingJobs([broad], [dedicated]);

    expect(result.sourceJobs).toEqual([]);
    expect(result.targetJobs).toHaveLength(1);
    for (const locale of ['it', 'en', 'de', 'fr']) {
      const routes = (jobs: FixtureJob[]) => new Set(jobs.flatMap((entry) => [
        entry.slugByLocale[locale],
        ...(locale === 'it' ? [entry.slug] : []),
        ...getPreviousSlugsForLocale(entry, locale),
      ].filter(Boolean)));
      const beforeRoutes = routes(before);
      const afterRoutes = routes(result.targetJobs as FixtureJob[]);
      expect([...beforeRoutes].filter((route) => !afterRoutes.has(route))).toEqual([]);
    }
    expect(result.targetJobs[0].slugByLocale).toEqual(dedicated.slugByLocale);
  });

  it('keeps former SMN locale routes bridged by the Obach owner after board transfer', () => {
    const formerSlug = 'ausbildung-dipl-pflegefachperson-hf-swiss-medical-network';
    const broad = job('swiss-medical-network', 'fixture-witness', formerSlug);
    broad.slugByLocale = { en: formerSlug, it: formerSlug };
    broad.previousSlugs = [];
    broad.previousSlugsByLocale = {};
    const dedicated = job('privatklinik-obach', 'fixture-witness', 'obach-current-role');
    dedicated.slugByLocale = {
      de: 'obach-current-role-de',
      en: 'obach-current-role-en',
      fr: 'obach-current-role-fr',
      it: 'obach-current-role-it',
    };

    const result = transferOverlappingJobs([broad], [dedicated]);
    expect(result.sourceJobs).toEqual([]);
    expect(result.targetJobs).toHaveLength(1);
    const owner = result.targetJobs[0];
    expect(getPreviousSlugsForLocale(owner, 'en')).toContain(formerSlug);
    expect(getPreviousSlugsForLocale(owner, 'it')).toContain(formerSlug);

    const activeClaims = jobDetailOwnershipRouteClaimsFor(owner, { expired: false })
      .filter((claim) => claim.slug === formerSlug && claim.resolved);
    const expired = buildExpiredEntry(owner);
    preserveActiveRouteOwnersInExpiredEntry(expired, owner);
    const expiredClaims = jobDetailOwnershipRouteClaimsFor(expired, { expired: true });
    expect(activeClaims.map(({ locale }) => locale).sort()).toEqual(['de', 'en', 'fr', 'it']);
    for (const claim of activeClaims) {
      expect(expiredClaims.some((archived) => archived.resolved && archived.path === claim.path)).toBe(true);
    }
  });
});
