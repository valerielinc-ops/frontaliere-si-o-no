import { readJsonFile } from '../scripts/lib/read-large-json.mjs';
import {
  aggregateProfessionJobs,
  aggregateProfessionJobsByCity,
  _resetProfessionJobsAggregateCache,
} from '../build-plugins/professionJobsAggregate';
import { aggregateNursingJobs, _resetNursingJobsAggregateCache } from '../build-plugins/nursingJobsAggregate';
import { aggregateCityJobs, _resetCityJobsAggregateCache } from '../build-plugins/cityJobsAggregate';
import { aggregateCareerLandings, _resetCareerJobsAggregateCache } from '../build-plugins/careerJobsAggregate';
import { aggregateHealthFacilityJobs, _resetHealthFacilityJobsAggregateCache } from '../build-plugins/healthFacilitiesJobsAggregate';
import { HEALTH_FACILITIES } from '../build-plugins/healthFacilitiesData';
import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, cpSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { JSDOM } from 'jsdom';
import {
  buildCompanyCityStats,
  generateWeeklyEmployerPages,
  renderCompanyCityPage,
  weeklyEmployersPlugin,
} from '../build-plugins/weeklyEmployersPlugin';
import { buildCompanyCityCurrentPath, canonicalCompanySlug } from '../build-plugins/weeklyEmployersData';
import { jobSectorPagesPlugin } from '../build-plugins/jobSectorPagesPlugin';
import { filterMatchingJobs } from '../build-plugins/orphanQueryData';
import {
  buildSectorHubPath,
  countSectorJobsByLocale,
  filterSectorJobs,
} from '../build-plugins/jobSectorLanding';
import {
  isActiveJobDetailLocaleRouteOwner,
  selectActiveJobDetailInventoryWithRouteOwners,
} from '../build-plugins/shared/activeJobDetailInventory.mjs';
import { resolveJobCanton } from '../build-plugins/shared/cantonSection';

const locales = ['it', 'en', 'de', 'fr'] as const;
const yesterday = new Date(Date.now() - 86400000).toISOString();
const future = new Date(Date.now() + 7 * 86400000).toISOString();
const daysAgo = (days: number): string => new Date(Date.now() - days * 86400000).toISOString();
const description = 'Assistenza infermieristica ai pazienti nel reparto clinico. '.repeat(14);
const jobs = Array.from({ length: 36 }, (_, i) => ({
  id: `date-sibling-${i}`, slug: `date-sibling-${i}`, title: 'Infermiere diplomato',
  titleByLocale: Object.fromEntries(locales.map((locale) => [locale, 'Infermiere diplomato'])),
  description, descriptionByLocale: Object.fromEntries(locales.map((locale) => [locale, description])),
  company: 'Example SA', companyKey: 'example-sa', location: 'Lugano', addressLocality: 'Lugano', canton: 'TI',
  postingDateSource: i < 15 ? 'unknown' : i < 30 ? 'reported' : undefined,
  // Five explicitly reported future dates must not become eligible by falling
  // back to the valid observation or by choosing a date-only build bound.
  datePosted: i >= 15 && i < 20 ? future : i >= 30 ? new Date(Date.now() - 3600000).toISOString() : yesterday,
  postedDate: i >= 15 && i < 20 ? future : i >= 30 ? new Date(Date.now() - 3600000).toISOString() : yesterday,
  firstSeenAt: yesterday,
}));

