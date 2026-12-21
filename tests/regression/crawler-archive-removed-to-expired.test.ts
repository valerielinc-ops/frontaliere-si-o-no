/**
 * Regression: when a dedicated crawler refetches and a previously-known job
 * is no longer in the upstream ATS, the drop must be captured into
 * `data/jobs/expired/by-crawler/<crawler>.json` instead of being lost.
 *
 * Without this, `mergePreserveLocaleData` (iterates only freshJobs) silently
 * drops the entry, the next deploy stops emitting the static detail page,
 * and Google-indexed URLs (plus their previousSlugs bridges) return 404
 * instead of rendering JobExpiredView.
 *
 * The UPD crawler hit this on 2026-05-27 when job `upd-c1ad47e6563e`
 * (psychology-assistant) vanished from the Umantis source between runs —
 * `data/jobs/expired/by-crawler/upd.json` never existed because the
 * crawler-template pipeline lacked an archival step.
 */

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  expiredArchiveRouteSweepTasks,
  resolveArchiveRouteCanton,
  resolveExpiredCanonicalRouteForEmission,
} from '../../build-plugins/shared/expiredArchiveRoute';
import {
  ExpiredArchiveOwnerIndex,
  ExpiredSliceOverflow,
} from '../../build-plugins/shared/expiredSliceOverflow';
import type { ExpiredArchiveRecordWithIdentity } from '../../build-plugins/shared/expiredArchiveOwner';
import {
  archiveFilteredJobsToSlices,
  archiveRemovedJobsToSlice,
  buildExpiredEntry,
  localeRouteKeys,
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore — .mjs has no type declarations
} from '../../scripts/lib/expired-jobs-archive.mjs';
import { duplicateExpiredRouteKeys } from '../../scripts/backfill-expired-from-history.mjs';

function makeTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'expired-archive-'));
}

const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();

function readSlice(dir: string, crawlerKey: string): unknown[] {
  const p = path.join(dir, `${crawlerKey}.json`);
  if (!fs.existsSync(p)) return [];
  return JSON.parse(fs.readFileSync(p, 'utf-8'));
}

const removedUpdJob = {
  id: 'upd-c1ad47e6563e',
  slug: 'assistente-psicologa-assistente-psicologo-o-psicologa-specializzata-psicologo-specializzato-universitare-psychiatrische',
  title: 'Assistenzpsychologin / Assistenzpsychologe oder Fachpsychologin / Fachpsychologe',
  titleByLocale: {
    it: 'Assistente Psicologa / Assistente Psicologo',
    en: 'Psychology Assistant / Specialized Psychologist',
    de: 'Assistenzpsychologin / Assistenzpsychologe',
    fr: 'Psychologue assistant·e',
  },
  company: 'Universitäre Psychiatrische Dienste Bern (UPD)',
  companyKey: 'upd',
  location: 'Bern',
  addressLocality: 'Bern',
  canton: 'BE',
  postalCode: '3000',
  slugByLocale: {
    it: 'assistente-psicologa-assistente-psicologo-o-psicologa-specializzata-psicologo-specializzato-universitare-psychiatrische',
    en: 'psychology-assistant-specialized-psychologist-assistant-universitare-psychiatrische-dienste-bern-upd-bern',
    de: 'assistenzpsychologin-assistenzpsychologe-oder-fachpsychologin-fachpsychologe-upd-bern',
    fr: 'psychologue-assistant-e-ou-psychologue-specialise-e-universitare-psychiatrische-dienste-bern-upd-bern',
  },
  descriptionByLocale: {
    it: 'Lorem ipsum '.repeat(40),
    en: 'Lorem ipsum '.repeat(40),
    de: 'Lorem ipsum '.repeat(40),
    fr: 'Lorem ipsum '.repeat(40),
  },
  previousSlugs: [
    'assistenzpsychologin-assistenzpsychologe-oder-fachpsychologin-fachpsychologe-upd-bern',
    'psicologo-a-assistente-o-a-psicologo-a-specializzato-a-universitare-psychiatrische-dienste-bern-upd-bern',
  ],
  previousSlugsByLocale: {
    en: ['assistant-psychologist-or-specialist-psychologist-universitare-psychiatrische-dienste-bern-upd-bern'],
  },
  sector: 'Sanità / Ospedali',
  salaryMin: 49500,
  salaryMax: 75000,
  currency: 'CHF',
};

