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
import { buildProfessionCityPath } from '../build-plugins/professionCityData';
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
import { URL_FIRST_SEEN_SHARD_IDS } from '../scripts/lib/url-first-seen-store.mjs';

vi.mock('../build-plugins/professionCityData', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../build-plugins/professionCityData')>();
  // `winterthur` stands for a city added later: none of its URLs exists today.
  return { ...actual, PROFESSION_CITY_KEYS: ['lugano', 'zurich', 'winterthur'] };
});

vi.mock('../build-plugins/professionLandingsData', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../build-plugins/professionLandingsData')>();
  return { ...actual, PROFESSION_IDS: ['infermiere', 'autista'] };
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
    expect(counts?.lugano.autista).toBe(0);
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
    expect(html.indexOf('Vedi tutte le 3 offerte')).toBeGreaterThan(first);
    expect(html.indexOf('Offerte attive</')).toBeGreaterThan(html.indexOf('Vedi tutte le 3 offerte'));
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
    // Running text uses the Italian name without the qualifier.
    expect(headline('it', 'zurich', 2).html).toContain('Infermiere · Zurigo</span>');
  });
});

describe('first ad unit and update date', () => {
  const job = (n: number): FeaturedJob => ({
    id: `a${n}`, title: `Offer ${n}`, titleByLocale: {}, company: `ACME ${n}`, companyKey: null, companyDomain: null,
    city: 'Lugano', addressLocality: 'Lugano', canton: 'TI', contract: null, salaryMin: null, salaryMax: null,
    postedDate: '', daysAgo: 9999, slug: `a${n}`, slugByLocale: {}, employmentType: null, url: null,
  });
  const render = (locale: ProfessionLocale, count: number): string => {
    const jobs = Array.from({ length: count }, (_, i) => job(i));
    const snapshot: ProfessionJobsSnapshot = {
      liveCount: count, fresh30Count: 0, medianSalaryChf: null, featured: jobs.slice(0, 3), jobs, topEmployers: [],
    };
    return renderProfessionCityPage({ locale, cityKey: 'lugano', id: 'infermiere', snapshot, distDir: '' }).html;
  };
  const slots = (html: string): string[] =>
    [...html.matchAll(/<ins\b[^>]*\bdata-ad-slot="?(\d+)/g)].map((m) => m[1]);
  const insAt = (html: string): number => html.search(/<ins\b[^>]*data-ad-slot/);
  const offerRows = (html: string): number => html.match(/\/cerca-lavoro-ticino\/a\d+\//g)?.length ?? 0;
  const list = (html: string): string => /<section data-profession-city-offers[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';

  it.each([3, 4])('with %i offers the ad follows the whole list, before the link to all of them', (count) => {
    const html = render('it', count);
    expect(list(html)).not.toContain('<ins');
    expect(offerRows(list(html))).toBe(count);
    expect(insAt(html)).toBeGreaterThan(html.indexOf(list(html)) + list(html).length);
    expect(insAt(html)).toBeLessThan(html.indexOf(`Vedi tutte le ${count} offerte`));
    // 48 px of tap height for the link that follows the list.
    expect(html).toMatch(/class="inline-block py-3 [^"]*">Vedi tutte/);
  });

  it.each([5, 30])('with %i offers the ad sits in its own list item after the third', (count) => {
    const html = render('it', count);
    const section = list(html);
    expect(offerRows(section)).toBe(count);
    expect(offerRows(section.slice(0, insAt(section)))).toBe(3);
    // Every <ins> is inside an <li>: the list has no other kind of child.
    const items = section.match(/<li\b[\s\S]*?<\/li>/g) ?? [];
    expect(items).toHaveLength(count + 1);
    expect(items[3]).toContain('<ins');
    expect(items[3]).toContain('ft-driveby-ad');
    expect(section.replace(/<li\b[\s\S]*?<\/li>/g, '')).not.toMatch(/<(?:ins|div|a)\b/);
  });

  // Same sequences the renderer produced with the ad under the list; the end
  // multiplex is content-gated and appears only on the long list.
  it.each([
    [3, false],
    [4, false],
    [5, false],
    [30, true],
  ] as const)('with %i offers keeps the same units in the same order', (count, multiplex) => {
    expect(slots(render('it', count))).toEqual([
      AD_SLOTS.FT_DRIVEBY_ATF_DISPLAY.slot,
      AD_SLOTS.ARTICLE_INLINE_MOBILE.slot,
      ...(multiplex ? [AD_SLOTS.SSG_END_MULTIPLEX.slot] : []),
    ]);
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
