// @vitest-environment node
/**
 * Profession × city landings: which pairs get a file (published-URL hysteresis,
 * fail-closed ledger) and what an offer row may say.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  decideProfessionCityPair,
  emitProfessionCityPages,
  professionCityLandings,
  renderProfessionCityPage,
} from '../build-plugins/professionCityLandings';
import {
  buildProfessionCityPath,
  PROFESSION_CITY_BASELINE_KEYS,
  PROFESSION_CITY_DEFS,
} from '../build-plugins/professionCityData';
import { professionCityName, professionCitySearchRole } from '../build-plugins/professionCityNames';
import { MIN_INDEXABLE_WORDS } from '../build-plugins/constants';
import { TITLE_MAX_CHARS } from '../build-plugins/shared/titleSuffix';
import { INFEED_AD_EXPERIMENT_RC_KILL_KEY, INFEED_AD_TREATMENT_CANTONS } from '../services/adExperiment';
import { extractVisibleText } from '../scripts/audit-text-html-ratio.mjs';
import { hasEnoughContentForStaticAd } from '../scripts/adsense-prereview-thresholds.mjs';
import { isProfessionCantonPath } from '../build-plugins/professionCantonData';
import { PROFESSION_LOCALES, type ProfessionLocale } from '../build-plugins/professionLandingsData';
import {
  _resetProfessionJobsAggregateCache,
  countRecentlyExpiredProfessionJobsByCity,
  type FeaturedJob,
  type ProfessionJobsSnapshot,
} from '../build-plugins/professionJobsAggregate';
import {
  _resetForTests as resetTrafficEvidence,
  getTrafficEvidenceFilter,
} from '../build-plugins/shared/trafficEvidenceFilter';
import { AD_SLOTS } from '../services/adsenseSlots';
import { URL_FIRST_SEEN_PREVIOUS_BUILD_FILE, URL_FIRST_SEEN_SHARD_IDS } from '../scripts/lib/url-first-seen-store.mjs';

vi.mock('../build-plugins/professionCityData', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../build-plugins/professionCityData')>();
  // `winterthur` stands for a city added later: none of its URLs exists today.
  return {
    ...actual,
    PROFESSION_CITY_KEYS: ['lugano', 'zurich', 'winterthur'],
    PROFESSION_CITY_IDS: ['infermiere', 'autista'],
  };
});

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  resetTrafficEvidence();
  _resetProfessionJobsAggregateCache();
  vi.restoreAllMocks();
});

const DAY = 86_400_000;
const daysAgo = (days: number): string => new Date(Date.now() - days * DAY).toISOString().slice(0, 10);

function temporaryRoot(jobs: readonly object[] = []): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'profession-city-floor-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'jobs.json'), JSON.stringify(jobs));
  return root;
}

/** The ledger stores paths without the trailing slash. */
function writeLedger(root: string, published: readonly string[]): void {
  const entries = Object.fromEntries([...published, '/unrelated/'].map((p) => [p.replace(/\/$/, ''), '2026-10-01']));
  fs.writeFileSync(path.join(root, 'data', 'url-first-seen.json'), JSON.stringify(entries));
}

/** What `list-previous-build-pages.mjs` leaves for the build. */
function writePreviousBuildPages(root: string, paths: readonly string[]): void {
  const entries = Object.fromEntries(paths.map((p) => [p.replace(/\/$/, ''), daysAgo(0)]));
  fs.writeFileSync(path.join(root, URL_FIRST_SEEN_PREVIOUS_BUILD_FILE), JSON.stringify(entries));
}

function writeShards(root: string, broken?: { missing?: string; unreadable?: string }): void {
  const dir = path.join(root, 'data', 'url-first-seen');
  fs.mkdirSync(dir, { recursive: true });
  for (const id of URL_FIRST_SEEN_SHARD_IDS) {
    if (id === broken?.missing) continue;
    fs.writeFileSync(
      path.join(dir, `${id}.json`),
      id === broken?.unreadable ? '{"/x": ' : JSON.stringify({ [`/published-${id}`]: '2026-10-01' }),
    );
  }
}

function rawJob(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    slug: id,
    title: `Infermiere diplomato ${id}`,
    company: `Clinica ${id}`,
    canton: 'TI',
    addressLocality: 'Lugano',
    location: 'Lugano',
    ...over,
  };
}

const emit = (root: string) => emitProfessionCityPages({ rootDir: root, distDir: path.join(root, 'dist') });
const pageFile = (root: string, urlPath: string): string => path.join(root, 'dist', urlPath.replace(/^\/+/, ''), 'index.html');
const read = (root: string, urlPath: string): string => fs.readFileSync(pageFile(root, urlPath), 'utf8');
const isBridge = (html: string): boolean => /noindex,\s*follow/i.test(html);
const groupOf = (city: string, id: 'infermiere' | 'autista'): string[] =>
  PROFESSION_LOCALES.map((locale) => buildProfessionCityPath(locale, city, id)).filter((p) => !isProfessionCantonPath(p));
const expectPages = (root: string, paths: readonly string[], emitted: readonly string[]): void => {
  expect(paths.length).toBeGreaterThan(0);
  for (const p of paths) {
    expect(emitted, p).toContain(p);
    expect(isBridge(read(root, p)), p).toBe(false);
  }
};
const expectBridges = (root: string, paths: readonly string[], emitted: readonly string[]): void => {
  expect(paths.length).toBeGreaterThan(0);
  for (const p of paths) {
    expect(emitted, p).not.toContain(p);
    expect(isBridge(read(root, p)), p).toBe(true);
  }
};