const removedCoopWilJob = {
  id: 'company-lj8qh6',
  slug: 'metzger-in-fleischfachfrau-fleischfachmann-coop-wil',
  title: 'Metzger:in (Fleischfachfrau / Fleischfachmann)',
  company: 'Coop Genossenschaft',
  companyKey: 'coop-ticino',
  location: 'Turgovia',
  canton: 'TG',
  slugByLocale: {
    it: 'macellaio-specialista-di-carne-specialista-di-carne-coop-genossenschaft-turgovia',
    en: 'butcher-meat-specialist-coop-wil-lj8qh6',
    de: 'metzger-in-fleischfachfrau-fleischfachmann-coop-san-gallo',
    fr: 'boucher-specialiste-de-la-viande-coop-wil-lj8qh6',
  },
  previousSlugs: [
    'metzger-in-fleischfachfrau-fleischfachmann-coop-wil-lj8qh6',
    'metzger-in-fleischfachfrau-fleischfachmann-coop-genossenschaft-turgovia',
  ],
  previousSlugsByLocale: {
    it: ['metzger-in-fleischfachfrau-fleischfachmann-coop-wil-lj8qh6'],
    en: ['metzger-in-fleischfachfrau-fleischfachmann-coop-wil-lj8qh6'],
    de: [
      'metzger-in-fleischfachfrau-fleischfachmann-coop-wil-lj8qh6',
      'metzger-in-fleischfachfrau-fleischfachmann-coop-genossenschaft-turgovia',
    ],
    fr: ['metzger-in-fleischfachfrau-fleischfachmann-coop-wil-lj8qh6'],
  },
  url: 'https://jobs.coopjobs.ch/offene-stellen/metzger-in-fleischfachfrau-fleischfachmann/f71df465-0a75-4522-aaf6-290708653fb0',
};

