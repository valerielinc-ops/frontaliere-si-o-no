/**
 * Employer pages of public administrations: who counts as one, the name per
 * language, title/H1/description/breadcrumbs, and the stated deadline in rows.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { employerProfilePagesPlugin } from '../build-plugins/employerProfilePagesPlugin';
import { localeJobsSplitPlugin } from '../build-plugins/localeJobsSplitPlugin';
import { jobsSeoPagesPlugin } from '../build-plugins/jobsSeoPagesPlugin';
import { renderJobCardHtml } from '../build-plugins/shared/jobCardHtml';
import { formatDeadlineSentence } from '../build-plugins/shared/jobPostedDate';
import { publicEmployerHubCopy } from '../build-plugins/shared/publicEmployerCopy';
import { PUBLIC_EMPLOYERS, publicEmployerOf } from '../build-plugins/shared/publicEmployers';
import { isPublicSectorEmployerJob, openListingDeadline, swissDay } from '../build-plugins/shared/publicSectorListings';
import { resolveCantonSection } from '../build-plugins/shared/cantonSection';
import { TITLE_MAX_CHARS, visibleLength } from '../services/seo/job-board-titles';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
type Locale = typeof LOCALES[number];
const CANTONS: Record<string, Record<Locale, string>> = {
  TI: { it: 'Ticino', en: 'Ticino', de: 'Tessin', fr: 'Tessin' },
  BE: { it: 'Berna', en: 'Bern', de: 'Bern', fr: 'Berne' },
  ZH: { it: 'Zurigo', en: 'Zürich', de: 'Zürich', fr: 'Zurich' },
  GR: { it: 'Grigioni', en: 'Graubünden', de: 'Graubünden', fr: 'Grisons' },
  AR: { it: 'Appenzello Esterno', en: 'Appenzell Outer Rhodes', de: 'Appenzell Ausserrhoden', fr: 'Appenzell Rhodes-Extérieures' },
  BL: { it: 'Basilea Campagna', en: 'Basel-Country', de: 'Baselland', fr: 'Bâle-Campagne' },
  BASILEA: { it: 'Basilea', en: 'Basel', de: 'Basel', fr: 'Bâle' },
  APPENZELLO: { it: 'Appenzello', en: 'Appenzell', de: 'Appenzell', fr: 'Appenzell' },
};
const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString();
const dayFromNow = (n: number) => swissDay(Date.now() + n * 86400000);

const copyFor = (
  key: string,
  locale: Locale,
  hubCanton: string,
  count: number,
  extra: Record<string, unknown> = {},
) => publicEmployerHubCopy(PUBLIC_EMPLOYERS[key], {
  locale,
  hubCanton,
  cantonDisplay: CANTONS[hubCanton][locale],
  now: Date.now(),
  jobs: Array.from({ length: count }, (_, i) => ({
    title: `Sachbearbeiter ${i}`, company: PUBLIC_EMPLOYERS[key].names.it, location: 'Bern', ...extra,
  })),
});

describe('who is a public administration', () => {
  it.each([
    ['Stadt Winterthur', 'stadt-winterthur'],
    ['Kanton Bern', 'kanton-bern'],
    ['Città di Lugano', 'citta-di-lugano'],
    ['Etat de Fribourg', 'etat-de-fribourg'],
    ['Police Lavaux', 'policelavaux-ch'],
    ['Volksschule Stadt Luzern', 'volksschule-luzern'],
    ['Comune di Massagno', 'comune-di-massagno'],
  ])('%s is one', (company, companyKey) => {
    expect(publicEmployerOf({ company, companyKey })).not.toBeNull();
    expect(isPublicSectorEmployerJob({ company, companyKey })).toBe(true);
  });

  it.each([
    ['Comune di Chiasso', ''],
    ['EOC – Ente Ospedaliero Cantonale', 'eoc-ente-ospedaliero-cantonale'],
    ['SUPSI / DTI', 'supsi-dti'],
    ['Polizia Cantonale', 'seco-jobroom'],
  ])('%s stays public by the name rule alone', (company, companyKey) => {
    expect(isPublicSectorEmployerJob({ company, companyKey })).toBe(true);
    expect(publicEmployerOf({ company, companyKey })).toBeNull();
  });

  it.each([
    ['SH POWER', 'stadt-schaffhausen'],
    ['Stadt-Metzg AG', 'seco-jobroom'],
    ['Campus Muristalden', 'ksml'],
    ['Verein Berner Tagesschulen', 'bernertagesschulen-ch'],
    ['Stadtspital Zürich', 'stadtspital-zuerich'],
    ['Banque Cantonale Vaudoise', 'bcv'],
    ['Universität Bern', 'unibe'],
    ['Acme AG', 'constructor'],
  ])('%s does not get in', (company, companyKey) => {
    expect(publicEmployerOf({ company, companyKey })).toBeNull();
    expect(isPublicSectorEmployerJob({ company, companyKey })).toBe(false);
  });

  it('gives a name per language only to bodies that work in several', () => {
    expect(PUBLIC_EMPLOYERS['confederazione-ticino'].names).toEqual({
      it: 'Confederazione Svizzera', en: 'Swiss Confederation', de: 'Schweizerische Eidgenossenschaft', fr: 'Confédération suisse',
    });
    expect(PUBLIC_EMPLOYERS['kanton-gr'].names.it).toBe('Cantone dei Grigioni');
    expect(new Set(Object.values(PUBLIC_EMPLOYERS['stadt-zuerich'].names))).toEqual(new Set(['Stadt Zürich']));
    expect(new Set(Object.values(PUBLIC_EMPLOYERS['etat-de-vaud'].names))).toEqual(new Set(['État de Vaud']));
  });
});

describe('headline', () => {
  it('takes the searched form, without «chez … à …»', () => {
    expect(copyFor('etat-de-fribourg', 'fr', 'ZH', 0).headline).toBe('Emploi État de Fribourg à Zurich');
    expect(copyFor('stadt-zuerich', 'de', 'ZH', 333).headline).toBe('Stellen Stadt Zürich: 333 offene Stellen');
    expect(copyFor('confederazione-ticino', 'it', 'BE', 201).headline).toBe('Concorsi e lavoro Confederazione: 201 posti a Berna');
    expect(copyFor('confederazione-ticino', 'de', 'BE', 201).headline).toBe('Stellen Bund in Bern: 201 offene Stellen');
    expect(copyFor('etat-de-vaud', 'fr', 'BE', 7).headline).toBe('Emploi État de Vaud à Berne : 7 postes ouverts');
  });

  it('names no place at home', () => {
    expect(copyFor('etat-de-fribourg', 'en', 'ZH', 9).headline).toBe('Canton of Fribourg jobs in Zürich: 9 openings');
    expect(copyFor('amministrazione-cantonale-ti', 'it', 'TI', 24).headline)
      .toBe('Concorsi e lavoro Amministrazione Cantonale Ticino: 24 posti');
    expect(copyFor('kanton-bern', 'fr', 'BE', 230).headline).toBe('Emploi Canton de Berne : 230 postes ouverts');
  });

  it('is at home in a hub two cantons share', () => {
    expect(copyFor('kanton-basel-landschaft', 'de', 'BASILEA', 78).headline)
      .toBe('Stellen Kanton Basel-Landschaft: 78 offene Stellen');
    expect(copyFor('kanton-appenzell-ausserrhoden', 'en', 'APPENZELLO', 3).headline)
      .toBe('Kanton Appenzell Ausserrhoden jobs');
  });

  it('leaves the count out of a short list', () => {
    expect(copyFor('citta-di-lugano', 'it', 'TI', 4).headline).toBe('Concorsi e lavoro Città di Lugano');
    expect(copyFor('citta-di-lugano', 'it', 'TI', 5).headline).toBe('Concorsi e lavoro Città di Lugano: 5 posti aperti');
  });

  it('stays within the budget and tells the hubs of a body apart, for every body, canton and language', () => {
    // The hubs that exist: AR and BL are served by the shared group hubs.
    const cantons = ['TI', 'BE', 'ZH', 'GR', 'APPENZELLO', 'BASILEA'];
    for (const [key, employer] of Object.entries(PUBLIC_EMPLOYERS)) {
      for (const locale of LOCALES) {
        for (const count of [1, 5, 9999]) {
          const headlines = cantons.map((canton) => copyFor(key, locale, canton, 1).headline);
          const counted = copyFor(key, locale, cantons[count === 1 ? 0 : 4], count === 9999 ? 1000 : count).headline;
          for (const headline of [...headlines, counted]) {
            expect(visibleLength(headline), headline).toBeLessThanOrEqual(TITLE_MAX_CHARS);
            expect(headline).not.toMatch(/\bchez\b|concours/i);
            if (locale !== 'it') expect(headline).not.toMatch(/Concors/);
          }
          expect(new Set(headlines).size, `${key} ${locale}`).toBe(cantons.length);
          expect(employer.names[locale]).toBeTruthy();
        }
      }
    }
  });
});

describe('description', () => {
  it('states count, next open deadline, places and roles, and nothing else', () => {
    const { description } = copyFor('stadt-zuerich', 'de', 'ZH', 6, { deadline: '2999-01-15' });
    expect(description).toBe(
      'Stadt Zürich: 6 offene Stellen. Nächste Bewerbungsfrist: 15. Januar 2999. Arbeitsorte: Bern. Gesucht: Sachbearbeiter 0; Sachbearbeiter 1.',
    );
  });

  it('fills a short text with the latest reported posting date, never with filler', () => {
    const { description } = copyFor('citta-di-lugano', 'it', 'TI', 1, {
      datePosted: '2026-11-20', postingDateSource: 'reported',
    });
    expect(description).toBe(
      'Città di Lugano: 1 posto aperto. Sedi: Bern. Tra i ruoli: Sachbearbeiter 0. Offerta più recente pubblicata il 20 novembre 2026.',
    );
  });

  it('says nothing about a posting date the source does not report', () => {
    const { description } = copyFor('citta-di-lugano', 'it', 'TI', 1, { datePosted: '2026-11-20', postingDateSource: 'first-seen' });
    expect(description).not.toMatch(/pubblicata/);
  });

  it('writes the first of the month as an ordinal where the language does', () => {
    const first = (locale: 'it' | 'fr') => copyFor('stadt-zuerich', locale, 'ZH', 6, { deadline: '2999-01-01' }).description;
    expect(first('fr')).toContain('Prochain délai de candidature : 1er janvier 2999.');
    expect(first('it')).toContain('Prossima scadenza: 1° gennaio 2999.');
  });

  it('never announces a past deadline', () => {
    const { description } = copyFor('stadt-zuerich', 'it', 'ZH', 6, { deadline: '2000-01-15' });
    expect(description).not.toMatch(/2000|scadenza/i);
  });
});

describe('stated deadline in a row', () => {
  const job = { title: 'Jurist', company: 'Stadt Zürich', location: 'Zürich' };

  it('is read from the source only, and only while open', () => {
    const now = Date.now();
    expect(openListingDeadline({ deadline: dayFromNow(3) }, now)).toBe(dayFromNow(3));
    expect(openListingDeadline({ deadline: dayFromNow(0) }, now)).toBe(dayFromNow(0));
    expect(openListingDeadline({ deadline: dayFromNow(-1) }, now)).toBe('');
    expect(openListingDeadline({ validThrough: dayFromNow(30) }, now)).toBe('');
    expect(openListingDeadline({ validThrough: dayFromNow(30), validThroughSource: 'source' }, now)).toBe(dayFromNow(30));
    // Not calendar dates: printing them, or the day they roll over to, would invent a deadline.
    for (const deadline of ['2999-02-30', '2999-13-45']) expect(openListingDeadline({ deadline }, now)).toBe('');
  });

  it('adds one chip and leaves the row byte-identical without it', () => {
    for (const locale of LOCALES) {
      const plain = renderJobCardHtml(job, { href: '/x/', locale });
      expect(renderJobCardHtml(job, { href: '/x/', locale, applicationDeadline: '' })).toBe(plain);
      const dated = renderJobCardHtml(job, { href: '/x/', locale, applicationDeadline: '2027-01-15' });
      const chip = `<span class="jc-chip"><time datetime="2027-01-15">${formatDeadlineSentence('2027-01-15', locale)}</time></span>`;
      expect(dated).toContain(chip);
      expect(dated.replace(chip, '')).toBe(plain);
    }
  });

  it('is written correctly in each language', () => {
    expect(formatDeadlineSentence('2027-01-15', 'it')).toBe('Candidature entro il 15 gennaio 2027');
    expect(formatDeadlineSentence('2027-01-08', 'it')).toBe('Candidature entro l’8 gennaio 2027');
    expect(formatDeadlineSentence('2027-01-01', 'it')).toBe('Candidature entro il 1° gennaio 2027');
    expect(formatDeadlineSentence('2027-01-15', 'en')).toBe('Apply by 15 January 2027');
    expect(formatDeadlineSentence('2027-01-15', 'de')).toBe('Bewerbung bis 15. Januar 2027');
    expect(formatDeadlineSentence('2027-01-01', 'fr')).toBe('Candidature jusqu’au 1er janvier 2027');
  });
});

describe('emitted employer pages', () => {
  const prefix = (locale: Locale) => (locale === 'it' ? '' : `${locale}/`);
  const company = { it: 'azienda', en: 'company', de: 'unternehmen', fr: 'entreprise' } as const;
  let root: string;
  const page = (locale: Locale, canton: string, slug: string): Document => new JSDOM(fs.readFileSync(
    path.join(root, 'dist', `${prefix(locale)}${resolveCantonSection(locale, canton)}/${company[locale]}-${slug}`, 'index.html'),
    'utf8',
  )).window.document;
  const crumbs = (document: Document): string[] => [...document.querySelectorAll('script[type="application/ld+json"]')]
    .map((script) => JSON.parse(script.textContent || '{}'))
    .find((data) => data['@type'] === 'BreadcrumbList')
    .itemListElement.map((item: { name: string }) => item.name);
  const title = (document: Document) => document.title.replace(' | Frontaliere Ticino', '');
  const h1 = (document: Document) => document.querySelector('h1')?.textContent;
  const metaDescription = (document: Document) => document.querySelector('meta[name="description"]')?.getAttribute('content') ?? '';
  const deadlineChips = (document: Document) => [...document.querySelectorAll('.jc-chip time')]
    .filter((time) => /entro|Apply by|Bewerbung bis|jusqu/.test(time.textContent ?? ''));

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'public-employer-hub-'));
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
    fs.symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
    fs.writeFileSync(path.join(root, 'dist/index.html'), '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>');
    fs.copyFileSync(path.resolve('data/canton-url-slugs.json'), path.join(root, 'data/canton-url-slugs.json'));
    const description = 'La posizione prevede la collaborazione con il gruppo di lavoro e la gestione delle attività quotidiane. Cerchiamo una persona con esperienza professionale, precisione e capacità organizzative. Offriamo formazione continua, un contratto stabile e condizioni di lavoro trasparenti. La sede è raggiungibile con i mezzi pubblici e il gruppo accompagna ogni nuova persona con un periodo di introduzione strutturato e momenti di confronto regolari.';
    const perLocale = (value: (locale: Locale) => string) => Object.fromEntries(LOCALES.map((l) => [l, value(l)]));
    let next = 0;
    const jobsOf = (employer: string, companyKey: string, canton: string, location: string, count: number) =>
      Array.from({ length: count }, (_, i) => {
        next += 1;
        return {
          id: `job-${next}`, slug: `job-${next}`, title: `Specialista ${next}`, company: employer, companyKey, canton,
          location, addressLocality: location, description, postingDateSource: 'reported',
          // Only ads admitted to the job sitemap get a row: complete locale fields.
          titleByLocale: perLocale(() => `Specialista ${next}`),
          slugByLocale: perLocale((l) => `${l}-job-${next}`),
          descriptionByLocale: perLocale(() => description),
          postalCode: '3011', streetAddress: 'Marktgasse 1', streetAddressSource: 'listing-source',
          employmentType: 'FULL_TIME', salaryMin: 70000, salaryMax: 90000,
          datePosted: daysAgo(2), postedDate: daysAgo(2), crawledAt: daysAgo(1), url: `https://example.test/${next}/`,
          // First ad of each employer: open deadline. Second: passed. Third: a
          // window computed by us, not stated by the source.
          ...(i === 0 ? { validThrough: dayFromNow(20), validThroughSource: 'source' } : {}),
          ...(i === 1 ? { validThrough: dayFromNow(-5), validThroughSource: 'source' } : {}),
          ...(i === 2 ? { validThrough: dayFromNow(40) } : {}),
        };
      });
    fs.writeFileSync(path.join(root, 'data/jobs.json'), JSON.stringify([
      ...jobsOf('Stadt Zürich', 'stadt-zuerich', 'ZH', 'Zürich', 6),
      ...jobsOf('Etat de Fribourg', 'etat-de-fribourg', 'FR', 'Fribourg', 5),
      ...jobsOf('Confederazione Svizzera', 'confederazione-ticino', 'BE', 'Bern', 5),
      ...jobsOf('Città di Lugano', 'citta-di-lugano', 'TI', 'Lugano', 3),
      ...jobsOf('Audit Example SA', 'audit-example', 'ZH', 'Zürich', 3),
      ...jobsOf('SH POWER', 'stadt-schaffhausen', 'SH', 'Schaffhausen', 3),
    ]));
    // Registration order of vite.config.ts: the jobs plugin needs both outputs.
    await (employerProfilePagesPlugin(root).closeBundle as () => Promise<void>)();
    (localeJobsSplitPlugin(root).closeBundle as () => void)();
    await (jobsSeoPagesPlugin(root).closeBundle as () => Promise<void>)();
  }, 300000);

  afterAll(() => {
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }, 60000);

  it.each([
    ['it', 'Concorsi e lavoro Stadt Zürich: 6 posti aperti', 'Posti aperti: Stadt Zürich'],
    ['en', 'Stadt Zürich jobs: 6 openings', 'Open roles: Stadt Zürich'],
    ['de', 'Stellen Stadt Zürich: 6 offene Stellen', 'Offene Stellen: Stadt Zürich'],
    ['fr', 'Emploi Stadt Zürich : 6 postes ouverts', 'Postes ouverts : Stadt Zürich'],
  ] as const)('canton hub in %s: title, H1, description, breadcrumbs, deadline', (locale, expected, openings) => {
    const document = page(locale, 'ZH', 'stadt-zurich');
    expect(title(document)).toBe(expected);
    expect(h1(document)).toBe(expected);
    expect(metaDescription(document)).toMatch(/^Stadt Zürich ?: 6 /);
    expect(metaDescription(document)).not.toMatch(/quotidian|daily|Täglich|frontalier|Grenzgänger|\bchez\b/i);
    expect(crumbs(document).at(-1)).toBe('Stadt Zürich');
    expect(document.querySelector('.company-hub-breadcrumb [aria-current="page"]')?.textContent).toBe('Stadt Zürich');
    expect(document.querySelector('.company-hub-openings-title')?.textContent).toBe(openings);
    // Only the open deadline the source states: not the passed one, not ours.
    expect(deadlineChips(document)).toHaveLength(1);
    expect(deadlineChips(document)[0].textContent).toBe(formatDeadlineSentence(dayFromNow(20), locale));
  });

  it.each([
    ['it', 'Concorsi e lavoro Confederazione: 5 posti a Berna', 'Confederazione Svizzera'],
    ['en', 'Swiss Confederation jobs in Bern: 5 openings', 'Swiss Confederation'],
    ['de', 'Stellen Bund in Bern: 5 offene Stellen', 'Schweizerische Eidgenossenschaft'],
    ['fr', 'Emploi Confédération à Berne : 5 postes ouverts', 'Confédération suisse'],
  ] as const)('writes the Confederation in %s at its unchanged address', (locale, expected, name) => {
    const document = page(locale, 'BE', 'confederazione-svizzera');
    expect(title(document)).toBe(expected);
    expect(h1(document)).toBe(expected);
    expect(crumbs(document).at(-1)).toBe(name);
    if (locale !== 'it') expect(metaDescription(document)).not.toContain('Confederazione Svizzera');
  });

  it.each([
    ['it', 'Concorsi e lavoro État de Fribourg', 'Canton Friburgo'],
    ['fr', 'Emploi État de Fribourg : 5 postes ouverts', 'État de Fribourg'],
  ] as const)('writes the State of Fribourg in %s', (locale, expected, name) => {
    const document = page(locale, 'FR', 'etat-de-fribourg');
    expect(h1(document)).toBe(locale === 'it' ? 'Concorsi e lavoro Canton Friburgo: 5 posti aperti' : expected);
    expect(crumbs(document).at(-1)).toBe(name);
  });

  it.each(LOCALES)('Ticino hub in %s takes the same form', (locale) => {
    const document = page(locale, 'TI', 'citta-di-lugano');
    const expected = {
      it: 'Concorsi e lavoro Città di Lugano', en: 'Città di Lugano jobs',
      de: 'Stellen Città di Lugano', fr: 'Emploi Città di Lugano',
    }[locale];
    expect(title(document)).toBe(expected);
    expect(h1(document)).toBe(expected);
    expect(crumbs(document).at(-1)).toBe('Città di Lugano');
    expect(deadlineChips(document)).toHaveLength(1);
  });

  it.each([
    ['ZH', 'audit-example-sa', 'Offres d\'emploi chez Audit Example SA à Zurich'],
    ['SH', 'sh-power', 'Offres d\'emploi chez SH POWER à Schaffhouse'],
  ])('leaves a company that is not an administration as it was (%s %s)', (canton, slug, heading) => {
    const document = page('fr', canton, slug);
    expect(h1(document)).toBe(heading);
    expect(deadlineChips(document)).toHaveLength(0);
  });
});
