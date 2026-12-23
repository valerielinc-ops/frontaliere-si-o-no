/**
 * «Public administration» page per canton: which cantons get it, what it lists,
 * its sitemap, its reserved address and the links from and to the canton and
 * employer pages.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { employerProfilePagesPlugin } from '../build-plugins/employerProfilePagesPlugin';
import { localeJobsSplitPlugin } from '../build-plugins/localeJobsSplitPlugin';
import { buildReservedHubSlugs, jobsSeoPagesPlugin } from '../build-plugins/jobsSeoPagesPlugin';
import {
  emitPublicAdminCantonPages,
  PUBLIC_ADMIN_SITEMAP_FILE,
  renderPublicAdminCantonPage,
  type PublicAdminEmitResult,
} from '../build-plugins/publicAdminCantonPages';
import { planPublicAdminCantons, publicAdminPageDecision } from '../build-plugins/shared/publicAdminCantons';
import { PUBLIC_ADMIN_COPY, publicAdminDescription, publicAdminHeadlines } from '../build-plugins/shared/publicAdminCopy';
import {
  buildPublicAdminPath,
  PUBLIC_ADMIN_CANTONS,
  PUBLIC_ADMIN_SEGMENT,
  takesPublicAdminSlug,
} from '../build-plugins/shared/publicAdminPaths';
import { resolveSearchConsoleCompatTarget } from '../build-plugins/searchConsoleCompat';
import { resolveCantonSection } from '../build-plugins/shared/cantonSection';
import { swissDay } from '../build-plugins/shared/publicSectorListings';
import { _resetForTests as resetTrafficEvidence } from '../build-plugins/shared/trafficEvidenceFilter';
import { extractVisibleText } from '../scripts/audit-text-html-ratio.mjs';
import { parsePath } from '../services/router';
import { TITLE_MAX_CHARS, visibleLength } from '../services/seo/job-board-titles';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
type Locale = typeof LOCALES[number];

const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString();
const dayFromNow = (n: number) => swissDay(Date.now() + n * 86400000);

const DESCRIPTION = 'La posizione prevede la collaborazione con il gruppo di lavoro e la gestione delle attività quotidiane. Cerchiamo una persona con esperienza professionale, precisione e capacità organizzative. Offriamo formazione continua, un contratto stabile e condizioni di lavoro trasparenti. La sede è raggiungibile con i mezzi pubblici e il gruppo accompagna ogni nuova persona con un periodo di introduzione strutturato e momenti di confronto regolari.';
const perLocale = (value: (locale: Locale) => string) => Object.fromEntries(LOCALES.map((l) => [l, value(l)]));

let serial = 0;
function jobsOf(
  company: string,
  companyKey: string,
  canton: string,
  location: string,
  count: number,
  extra: (i: number) => Record<string, unknown> = () => ({}),
) {
  return Array.from({ length: count }, (_, i) => {
    serial += 1;
    const n = serial;
    return {
      id: `job-${n}`, slug: `job-${n}`, title: `Specialista ${n}`, company, companyKey, canton,
      location, addressLocality: location, description: DESCRIPTION, postingDateSource: 'reported',
      titleByLocale: perLocale(() => `Specialista ${n}`),
      slugByLocale: perLocale((l) => `${l}-job-${n}`),
      descriptionByLocale: perLocale(() => DESCRIPTION),
      postalCode: '3011', streetAddress: 'Marktgasse 1', streetAddressSource: 'listing-source',
      employmentType: 'FULL_TIME', contract: 'full-time', salaryMin: 70000, salaryMax: 90000,
      datePosted: daysAgo(2), postedDate: daysAgo(2), crawledAt: daysAgo(1), url: `https://example.test/${n}/`,
      ...extra(i),
    };
  });
}

const stated = (days: number) => ({ validThrough: dayFromNow(days), validThroughSource: 'source' });

const planOf = (jobs: readonly object[], published = false) =>
  planPublicAdminCantons(jobs, { now: Date.now(), isPublished: () => published });

describe('thresholds', () => {
  const decide = (total: number, bodiesAtFloor: number, largestBodyShare: number, published = false) =>
    publicAdminPageDecision({ total, bodiesAtFloor, largestBodyShare, published: () => published });

  it('lets a canton in from 10 openings, two bodies with 3 and no body above 85%', () => {
    expect(decide(10, 2, 0.7)).toBe(true);
    expect(decide(9, 2, 0.7)).toBe(false);
    expect(decide(10, 1, 0.7)).toBe(false);
    expect(decide(100, 2, 0.85)).toBe(true);
    expect(decide(100, 2, 0.86)).toBe(false);
  });

  it('keeps a published page down to 5 openings and drops it at 4', () => {
    expect(decide(9, 1, 1, true)).toBe(true);
    expect(decide(5, 0, 1, true)).toBe(true);
    expect(decide(4, 0, 1, true)).toBe(false);
  });

  it('asks the ledger only when the entry rule does not settle it', () => {
    expect(publicAdminPageDecision({
      total: 10, bodiesAtFloor: 2, largestBodyShare: 0.5,
      published: () => { throw new Error('not needed'); },
    })).toBe(true);
  });
});

describe('what is counted', () => {
  const base = () => [
    ...jobsOf('Stadt Zürich', 'stadt-zuerich', 'ZH', 'Zürich', 7),
    ...jobsOf('Kanton Zürich', 'kanton-zuerich', 'ZH', 'Zürich', 4),
  ];

  it('groups by employer, largest first', () => {
    const zh = planOf(base()).get('ZH')!;
    expect(zh.hasPage).toBe(true);
    expect(zh.total).toBe(11);
    expect(zh.employers.map((e) => [e.hubSlug, e.listings.length])).toEqual([['stadt-zurich', 7], ['kanton-zurich', 4]]);
  });

  it('leaves out old readings, passed deadlines, schools and private employers', () => {
    const zh = planOf([
      ...base(),
      ...jobsOf('Stadt Zürich', 'stadt-zuerich', 'ZH', 'Zürich', 2, () => ({ crawledAt: daysAgo(8) })),
      ...jobsOf('Stadt Zürich', 'stadt-zuerich', 'ZH', 'Zürich', 2, () => stated(-1)),
      ...jobsOf('Volksschule Stadt Luzern', 'volksschule-luzern', 'ZH', 'Zürich', 3),
      ...jobsOf('Audit Example SA', 'audit-example', 'ZH', 'Zürich', 3),
    ]).get('ZH')!;
    expect(zh.total).toBe(11);
  });

  it('counts the employer names of the Confederation as one body', () => {
    const be = planOf([
      ...jobsOf('Confederazione Svizzera', 'confederazione-ticino', 'BE', 'Bern', 6),
      ...jobsOf('Gruppe Verteidigung', 'swiss-armed-forces-vtg', 'BE', 'Bern', 6),
    ]).get('BE')!;
    expect(be.employers.length).toBe(2);
    expect(be.bodies).toBe(1);
    expect(be.hasPage).toBe(false);
  });

  it('gives no page where one body dominates', () => {
    const be = planOf([
      ...jobsOf('Kanton Bern', 'kanton-bern', 'BE', 'Bern', 20),
      ...jobsOf('Stadt Bern', 'stadt-bern', 'BE', 'Bern', 3),
    ]).get('BE')!;
    expect(be.largestBodyShare).toBeCloseTo(20 / 23);
    expect(be.hasPage).toBe(false);
  });

  it('never has Ticino and never guesses a canton', () => {
    const plan = planOf([
      ...jobsOf('Città di Lugano', 'citta-di-lugano', 'TI', 'Lugano', 6),
      ...jobsOf('Città di Bellinzona', 'citta-di-bellinzona', 'TI', 'Bellinzona', 6),
      ...jobsOf('Kanton Bern', 'kanton-bern', '', 'Homeoffice', 6),
    ], true);
    expect([...plan.keys()]).toEqual([]);
    expect(PUBLIC_ADMIN_CANTONS).not.toContain('TI');
  });
});

describe('the address is reserved', () => {
  it('for jobs and for hub slugs', () => {
    for (const segment of Object.values(PUBLIC_ADMIN_SEGMENT)) {
      expect(buildReservedHubSlugs().has(segment)).toBe(true);
      expect(takesPublicAdminSlug({ slug: segment })).toBe(true);
      expect(takesPublicAdminSlug({ slug: 'x', slugByLocale: { de: segment } })).toBe(true);
    }
    expect(takesPublicAdminSlug({ slug: `${PUBLIC_ADMIN_SEGMENT.it}-bern` })).toBe(false);
    const taken = jobsOf('Stadt Zürich', 'stadt-zuerich', 'ZH', 'Zürich', 1, () => ({ slug: PUBLIC_ADMIN_SEGMENT.it }));
    expect(planOf(taken).size).toBe(0);
  });

  it('is a static page for the router and resolves to itself for the Search Console check', () => {
    for (const canton of PUBLIC_ADMIN_CANTONS) {
      for (const locale of LOCALES) {
        const address = buildPublicAdminPath(locale, canton);
        expect(parsePath(address).route.staticOverlay, address).toBe(true);
        expect(resolveSearchConsoleCompatTarget(address)?.canonicalPath, address).toBe(address);
      }
    }
  });

  it('has one segment per language', () => {
    expect(LOCALES.map((l) => buildPublicAdminPath(l, 'VD'))).toEqual([
      `/${resolveCantonSection('it', 'VD')}/amministrazione-pubblica/`,
      `/en/${resolveCantonSection('en', 'VD')}/public-administration-jobs/`,
      `/de/${resolveCantonSection('de', 'VD')}/stellen-verwaltung/`,
      `/fr/${resolveCantonSection('fr', 'VD')}/emploi-administration/`,
    ]);
  });
});

describe('titles and descriptions', () => {
  it('uses the preposition of the canton and keeps «Concorsi» Italian', () => {
    expect(publicAdminHeadlines('it', 'VS', 21).title).toBe('Concorsi pubblici in Vallese: 21 posti nell’amministrazione');
    expect(publicAdminHeadlines('de', 'VS', 21).title).toBe('Stellen Verwaltung im Wallis: 21 offene Stellen');
    expect(publicAdminHeadlines('fr', 'VD', 67).title).toBe('Emploi administration dans le canton de Vaud : 67 postes ouverts');
    expect(publicAdminHeadlines('en', 'GR', 74).title).toBe('Public administration jobs in Graubünden: 74 openings');
  });

  it('stays within the title budget for every canton and tells them apart', () => {
    for (const locale of LOCALES) {
      const titles = PUBLIC_ADMIN_CANTONS.map((canton) => publicAdminHeadlines(locale, canton, 1234).title);
      expect(new Set(titles).size).toBe(titles.length);
      for (const title of titles) {
        expect(visibleLength(title), title).toBeLessThanOrEqual(TITLE_MAX_CHARS);
        expect(title).not.toMatch(/concours/i);
        if (locale !== 'it') expect(title).not.toMatch(/Concors/);
      }
    }
  });

  it('describes with count and employers, within 150 characters, without filler', () => {
    for (const locale of LOCALES) {
      for (const canton of PUBLIC_ADMIN_CANTONS) {
        const text = publicAdminDescription({
          locale, canton, total: 537, nextDeadline: '2999-01-15', readOn: '2026-12-23',
          employers: [{ name: 'Stadt Zürich', count: 349 }, { name: 'Kanton Zürich', count: 153 }],
        });
        expect(text.length, text).toBeLessThanOrEqual(150);
        expect(text).toContain('537');
        expect(text).not.toMatch(/quotidian|daily|täglich|chaque jour|frontalier|Grenzgänger/i);
      }
    }
  });

  it('names as many employers as fit, before any other sentence', () => {
    const text = publicAdminDescription({
      locale: 'de', canton: 'VD', total: 64, nextDeadline: '2999-12-23', readOn: '2026-12-23',
      employers: [{ name: 'État de Vaud', count: 48 }, { name: 'Schweizer Armee', count: 9 }, { name: 'Schweizerische Eidgenossenschaft', count: 7 }],
    });
    expect(text).toContain('Arbeitgeber: État de Vaud (48), Schweizer Armee (9).');
    expect(text.length).toBeLessThanOrEqual(150);
  });

  it('reaches the snippet floor with facts, so nothing generic gets appended', () => {
    for (const locale of LOCALES) {
      for (const canton of PUBLIC_ADMIN_CANTONS) {
        for (const name of ['VTG', 'Kanton Zürich', 'Staat Wallis', 'Kanton Appenzell Ausserrhoden']) {
          for (const nextDeadline of ['', '2999-09-30']) {
            const text = publicAdminDescription({
              locale, canton, total: 5, nextDeadline, readOn: '2026-09-30', employers: [{ name, count: 5 }],
            });
            expect(text.length, text).toBeGreaterThanOrEqual(120);
            expect(text.length, text).toBeLessThanOrEqual(150);
          }
        }
      }
    }
  });
});

describe('emitted pages and links', () => {
  let root: string;
  let result: PublicAdminEmitResult;
  let pastDeadlineTitles: string[];
  const file = (address: string) => path.join(root, 'dist', address.replace(/^\/+/, ''), 'index.html');
  const read = (address: string) => fs.readFileSync(file(address), 'utf8');
  const dom = (address: string): Document => new JSDOM(read(address)).window.document;
  const adminLinks = (address: string) => [...dom(address).querySelectorAll('a[data-public-admin-link]')]
    .map((a) => a.getAttribute('href'));
  const sectionRoot = (locale: Locale, canton: string) =>
    `${locale === 'it' ? '' : `/${locale}`}/${resolveCantonSection(locale, canton)}/`;
  const company = { it: 'azienda', en: 'company', de: 'unternehmen', fr: 'entreprise' } as const;
  const hub = (locale: Locale, canton: string, slug: string) => `${sectionRoot(locale, canton)}${company[locale]}-${slug}/`;
  const jsonLd = (address: string) => [...dom(address).querySelectorAll('script[type="application/ld+json"]')]
    .map((script) => JSON.parse(script.textContent || '{}'));

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'public-admin-canton-'));
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
    fs.symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
    fs.writeFileSync(path.join(root, 'dist/index.html'), '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>');
    fs.copyFileSync(path.resolve('data/canton-url-slugs.json'), path.join(root, 'data/canton-url-slugs.json'));
    // GR and SG were published once; the ledger stores paths without the slash.
    const published = ['GR', 'SG'].map((canton) => buildPublicAdminPath('it', canton).replace(/\/$/, ''));
    fs.writeFileSync(
      path.join(root, 'data/url-first-seen.json'),
      JSON.stringify(Object.fromEntries(published.map((p) => [p, '2026-10-01']))),
    );

    const past = jobsOf('Stadt Zürich', 'stadt-zuerich', 'ZH', 'Zürich', 2, () => stated(-5));
    pastDeadlineTitles = past.map((job) => job.title);
    fs.writeFileSync(path.join(root, 'data/jobs.json'), JSON.stringify([
      ...jobsOf('Stadt Zürich', 'stadt-zuerich', 'ZH', 'Zürich', 7, (i) => ({
        companyDomain: 'stadt-zuerich.ch',
        ...(i === 0 ? stated(20) : {}),
        // A window computed by us, not stated by the source.
        ...(i === 1 ? { validThrough: dayFromNow(40) } : {}),
        // A workload stated in the title only.
        ...(i === 2 ? { title: 'Jurist 40%', titleByLocale: perLocale(() => 'Jurist 40%') } : {}),
        // A percentage that is not a workload: the row stays full-time.
        ...(i === 3 ? { title: 'Jurist, 50% Reisen inklusive', titleByLocale: perLocale(() => 'Jurist, 50% Reisen inklusive') } : {}),
      })),
      ...past,
      ...jobsOf('Kanton Zürich', 'kanton-zuerich', 'ZH', 'Zürich', 4),
      ...jobsOf('Confederazione Svizzera', 'confederazione-ticino', 'BE', 'Bern', 12),
      ...jobsOf('Stadt Bern', 'stadt-bern', 'BE', 'Bern', 2),
      ...jobsOf('Kanton Graubünden', 'kanton-gr', 'GR', 'Chur', 4),
      ...jobsOf('Stadt Chur', 'stadt-chur', 'GR', 'Chur', 2),
      ...jobsOf('Kanton St. Gallen', 'kanton-st-gallen', 'SG', 'St. Gallen', 4),
      ...jobsOf('Città di Lugano', 'citta-di-lugano', 'TI', 'Lugano', 12),
    ]));
    resetTrafficEvidence();
    // Registration order of vite.config.ts.
    await (employerProfilePagesPlugin(root).closeBundle as () => Promise<void>)();
    (localeJobsSplitPlugin(root).closeBundle as () => void)();
    await (jobsSeoPagesPlugin(root).closeBundle as () => Promise<void>)();
    result = await emitPublicAdminCantonPages({ rootDir: root, distDir: path.join(root, 'dist') });
  }, 300000);

  afterAll(() => {
    resetTrafficEvidence();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }, 60000);

  it('writes the page where the canton qualifies or stays above the exit floor', () => {
    expect([...result.pagePaths].sort()).toEqual(
      ['ZH', 'GR'].flatMap((canton) => LOCALES.map((l) => buildPublicAdminPath(l, canton))).sort(),
    );
    expect(result.pagePaths.length + result.bridgePaths.length).toBe(PUBLIC_ADMIN_CANTONS.length * LOCALES.length);
  });

  it('writes a noindex bridge to the canton job board everywhere else', () => {
    // BE: one body dominates. SG: published, but under 5. VD: nothing at all.
    for (const canton of ['BE', 'SG', 'VD']) {
      for (const locale of LOCALES) {
        const document = dom(buildPublicAdminPath(locale, canton));
        expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toMatch(/noindex,\s*follow/);
        expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toContain(sectionRoot(locale, canton));
        expect(read(buildPublicAdminPath(locale, canton))).not.toContain('data-public-admin-employer');
      }
    }
  });

  it('has nothing for Ticino', () => {
    for (const locale of LOCALES) {
      expect(fs.existsSync(file(`${sectionRoot(locale, 'TI')}${PUBLIC_ADMIN_SEGMENT[locale]}/`))).toBe(false);
    }
  });

  it('lists in the sitemap exactly the indexable pages', () => {
    const xml = fs.readFileSync(path.join(root, 'dist', PUBLIC_ADMIN_SITEMAP_FILE), 'utf8');
    const locs = [...xml.matchAll(/<loc>https?:\/\/[^/]+([^<]+)<\/loc>/g)].map((m) => m[1]);
    expect(locs.sort()).toEqual([...result.pagePaths].sort());
    for (const loc of locs) {
      expect(dom(loc).querySelector('meta[name="robots"]')?.getAttribute('content')).toMatch(/^index,\s*follow/);
    }
  });

  it.each(LOCALES)('lists openings by employer in %s, with working links', (locale) => {
    const address = buildPublicAdminPath(locale, 'ZH');
    const document = dom(address);
    const { title, h1 } = publicAdminHeadlines(locale, 'ZH', 11);
    expect(document.title.replace(' | Frontaliere Ticino', '')).toBe(title);
    expect(document.querySelector('h1')?.textContent).toBe(h1);
    expect(document.documentElement.lang).toContain(locale);
    expect(document.querySelectorAll('link[rel="alternate"][hreflang]').length).toBeGreaterThanOrEqual(4);

    const blocks = [...document.querySelectorAll('[data-public-admin-employer]')];
    expect(blocks.map((b) => b.getAttribute('data-public-admin-employer'))).toEqual(['stadt-zurich', 'kanton-zurich']);
    expect(blocks[0].querySelector('h2')?.textContent).toBe(`Stadt Zürich: ${PUBLIC_ADMIN_COPY[locale].openings(7)}`);
    expect(blocks[0].querySelector('a[href="https://stadt-zuerich.ch/"]')).not.toBeNull();
    for (const [i, slug] of ['stadt-zurich', 'kanton-zurich'].entries()) {
      expect(blocks[i].querySelector(`a[href="${hub(locale, 'ZH', slug)}"]`)).not.toBeNull();
      expect(fs.existsSync(file(hub(locale, 'ZH', slug))), hub(locale, 'ZH', slug)).toBe(true);
    }

    const main = document.querySelector('[data-public-admin-employer]')!.closest('.cl-fun')!;
    const internal = [...main.querySelectorAll('a[href^="/"]')]
      .map((a) => a.getAttribute('href')!)
      .filter((href) => href !== '/' && href !== `/${locale}/`);
    expect(internal.filter((href) => href.includes('-job-')).length).toBeGreaterThanOrEqual(11);
    // Job details, employer pages, canton board, school and healthcare hubs.
    for (const href of internal) expect(fs.existsSync(file(href)), href).toBe(true);
  });

  it('never shows a passed deadline, nor one the source did not state', () => {
    for (const locale of LOCALES) {
      const html = read(buildPublicAdminPath(locale, 'ZH'));
      // The minifier drops the attribute quotes.
      expect(html).toMatch(new RegExp(`datetime="?${dayFromNow(20)}`));
      expect(html).not.toMatch(new RegExp(`datetime="?${dayFromNow(-5)}`));
      expect(html).not.toMatch(new RegExp(`datetime="?${dayFromNow(40)}`));
      for (const title of pastDeadlineTitles) expect(html).not.toMatch(new RegExp(`${title}(?!\\d)`));
    }
  });

  it('writes each row from what the ad declares', () => {
    const rows = [...dom(buildPublicAdminPath('it', 'ZH')).querySelectorAll('[data-public-admin-employer="stadt-zurich"] li a')];
    expect(rows).toHaveLength(7);
    const partTime = rows.filter((row) => row.textContent?.includes('Jurist 40%'));
    expect(partTime).toHaveLength(1);
    expect(partTime[0].textContent).not.toContain('Tempo pieno');
    for (const row of rows) {
      expect(row.textContent).toContain('Zürich');
      if (row !== partTime[0]) expect(row.textContent).toContain('Tempo pieno');
      expect(row.textContent).toContain('Pubblicato il');
      expect(row.textContent).not.toContain('CHF');
    }
    expect(rows.filter((row) => row.textContent?.includes('Candidature entro'))).toHaveLength(1);
  });

  it('carries the ad units of the sibling list pages and keeps the text share above the audit floor', () => {
    for (const locale of LOCALES) {
      const html = read(buildPublicAdminPath(locale, 'ZH'));
      expect(html).toContain('ft-driveby-ad');
      const ratio = Buffer.byteLength(extractVisibleText(html)) / Buffer.byteLength(html);
      expect(ratio, `${locale} ${ratio}`).toBeGreaterThan(0.1);
    }
  });

  it('keeps at most three in-feed units on a long list', () => {
    const data = planOf([
      ...jobsOf('Stadt Zürich', 'stadt-zuerich', 'ZH', 'Zürich', 40),
      ...jobsOf('Kanton Zürich', 'kanton-zuerich', 'ZH', 'Zürich', 40),
    ]).get('ZH')!;
    const { html } = renderPublicAdminCantonPage({ locale: 'it', data });
    expect(html.match(/ft-infeed-ad/g)).toHaveLength(3);
    // Rows are capped per employer, the heading still gives the whole count.
    expect(html.match(/class="?border-b border-edge/g)).toHaveLength(60);
    expect(html).toContain('Stadt Zürich: 40 posti');
  });

  it('is a list page: ItemList and BreadcrumbList, never JobPosting', () => {
    const address = buildPublicAdminPath('it', 'ZH');
    const types = jsonLd(address).map((data) => data['@type']);
    expect(types).toContain('BreadcrumbList');
    expect(types).toContain('ItemList');
    expect(read(address)).not.toContain('"JobPosting"');
    expect(jsonLd(address).find((data) => data['@type'] === 'ItemList').numberOfItems).toBe(11);
  });

  it.each(LOCALES)('is linked in %s from the canton page and the employer pages, only where it exists', (locale) => {
    const zh = buildPublicAdminPath(locale, 'ZH');
    expect(adminLinks(sectionRoot(locale, 'ZH'))).toEqual([zh]);
    expect(adminLinks(hub(locale, 'ZH', 'stadt-zurich'))).toEqual([zh]);
    expect(adminLinks(hub(locale, 'ZH', 'kanton-zurich'))).toEqual([zh]);
    // GR stays through the exit rule: the links stay with it.
    expect(adminLinks(sectionRoot(locale, 'GR'))).toEqual([buildPublicAdminPath(locale, 'GR')]);
    for (const canton of ['BE', 'SG']) expect(adminLinks(sectionRoot(locale, canton))).toEqual([]);
    expect(adminLinks(hub(locale, 'BE', 'confederazione-svizzera'))).toEqual([]);
  });

  it('stops the build when the ledger cannot say what is published', async () => {
    const broken = fs.mkdtempSync(path.join(os.tmpdir(), 'public-admin-ledger-'));
    try {
      fs.mkdirSync(path.join(broken, 'data'), { recursive: true });
      fs.writeFileSync(path.join(broken, 'data/jobs.json'), JSON.stringify(jobsOf('Kanton Bern', 'kanton-bern', 'BE', 'Bern', 6)));
      resetTrafficEvidence();
      await expect(emitPublicAdminCantonPages({ rootDir: broken, distDir: path.join(broken, 'dist') }))
        .rejects.toThrow(/published/);
    } finally {
      resetTrafficEvidence();
      fs.rmSync(broken, { recursive: true, force: true });
    }
  });
});