describe('archiveRemovedJobsToSlice', () => {
  it('keeps the exact Turgovia owner and legacy-TI mirror when archiving a Swiss-gate Coop Wil drop', () => {
    const dir = makeTmpDir();
    const result = archiveFilteredJobsToSlices([
      { job: removedCoopWilJob, reason: 'unknown locality' },
    ], { dir });

    expect(result).toEqual({ added: 1, skipped: 0, byCrawler: { 'coop-ticino': 1 } });
    const entries = readSlice(dir, 'coop-ticino') as Array<Record<string, unknown>>;
    const entry = entries.find((candidate) => candidate.slug === removedCoopWilJob.slug);
    expect(entry).toBeDefined();
    expect(entry?.routeOwners).toEqual(expect.arrayContaining([
      {
        locale: 'it',
        slug: removedCoopWilJob.slug,
        path: '/cerca-lavoro-turgovia/metzger-in-fleischfachfrau-fleischfachmann-coop-wil',
        canton: 'TG',
      },
      {
        locale: 'it',
        slug: removedCoopWilJob.slug,
        path: '/cerca-lavoro-ticino/metzger-in-fleischfachfrau-fleischfachmann-coop-wil',
        canton: 'TI',
      },
    ]));
    const archived = entry as Record<string, unknown>;
    const canonicalPath = '/cerca-lavoro-turgovia/metzger-in-fleischfachfrau-fleischfachmann-coop-wil/';
    const mirrorPath = '/cerca-lavoro-ticino/metzger-in-fleischfachfrau-fleischfachmann-coop-wil/';
    expect(resolveExpiredCanonicalRouteForEmission(archived, 'it', removedCoopWilJob.slug)).toEqual({
      kind: 'resolved',
      locale: 'it',
      slug: removedCoopWilJob.slug,
      path: canonicalPath,
      canton: 'TG',
    });
    expect(resolveArchiveRouteCanton(archived, 'it', removedCoopWilJob.slug, canonicalPath)).toBe('TG');
    expect(resolveArchiveRouteCanton(archived, 'it', removedCoopWilJob.slug, mirrorPath)).toBe('TI');
    expect(duplicateExpiredRouteKeys([archived])).toEqual([]);

    const samePathSlug = 'coop-wil-direct-canonical-route';
    const samePath = `/cerca-lavoro-turgovia/${samePathSlug}`;
    const samePathArchive = {
      slug: samePathSlug,
      slugByLocale: { it: samePathSlug },
      title: 'Coop Wil direct canonical route',
      location: 'Turgovia',
      canton: 'TG',
      routeOwners: [{ locale: 'it', slug: samePathSlug, path: samePath, canton: 'TG' }],
    };
    expect(resolveExpiredCanonicalRouteForEmission(samePathArchive, 'it', samePathSlug)).toEqual({
      kind: 'resolved',
      locale: 'it',
      slug: samePathSlug,
      path: `${samePath}/`,
      canton: 'TG',
    });
    expect(duplicateExpiredRouteKeys([samePathArchive])).toEqual([]);

    const ownerIndex = new ExpiredArchiveOwnerIndex<ExpiredArchiveRecordWithIdentity>(
      new Map<string, ExpiredArchiveRecordWithIdentity>(),
      new ExpiredSliceOverflow<ExpiredArchiveRecordWithIdentity>(),
      (slug) => slug === removedCoopWilJob.slug,
    );
    ownerIndex.add([archived as unknown as ExpiredArchiveRecordWithIdentity], 10, () => 1);
    const exactRoutes = ownerIndex.pathScopedRoutes(removedCoopWilJob.slug)
      .filter((route) => route.locale === 'it');
    expect(exactRoutes.map((route) => route.path)).toEqual(expect.arrayContaining([
      canonicalPath.replace(/^\/+|\/+$/g, ''),
      mirrorPath.replace(/^\/+|\/+$/g, ''),
    ]));
    expect(exactRoutes).toHaveLength(2);
    const routeTasks = expiredArchiveRouteSweepTasks(removedCoopWilJob.slug, exactRoutes.map((claim) => ({
      locale: claim.locale,
      path: claim.path,
      job: archived,
    })));
    expect(routeTasks).toHaveLength(2);
    expect(routeTasks.map((task) => `${task.routePaths.it}/`)).toEqual(
      expect.arrayContaining([canonicalPath, mirrorPath]),
    );

    const ambiguousArchive = {
      ...archived,
      routeOwners: [
        ...(archived.routeOwners as Array<Record<string, unknown>>),
        {
          locale: 'it',
          slug: removedCoopWilJob.slug,
          path: canonicalPath.replace(/\/$/, ''),
          canton: 'AG',
        },
      ],
    };
    expect(resolveExpiredCanonicalRouteForEmission(ambiguousArchive, 'it', removedCoopWilJob.slug))
      .toEqual({ kind: 'unknown' });
    expect(resolveArchiveRouteCanton(
      archived,
      'it',
      removedCoopWilJob.slug,
      '/cerca-lavoro-turgovia/different-posting/',
    )).toBeUndefined();

    const routes = localeRouteKeys(archived, { expired: true });
    expect(routes.has(canonicalPath.replace(/\/$/, ''))).toBe(true);
    expect(routes.has(mirrorPath.replace(/\/$/, ''))).toBe(true);
  });

  it('writes a new slice file when no prior archive exists', () => {
    const dir = makeTmpDir();
    const added = archiveRemovedJobsToSlice([removedUpdJob], 'upd', { dir });
    expect(added).toBe(1);

    const slice = readSlice(dir, 'upd') as Array<Record<string, unknown>>;
    expect(slice).toHaveLength(1);
    const [primary] = slice;
    expect(primary.slug).toBe(removedUpdJob.slug);
    expect(primary.slugByLocale).toEqual(removedUpdJob.slugByLocale);
    expect(primary.previousSlugs).toEqual(removedUpdJob.previousSlugs);
    expect(primary.previousSlugsByLocale).toEqual(removedUpdJob.previousSlugsByLocale);
    expect(typeof primary.expiredAt).toBe('string');
    const legacyTiMirror = `/cerca-lavoro-ticino/${removedUpdJob.slug}`;
    expect(primary).toMatchObject({ canton: 'BE' });
    expect(primary.routeOwners).toEqual([
      { locale: 'it', slug: removedUpdJob.slug, path: legacyTiMirror, canton: 'TI' },
      { locale: 'en', slug: removedUpdJob.slug, path: `/en/find-jobs-bern/${removedUpdJob.slug}`, canton: 'BE' },
      { locale: 'de', slug: removedUpdJob.slug, path: `/de/jobs-in-bern/${removedUpdJob.slug}`, canton: 'BE' },
      { locale: 'fr', slug: removedUpdJob.slug, path: `/fr/trouver-emploi-berne/${removedUpdJob.slug}`, canton: 'BE' },
    ]);
    expect(localeRouteKeys(primary, { expired: true }).has(legacyTiMirror)).toBe(true);
  });

  it('merges with existing entries instead of overwriting', () => {
    const dir = makeTmpDir();
    // Seed: prior expired entry from a different upstream removal
    const prior = {
      slug: 'old-removed-job',
      title: 'Old Job',
      company: 'UPD',
      slugByLocale: { it: 'old-removed-job' },
      expiredAt: '2026-05-01T00:00:00.000Z',
    };
    fs.writeFileSync(path.join(dir, 'upd.json'), JSON.stringify([prior], null, 2) + '\n');

    archiveRemovedJobsToSlice([removedUpdJob], 'upd', { dir });
    const slice = readSlice(dir, 'upd') as Array<Record<string, unknown>>;
    expect(slice).toHaveLength(2);
    const slugs = slice.map((e) => e.slug).sort();
    expect(slugs).toContain('old-removed-job');
    expect(slugs.filter((slug) => slug === removedUpdJob.slug)).toHaveLength(1);
  });

  it('keeps the most-recently-expired entry when a slug is re-archived', () => {
    const dir = makeTmpDir();
    archiveRemovedJobsToSlice([removedUpdJob], 'upd', { dir });
    const first = readSlice(dir, 'upd') as Array<Record<string, unknown>>;
    const firstExpiredAt = first[0].expiredAt as string;

    // Pause a hair to guarantee a later ISO timestamp on the second archive
    const after = new Date(Date.now() + 5).toISOString();
    archiveRemovedJobsToSlice(
      [{ ...removedUpdJob, _bumpExpiredAt: after }],
      'upd',
      { dir },
    );
    const second = readSlice(dir, 'upd') as Array<Record<string, unknown>>;
    expect(second).toHaveLength(1);
    expect(Date.parse(second[0].expiredAt as string)).toBeGreaterThanOrEqual(Date.parse(firstExpiredAt));
  });

  it('skips jobs without a slug (no static page to land on)', () => {
    const dir = makeTmpDir();
    const noSlug = { ...removedUpdJob, slug: undefined };
    const added = archiveRemovedJobsToSlice([noSlug as never], 'upd', { dir });
    expect(added).toBe(0);
    expect(fs.existsSync(path.join(dir, 'upd.json'))).toBe(false);
  });

  it('is a no-op when removedJobs is empty', () => {
    const dir = makeTmpDir();
    expect(archiveRemovedJobsToSlice([], 'upd', { dir })).toBe(0);
    expect(fs.existsSync(path.join(dir, 'upd.json'))).toBe(false);
  });

  it('repairs an existing archive when removedJobs is empty', () => {
    const dir = makeTmpDir();
    const leakedTitle = `Interpr${String.fromCharCode(92)}u00e8te communautaire`;
    fs.writeFileSync(
      path.join(dir, 'upd.json'),
      JSON.stringify([{
        slug: 'legacy-title',
        title: leakedTitle,
        titleByLocale: { fr: leakedTitle },
        expiredAt: '2026-05-01T00:00:00.000Z',
      }]) + '\n',
    );

    expect(archiveRemovedJobsToSlice([], 'upd', { dir })).toBe(0);
    const [repaired] = readSlice(dir, 'upd') as Array<Record<string, unknown>>;
    expect(repaired.title).toBe('Interprète communautaire');
    expect(repaired.titleByLocale).toEqual({ fr: 'Interprète communautaire' });
  });

  it('refuses to run without a crawlerKey', () => {
    const dir = makeTmpDir();
    expect(archiveRemovedJobsToSlice([removedUpdJob], '', { dir })).toBe(0);
  });

  it('sorts the on-disk archive by expiredAt descending', () => {
    const dir = makeTmpDir();
    const older = {
      ...removedUpdJob,
      id: 'upd-older-crawler-posting',
      url: 'https://jobs.example.invalid/job/older-upd-posting',
      sourceIdentity: 'url:https://jobs.example.invalid/job/older-upd-posting',
      slug: 'older-complete-job',
      slugByLocale: { it: 'older-complete-job' },
      previousSlugs: [],
      previousSlugsByLocale: {},
      expiredAt: daysAgo(2),
    };
    fs.writeFileSync(
      path.join(dir, 'upd.json'),
      JSON.stringify(
        [
          { slug: 'older-removed-job', expiredAt: '2026-04-01T00:00:00.000Z' },
          older,
        ],
        null,
        2,
      ) + '\n',
    );
    archiveRemovedJobsToSlice([removedUpdJob], 'upd', { dir });
    const slice = readSlice(dir, 'upd') as Array<Record<string, string>>;
    expect(slice[0].slug).toBe(removedUpdJob.slug); // newer first
    expect(slice.find((entry) => entry.slug === 'older-removed-job')).toBeTruthy();
    expect(slice).toHaveLength(3);
  });
});