function routeCollisionJobs() {
  const routeSlug = 'infermiere-example-sa-lugano';
  const makeRouteJob = (id: string, title: string, age: number, canton = 'TI', location = 'Lugano') => ({
    id,
    slug: routeSlug,
    title,
    titleByLocale: Object.fromEntries(locales.map((locale) => [locale, title])),
    description,
    descriptionByLocale: Object.fromEntries(locales.map((locale) => [locale, description])),
    company: 'Example SA',
    companyKey: 'example-sa',
    location,
    addressLocality: location,
    canton,
    postingDateSource: 'reported',
    datePosted: daysAgo(age),
    postedDate: daysAgo(age),
    firstSeenAt: daysAgo(age),
  });
  return [
    makeRouteJob('route-loser', 'Infermiere annuncio precedente', 8),
    makeRouteJob('route-winner', 'Infermiere annuncio attivo', 1),
    { ...makeRouteJob('route-extra-one', 'Infermiere seconda offerta', 2), slug: 'infermiere-example-sa-lugano-2' },
    { ...makeRouteJob('route-extra-two', 'Infermiere terza offerta', 3), slug: 'infermiere-example-sa-lugano-3' },
    {
      ...makeRouteJob('de-route-loser', 'Infermiere rotta tedesca precedente', 8),
      slug: 'infermiere-example-sa-lugano-de-loser',
      slugByLocale: { de: 'infermiere-example-sa-lugano-de-shared' },
    },
    {
      ...makeRouteJob('de-route-winner', 'Infermiere rotta tedesca attiva', 1),
      slug: 'infermiere-example-sa-lugano-de-winner',
      slugByLocale: { de: 'infermiere-example-sa-lugano-de-shared' },
    },
    makeRouteJob('cross-canton-id', 'Infermiere sede Ticino', 8),
    {
      ...makeRouteJob('cross-canton-id', 'Infermiere sede Zürich', 1, 'ZH', 'Zürich'),
      slug: 'infermiere-example-sa-zurich',
    },
  ];
}

function temporaryRoot() {
  const root = mkdtempSync(join(tmpdir(), 'date-provenance-siblings-'));
  mkdirSync(join(root, 'data'), { recursive: true });
  writeFileSync(join(root, 'data/jobs.json'), JSON.stringify(jobs));
  return root;
}