describe('decideProfessionCityPair: the four branches', () => {
  const base = { liveCount: 0, demandProtected: false, published: false, baselineCity: false, recentlyExpired: () => 0 };

  it('1. a page at three jobs, or with demand and at least one', () => {
    expect(decideProfessionCityPair({ ...base, liveCount: 3 })).toBe('page');
    expect(decideProfessionCityPair({ ...base, liveCount: 1, demandProtected: true })).toBe('page');
  });

  it('2. a published pair stays a page while one job is left', () => {
    expect(decideProfessionCityPair({ ...base, liveCount: 1, published: true })).toBe('page');
    expect(decideProfessionCityPair({ ...base, liveCount: 2, published: true })).toBe('page');
    expect(decideProfessionCityPair({ ...base, liveCount: 2 })).not.toBe('page');
  });

  it('3. a bridge when published, when active + expired reach three, or for a baseline city', () => {
    expect(decideProfessionCityPair({ ...base, published: true })).toBe('bridge');
    expect(decideProfessionCityPair({ ...base, liveCount: 1, recentlyExpired: () => 2 })).toBe('bridge');
    expect(decideProfessionCityPair({ ...base, recentlyExpired: () => 3 })).toBe('bridge');
    expect(decideProfessionCityPair({ ...base, baselineCity: true })).toBe('bridge');
  });

  it('4. otherwise no file; zero jobs is never a page', () => {
    expect(decideProfessionCityPair({ ...base, liveCount: 2 })).toBe('none');
    expect(decideProfessionCityPair({ ...base, liveCount: 1, recentlyExpired: () => 1 })).toBe('none');
    expect(decideProfessionCityPair({ ...base, demandProtected: true, published: true, baselineCity: true })).toBe('bridge');
  });

  it('reads the expired archive only when nothing else decides', () => {
    const recentlyExpired = vi.fn(() => 0);
    decideProfessionCityPair({ ...base, liveCount: 3, recentlyExpired });
    decideProfessionCityPair({ ...base, published: true, recentlyExpired });
    decideProfessionCityPair({ ...base, baselineCity: true, recentlyExpired });
    expect(recentlyExpired).not.toHaveBeenCalled();
  });
});

describe('the publication ledger fails closed', () => {
  it('answers from a complete sharded ledger, with or without the trailing slash', () => {
    const root = temporaryRoot();
    writeShards(root);
    const filter = getTrafficEvidenceFilter(root);
    expect(filter.isPublished(['/nope/', '/published-a/'])).toBe(true);
    expect(filter.isPublished(['/nope/'])).toBe(false);
  });

  it.each([
    ['empty (no ledger)', () => {}],
    ['incomplete (a shard is missing)', (root: string) => writeShards(root, { missing: 'b' })],
    ['incomplete (a shard is unreadable)', (root: string) => writeShards(root, { unreadable: 'c' })],
  ])('throws when the ledger is %s', (_label, arrange) => {
    const root = temporaryRoot();
    arrange(root);
    expect(() => getTrafficEvidenceFilter(root).isPublished(['/published-a/'])).toThrow(/cannot tell which URLs are published/);
  });

  it('the list of the previous build never makes a broken ledger look whole', () => {
    for (const arrange of [() => {}, (root: string) => writeShards(root, { missing: 'b' })]) {
      const root = temporaryRoot();
      arrange(root);
      writePreviousBuildPages(root, ['/published-a/']);
      expect(() => getTrafficEvidenceFilter(root).isPublished(['/published-a/'])).toThrow(/cannot tell which URLs are published/);
      resetTrafficEvidence();
    }
  });

  it('throws once the ledger has been released', () => {
    const root = temporaryRoot();
    writeShards(root);
    const filter = getTrafficEvidenceFilter(root);
    filter.releaseRetainedEvidence();
    expect(() => filter.isPublished(['/published-a/'])).toThrow(/released/);
  });

  it('aborts the build, even when every pair is above the job floor', async () => {
    const root = temporaryRoot([1, 2, 3].map((n) => rawJob(`n${n}`)));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(emit(root)).rejects.toThrow(/cannot tell which URLs are published/);
    const closeBundle = professionCityLandings(root).closeBundle;
    if (typeof closeBundle !== 'function') throw new Error('Expected profession-city closeBundle hook');
    await expect(closeBundle.call({} as never)).rejects.toThrow(/cannot tell which URLs are published/);
  });
});