describe('buildExpiredEntry', () => {
  it('preserves locale-aware slug + previousSlugs for cross-locale bridges', () => {
    const entry = buildExpiredEntry(removedUpdJob);
    expect(entry.slug).toBe(removedUpdJob.slug);
    expect(entry.slugByLocale).toEqual(removedUpdJob.slugByLocale);
    expect(entry.id).toBe(removedUpdJob.id);
    expect(entry.previousSlugs).toEqual(removedUpdJob.previousSlugs);
    expect(entry.previousSlugsByLocale).toEqual(removedUpdJob.previousSlugsByLocale);
    expect(entry.descriptionByLocale).toEqual(removedUpdJob.descriptionByLocale);
    expect(entry.salaryMin).toBe(removedUpdJob.salaryMin);
    expect(entry.salaryMax).toBe(removedUpdJob.salaryMax);
    expect(typeof entry.expiredAt).toBe('string');
  });

  it('strips empty optional fields', () => {
    const entry = buildExpiredEntry({
      slug: 'x',
      title: 'X',
      company: 'X',
      location: 'X',
    });
    expect(entry).not.toHaveProperty('postalCode');
    expect(entry).not.toHaveProperty('streetAddress');
    expect(entry).not.toHaveProperty('salaryMin');
    expect(entry).not.toHaveProperty('salaryMax');
    expect(entry).not.toHaveProperty('dedupArchive');
  });
});