describe('publication provenance through remaining listing consumers', () => {
  it('selects a newer stable-ID winner across the assembled dataset and crawler slices', async () => {
    const root = temporaryRoot();
    const descriptions = Object.fromEntries(locales.map((locale) => [locale, description]));
    const olderTi = Array.from({ length: 3 }, (_, index) => ({
      id: `cross-slice-${index}`,
      slug: `stale-ti-${index}`,
      title: `Stale TI listing ${index}`,
      titleByLocale: Object.fromEntries(locales.map((locale) => [locale, `Stale TI listing ${index}`])),
      company: 'Example SA',
      companyKey: 'example-sa',
      canton: 'TI',
      location: 'Lugano',
      addressLocality: 'Lugano',
      sourceLang: 'it',
      description,
      descriptionByLocale: descriptions,
      datePosted: daysAgo(8),
      firstSeenAt: daysAgo(8),
    }));
    const newerZh = olderTi.map((job, index) => ({
      ...job,
      slug: `current-zh-${index}`,
      title: `Current ZH listing ${index}`,
      titleByLocale: Object.fromEntries(locales.map((locale) => [locale, `Current ZH listing ${index}`])),
      canton: 'ZH',
      location: 'Zürich',
      addressLocality: 'Zürich',
      datePosted: daysAgo(1),
      firstSeenAt: daysAgo(1),
    }));
    try {
      mkdirSync(join(root, 'data/jobs/by-crawler'), { recursive: true });
      writeFileSync(join(root, 'data/jobs.json'), JSON.stringify(olderTi));
      writeFileSync(join(root, 'data/jobs/by-crawler/example.json'), JSON.stringify(newerZh));
      const hook = weeklyEmployersPlugin(root).closeBundle;
      expect(typeof hook).toBe('function');
      await (hook as () => Promise<void>)();

      const companySlug = canonicalCompanySlug('Example SA', 'example-sa');
      const staleTiPath = join(
        root,
        'dist',
        buildCompanyCityCurrentPath('it', 'lugano', companySlug).slice(1),
        'index.html',
      );
      expect(existsSync(staleTiPath)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('uses the active detail route winner for sector counts, cards, and ItemList', async () => {
    const root = temporaryRoot();
    const candidates = routeCollisionJobs();
    writeFileSync(join(root, 'data/jobs.json'), JSON.stringify(candidates));
    try {
      const selection = selectActiveJobDetailInventoryWithRouteOwners(candidates, resolveJobCanton);
      const tiJobs = selection.jobs.filter((job) => resolveJobCanton(job) === 'TI');
      const isOwnedRoute = (job: typeof tiJobs[number], locale: (typeof locales)[number]) =>
        isActiveJobDetailLocaleRouteOwner(job, locale, resolveJobCanton, selection.routeOwners);
      const counts = countSectorJobsByLocale(tiJobs, isOwnedRoute);
      const matching = filterSectorJobs(tiJobs, 'infermieri', 'it', 50, isOwnedRoute);
      expect(counts.it.infermieri).toBe(5);
      expect(counts.de.infermieri).toBe(4);
      expect(matching.map((job) => job.id)).toEqual(expect.arrayContaining([
        'route-winner',
        'route-extra-one',
        'route-extra-two',
        'de-route-loser',
        'de-route-winner',
      ]));
      expect(matching).toHaveLength(5);

      const hook = jobSectorPagesPlugin(root).closeBundle;
      expect(typeof hook).toBe('function');
      await (hook as () => Promise<void>)();
      const html = readFileSync(join(root, 'dist', buildSectorHubPath('it', 'infermieri'), 'index.html'), 'utf8');
      const document = new JSDOM(html).window.document;
      expect(html).toContain('data-sector-inventory-count="5"');
      const articleText = [...document.querySelectorAll('article')].map((article) => article.textContent || '').join(' ');
      expect(articleText).toContain('Infermiere annuncio attivo');
      expect(articleText).not.toContain('Infermiere annuncio precedente');
      const schemas = [...document.querySelectorAll('script[type="application/ld+json"]')]
        .map((script) => JSON.parse(script.textContent || '{}'));
      const itemList = schemas.find((schema) => schema['@type'] === 'ItemList');
      expect(itemList?.numberOfItems).toBe(5);
      expect(itemList?.itemListElement.map((item: { url: string }) => item.url)).toEqual(expect.arrayContaining([
        expect.stringContaining('/infermiere-example-sa-lugano/'),
        expect.stringContaining('/infermiere-example-sa-lugano-2/'),
        expect.stringContaining('/infermiere-example-sa-lugano-3/'),
      ]));
      const deHtml = readFileSync(join(root, 'dist', buildSectorHubPath('de', 'infermieri'), 'index.html'), 'utf8');
      const deDocument = new JSDOM(deHtml).window.document;
      expect(deHtml).toContain('data-sector-inventory-count="4"');
      const deArticleText = [...deDocument.querySelectorAll('article')]
        .map((article) => article.textContent || '').join(' ');
      expect(deArticleText).toContain('Infermiere rotta tedesca attiva');
      expect(deArticleText).not.toContain('Infermiere rotta tedesca precedente');
      const deSchemas = [...deDocument.querySelectorAll('script[type="application/ld+json"]')]
        .map((script) => JSON.parse(script.textContent || '{}'));
      const deItemList = deSchemas.find((schema) => schema['@type'] === 'ItemList');
      expect(deItemList?.numberOfItems).toBe(4);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('uses exact active detail route ownership for weekly cards and ItemList', () => {
    const root = temporaryRoot();
    const candidates = routeCollisionJobs();
    writeFileSync(join(root, 'data/jobs.json'), JSON.stringify(candidates));
    try {
      const pages = generateWeeklyEmployerPages({
        rootDir: root,
        jobs: candidates,
        snapshots: [],
        today: new Date('2026-12-19T12:00:00.000Z'),
        enableAutoStubs: false,
      });
      const itPage = pages.find((page) => page.path === buildCompanyCityCurrentPath('it', 'lugano', 'example-sa'));
      const dePage = pages.find((page) => page.path === buildCompanyCityCurrentPath('de', 'lugano', 'example-sa'));
      expect(itPage).toBeDefined();
      expect(dePage).toBeDefined();

      const itDocument = new JSDOM(itPage!.html).window.document;
      const deDocument = new JSDOM(dePage!.html).window.document;
      const readItemListCount = (document: Document): number | undefined => {
        const itemList = [...document.querySelectorAll('script[type="application/ld+json"]')]
          .map((script) => JSON.parse(script.textContent || '{}'))
          .find((schema) => schema['@type'] === 'ItemList');
        return itemList?.numberOfItems;
      };
      expect(readItemListCount(itDocument)).toBe(5);
      expect(readItemListCount(deDocument)).toBe(4);
      const deArticleText = [...deDocument.querySelectorAll('article')]
        .map((article) => article.textContent || '').join(' ');
      expect(deArticleText).toContain('Infermiere rotta tedesca attiva');
      expect(deArticleText).not.toContain('Infermiere rotta tedesca precedente');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps unknown publication out of fresh counts and featured ordering in all five aggregate families', () => {
    const root = temporaryRoot();
    const facility = HEALTH_FACILITIES.find((item) => item.companyKeys.length > 0)!;
    expect(facility).toBeDefined();
    const activeRecords = jobs.map((job) => ({ ...job, companyKey: facility.companyKeys[0], employmentType: 'INTERN' }));
    const retiredUrl = 'https://www.air-zermatt.ch/de/service/offene-stellen/rettungssanitaeterin-mit-anteil-flugbetrieb-100-571';
    const records = [
      { ...activeRecords[0], expiredAt: 'expired-by-archive' },
      { ...activeRecords[0], sourceUrl: retiredUrl },
      ...activeRecords,
      { ...activeRecords[0], slug: 'duplicate-live-route' },
    ];
    writeFileSync(join(root, 'data/jobs.json'), JSON.stringify(records));
    try {
      const now = Date.now();
      const snapshots = [
        aggregateProfessionJobs(root, now).infermiere,
        aggregateNursingJobs(root, now).nurses,
        aggregateCityJobs(root, 'lugano', now),
        aggregateCareerLandings(root, now)['stage-lugano'],
        aggregateHealthFacilityJobs(root, now).get(facility.slug)!,
      ];
      for (const snapshot of snapshots) {
        expect(snapshot.liveCount).toBe(36);
        expect(snapshot.fresh30Count).toBe(10);
        expect(snapshot.featured.slice(0, 3).map((job) => job.id)).toEqual(['date-sibling-20', 'date-sibling-21', 'date-sibling-22']);
      }
    } finally {
      _resetProfessionJobsAggregateCache();
      _resetNursingJobsAggregateCache();
      _resetCityJobsAggregateCache();
      _resetCareerJobsAggregateCache();
      _resetHealthFacilityJobsAggregateCache();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('chooses a stable-ID winner nationally before applying TI and city scopes', () => {
    const root = temporaryRoot();
    const olderTi = {
      ...jobs[0],
      id: 'cross-canton-shared-posting',
      slug: 'older-ti-intern-route',
      title: 'Stage infermiere',
      employmentType: 'INTERN',
      canton: 'TI',
      location: 'Lugano',
      addressLocality: 'Lugano',
      datePosted: daysAgo(8),
      postedDate: daysAgo(8),
    };
    const newerZh = {
      ...olderTi,
      slug: 'newer-zh-intern-route',
      canton: 'ZH',
      location: 'Zürich',
      addressLocality: 'Zürich',
      datePosted: daysAgo(1),
      postedDate: daysAgo(1),
    };
    writeFileSync(join(root, 'data/jobs.json'), JSON.stringify([olderTi, newerZh]));

    try {
      const now = Date.now();
      expect(aggregateProfessionJobs(root, now).infermiere.liveCount).toBe(0);
      // A pair with no listing is absent.
      expect(aggregateProfessionJobsByCity(root, now).lugano).toBeUndefined();
      expect(aggregateNursingJobs(root, now).nurses.liveCount).toBe(0);
      expect(aggregateCityJobs(root, 'lugano', now).liveCount).toBe(0);
      expect(aggregateCareerLandings(root, now)['stage-lugano'].liveCount).toBe(0);
    } finally {
      _resetProfessionJobsAggregateCache();
      _resetNursingJobsAggregateCache();
      _resetCityJobsAggregateCache();
      _resetCareerJobsAggregateCache();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(locales)('preserves explicit provenance through weekly aggregation and %s cards', (locale) => {
    const stats = buildCompanyCityStats({ city: 'lugano', companySlug: 'example-sa', employerKey: 'example-sa', locale, jobs, limitJobs: 100 });
    expect(stats).not.toBeNull();
    expect(stats!.activeJobs).toHaveLength(36);
    expect(stats!.activeJobs.filter((job) => job.postedDate)).toHaveLength(10);
    const html = renderCompanyCityPage({ locale, city: 'lugano', companySlug: 'example-sa', variant: 'current', weekNum: 1, year: new Date().getUTCFullYear(), stats: stats!, hasHistoricalDelta: false, canonicalPath: '/aziende-che-assumono/lugano/example-sa/settimana-corrente/', today: new Date(), indexable: true });
    const document = new JSDOM(html).window.document;
    // The aggregate keeps source publication evidence on `postedDate`, while
    // the card renderer may display firstSeenAt for the 26 unknown records.
    expect(document.querySelectorAll('[data-posted]')).toHaveLength(36);
    for (const badge of document.querySelectorAll('[data-posted]')) expect(badge.getAttribute('data-posted')).toBe(yesterday.slice(0, 10));
  });

  it('does not let unknown or future dates displace verified listings in limited result slices', () => {
    const stats = buildCompanyCityStats({ city: 'lugano', companySlug: 'example-sa', employerKey: 'example-sa', locale: 'it', jobs, limitJobs: 3 });
    const sector = filterSectorJobs(jobs, 'infermieri', 'it', 3);
    const orphan = filterMatchingJobs(jobs, { clusterId: 'nurses', locale: 'it', canonicalQuery: 'infermiere lugano', canonicalSlug: 'infermiere-lugano', roleTokens: ['infermiere'], regionTokens: ['lugano'], totalImpressions: 100, totalClicks: 1, queries: [] }, 3);
    for (const result of [stats!.activeJobs, sector, orphan]) {
      expect(result).toHaveLength(3);
      expect(result.map((job) => job.slug)).toEqual(['date-sibling-20', 'date-sibling-21', 'date-sibling-22']);
    }
  });

  it('counts only verified publication dates in emitted sector freshness tiles', async () => {
    const root = temporaryRoot();
    try {
      const hook = jobSectorPagesPlugin(root).closeBundle;
      expect(typeof hook).toBe('function');
      await (hook as () => Promise<void>)();
      const labels = { it: 'Nuove · 7gg', en: 'New · 7d', de: 'Neu · 7T', fr: 'Récent · 7j' };
      for (const locale of locales) {
        const html = readFileSync(join(root, 'dist', buildSectorHubPath(locale, 'infermieri'), 'index.html'), 'utf8');
        const document = new JSDOM(html).window.document;
        const label = [...document.querySelectorAll('*')].find((el) => el.children.length === 0 && el.textContent?.trim() === labels[locale]);
        expect(label).toBeTruthy();
        expect(label!.parentElement?.textContent).toContain('+10');
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('keeps the marker in weekly snapshots and never stores an unknown publication as postedAt', () => {
    const root = temporaryRoot();
    try {
      mkdirSync(join(root, 'scripts/lib'), { recursive: true });
      for (const file of [
        'snapshot-jobs-weekly.mjs',
        'lib/job-posting-date.mjs',
        'lib/job-posting-date-rollout.mjs',
        'lib/read-large-json.mjs',
      ]) {
        cpSync(join(process.cwd(), 'scripts', file), join(root, 'scripts', file));
      }
      execFileSync(process.execPath, [join(root, 'scripts/snapshot-jobs-weekly.mjs')], { encoding: 'utf8' });
      const dir = join(root, 'data/jobs-snapshots-history');
      const snapshot = readJsonFile(join(dir, readdirSync(dir)[0]));
      expect(snapshot.jobs).toHaveLength(36);
      expect(snapshot.jobs.filter((job: { postedAt?: string }) => job.postedAt)).toHaveLength(10);
      expect(snapshot.jobs.filter((job: { postingDateSource?: string }) => job.postingDateSource === 'unknown')).toHaveLength(15);
      expect(snapshot.jobs[35]).not.toHaveProperty('postingDateSource');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