describe('emitter: published pairs do not disappear', () => {
  it('keeps a published pair with one job as a full page in all four locales', async () => {
    const root = temporaryRoot([rawJob('solo')]);
    const paths = groupOf('lugano', 'infermiere');
    writeLedger(root, [paths[0]]);

    const result = await emit(root);
    expectPages(root, paths, result.emittedPaths);
    expect(result.pagesKeptAsPublished).toBe(1);
    expect(result.pagesSkippedForWordCount).toBe(0);
    const sitemap = fs.readFileSync(path.join(root, 'dist', 'sitemap-profession-cities.xml'), 'utf8');
    for (const p of paths) expect(sitemap).toContain(p);
  });

  it('bridges an unpublished pair under the floor and a published pair with no job', async () => {
    const root = temporaryRoot([rawJob('a'), rawJob('b')]);
    writeLedger(root, groupOf('lugano', 'autista'));

    const result = await emit(root);
    expectBridges(root, groupOf('lugano', 'infermiere'), result.emittedPaths);
    expectBridges(root, groupOf('lugano', 'autista'), result.emittedPaths);
  });

  it('writes no file for a never-published pair of a city added later', async () => {
    const root = temporaryRoot();
    writeLedger(root, []);

    const result = await emit(root);
    expect(result.pairsWithoutFile).toBe(2);
    for (const p of groupOf('winterthur', 'infermiere')) expect(fs.existsSync(pageFile(root, p)), p).toBe(false);
  });

  // Publish 52554167315: four «filialleiter wettingen» URLs, new in the build
  // before, lost their jobs before that build's publish had reached the ledger.
  it('bridges a pair the previous build published and the ledger does not know yet', async () => {
    const root = temporaryRoot();
    const paths = groupOf('winterthur', 'infermiere');
    writeLedger(root, []);
    // The lists of the previous build cover the three languages other than Italian.
    writePreviousBuildPages(root, paths.filter((p) => /^\/(en|de|fr)\//.test(p)));

    const result = await emit(root);
    expect(paths).toHaveLength(4);
    expectBridges(root, paths, result.emittedPaths);
    expect(result.pairsWithoutFile).toBe(1);
  });

  it('does not count canton-family URLs as a published city pair', async () => {
    const driver = (n: string) => rawJob(n, { title: `Autista ${n}`, canton: 'ZH', addressLocality: 'Zürich', location: 'Zürich' });
    const cantonOwned = PROFESSION_LOCALES
      .map((locale) => buildProfessionCityPath(locale, 'zurich', 'autista'))
      .filter((p) => isProfessionCantonPath(p));
    expect(cantonOwned.length).toBeGreaterThan(0);
    const own = groupOf('zurich', 'autista');

    const cantonOnly = temporaryRoot([driver('a'), driver('b')]);
    writeLedger(cantonOnly, cantonOwned);
    const before = await emit(cantonOnly);
    expectBridges(cantonOnly, own, before.emittedPaths);
    for (const p of cantonOwned) expect(fs.existsSync(pageFile(cantonOnly, p)), p).toBe(false);

    resetTrafficEvidence();
    _resetProfessionJobsAggregateCache();
    const published = temporaryRoot([driver('a'), driver('b')]);
    writeLedger(published, [own[0]]);
    const after = await emit(published);
    expectPages(published, own, after.emittedPaths);
  });

  it('counts expired jobs of the city inside the window only', () => {
    const root = temporaryRoot();
    fs.writeFileSync(path.join(root, 'data', 'expired-jobs.json'), JSON.stringify([
      rawJob('recent', { expiredAt: daysAgo(2) }),
      rawJob('old', { expiredAt: daysAgo(20) }),
      rawJob('elsewhere', { expiredAt: daysAgo(2), addressLocality: 'Chiasso', location: 'Chiasso' }),
      rawJob('zh', { expiredAt: daysAgo(2), canton: 'ZH', addressLocality: 'Zürich', location: 'Zürich' }),
    ]));
    const counts = countRecentlyExpiredProfessionJobsByCity(root, 14);
    expect(counts?.lugano.infermiere).toBe(1);
    expect(counts?.zurich.infermiere).toBe(1);
    // A pair no expired listing matches is absent.
    expect(counts?.lugano.autista).toBeUndefined();
    expect(countRecentlyExpiredProfessionJobsByCity(temporaryRoot(), 14)).toBeNull();
  });
});

describe('offer rows say only what the listing says', () => {
  /** Each offer row of the page, keyed by the job id its link points to. */
  async function rows(jobs: readonly Record<string, unknown>[]): Promise<{ html: string; row: (id: string) => string }> {
    const root = temporaryRoot(jobs);
    writeLedger(root, []);
    await emit(root);
    const html = read(root, buildProfessionCityPath('it', 'lugano', 'infermiere'));
    const items: readonly string[] = offerSection(html).match(/<li[\s\S]*?<\/li>/g) ?? [];
    return { html, row: (id) => items.find((item) => item.includes(`/cerca-lavoro-ticino/${id}/`)) ?? '' };
  }

  const offerSection = (html: string): string =>
    /<section data-profession-city-offers[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';
  const annual = { salaryMin: 80_000, salaryMax: 90_000, currency: 'CHF' };

  it('shows place, contract, publication date and reported salary when the source has them', async () => {
    const { row } = await rows([
      rawJob('full', { ...annual, salarySource: 'reported', employmentType: 'FULL_TIME', postingDateSource: 'reported', datePosted: daysAgo(3) }),
      rawJob('p2'),
      rawJob('p3'),
    ]);
    const full = row('full');
    expect(full).toContain('Infermiere diplomato full');
    expect(full).toContain('Clinica full');
    expect(full).toContain('Lugano');
    expect(full).toContain('Tempo pieno');
    // The shell minifies: attribute quotes are optional.
    expect(full).toMatch(new RegExp(`datetime="?${daysAgo(3)}`));
    expect(full).toContain('CHF 80k');
  });

  it('writes no date, salary or contract the source did not declare', async () => {
    const { row } = await rows([
      rawJob('seen', { firstSeenAt: daysAgo(4), crawledAt: daysAgo(1), datePosted: daysAgo(4), postingDateSource: 'unknown', employmentType: 'OTHER' }),
      rawJob('estimated', { ...annual, salarySource: 'estimated' }),
      rawJob('unverified', { ...annual, salarySource: 'existing' }),
      rawJob('monthly', { salaryMin: 5_000, salaryMax: 6_000, currency: 'CHF', salarySource: 'reported' }),
    ]);
    for (const id of ['seen', 'estimated', 'unverified', 'monthly']) {
      const article = row(id);
      expect(article, id).toContain(`Infermiere diplomato ${id}`);
      expect(article, id).not.toContain('CHF');
      expect(article, id).not.toContain('<time');
      expect(article, id).not.toContain('Altro');
    }
  });

  it('puts the offers before the figures and the prose, then the link to all of them', async () => {
    const { html } = await rows([rawJob('a'), rawJob('b'), rawJob('c')]);
    const first = html.indexOf('<li', html.indexOf('data-profession-city-offers'));
    expect(first).toBeGreaterThan(html.indexOf('<h1'));
    // Between the headline and the first offer there is only the update date.
    const between = html.slice(html.indexOf('</h1>'), first);
    expect(between.match(/<p[\s>]/g)).toHaveLength(1);
    expect(between).toContain('Aggiornato');
    expect(offerSection(html).match(/<li[\s>]/g)).toHaveLength(3);
    const link = html.indexOf('Cerca altre offerte da infermiere a Lugano');
    expect(link).toBeGreaterThan(first);
    expect(html.indexOf('Offerte attive</')).toBeGreaterThan(link);
    expect(offerSection(html)).not.toContain('adsbygoogle');
  });
});

describe('title and H1 carry the number of offers', () => {
  const job = (n: number): FeaturedJob => ({
    id: `j${n}`, title: `Job ${n}`, titleByLocale: {}, company: 'ACME', companyKey: null, companyDomain: null,
    city: 'Zürich', addressLocality: 'Zürich', canton: 'ZH', contract: null, salaryMin: null, salaryMax: null,
    postedDate: '', daysAgo: 9999, slug: `j${n}`, slugByLocale: {}, employmentType: null, url: null,
  });
  const snapshot = (liveCount: number): ProfessionJobsSnapshot => {
    const jobs = Array.from({ length: liveCount }, (_, i) => job(i));
    return { liveCount, fresh30Count: 0, medianSalaryChf: null, featured: jobs.slice(0, 3), jobs, topEmployers: [] };
  };
  const headline = (locale: ProfessionLocale, cityKey: string, count: number) => {
    const { html } = renderProfessionCityPage({ locale, cityKey, id: 'infermiere', snapshot: snapshot(count), distDir: '' });
    return {
      html,
      title: (/<title>([^<]*)<\/title>/.exec(html)?.[1] ?? '').replace(/\s*\|\s*Frontaliere Ticino$/, ''),
      h1: /<h1[^>]*>([^<]*)<\/h1>/.exec(html)?.[1] ?? '',
    };
  };

  it.each([
    ['it', 1, 'Infermiere a Lugano: 1 offerta di lavoro', 'Lavoro come infermiere a Lugano: 1 offerta'],
    ['it', 4, 'Infermiere a Lugano: 4 offerte di lavoro', 'Lavoro come infermiere a Lugano: 4 offerte'],
    ['en', 1, 'Nurse job in Lugano: 1 opening', '1 nurse job in Lugano'],
    ['en', 4, 'Nurse jobs in Lugano: 4 openings', '4 nurse jobs in Lugano'],
    ['de', 1, 'Krankenpfleger Job in Lugano: 1 offene Stelle', '1 Krankenpfleger-Stelle in Lugano'],
    ['de', 4, 'Krankenpfleger Jobs in Lugano: 4 offene Stellen', '4 Krankenpfleger-Stellen in Lugano'],
    ['fr', 1, 'Emploi infirmier à Lugano : 1 offre', '1 offre d’emploi infirmier à Lugano'],
    ['fr', 4, 'Emploi infirmier à Lugano : 4 offres', '4 offres d’emploi infirmier à Lugano'],
  ] as const)('%s with %i', (locale, count, title, h1) => {
    const page = headline(locale, 'lugano', count);
    expect(page.title).toBe(title);
    expect(page.h1).toBe(h1);
    expect(page.html).not.toMatch(/e dintorni|surrounding area|und Umgebung|et environs/);
  });

  it('marks the city, not the canton, for Zurigo and Ginevra in Italian only', () => {
    expect(headline('it', 'zurich', 2).title).toBe('Infermiere a Zurigo (città): 2 offerte di lavoro');
    expect(headline('it', 'zurich', 2).h1).toContain('Zurigo (città)');
    expect(headline('it', 'geneve', 2).h1).toContain('Ginevra (città)');
    expect(headline('de', 'zurich', 2).title).not.toContain('(');
    expect(headline('it', 'bern', 2).title).toBe('Infermiere a Berna: 2 offerte di lavoro');
    // Running text uses the Italian name without the qualifier.
    expect(headline('it', 'zurich', 2).html).toContain('Infermiere · Zurigo</span>');
  });
});

describe('search words and link text of every role', () => {
  it('reads as a phrase in the four languages, and elides in French before a vowel', async () => {
    const { PROFESSION_CITY_IDS: allIds } = await vi.importActual<typeof import('../build-plugins/professionCityData')>(
      '../build-plugins/professionCityData',
    );
    const snapshot: ProfessionJobsSnapshot = {
      liveCount: 1, fresh30Count: 0, medianSalaryChf: null, featured: [], jobs: [], topEmployers: [],
    };
    const text = (locale: ProfessionLocale, id: (typeof allIds)[number]): string => {
      const { html } = renderProfessionCityPage({ locale, cityKey: 'lugano', id, snapshot, distDir: '' });
      return />([^<]*) →<\/a><\/p>/.exec(html)?.[1] ?? '';
    };
    for (const id of allIds) {
      expect(text('it', id), id).toMatch(/^Cerca altre offerte da [^ ].* a Lugano$/);
      expect(text('en', id), id).toMatch(/^Search more [^ ].* jobs in Lugano$/);
      expect(text('de', id), id).toMatch(/^Weitere Stellen als \p{Lu}.* in Lugano suchen$/u);
      expect(text('fr', id), id).toMatch(/^Chercher d’autres offres (?:d’[aeioué]|de (?![aeioué]))[^ ].* à Lugano$/);
    }
    expect(text('it', 'oss')).toBe('Cerca altre offerte da OSS a Lugano');
    expect(text('fr', 'autista')).toBe('Chercher d’autres offres de chauffeur à Lugano');
    expect(professionCitySearchRole('it', 'tecnico-radiologia')).toBe('tecnico radiologia');
    expect(professionCitySearchRole('de', 'oss')).toBe('fage');
    expect(professionCitySearchRole('fr', 'oss')).toBe('assistant soins');
    expect(professionCitySearchRole('de', 'logopedista')).toBe('logopäde');
  });
});

describe('the Italian search for OSS', () => {
  it('spells the role out, in the link to the list only', () => {
    const snapshot: ProfessionJobsSnapshot = {
      liveCount: 1, fresh30Count: 0, medianSalaryChf: null, featured: [], jobs: [], topEmployers: [],
    };
    const { html } = renderProfessionCityPage({ locale: 'it', cityKey: 'lugano', id: 'oss', snapshot, distDir: '' });
    expect(html).toContain('href="/cerca-lavoro-ticino/?q=operatore+socio+sanitario+lugano"');
    expect(html).not.toContain('href="/cerca-lavoro-ticino/?q=oss+lugano"');
    // The alert keeps the page's own role name: its sender widens it to the synonyms.
    expect(html).toContain('?q=oss+lugano&amp;alert=1');
  });
});

describe('city names follow the language of the page', () => {
  const NAMES: Record<string, Record<ProfessionLocale, string>> = {
    lugano: { it: 'Lugano', en: 'Lugano', de: 'Lugano', fr: 'Lugano' },
    mendrisio: { it: 'Mendrisio', en: 'Mendrisio', de: 'Mendrisio', fr: 'Mendrisio' },
    bellinzona: { it: 'Bellinzona', en: 'Bellinzona', de: 'Bellinzona', fr: 'Bellinzona' },
    locarno: { it: 'Locarno', en: 'Locarno', de: 'Locarno', fr: 'Locarno' },
    chiasso: { it: 'Chiasso', en: 'Chiasso', de: 'Chiasso', fr: 'Chiasso' },
    zurich: { it: 'Zurigo', en: 'Zurich', de: 'Zürich', fr: 'Zurich' },
    basel: { it: 'Basilea', en: 'Basel', de: 'Basel', fr: 'Bâle' },
    bern: { it: 'Berna', en: 'Bern', de: 'Bern', fr: 'Berne' },
    luzern: { it: 'Lucerna', en: 'Lucerne', de: 'Luzern', fr: 'Lucerne' },
    geneve: { it: 'Ginevra', en: 'Geneva', de: 'Genf', fr: 'Genève' },
    lausanne: { it: 'Losanna', en: 'Lausanne', de: 'Lausanne', fr: 'Lausanne' },
  };
  const firstCities = PROFESSION_CITY_DEFS.filter((def) => PROFESSION_CITY_BASELINE_KEYS.includes(def.key));
  const cases = firstCities.flatMap((def) =>
    PROFESSION_LOCALES.map((locale) => [def.key, locale, def.display] as const),
  );

  it('covers the eleven cities', () => {
    expect(firstCities.map((def) => def.key).sort()).toEqual(Object.keys(NAMES).sort());
  });

  it.each(cases)('%s in %s', (key, locale, display) => {
    expect(professionCityName(locale, key, display)).toBe(NAMES[key][locale]);
  });

  const snapshot: ProfessionJobsSnapshot = {
    liveCount: 3, fresh30Count: 0, medianSalaryChf: null, featured: [], jobs: [], topEmployers: [{ name: 'ACME', count: 3 }],
  };

  it.each(PROFESSION_LOCALES.flatMap((locale) => ['bern', 'basel', 'luzern', 'lausanne'].map((key) => [locale, key] as const)))(
    '%s %s: the same name in title, H1, breadcrumb, headings and link to the hub',
    (locale, cityKey) => {
      const { html } = renderProfessionCityPage({ locale, cityKey, id: 'infermiere', snapshot, distDir: '' });
      const name = NAMES[cityKey][locale];
      const of = (re: RegExp): string => re.exec(html)?.[0] ?? '';
      expect(of(/<title>[^<]*<\/title>/)).toContain(name);
      expect(of(/<h1[^>]*>[^<]*<\/h1>/)).toContain(name);
      expect(of(/<nav aria-label="?breadcrumb"?[\s\S]*?<\/nav>/)).toContain(`· ${name}</span>`);
      expect(of(/<h2[^>]*>(?:Chi assume|Who is hiring|Wer |Qui recrute)[^<]*<\/h2>/)).toContain(name);
      expect(html).toMatch(new RegExp(`(?:offerte a|openings in|Stellen in|offres à) ${name}(?: ansehen)? →`));
      // The address keeps the city key in every language.
      expect(buildProfessionCityPath(locale, cityKey, 'infermiere')).toContain(`-${cityKey}-`);
    },
  );

  it('keeps every title of the family within the limit', async () => {
    const { PROFESSION_CITY_IDS: allIds } = await vi.importActual<typeof import('../build-plugins/professionCityData')>(
      '../build-plugins/professionCityData',
    );
    const { professionCityRoleInSentence, professionCityRoleName, professionCityHeadlineName } =
      await import('../build-plugins/professionCityNames');
    const tooLong: string[] = [];
    for (const def of PROFESSION_CITY_DEFS) {
      for (const locale of PROFESSION_LOCALES) {
        const city = professionCityHeadlineName(locale, def.key, def.display);
        for (const id of allIds) {
          // The shortest candidate of the cascade must fit, or the title is cut.
          const shortest = {
            it: `${professionCityRoleName(locale, id)} a ${city}`,
            en: `${professionCityRoleName(locale, id)} jobs in ${city}`,
            de: `${professionCityRoleName(locale, id)} Jobs in ${city}`,
            fr: `Emploi ${professionCityRoleInSentence(locale, id)} à ${city}`,
          }[locale];
          if (shortest.length > TITLE_MAX_CHARS) tooLong.push(shortest);
        }
      }
    }
    expect(tooLong).toEqual([]);
    const page = renderProfessionCityPage({
      locale: 'it', cityKey: 'geneve', id: 'assistente-dentale', snapshot: { ...snapshot, liveCount: 308 }, distDir: '',
    });
    const title = /<title>([^<]*)<\/title>/.exec(page.html)?.[1].replace(/\s*\|\s*Frontaliere Ticino$/, '') ?? '';
    expect(title).toContain('Assistente dentale a Ginevra (città): 308');
    expect(title.length).toBeLessThanOrEqual(TITLE_MAX_CHARS);
  });
});

describe('ad units and update date', () => {
  // Long enough titles that the page carries every ad it declares.
  const LONG = 'for a registered nurse in the surgical ward and the day clinic, permanent position with shift work, '.repeat(3).trim();
  const job = (n: number, tail: string): FeaturedJob => ({
    id: `a${n}`, title: `Offer ${n} ${tail}`.trim(), titleByLocale: {}, company: `ACME ${n}`,
    companyKey: null, companyDomain: null, city: 'Lugano', addressLocality: 'Lugano', canton: 'TI', contract: null,
    salaryMin: null, salaryMax: null, postedDate: '', daysAgo: 9999, slug: `a${n}`, slugByLocale: {}, employmentType: null, url: null,
  });
  const render = (locale: ProfessionLocale, count: number, cityKey = 'lugano', tail = LONG): string => {
    const jobs = Array.from({ length: count }, (_, i) => job(i, tail));
    const snapshot: ProfessionJobsSnapshot = {
      liveCount: count, fresh30Count: 0, medianSalaryChf: null, featured: jobs.slice(0, 3), jobs, topEmployers: [],
    };
    return renderProfessionCityPage({ locale, cityKey, id: 'infermiere', snapshot, distDir: '' }).html;
  };
  const slots = (html: string): string[] =>
    [...html.matchAll(/<ins\b[^>]*\bdata-ad-slot="?(\d+)/g)].map((m) => m[1]);
  const list = (html: string): string => /<section data-profession-city-offers[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';
  const items = (html: string): string[] => list(html).match(/<li\b[\s\S]*?<\/li>/g) ?? [];
  /** How many offer rows precede each in-feed ad of the list. */
  const adsAfter = (html: string): number[] => {
    let offers = 0;
    const out: number[] = [];
    for (const item of items(html)) {
      if (item.includes('ft-infeed-ad')) out.push(offers);
      else offers++;
    }
    return out;
  };

  it.each([
    [3, []],
    [4, []],
    [5, [3]],
    [12, [3]],
    [13, [3, 12]],
    [21, [3, 12]],
    [30, [3, 12, 21]],
  ] as const)('with %i offers places the in-feed ads after rows %j, never after the last', (count, after) => {
    const html = render('it', count);
    expect(adsAfter(html)).toEqual(after);
    expect(items(html)).toHaveLength(count + after.length);
    expect(items(html).at(-1)).not.toContain('<ins');
    // Every <ins> of the list is inside an <li>: the list has no other kind of child.
    expect(list(html).replace(/<li\b[\s\S]*?<\/li>/g, '')).not.toMatch(/<(?:ins|div|a)\b/);
    for (const item of items(html).filter((entry) => entry.includes('<ins'))) {
      expect(slots(item)).toEqual([AD_SLOTS.JOBLIST_INFEED_DESKTOP.slot]);
    }
  });

  it.each([3, 4, 5, 12, 13, 30])('with %i offers has one drive-by, after the list and the search link', (count) => {
    const html = render('it', count);
    const units = slots(html);
    const driveby = AD_SLOTS.FT_DRIVEBY_ATF_DISPLAY.slot;
    expect(units.filter((unit) => unit === driveby)).toHaveLength(1);
    expect(list(html)).not.toContain('ft-driveby-ad');
    const link = html.indexOf('Cerca altre offerte da infermiere a ');
    const at = html.indexOf('ft-driveby-ad');
    expect(link).toBeGreaterThan(html.indexOf(list(html)) + list(html).length);
    expect(at).toBeGreaterThan(link);
    expect(html.slice(link, at)).not.toContain('<ins');
    expect(at).toBeLessThan(html.indexOf('Offerte attive</'));
    // 48 px of tap height for the link that follows the list.
    expect(html).toMatch(/class="inline-block py-3 [^"]*">Cerca altre offerte/);
    // The other units keep their order behind the drive-by.
    const rest = units.slice(units.indexOf(driveby));
    expect(rest.slice(0, 2)).toEqual([driveby, AD_SLOTS.ARTICLE_INLINE_MOBILE.slot]);
    expect(rest.slice(2).every((unit) => unit === AD_SLOTS.SSG_END_MULTIPLEX.slot)).toBe(true);
    expect(hasEnoughContentForStaticAd(/<main\b[\s\S]*<\/main>/.exec(html)?.[0] ?? '', 0)).toBe(true);
  });

  it('drops the in-feed ads a thin page cannot carry, from the end', () => {
    const short = 'x'.repeat(60);
    // Text for four units: the second in-feed goes, the first stays.
    expect(adsAfter(render('it', 13, 'lugano', short))).toEqual([3]);
    expect(adsAfter(render('it', 5, 'lugano', short))).toEqual([]);
    expect(slots(render('it', 5, 'lugano', short))).toContain(AD_SLOTS.FT_DRIVEBY_ATF_DISPLAY.slot);
  });

  it('never gives up the end multiplex to make room for an in-feed ad', () => {
    const treatment = INFEED_AD_TREATMENT_CANTONS as Set<string>;
    const infeed = new Set<boolean>();
    const multiplex = new Set<boolean>();
    const hasMultiplex = (units: string[]): boolean => units.includes(AD_SLOTS.SSG_END_MULTIPLEX.slot);
    for (let length = 0; length <= 400; length += 20) {
      const units = slots(render('it', 5, 'lugano', 'x'.repeat(length)));
      // The same page on a canton where the in-feed ads are suppressed.
      treatment.add('TI');
      const without = slots(render('it', 5, 'lugano', 'x'.repeat(length)));
      treatment.delete('TI');
      expect(without).not.toContain(AD_SLOTS.JOBLIST_INFEED_DESKTOP.slot);
      expect(hasMultiplex(units), `length ${length}`).toBe(hasMultiplex(without));
      infeed.add(units.includes(AD_SLOTS.JOBLIST_INFEED_DESKTOP.slot));
      multiplex.add(hasMultiplex(units));
    }
    // The sweep crosses both thresholds.
    expect([infeed.size, multiplex.size]).toEqual([2, 2]);
  });

  it('suppresses the in-feed ads on a treatment canton, and the kill switch restores them', () => {
    const treatment = INFEED_AD_TREATMENT_CANTONS as Set<string>;
    treatment.add('BASILEA');
    try {
      expect(adsAfter(render('it', 30, 'basel'))).toEqual([]);
      expect(slots(render('it', 30, 'basel'))).toContain(AD_SLOTS.FT_DRIVEBY_ATF_DISPLAY.slot);
      // Other cantons are not touched.
      expect(adsAfter(render('it', 30, 'zurich'))).toEqual([3, 12, 21]);
      vi.stubEnv(INFEED_AD_EXPERIMENT_RC_KILL_KEY, 'true');
      expect(adsAfter(render('it', 30, 'basel'))).toEqual([3, 12, 21]);
    } finally {
      treatment.delete('BASILEA');
      vi.unstubAllEnvs();
    }
  });

  it.each([
    ['it', 'Aggiornato il 23 dicembre 2026'],
    ['en', 'Updated 23 December 2026'],
    ['de', 'Aktualisiert am 23. Dezember 2026'],
    ['fr', 'Mis à jour le 23 décembre 2026'],
  ] as const)('%s writes the update date in words and no raw date anywhere', (locale, sentence) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-23T10:00:00Z'));
    try {
      const html = render(locale, 5);
      expect(html).toContain(sentence);
      expect(html).toMatch(/<time datetime="?2026-12-23"?>/);
      const visible = html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ');
      expect(visible).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the canton total and the note under the list', () => {
  const nurseIn = (id: string, place: string, over: Record<string, unknown> = {}) =>
    rawJob(id, { addressLocality: place, location: place, ...over });
  const page = async (jobs: readonly object[]): Promise<string> => {
    const root = temporaryRoot(jobs);
    writeLedger(root, []);
    await emit(root);
    return read(root, buildProfessionCityPath('it', 'lugano', 'infermiere'));
  };
  const lugano = [1, 2, 3].map((n) => nurseIn(`lu${n}`, 'Lugano'));
  const total = (n: number) =>
    `Nell’intero cantone gli annunci attivi per infermiere sono ${n}, comprese le ripubblicazioni.`;

  it('does not place a neighbourhood listing outside the city', async () => {
    const html = await page([...lugano, nurseIn('ca1', 'Castagnola')]);
    expect(html).toContain(total(4));
    expect(html).not.toContain('fuori da Lugano');
  });

  it('counts a repost as one more listing, not as one more opening', async () => {
    const repost = { title: 'Infermiere diplomato', company: 'Clinica' };
    const html = await page([...lugano, nurseIn('ch1', 'Chiasso', repost), nurseIn('ch2', 'Chiasso', repost)]);
    expect(html).toContain(total(5));
    expect(html).not.toContain('altre 2 offerte');
  });

  it.each([
    ['it', 'infermiere',
      'Nell’intero cantone c’è un solo annuncio attivo per infermiere.',
      'Nell’intero cantone gli annunci attivi per infermiere sono 12, comprese le ripubblicazioni.',
      'Nei due cantoni di Basilea c’è un solo annuncio attivo per infermiere.',
      'Nei due cantoni di Basilea gli annunci attivi per infermiere sono 12, comprese le ripubblicazioni.'],
    ['en', 'nurse',
      'Across the whole canton there is only one active nurse listing.',
      'Across the whole canton there are 12 active nurse listings, reposts included.',
      'Across the two Basel cantons there is only one active nurse listing.',
      'Across the two Basel cantons there are 12 active nurse listings, reposts included.'],
    ['de', 'Krankenpfleger',
      'Im ganzen Kanton gibt es nur ein aktives Inserat als Krankenpfleger.',
      'Im ganzen Kanton gibt es 12 aktive Inserate als Krankenpfleger, erneute Ausschreibungen mitgezählt.',
      'In den beiden Basler Kantonen gibt es nur ein aktives Inserat als Krankenpfleger.',
      'In den beiden Basler Kantonen gibt es 12 aktive Inserate als Krankenpfleger, erneute Ausschreibungen mitgezählt.'],
    ['fr', 'infirmier',
      'Dans l’ensemble du canton, on compte une seule annonce active pour infirmier.',
      'Dans l’ensemble du canton, on compte 12 annonces actives pour infirmier, republications comprises.',
      'Dans les deux cantons de Bâle, on compte une seule annonce active pour infirmier.',
      'Dans les deux cantons de Bâle, on compte 12 annonces actives pour infirmier, republications comprises.'],
  ] as const)('writes the total in %s, naming both Basel cantons, and nothing without a number', (locale, role, one, many, baselOne, baselMany) => {
    const snapshot: ProfessionJobsSnapshot = {
      liveCount: 1, fresh30Count: 0, medianSalaryChf: null, featured: [], jobs: [], topEmployers: [],
    };
    const render = (cityKey: 'lugano' | 'basel', cantonCount?: number): string =>
      renderProfessionCityPage({ locale, cityKey, id: 'infermiere', snapshot, cantonCount, distDir: '' }).html;
    expect(render('lugano', 1)).toContain(one);
    expect(render('lugano', 12)).toContain(many);
    expect(render('basel', 1)).toContain(baselOne);
    expect(render('basel', 12)).toContain(baselMany);
    for (const html of [render('lugano'), render('lugano', 0), render('basel', 0)]) {
      for (const sentence of [one, many, baselOne, baselMany]) {
        expect(html).not.toContain(sentence.slice(0, sentence.indexOf(role)));
      }
    }
  });

  it('links the canton page with the French article of the canton', () => {
    const snapshot: ProfessionJobsSnapshot = {
      liveCount: 1, fresh30Count: 0, medianSalaryChf: null, featured: [], jobs: [], topEmployers: [],
    };
    const link = (cityKey: string): string => renderProfessionCityPage({
      locale: 'fr', cityKey, id: 'infermiere', snapshot, cantonCount: 12, cantonPageHref: '/fr/x/', distDir: '',
    }).html;
    expect(link('winterthur')).toContain('Emploi infirmier dans le canton de Zurich');
    expect(link('aarau')).toMatch(/Emploi infirmier dans le canton d(?:'|&#39;)Argovie/);
    expect(link('lugano')).toContain('Emploi infirmier au Tessin');
  });

  it('names both Appenzell cantons, counted together', () => {
    const snapshot: ProfessionJobsSnapshot = {
      liveCount: 1, fresh30Count: 0, medianSalaryChf: null, featured: [], jobs: [], topEmployers: [],
    };
    const render = (locale: 'it' | 'en' | 'de' | 'fr'): string =>
      renderProfessionCityPage({ locale, cityKey: 'herisau', id: 'infermiere', snapshot, cantonCount: 12, distDir: '' }).html;
    expect(render('it')).toContain('Nei due cantoni di Appenzello gli annunci attivi per infermiere sono 12');
    expect(render('en')).toContain('Across the two Appenzell cantons there are 12 active nurse listings');
    expect(render('de')).toContain('In den beiden Appenzeller Kantonen gibt es 12 aktive Inserate');
    expect(render('fr')).toContain('Dans les deux cantons d’Appenzell, on compte 12 annonces actives');
  });

  it('suggests the job alert only under a short list', async () => {
    const tip = 'Con poche offerte conviene attivare l’avviso';
    expect(await page(lugano)).toContain(tip);
    _resetProfessionJobsAggregateCache();
    expect(await page([...lugano, nurseIn('lu4', 'Lugano'), nurseIn('lu5', 'Lugano')])).not.toContain(tip);
  });
});

describe('text-to-HTML ratio of the sparsest page the family can render', () => {
  const CDN = 'https://cdn.frontaliereticino.ch';
  /** What the build adds to dist after this plugin: CDN hints and CDN asset URLs. */
  const published = (html: string): string => html
    .replace('<head>', `<head><link rel="preconnect" href="${CDN}" crossorigin><link rel="dns-prefetch" href="${CDN}"><script>window.__CDN_DATA_BASE__="${CDN}"</script><link rel=preconnect href=${CDN} crossorigin>`)
    .replace(/(href|src)=("?)\/assets\//g, `$1=$2${CDN}/assets/`);

  // One offer, no date, contract or salary, the shortest names a listing can have.
  const job: FeaturedJob = {
    id: 'x', title: 'Job', titleByLocale: {}, company: 'AG', companyKey: null, companyDomain: null,
    city: 'Bern', addressLocality: 'Bern', canton: 'BE', contract: null, salaryMin: null, salaryMax: null,
    postedDate: '', daysAgo: 9999, slug: 'j', slugByLocale: {}, employmentType: null, url: null,
  };

  // The audit fails at 10%; the margin absorbs what a later markup change adds.
  // The family is every municipality: the first cities plus the extremes of
  // name and address length, which move the ratio.
  const byLength = [...PROFESSION_CITY_DEFS].sort((a, b) => a.plainName.length - b.plainName.length || a.key.localeCompare(b.key));
  const byKeyOverName = [...PROFESSION_CITY_DEFS].sort((a, b) => (b.key.length - b.plainName.length) - (a.key.length - a.plainName.length) || a.key.localeCompare(b.key));
  const sample = [...new Set([
    ...PROFESSION_CITY_DEFS.slice(0, PROFESSION_CITY_BASELINE_KEYS.length),
    ...byLength.slice(0, 8),
    ...byLength.slice(-8),
    ...byKeyOverName.slice(0, 8),
  ])];

  it.each(PROFESSION_LOCALES)('keeps the margin in %s, for every profession in the extreme cities', async (locale) => {
    const { PROFESSION_CITY_IDS: allIds } = await vi.importActual<typeof import('../build-plugins/professionCityData')>(
      '../build-plugins/professionCityData',
    );
    vi.useFakeTimers({ toFake: ['Date'] });
    // The shortest update sentence of the year.
    vi.setSystemTime(new Date('2027-05-01T10:00:00Z'));
    try {
      const low: string[] = [];
      let fewestWords = Infinity;
      for (const def of sample) {
        for (const id of allIds) {
          for (const topEmployers of [[], [{ name: 'AG', count: 1 }]]) {
            for (const others of [0, 1]) {
              const snapshot: ProfessionJobsSnapshot = {
                liveCount: 1, fresh30Count: 0, medianSalaryChf: null, featured: [job], jobs: [job], topEmployers,
              };
              const page = renderProfessionCityPage({
                locale, cityKey: def.key, id, snapshot, cantonCount: 1 + others, distDir: '',
              });
              fewestWords = Math.min(fewestWords, page.words);
              const html = published(page.html);
              const ratio = (Buffer.byteLength(extractVisibleText(html)) / Buffer.byteLength(html)) * 100;
              if (ratio < 10.5) low.push(`${def.key} ${id} ${ratio.toFixed(2)}`);
            }
          }
        }
      }
      expect(low).toEqual([]);
      // Each build pass renders its own locales, so the word gate would split a
      // pair between pages and bridges if it could fire in one locale only.
      expect(fewestWords).toBeGreaterThan(2 * MIN_INDEXABLE_WORDS);
    } finally {
      vi.useRealTimers();
    }
  }, 300_000);
});
