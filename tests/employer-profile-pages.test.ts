import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  employerProfileMetaDescription,
  employerProfileLogoSrc,
  employerProfilePagesPlugin,
  type EmployerProfile,
} from '../build-plugins/employerProfilePagesPlugin';
import { EMPLOYER_PROFILE_NOINDEX_MARKER } from '../build-plugins/shared/employerProfileNoindexMarker.mjs';
import { filterEmployerProfileJobLinks } from '../build-plugins/shared/employerProfileJobLinks';
import { resolveSearchConsoleCompatTarget } from '../build-plugins/searchConsoleCompat';
import { canonicalCompanyProfileSlug } from '../build-plugins/shared/companyProfileSlug.mjs';
import { normalizeShellTitle, TITLE_MAX_CHARS } from '../build-plugins/shared/titleSuffix';
import { releaseJobsJson } from '../build-plugins/shared/loadJobsJson';
import { buildCanonicalJobDetailPath } from '../build-plugins/shared/jobDetailPath';
import { employerProfilesFlushed, setJobSitemapAllowlist } from '../build-plugins/shared/buildSignals';
import { isListingInventoryJob, normalizeListingIdentity } from '../services/jobBoardInventory';
import { BASE_URL } from '../build-plugins/constants';
import { countStaticAdSlots, countVisibleHtmlChars } from '../scripts/adsense-prereview-thresholds.mjs';
import {
  EMPLOYER_PROFILE_MID_AD_CONTROL_VARIANT,
  EMPLOYER_PROFILE_MID_AD_EOC_VARIANT,
  EMPLOYER_PROFILE_MID_AD_EXPERIMENT_ID,
  EMPLOYER_PROFILE_MID_AD_TEST_VARIANT_RC_KEY,
} from '../services/employerProfileAdExperiment';
import committedDataset from '../data/employer-profiles.json';
import { SKIP_LIVE_DATA } from './helpers/live-data';

/**
 * Full-pipeline test for the /aziende/<slug>/ employer-profile plugin (#4462).
 * Runs the real closeBundle() against a temp dist and asserts:
 *  - above-floor company → indexable page with linked ItemList JSON-LD
 *    (Non-Negotiable #3), the publisher CTA and stat facts,
 *  - exactly-floor company → full indexable profile, while a below-floor
 *    company still gets a noindex,follow bridge at the SAME URL (no 404),
 *  - sitemap lists the indexable IT canonical only,
 *  - all 4 locales emitted with trailing-slash paths.
 */

let root: string;
let eocTreatmentHtml = '';

function job(i: number) {
  return {
    id: `acme-${i}`,
    slug: `sviluppatore-${i}-acme-corp-lugano`,
    company: 'Acme Corp',
    companyKey: 'acme',
    sector: 'Informatica',
    title: `Sviluppatore ${i}`,
    description:
      'Cerchiamo uno sviluppatore software con esperienza in TypeScript e React per unirsi al team di Lugano e lavorare su prodotti digitali per clienti internazionali. La persona collaborerà con colleghi di diverse competenze, analizzerà esigenze concrete, contribuirà alla qualità delle soluzioni e seguirà le attività dalla pianificazione alla consegna. L’annuncio descrive responsabilità, requisiti, sede e condizioni utili a valutare la candidatura.',
    location: 'Lugano',
    canton: 'TI',
    datePosted: '2026-07-10',
    employmentType: 'FULL_TIME',
    contract: 'full-time',
    salarySource: 'reported',
    currency: 'CHF',
    salaryMin: 80000 + i * 1000,
    salaryMax: 120000 + i * 1000,
    url: `https://acme.example/job/${i}`,
  };
}

function listingDetailPath(locale: 'it' | 'en' | 'de' | 'fr', listing: {
  slug: string;
  canton?: string | null;
  location?: unknown;
}): string {
  return buildCanonicalJobDetailPath(locale, {
    canton: typeof listing.canton === 'string' ? listing.canton : undefined,
    location: typeof listing.location === 'string' ? listing.location : undefined,
  }, listing.slug);
}

function eocJob(i: number) {
  return {
    ...job(i),
    id: `eoc-${i}`,
    slug: `infermiere-${i}-eoc-ente-ospedaliero-cantonale-lugano`,
    company: 'EOC – Ente Ospedaliero Cantonale',
    companyKey: 'eoc-ente-ospedaliero-cantonale',
    companyDomain: 'eoc.ch',
    sector: 'Sanità',
    title: `Infermiere EOC ${i}`,
    // The EOC source publishes no pay: its cards carry our estimate.
    salarySource: 'estimated',
  };
}

function smallCompanyJob(i: number) {
  return {
    ...job(i),
    id: `small-${i}`,
    slug: `tecnico-${i}-small-co-lugano`,
    company: 'Small Co',
    companyKey: 'small-co',
    sector: 'Altro',
    title: `Tecnico Small Co ${i}`,
  };
}

function minusioJob(i: number) {
  return {
    ...job(i),
    id: `minusio-${i}`,
    slug: `concorso-pubblico-${i}-comune-di-minusio`,
    company: 'Comune di Minusio',
    companyKey: 'comune-di-minusio',
    sector: 'Pubblico',
    location: 'Minusio',
    canton: 'TI',
    title: `Collaboratore comunale ${i}`,
  };
}

function risingCompanyJob(i: number) {
  return {
    ...job(i),
    id: `rising-${i}`,
    slug: `analista-${i}-rising-co-bellinzona`,
    company: 'Rising Co',
    companyKey: 'rising-co',
    sector: 'Finanza',
    location: 'Bellinzona',
    canton: 'TI',
    title: `Analista Rising Co ${i}`,
  };
}

function freshBridgeJob(i: number) {
  return {
    ...job(i),
    id: `fresh-bridge-${i}`,
    slug: `operatore-${i}-fresh-bridge-co-locarno`,
    company: 'Fresh Bridge Co',
    companyKey: 'fresh-bridge-co',
    location: 'Locarno',
    canton: 'TI',
    title: `Operatore Fresh Bridge ${i}`,
  };
}

/** An employer that never says which canton: `count` jobs located in «Svizzera». */
function nationwideJobs(company: string, count: number) {
  const companyKey = company.toLowerCase().replaceAll(' ', '-');
  return Array.from({ length: count }, (_, i) => ({
    ...job(i + 1),
    id: `${companyKey}-${i}`,
    slug: `consulente-${i}-${companyKey}`,
    company,
    companyKey,
    location: 'Svizzera',
    canton: undefined,
    title: `Consulente ${company} ${i}`,
  }));
}

function englishOnlyJob(i: number) {
  return {
    ...job(i),
    id: `english-only-${i}`,
    slug: `role-${i}-english-only-co`,
    company: 'English Only Co',
    companyKey: 'english-only-co',
    title: `English role ${i}`,
    titleByLocale: { en: `English role ${i}` },
    descriptionByLocale: { en: 'A detailed English description '.repeat(16).trim() },
    needsRetranslation: true,
    sourceLang: 'en',
  };
}

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'emp-profiles-'));
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'dist', 'index.html'),
    '<!doctype html><html><head>' +
      '<script type="module" src="/assets/index-abc123.js"></script>' +
      '<link rel="stylesheet" href="/assets/index-abc123.css">' +
      '</head><body><div id="root"></div></body></html>',
  );
  fs.writeFileSync(
    path.join(root, 'data', 'employer-profiles.json'),
    JSON.stringify({
      _meta: { floor: 3 },
      profiles: [
        {
          slug: 'acme-corp',
          name: 'Stale Acme Snapshot',
          companyKey: 'stale-acme-key',
          sector: 'Sanità',
          activeJobs: 99,
          cantons: [{ name: 'ZH', count: 99 }],
          cities: [{ name: 'Zürich', count: 99 }],
          salaryMedianChf: 1,
          salarySamples: 99,
          trend: { added: 4, removed: 1, net: 3, windowDays: 28 },
        },
        {
          slug: 'eoc-ente-ospedaliero-cantonale',
          name: 'EOC – Ente Ospedaliero Cantonale',
          companyKey: 'eoc-ente-ospedaliero-cantonale',
          sector: 'Sanità',
          activeJobs: 6,
          cantons: [{ name: 'TI', count: 6 }],
          cities: [{ name: 'Lugano', count: 6 }],
          salaryMedianChf: 92000,
          salarySamples: 6,
          trend: { added: 3, removed: 1, net: 2, windowDays: 28 },
        },
        {
          slug: 'english-only-co',
          name: 'English Only Co',
          companyKey: 'english-only-co',
          sector: 'Informatica',
          activeJobs: 3,
          cantons: [{ name: 'TI', count: 3 }],
          cities: [{ name: 'Lugano', count: 3 }],
          salaryMedianChf: null,
          salarySamples: 0,
          trend: null,
        },
        {
          slug: 'small-co',
          name: 'Small Co',
          companyKey: 'small-co',
          sector: 'Altro',
          activeJobs: 3,
          cantons: [{ name: 'TI', count: 3 }],
          cities: [{ name: 'Lugano', count: 3 }],
          salaryMedianChf: 90000,
          salarySamples: 3,
          trend: { added: 2, removed: 0, net: 2, windowDays: 28 },
        },
      ],
      belowFloor: [
        { slug: 'tiny-co', name: 'Tiny Co', activeJobs: 2, sector: 'Altro', canton: 'TI' },
        { slug: 'rising-co', name: 'Rising Co', activeJobs: 2, sector: 'Finanza', canton: 'TI' },
        // 54-char legal name: BOTH title candidates overflow TITLE_MAX_CHARS
        // (66), so this exercises composePlaceTitle's truncateHeadline
        // fallback on the bridge — which had no length budget at all before
        // the 2026-08-07 title change.
        {
          slug: 'ente-ospedaliero-cantonale-della-svizzera-italiana-sagl',
          name: 'Ente Ospedaliero Cantonale Della Svizzera Italiana Sagl',
          activeJobs: 2,
          sector: null,
          canton: 'TI',
        },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(root, 'data', 'jobs.json'),
    JSON.stringify([
      ...Array.from({ length: 14 }, (_, i) => job(i + 1)),
      ...Array.from({ length: 6 }, (_, i) => eocJob(i + 1)),
      ...Array.from({ length: 3 }, (_, i) => ({
        ...eocJob(i + 20),
        slug: `role-${i}-eoc-services`,
        company: 'EOC Services',
        companyKey: 'eoc-services',
        companyDomain: 'eoc.ch.example',
      })),
      ...Array.from({ length: 3 }, (_, i) => smallCompanyJob(i + 1)),
      ...Array.from({ length: 3 }, (_, i) => minusioJob(i + 1)),
      ...Array.from({ length: 3 }, (_, i) => risingCompanyJob(i + 1)),
      ...Array.from({ length: 2 }, (_, i) => freshBridgeJob(i + 1)),
      ...nationwideJobs('Ovunque Co', 3),
      ...nationwideJobs('Ovunque Piccola Co', 2),
      ...Array.from({ length: 3 }, (_, i) => englishOnlyJob(i + 1)),
      {
        ...job(109),
        id: 'multi-ti',
        slug: 'expired-multi-ti-copy',
        company: 'Multi Canton Co',
        companyKey: 'multi-canton-co',
        canton: 'ZH',
        location: 'Zürich',
        addressLocality: 'Zürich',
        expiredAt: 'expired-by-archive',
        salaryMin: 900000,
        salaryMax: 990000,
      },
      {
        ...job(109),
        id: 'multi-ti',
        slug: 'retired-multi-ti-copy',
        company: 'Multi Canton Co',
        companyKey: 'multi-canton-co',
        canton: 'ZH',
        location: 'Zürich',
        addressLocality: 'Zürich',
        url: 'https://www.air-zermatt.ch/de/service/offene-stellen/rettungssanitaeterin-mit-anteil-flugbetrieb-100-571',
        sourceUrl: 'https://www.air-zermatt.ch/de/service/offene-stellen/rettungssanitaeterin-mit-anteil-flugbetrieb-100-571',
      },
      // Duplicate stable identity must contribute once even when its stale
      // route field is missing.
      { ...job(7), slug: '' },
      {
        ...job(99),
        expiredAt: '2026-12-18T00:00:00.000Z',
        location: 'Zürich',
        salaryMin: 900000,
        salaryMax: 990000,
      },
      {
        ...job(100),
        id: 'retired-acme-row',
        url: 'https://www.air-zermatt.ch/de/service/offene-stellen/rettungssanitaeterin-mit-anteil-flugbetrieb-100-571',
        sourceUrl: 'https://www.air-zermatt.ch/de/service/offene-stellen/rettungssanitaeterin-mit-anteil-flugbetrieb-100-571',
      },
      { ...job(101), id: 'foreign-acme-row', location: 'London' },
      { ...job(102), id: 'fixture-acme-row', companyKey: 'fixture-acme' },
      ...[
        { id: 'multi-ti', canton: 'TI', location: 'Lugano' },
        { id: 'multi-zh', canton: 'ZH', location: 'Zürich' },
        { id: 'multi-gr', canton: 'GR', location: 'Chur' },
      ].map(({ id, canton, location }, index) => ({
        ...job(110 + index),
        id,
        slug: `multi-${id}`,
        company: 'Multi Canton Co',
        companyKey: 'multi-canton-co',
        canton,
        location,
        addressLocality: location,
        title: `Multi Canton Role ${index + 1}`,
      })),
      {
        ...job(110),
        id: 'multi-ti',
        slug: 'older-multi-ti-duplicate',
        company: 'Multi Canton Co',
        companyKey: 'multi-canton-co',
        canton: 'TI',
        location: 'Bellinzona',
        addressLocality: 'Bellinzona',
      },
    ]),
  );

  const plugin = employerProfilePagesPlugin(root) as unknown as {
    closeBundle: () => Promise<void>;
  };
  const previousMidAdVariant = process.env[EMPLOYER_PROFILE_MID_AD_TEST_VARIANT_RC_KEY];
  process.env[EMPLOYER_PROFILE_MID_AD_TEST_VARIANT_RC_KEY] = EMPLOYER_PROFILE_MID_AD_EOC_VARIANT;
  try {
    await plugin.closeBundle();
    eocTreatmentHtml = fs.readFileSync(
      path.join(root, 'dist', 'aziende/eoc-ente-ospedaliero-cantonale/index.html'),
      'utf-8',
    );

    // Re-run the same SSG with the control input. This is the acceptance
    // boundary for the experiment: changing RC only affects a new build, and
    // the next artifact must not retain the treatment marker.
    process.env[EMPLOYER_PROFILE_MID_AD_TEST_VARIANT_RC_KEY] = EMPLOYER_PROFILE_MID_AD_CONTROL_VARIANT;
    await plugin.closeBundle();
  } finally {
    if (previousMidAdVariant === undefined) delete process.env[EMPLOYER_PROFILE_MID_AD_TEST_VARIANT_RC_KEY];
    else process.env[EMPLOYER_PROFILE_MID_AD_TEST_VARIANT_RC_KEY] = previousMidAdVariant;
  }
});

afterAll(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

function read(rel: string): string {
  return fs.readFileSync(path.join(root, 'dist', rel), 'utf-8');
}

describe('employerProfilePagesPlugin', () => {
  it('derives each locale profile entirely from postings admitted in that locale', () => {
    const italian = read('aziende/english-only-co/index.html');
    const english = read('en/aziende/english-only-co/index.html');

    expect(italian).toContain('noindex,follow');
    expect(italian).toContain(EMPLOYER_PROFILE_NOINDEX_MARKER);
    expect(english).not.toContain(EMPLOYER_PROFILE_NOINDEX_MARKER);
    expect(italian).toContain('English Only Co ha attualmente 0 posizioni aperte');
    expect(italian).not.toContain('English role 1');
    const italianItemList = [...italian.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
      .map((match) => JSON.parse(match[1]))
      .find((script) => script['@type'] === 'ItemList');
    expect(italianItemList).toBeUndefined();

    expect(english).toContain('index, follow');
    expect(english).toContain('3 open jobs');
    expect(english).toContain('English role 1');
    const englishItemList = [...english.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
      .map((match) => JSON.parse(match[1]))
      .find((script) => script['@type'] === 'ItemList');
    expect(englishItemList.numberOfItems).toBe(3);
    expect(englishItemList.itemListElement).toHaveLength(3);
  });

  it('emits the above-floor profile page in all 4 locales', () => {
    for (const rel of [
      'aziende/acme-corp/index.html',
      'en/aziende/acme-corp/index.html',
      'de/aziende/acme-corp/index.html',
      'fr/aziende/acme-corp/index.html',
    ]) {
      expect(fs.existsSync(path.join(root, 'dist', rel)), rel).toBe(true);
    }
  });

  it('the profile page is indexable and shows the company H1 + facts', () => {
    const html = read('aziende/acme-corp/index.html');
    expect(html).toContain('name=robots content="index, follow');
    expect(html).toContain('max-image-preview:large');
    expect(html).toContain('Offerte di lavoro Acme Corp');
    expect(html).toContain('14'); // unique active details, excluding the stale duplicate
    expect(html).toContain("CHF 107"); // median of the fourteen unique reported ranges
  });

  it('rebuilds every current profile fact from the filtered live group', () => {
    const html = read('aziende/acme-corp/index.html');
    expect(html).toContain('Acme Corp');
    expect(html).toContain('Lugano');
    expect(html).toContain('Informatica');
    expect(html).toMatch(/data-company-key=["']?acme["']?/);
    expect(html).not.toContain('Stale Acme Snapshot');
    expect(html).not.toContain('stale-acme-key');
    expect(html).not.toContain('Zürich');
    expect(html).not.toContain('settore-sanita');
  });

  it('indexes a complete profile with exactly three live offers', () => {
    const html = read('aziende/small-co/index.html');
    expect(html).toContain('name=robots content="index, follow');
    expect(html).toContain('Offerte di lavoro Small Co');
    expect(html).toContain('3');
  });

  it('front-loads live openings and locations in every localized SERP description', () => {
    for (const [rel, expected] of [
      ['aziende/acme-corp/index.html', 'Acme Corp: 14 offerte di lavoro aperte. Sedi: Lugano.'],
      ['en/aziende/acme-corp/index.html', 'Acme Corp: 14 open jobs. Locations: Lugano.'],
      ['de/aziende/acme-corp/index.html', 'Acme Corp: 14 offene Stellen. Standorte: Lugano.'],
      ['fr/aziende/acme-corp/index.html', 'Acme Corp : 14 offres d’emploi. Sites : Lugano.'],
    ] as const) {
      // buildSeoPageHtml finishes with minifyHtml, which removes quotes from
      // HTML5-safe single-token attributes such as name=description. Keep the
      // exact content assertion below against the emitted form.
      const description = read(rel).match(/<meta name=description content="([^"]*)">/)?.[1] ?? '';
      expect(description, rel).toContain(expected);
    }

    expect(employerProfileMetaDescription({
      slug: 'no-location',
      name: 'No Location SA',
      activeJobs: 3,
      cantons: [],
      cities: [],
    }, 'it')).toBe('No Location SA: 3 offerte di lavoro aperte. Scopri le offerte e come candidarti.');
  });

  // Search-intent title/H1 (2026-08-07). GSC 90 d on data/evidence-index.json:
  // "offerte di lavoro" 46 341 impr / 7 227 click, while "lavorare in" has ZERO
  // brand-attached queries (all 41 matches are geographic) and "working at" has
  // zero queries at all. These assertions pin the phrase, not the prose — if a
  // future rewrite drops the head phrase from either the <title> or the <h1>,
  // that is the regression this test exists to catch.
  it('leads the <title> with the company and carries the searched phrase', () => {
    for (const [rel, expected] of [
      ['aziende/acme-corp/index.html', 'Acme Corp: offerte di lavoro e stipendi'],
      ['en/aziende/acme-corp/index.html', 'Acme Corp: jobs and salaries'],
      ['de/aziende/acme-corp/index.html', 'Acme Corp: offene Stellen und Gehalt'],
      ['fr/aziende/acme-corp/index.html', 'Acme Corp: offres d’emploi et salaires'],
    ] as const) {
      const title = read(rel).match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '';
      expect(title, rel).toContain(expected);
      // Brand-first: the SERP line is scanned left-to-right and Google bolds
      // the matched brand, so the company name owns character 0.
      expect(title.startsWith('Acme Corp'), `${rel} brand-first: ${title}`).toBe(true);
      // The retired editorial phrasings must not creep back in.
      expect(title).not.toMatch(/Lavorare in|Working at|Arbeiten bei|Travailler chez/);
    }
  });

  it('leads the <h1> with the phrase, and never repeats the <title> verbatim', () => {
    // The asymmetry (title = "{name}: {phrase}…", h1 = "{phrase} {name}") is
    // what guarantees title !== h1 BY CONSTRUCTION — it replaces the old
    // TITLE_SUFFIX_SHORT trick added after audit:h1-title-duplicates flagged
    // 157 offenders on validate-dist run 29794187475.
    for (const [rel, h1Text] of [
      ['aziende/acme-corp/index.html', 'Offerte di lavoro Acme Corp'],
      ['en/aziende/acme-corp/index.html', 'Jobs at Acme Corp'],
      ['de/aziende/acme-corp/index.html', 'Offene Stellen bei Acme Corp'],
      ['fr/aziende/acme-corp/index.html', 'Offres d’emploi chez Acme Corp'],
    ] as const) {
      const html = read(rel);
      const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? '';
      const title = html.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '';
      expect(h1, rel).toBe(h1Text);
      expect(title, `${rel} title must differ from h1`).not.toBe(h1);
    }
  });

  it('gives the employer a prominent hero logo and keeps logos on listed jobs', () => {
    const html = read('aziende/acme-corp/index.html');
    const main = html.match(/<main[\s\S]*?<\/main>/i)?.[0] ?? '';
    expect(main).toMatch(/<img[^>]*alt=["']Logo Acme Corp["'][^>]*width=["']?80/);
    expect(main.match(/\bjc-logoimg\b/g) ?? []).toHaveLength(14);
    expect(main).not.toContain('Sviluppatore 99');
    expect(main).not.toContain('Zürich');
  });

  it('has a renderable logo source for every committed employer profile', () => {
    const profiles = (committedDataset as { profiles: EmployerProfile[] }).profiles;
    const missing = profiles.filter((profile) => !employerProfileLogoSrc(profile));
    expect(missing).toEqual([]);
  });

  it('specializes the attested EOC profile in four locales without changing job delivery', async () => {
    const profiles = await employerProfilesFlushed;
    const slug = 'eoc-ente-ospedaliero-cantonale';
    const locales = ['it', 'en', 'de', 'fr'] as const;
    const route = (locale: typeof locales[number]) => `${locale === 'it' ? '' : `/${locale}`}/aziende/${slug}/`;
    const titles = ["Lavorare all'EOC: offerte di lavoro e stipendi stimati", "Jobs at EOC: openings and estimated salaries", "EOC: offene Stellen und geschätzte Löhne", "EOC : offres d'emploi et salaires estimés"];
    const salaries = ['stipendi stimati', 'estimated salaries', 'geschätzten Löhnen', 'salaires estimés'];
    const locationsLabels = ['Sedi con annunci', 'Sites with active listings', 'Standorte mit offenen Stellen', 'Sites avec des annonces actives'];

    for (const [index, locale] of locales.entries()) {
      const urlPath = route(locale);
      const html = read(`${urlPath.slice(1)}index.html`);
      const title = html.match(/<title>(.*?)<\/title>/)?.[1];
      const headline = html.match(/<h1[^>]*>(.*?)<\/h1>/)?.[1];
      const description = html.match(/<meta name=description content="([^"]*)">/)?.[1];

      // The shell adds the brand only where the whole title still fits.
      expect(title).toBe(normalizeShellTitle(titles[index]));
      expect(title!.length).toBeLessThanOrEqual(TITLE_MAX_CHARS);
      expect(headline).toMatch(/^EOC – /);
      expect(description).toContain('Ente Ospedaliero Cantonale');
      expect(description).toContain(salaries[index]);
      expect(description).not.toMatch(/\b6\b/);
      expect(html).toContain(locationsLabels[index]);
      expect(html).toContain('Locarno');
      expect(html).toContain('https://www.eoc.ch/ospedali-e-istituti.html');
      expect(html).toContain('https://www.eoc.ch/lavorare-in-eoc/offerte-lavoro.html');
      expect(html).toMatch(new RegExp(`rel=["']?canonical["']? href=["']?${BASE_URL}${urlPath}`));
      for (const alternate of locales) {
        expect(html).toMatch(new RegExp(`hreflang=["']?${alternate}["']? href=["']?${BASE_URL}${route(alternate)}`));
      }

      const jsonLd = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
        .map((match) => JSON.parse(match[1]));
      expect(jsonLd.find((node) => node['@type'] === 'BreadcrumbList')?.itemListElement[1].name).toBe(headline);
      expect(jsonLd.find((node) => node['@type'] === 'ItemList')).toMatchObject({ name: headline, numberOfItems: 6 });
      expect(html).toContain(listingDetailPath(locale, eocJob(1)));
      expect(profiles.find((profile) => profile.locale === locale && profile.path === urlPath)).toMatchObject({
        title,
        companyKey: slug,
        indexable: true,
        attestedEocIdentity: true,
      });
    }

    const namesake = read('aziende/eoc-services/index.html');
    expect(namesake).toContain('Offerte di lavoro EOC Services');
    expect(namesake).not.toContain('www.eoc.ch/ospedali-e-istituti.html');
    expect(profiles.find((profile) => profile.path === '/aziende/eoc-services/')?.attestedEocIdentity).toBeUndefined();
    const namesakeOrganization = [...namesake.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
      .map((match) => JSON.parse(match[1]))
      .find((node) => node['@type'] === 'Organization');
    expect(namesakeOrganization?.sameAs).toBe('https://eoc.ch.example');
  });

  it.each([
    { label: 'an explicitly different identity', companyKey: 'other-same-name', companyDomain: 'unrelated.example' },
    { label: 'a different key alone', companyKey: 'other-same-name', companyDomain: undefined },
    { label: 'a different domain alone', companyKey: undefined, companyDomain: 'unrelated.example' },
    { label: 'an incomplete but compatible identity', companyKey: undefined, companyDomain: 'www.eoc.ch', attested: true },
    { label: 'no attested identity', companyKey: 'eoc-ente-ospedaliero-cantonale', companyDomain: undefined, noEvidence: true },
    { label: 'only the official domain', companyKey: undefined, companyDomain: 'eoc.ch', noEvidence: true },
    { label: 'only the official key', companyKey: 'eoc-ente-ospedaliero-cantonale', companyDomain: 'different.example', noEvidence: true },
  ])('handles $label in the same-name EOC bucket', async (row) => {
    const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'emp-eoc-identity-'));
    const slug = 'eoc-ente-ospedaliero-cantonale';
    const urlPath = `/aziende/${slug}/`;
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const older = [1, 2, 3].map((i) => ({
      ...eocJob(i),
      companyKey: row.noEvidence ? row.companyKey : slug,
      companyDomain: row.noEvidence ? row.companyDomain : 'eoc.ch',
      datePosted: daysAgo(i + 2),
    }));
    const latest = {
      ...eocJob(4),
      companyKey: row.companyKey,
      companyDomain: row.companyDomain,
      title: 'Newest job in the EOC-name bucket',
      datePosted: daysAgo(1),
    };

    try {
      fs.mkdirSync(path.join(fixtureRoot, 'data'), { recursive: true });
      fs.mkdirSync(path.join(fixtureRoot, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(fixtureRoot, 'data', 'jobs.json'), JSON.stringify([...older, latest]));
      const plugin = employerProfilePagesPlugin(fixtureRoot) as unknown as { closeBundle: () => Promise<void> };
      await plugin.closeBundle();
      const html = fs.readFileSync(path.join(fixtureRoot, 'dist', urlPath, 'index.html'), 'utf8');
      const title = html.match(/<title>(.*?)<\/title>/)?.[1];
      expect(title).toContain(row.attested ? 'stipendi stimati' : 'offerte di lavoro');
      expect(html).toContain(latest.title);
      expect(html).toMatch(new RegExp(`rel=["']?canonical["']? href=["']?${BASE_URL}${urlPath}`));

      const jsonLd = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
        .map((match) => JSON.parse(match[1]));
      const organization = jsonLd.find((node) => node['@type'] === 'Organization');
      expect(organization).toMatchObject({ url: `${BASE_URL}${urlPath}` });
      expect(organization.sameAs).toBe(row.attested ? 'https://eoc.ch' : undefined);
      expect(jsonLd.find((node) => node['@type'] === 'ItemList')).toMatchObject({ numberOfItems: 4 });
    } finally {
      fs.rmSync(fixtureRoot, { recursive: true, force: true });
    }
  });

  it.each([
    ['no salary at all', { salaryMin: undefined, salaryMax: undefined, salarySource: undefined }],
    ['a salary of unknown source', { salarySource: undefined }],
  ])('does not promise estimated salaries on an EOC page whose cards show %s', async (_label, pay) => {
    const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'emp-eoc-no-pay-'));
    try {
      fs.mkdirSync(path.join(fixtureRoot, 'data'), { recursive: true });
      fs.mkdirSync(path.join(fixtureRoot, 'dist'), { recursive: true });
      const datePosted = new Date(Date.now() - 86_400_000).toISOString();
      fs.writeFileSync(path.join(fixtureRoot, 'data/jobs.json'), JSON.stringify([1, 2, 3, 4].map((i) => ({ ...eocJob(i), ...pay, datePosted }))));
      await (employerProfilePagesPlugin(fixtureRoot) as unknown as { closeBundle: () => Promise<void> }).closeBundle();
      for (const [prefix, jobsWord] of [['', 'offerte di lavoro'], ['en/', 'openings'], ['de/', 'offene Stellen'], ['fr/', "offres d'emploi"]]) {
        const html = fs.readFileSync(path.join(fixtureRoot, 'dist', prefix, 'aziende/eoc-ente-ospedaliero-cantonale/index.html'), 'utf8');
        const title = html.match(/<title>(.*?)<\/title>/)?.[1].replaceAll('&#39;', "'");
        const description = html.match(/<meta name=description content="([^"]*)">/)?.[1];
        expect(title).toContain(jobsWord);
        expect(title!.length).toBeLessThanOrEqual(TITLE_MAX_CHARS);
        expect(`${title} ${description}`).not.toMatch(/stipendi|salar|Löhne|salaires/i);
      }
    } finally {
      fs.rmSync(fixtureRoot, { recursive: true, force: true });
    }
  });

  it('lists the EOC vacancies read again on Job-Room once, on the EOC page only', async () => {
    const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'emp-eoc-copy-'));
    const vacancy = (id: number) => `https://recruitingapp-2761.umantis.com/Vacancies/${id}/Description/4`;
    const own = [1, 2, 3].map((i) => ({ ...eocJob(i), applyUrl: vacancy(i) }));
    const copy = (i: number, applyUrl: string) => ({
      ...eocJob(i),
      id: `jobroom-${i}`,
      slug: `annuncio-job-room-${i}-lugano`,
      company: 'Ente Ospedaliero Cantonale (EOC)',
      companyKey: 'seco-jobroom',
      companyDomain: undefined,
      title: `Annuncio Job-Room ${i}`,
      applyUrl,
    });
    // The first repeats vacancy 1; the second exists only on Job-Room.
    const jobs = [...own, copy(10, `${vacancy(1)}?utm_source=job-room`), copy(11, vacancy(11))];

    try {
      fs.mkdirSync(path.join(fixtureRoot, 'data'), { recursive: true });
      fs.mkdirSync(path.join(fixtureRoot, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(fixtureRoot, 'data', 'jobs.json'), JSON.stringify(jobs));
      const plugin = employerProfilePagesPlugin(fixtureRoot) as unknown as { closeBundle: () => Promise<void> };
      await plugin.closeBundle();
      const html = fs.readFileSync(path.join(fixtureRoot, 'dist/aziende/eoc-ente-ospedaliero-cantonale/index.html'), 'utf8');
      const jsonLd = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((match) => JSON.parse(match[1]));
      expect(jsonLd.find((node) => node['@type'] === 'ItemList')).toMatchObject({ numberOfItems: 4 });
      expect(html).toContain('Annuncio Job-Room 11');
      expect(html).not.toContain('Annuncio Job-Room 10');
      // The board key does not cost the page its EOC identity.
      expect(html.match(/<title>(.*?)<\/title>/)?.[1]).toContain('stipendi stimati');
      expect(fs.existsSync(path.join(fixtureRoot, 'dist/aziende/ente-ospedaliero-cantonale-eoc/index.html'))).toBe(false);
    } finally {
      fs.rmSync(fixtureRoot, { recursive: true, force: true });
    }
  });

  it('keeps BreadcrumbList + ItemList naming in step with the visible H1', () => {
    // Structured data must not advertise a heading the page does not show.
    const html = read('aziende/acme-corp/index.html');
    const scripts = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
      .map((m) => JSON.parse(m[1]));
    const crumb = scripts.find((s) => s['@type'] === 'BreadcrumbList');
    expect(crumb.itemListElement[1].name).toBe('Offerte di lavoro Acme Corp');
    const itemList = scripts.find((s) => s['@type'] === 'ItemList');
    expect(itemList.name).toBe('Offerte di lavoro Acme Corp');
    const organization = scripts.find((s) => s['@type'] === 'Organization');
    expect(organization).toMatchObject({
      '@id': 'https://frontaliereticino.ch/aziende/acme-corp/#organization',
      name: 'Acme Corp',
      url: 'https://frontaliereticino.ch/aziende/acme-corp/',
    });
    for (const locale of ['en/', 'de/', 'fr/']) {
      const localizedScripts = [...read(`${locale}aziende/acme-corp/index.html`).matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
        .map((m) => JSON.parse(m[1]));
      expect(localizedScripts.find((s) => s['@type'] === 'Organization')).toMatchObject({
        '@id': 'https://frontaliereticino.ch/aziende/acme-corp/#organization',
        url: 'https://frontaliereticino.ch/aziende/acme-corp/',
      });
    }
  });

  // text-html-ratio follow-up (validate-dist run 29794187475, PR #4611
  // follow-up): real per-company facts computed from the FULL active-job
  // set (not just the ≤8 cards shown), genuinely new visible text.
  it('adds a real contract-mix and salary-range sentence from the full active-job set', () => {
    const html = read('aziende/acme-corp/index.html');
    // All 15 seeded jobs are 'full-time' → unanimous contract-mix sentence.
    expect(html).toContain('Tutte le posizioni attive sono a tempo pieno.');
    // salaryMin/salaryMax vary 81'000..134'000 across the 15 jobs — a real
    // range distinct from the single CHF 100'000 median stat tile.
    expect(html).toContain('CHF 81');
    expect(html).toContain('CHF 134');
    expect(html).toContain('I conteggi riflettono gli annunci attivi al momento della compilazione');
  });

  it('keeps employer profile static ads ratio-safe', () => {
    const html = read('aziende/acme-corp/index.html');
    // buildSeoPageHtml minifies simple class attributes without quotes in the
    // test output; assert on the semantic class token instead of serialization.
    const cardMatches = [...html.matchAll(/<article\b[^>]*\bjc-card\b/g)];
    const cardCount = cardMatches.length;
    const infeedAdCount = (html.match(/\bft-infeed-ad\b/g) ?? []).length;
    const scripts = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
      .map((m) => JSON.parse(m[1]));
    const itemList = scripts.find((s) => s['@type'] === 'ItemList');

    // Fourteen valid detail slugs are emitted; the fifteenth fixture is
    // intentionally slugless and stays excluded from both the card list and
    // ItemList. Employer profiles keep the page-level multiplex only: the
    // shared list cadence would add four ungated slots and reproduce the live
    // low_content_to_ad_ratio:495 finding.
    expect(cardCount).toBe(14);
    expect(infeedAdCount).toBe(0);
    expect(html).toContain('company-profile-page');
    expect(html.indexOf('company-profile-openings')).toBeLessThan(html.indexOf('data-company-follow-mount'));
    expect(itemList.numberOfItems).toBe(cardCount);
    expect(itemList.itemListElement).toHaveLength(cardCount);

    const staticSlots = countStaticAdSlots(html);
    expect(staticSlots).toBe(1); // the ratio-safe end-of-content multiplex
    expect(countVisibleHtmlChars(html)).toBeGreaterThanOrEqual(500 * staticSlots);
  });

  it('adds the opt-in mid unit only to the EOC treatment profile', () => {
    const eoc = eocTreatmentHtml;
    const acme = read('aziende/acme-corp/index.html');
    expect(eoc).toMatch(new RegExp(`data-ad-experiment=["']?${EMPLOYER_PROFILE_MID_AD_EXPERIMENT_ID}`));
    expect(eoc).toMatch(new RegExp(`data-ad-variant=["']?${EMPLOYER_PROFILE_MID_AD_EOC_VARIANT}`));
    expect(eoc).toMatch(/data-ad-slot=["']?1982411173/);
    expect(acme).not.toContain(EMPLOYER_PROFILE_MID_AD_EXPERIMENT_ID);

    const ad = eoc.indexOf(EMPLOYER_PROFILE_MID_AD_EXPERIMENT_ID);
    const follow = eoc.indexOf('data-company-follow-mount');
    expect(ad).toBeGreaterThan(eoc.indexOf('</header>'));
    expect(follow).toBeGreaterThan(ad);
  });

  it('emits no EOC treatment marker when the next build uses control', () => {
    const eoc = read('aziende/eoc-ente-ospedaliero-cantonale/index.html');
    expect(eoc).not.toContain(EMPLOYER_PROFILE_MID_AD_EXPERIMENT_ID);
    expect(eoc).not.toContain('data-ad-variant="eoc_mid"');
  });

  it('keeps the repeated profile payload bounded while exposing the live total', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../build-plugins/employerProfilePagesPlugin.ts'), 'utf8');
    expect(source).toContain('const MAX_JOBS_LISTED = JOBLIST_AD_EVERY_N * JOBLIST_AD_MAX_PER_LIST + 1;');
    expect(source).toContain('selectProfileLocaleInventory(group, locale),\n            locale,\n            jobSitemapAllowlist,');
    expect(source).toContain('const listed = localeGroup.slice(0, MAX_JOBS_LISTED);');
    expect(source).toContain('const liveActive = localeGroup.length;');
    expect(source).toContain('${esc(JOBS_HEADING[locale](name, profile.activeJobs))}');
  });

  it('filters stale detail targets from cards and ItemList at the same boundary', () => {
    const active = 'https://frontaliereticino.ch/cerca-lavoro-ticino/active-job/';
    const stale = 'https://frontaliereticino.ch/cerca-lavoro-ticino/stale-job/';
    const html = [
      '<main><ul>',
      `<li><article class="jc-card"><a href="${active}">Active</a></article></li>`,
      `<li><article class="jc-card"><a href="${stale}">Stale</a></article></li>`,
      '</ul></main>',
      '<script type="application/ld+json">' + JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'ItemList',
        numberOfItems: 2,
        itemListElement: [
          { '@type': 'ListItem', position: 1, item: { '@type': 'WebPage', url: active } },
          { '@type': 'ListItem', position: 2, item: { '@type': 'WebPage', url: stale } },
        ],
      }) + '</script>',
    ].join('');

    const filtered = filterEmployerProfileJobLinks(html, new Set([active]));
    expect(filtered).toContain(active);
    expect(filtered).not.toContain(stale);
    const itemList = JSON.parse(filtered.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1] ?? '{}');
    expect(itemList.numberOfItems).toBe(1);
    expect(itemList.itemListElement).toHaveLength(1);
    expect(itemList.itemListElement[0].position).toBe(1);
    expect(itemList.itemListElement[0].item.url).toBe(active);
  });

  it('reconciles the complete sequential fallback group before applying the cap', () => {
    const stale = Array.from({ length: 12 }, (_, index) =>
      `https://frontaliereticino.ch/cerca-lavoro-ticino/stale-${index}/`,
    );
    const active = Array.from({ length: 12 }, (_, index) =>
      `https://frontaliereticino.ch/cerca-lavoro-ticino/active-${index}/`,
    );
    const all = [...stale, ...active];
    const html = [
      '<main><ul>',
      ...all.map((href) => `<li><article class="jc-card"><a href="${href}">Job</a></article></li>`),
      '</ul></main>',
      '<script type="application/ld+json">' + JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'ItemList',
        numberOfItems: all.length,
        itemListElement: all.map((url, index) => ({
          '@type': 'ListItem',
          position: index + 1,
          item: { '@type': 'WebPage', url },
        })),
      }) + '</script>',
    ].join('');

    const filtered = filterEmployerProfileJobLinks(html, new Set(active), 12);
    expect((filtered.match(/class="jc-card"/g) ?? []).length).toBe(12);
    expect(stale.every((href) => !filtered.includes(href))).toBe(true);
    expect(active.every((href) => filtered.includes(href))).toBe(true);
    const itemList = JSON.parse(filtered.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1] ?? '{}');
    expect(itemList.numberOfItems).toBe(12);
    expect(itemList.itemListElement.map((item: { item: { url: string } }) => item.item.url)).toEqual(active);
  });

  it('links each visible position without emitting JobPosting on an employer list', () => {
    for (const locale of ['', 'en/', 'de/', 'fr/']) {
      expect(read(`${locale}aziende/acme-corp/index.html`)).not.toContain('"@type":"JobPosting"');
    }
  });

  it('keeps employer ItemList entries linked to job detail pages', () => {
    const html = read('aziende/acme-corp/index.html');
    const scripts = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
      .map((m) => JSON.parse(m[1]));
    const itemList = scripts.find((s) => s['@type'] === 'ItemList');
    expect(itemList.itemListElement.length).toBeGreaterThan(0);
    expect(itemList.numberOfItems).toBe(14);
    expect(itemList.itemListElement).toHaveLength(14);
    const posting = itemList.itemListElement[0].item;
    expect(posting['@type']).toBe('WebPage');
    expect(posting.name).toBeTruthy();
    expect(posting.url).toMatch(/\/cerca-lavoro-ticino\/.+\/$/);
    // Slugless job guard: no ListItem may point at the bare homepage, and
    // positions stay contiguous 1..N after the skip (reviewer 🔴, PR #4511).
    const urls = itemList.itemListElement.map((el: { item: { url: string } }) => el.item.url);
    expect(urls).not.toContain('https://frontaliereticino.ch');
    expect(urls).not.toContain('https://frontaliereticino.ch/');
    const positions = itemList.itemListElement.map((el: { position: number }) => el.position);
    expect(positions).toEqual(Array.from({ length: positions.length }, (_, i) => i + 1));
  });

  it('uses the all-canton union of unique postings for the profile and ItemList', () => {
    const html = read('aziende/multi-canton-co/index.html');
    expect(html).toContain('Offerte di lavoro Multi Canton Co');
    expect(html).toContain('3 posizioni aperte');
    expect(html).toContain('Lugano');
    expect(html).toContain('Zürich');
    expect(html).toContain('Chur');
    expect(html).not.toContain('Bellinzona'); // duplicate stable id is counted once
    const itemList = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
      .map((match) => JSON.parse(match[1]))
      .find((script) => script['@type'] === 'ItemList');
    expect(itemList.numberOfItems).toBe(3);
    expect(itemList.itemListElement).toHaveLength(3);
  });

  // CompanyAlert (#5012 phase 2). The issue names this surface FIRST — "ogni
  // pagina azienda deve avere un pulsante/CTA: Segui questa azienda" — and it is
  // the top of the funnel: /aziende/<slug>/ is indexed and takes organic
  // "lavorare in X" traffic from visitors who are NOT looking at one specific
  // ad. These pages are staticOverlay, so the CTA is a hydration island; these
  // tests pin the emitted contract the island reads.
  it('emits the "Segui questa azienda" hydration placeholder on the profile page', () => {
    const html = read('aziende/acme-corp/index.html');
    expect(html).toContain('data-company-follow-mount');
    expect(html).toMatch(/data-surface=["']?employer_profile["']?/);
  });

  it('passes name + companyKey, NOT the pre-computed slug', () => {
    // companyAlertKey(company, companyKey) IS canonicalCompanyProfileSlug — the
    // same function that builds this page's URL. Handing the button the two raw
    // inputs makes it re-derive the token through the ONE shared normalisation,
    // so the URL and the persisted alert key cannot disagree. Emitting the slug
    // would be a second way to produce that token (#5151's whole review).
    const html = read('aziende/acme-corp/index.html');
    expect(html).toMatch(/data-company=["']?Acme Corp["']?/);
    expect(html).toMatch(/data-company-key=["']?acme["']?/);
  });

  it('emits the placeholder on the below-floor bridge too', () => {
    // The bridge is noindex but reachable, and a company just under the floor is
    // exactly one worth following: the next ad it posts is the reason to return.
    const html = read('aziende/tiny-co/index.html');
    expect(html).toContain('data-company-follow-mount');
    expect(html).toMatch(/data-surface=["']?employer_below_floor["']?/);
  });

  it('localises the placeholder skeleton label and carries the page locale', () => {
    // data-locale is what the mounted alert is created in — a German reader must
    // not end up with an Italian-locale alert. The skeleton label mirrors the
    // hydrated button so hydration swaps no visible text.
    for (const [rel, label] of [
      ['aziende/acme-corp/index.html', 'Segui questa azienda'],
      ['en/aziende/acme-corp/index.html', 'Follow this company'],
      ['de/aziende/acme-corp/index.html', 'Diesem Unternehmen folgen'],
      ['fr/aziende/acme-corp/index.html', 'Suivre cette entreprise'],
    ] as const) {
      const html = read(rel);
      expect(html, rel).toContain(label);
      expect(html, rel).toMatch(/data-locale=["']?(it|en|de|fr)["']?/);
    }
  });

  it('renders the benefit-first publisher CTA (reused shared block)', () => {
    const html = read('aziende/acme-corp/index.html');
    expect(html).toMatch(/data-employer-cta=["']?employer_profile["']?/);
    expect(html).not.toMatch(/prima paghi|pay first|paga prima/i);
  });

  it('links the national pages, never Ticino, for an employer without a stated canton', () => {
    const profile = read('aziende/ovunque-co/index.html');
    expect(profile).toMatch(/href=["']?\/cerca-lavoro-svizzera\/informatica\/["'\s>]/);
    expect(profile).toContain('Tutte le offerte in Svizzera');
    expect(profile).not.toMatch(/cerca-lavoro-ticino\/informatica/);
    const bridge = read('aziende/ovunque-piccola-co/index.html');
    expect(bridge).toMatch(/href=["']?\/cerca-lavoro-svizzera\/["'\s>]/);
    expect(bridge).toContain('Esplora tutte le offerte in Svizzera');
  });

  it('names the canton in words, not by its code', () => {
    expect(read('aziende/small-co/index.html')).toContain('Tutte le offerte in Ticino');
    expect(read('de/aziende/tiny-co/index.html')).toContain('Alle Stellen im Tessin');
    for (const page of ['aziende/small-co', 'aziende/tiny-co', 'fr/aziende/small-co']) {
      expect(read(`${page}/index.html`)).not.toMatch(/(?:offerte in|offres à) TI\b/);
    }
  });

  it('emits a noindex,follow bridge (not a 404) for the below-floor company', () => {
    const html = read('aziende/tiny-co/index.html');
    expect(html).toContain('name=robots content=noindex,follow');
    expect(html).toContain(EMPLOYER_PROFILE_NOINDEX_MARKER);
    expect(html).toContain('Tiny Co');
    // The bridge shares the full page's brand-first title shape, and its <h1>
    // is the bare company name, so the two can never collide.
    const title = html.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '';
    expect(title).toContain('Tiny Co: offerte di lavoro');
    expect(title).not.toContain('Lavorare in');
  });

  it('holds the title budget on a name too long for either candidate', () => {
    // Both candidates overflow at 54 chars of legal name, so composePlaceTitle
    // falls through to truncateHeadline — the recovery path that did not exist
    // on this emit site before 2026-08-07 (audit:title-length, #4593).
    const html = read('aziende/ente-ospedaliero-cantonale-della-svizzera-italiana-sagl/index.html');
    const title = html.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '';
    expect(title.length, `overflow title: ${title}`).toBeLessThanOrEqual(TITLE_MAX_CHARS);
    expect(title.startsWith('Ente Ospedaliero Cantonale')).toBe(true);
    // Brand suffix must be dropped rather than pushing past the cap.
    expect(title).not.toContain('| Frontaliere Ticino');
  });

  it('lists every indexable locale as its own url, with a reciprocal hreflang group', () => {
    const xml = read('sitemap-employer-profiles.xml');
    const blocks = [...xml.matchAll(/<url>[\s\S]*?<\/url>/g)].map((m) => ({
      loc: m[0].match(/<loc>([^<]+)<\/loc>/)![1],
      alternates: [...m[0].matchAll(/hreflang="([^"]+)" href="([^"]+)"/g)].map((a) => ({ lang: a[1], href: a[2] })),
    }));
    const locs = new Set(blocks.map((block) => block.loc));
    expect(locs.size).toBe(blocks.length);
    for (const prefix of ['', '/en', '/de', '/fr']) {
      expect(locs).toContain(`https://frontaliereticino.ch${prefix}/aziende/acme-corp/`);
    }
    for (const block of blocks) {
      expect(block.alternates.some((alternate) => alternate.href === block.loc), block.loc).toBe(true);
      for (const alternate of block.alternates) expect(locs, `${block.loc} -> ${alternate.href}`).toContain(alternate.href);
    }
    expect(xml).not.toContain('/aziende/tiny-co/');
    expect(xml).toContain('https://frontaliereticino.ch/aziende/acme-corp/');
    expect(xml).toContain('/aziende/small-co/');
    expect(xml).toContain('/aziende/comune-di-minusio/');
    expect(xml).toContain('/aziende/rising-co/');
    expect(xml).not.toContain('/aziende/tiny-co/'); // bridge is noindex → excluded
    expect(xml).not.toContain('/aziende/fresh-bridge-co/'); // live-discovered bridge is noindex → excluded
  });

  it('discovers above-floor employers from live jobs.json even when absent from employer-profiles.json', () => {
    for (const rel of [
      'aziende/comune-di-minusio/index.html',
      'en/aziende/comune-di-minusio/index.html',
      'de/aziende/comune-di-minusio/index.html',
      'fr/aziende/comune-di-minusio/index.html',
    ]) {
      expect(fs.existsSync(path.join(root, 'dist', rel)), rel).toBe(true);
    }
    const html = read('aziende/comune-di-minusio/index.html');
    expect(html).toContain('name=robots content="index, follow');
    expect(html).toContain('Offerte di lavoro Comune di Minusio');
    expect(html).toContain('Collaboratore comunale 1');
    const counts = JSON.parse(read('data/employer-job-counts.json')) as Record<string, number>;
    expect(counts['comune-di-minusio']).toBe(3);
  });

  it('promotes a belowFloor snapshot entry to a full indexable profile when live jobs reach MIN_ACTIVE_JOBS', () => {
    const html = read('aziende/rising-co/index.html');
    expect(html).toContain('name=robots content="index, follow');
    expect(html).toContain('Offerte di lavoro Rising Co');
    expect(html).toContain('Analista Rising Co 1');
    const counts = JSON.parse(read('data/employer-job-counts.json')) as Record<string, number>;
    expect(counts['rising-co']).toBe(3);
  });

  it('emits a noindex bridge for a live-discovered employer with 2 active jobs', () => {
    const html = read('aziende/fresh-bridge-co/index.html');
    expect(html).toContain('name=robots content=noindex,follow');
    expect(html).toContain('Fresh Bridge Co');
    const counts = JSON.parse(read('data/employer-job-counts.json')) as Record<string, number>;
    expect(counts['fresh-bridge-co']).toBe(2);
  });

  it('folds declared brand aliases into the canonical slug (no SERP cannibalization)', () => {
    // migros-ticino / gruppo-migros → migros (brandCanonicalMap), so the
    // evergreen surface never emits a second indexable page competing with the
    // jobsSeoPagesPlugin `azienda-migros` canonical hub (reviewer 🔴, PR #4511).
    expect(canonicalCompanyProfileSlug('Migros Ticino', 'migros-ticino')).toBe('migros');
    expect(canonicalCompanyProfileSlug('Gruppo Migros')).toBe('migros');
    expect(canonicalCompanyProfileSlug('Guess Ticino', 'guess-ticino')).toBe('guess-europe-sagl');
    // Unmanaged company → passes through unchanged.
    expect(canonicalCompanyProfileSlug('Acme Corp', 'acme')).toBe('acme-corp');
    // Lidl special-case still wins.
    expect(canonicalCompanyProfileSlug('Lidl Schweiz', 'lidl-schweiz')).toBe('lidl');
  });

  // Dato vivo: lo slug arriva da data/employer-profiles.json, che il cron degli employer profile ricostruisce.
  it.skipIf(SKIP_LIVE_DATA)('search-console compat self-maps every emitted /aziende/ slug', () => {
    // Use a real slug from the committed dataset (drift-robust: no hardcoded
    // company that a refresh could drop below floor).
    const slug = (committedDataset as { profiles: Array<{ slug: string }> }).profiles[0].slug;
    const known = resolveSearchConsoleCompatTarget(`/aziende/${slug}/`);
    expect(known).toEqual({ canonicalPath: `/aziende/${slug}/`, kind: 'legacy', locale: 'it' });
    // an unknown company slug must NOT be claimed live
    const unknown = resolveSearchConsoleCompatTarget('/aziende/definitely-not-a-real-company-xyz/');
    expect(unknown?.canonicalPath).not.toBe('/aziende/definitely-not-a-real-company-xyz/');
  });

  it('leaves no cached jobs corpus behind for the next plugin (#5330)', () => {
    // This plugin is registered immediately before `jobsSeoPagesPlugin`, which
    // is the build's memory peak AND parses `data/jobs.json` with its own
    // readFileSync — it never reads the shared loader cache. So a corpus left
    // cached here is a second full copy (~545 MB) live across the entire peak,
    // for no reader: exactly what pushed run 31219771845 to exit 134.
    //
    // The assertion chain: the tests above prove this plugin DID load the
    // corpus (every profile page carries job cards + JobPosting items built
    // from it), and tests/load-data-json.test.ts proves `releaseJobsJson`
    // returns `true` for a path that is still cached. `false` here therefore
    // means loaded-then-released, not never-loaded.
    //
    // Deliberately not asserted via a heap measurement: `process.memoryUsage()`
    // in a vitest worker is dominated by the test runner itself and would be a
    // flaky proxy for a property the cache can state exactly.
    expect(releaseJobsJson(root)).toBe(false);
  });

  it('applies a known active-detail allowlist before all profile aggregates', async () => {
    // large-dataset-read-ok: fixture di poche righe scritta dal test in una cartella temporanea
    const jobs = JSON.parse(fs.readFileSync(path.join(root, 'data', 'jobs.json'), 'utf-8')) as Array<Record<string, unknown>>;
    expect(jobs.some((candidate) => candidate.id === 'acme-14')).toBe(true);
    const allowlist = new Set<string>();
    for (const rawJob of jobs) {
      if (rawJob.id === 'acme-14' || !isListingInventoryJob(rawJob)) continue;
      const normalized = normalizeListingIdentity(rawJob);
      for (const locale of ['it', 'en', 'de', 'fr'] as const) {
        allowlist.add(`${BASE_URL}${listingDetailPath(locale, normalized)}`);
      }
    }

    setJobSitemapAllowlist(allowlist);
    try {
      const plugin = employerProfilePagesPlugin(root) as unknown as { closeBundle: () => Promise<void> };
      await plugin.closeBundle();
      const html = read('aziende/acme-corp/index.html');
      expect(html).toContain('13 offerte di lavoro aperte');
      expect(html).not.toContain('Sviluppatore 14');
      expect(html).not.toContain('Zürich');
      expect(html).toContain('CHF 107');
      const description = html.match(/<meta name=description content="([^"]*)">/)?.[1] ?? '';
      expect(description).toContain('13 offerte di lavoro aperte');
      const main = html.match(/<main[\s\S]*?<\/main>/i)?.[0] ?? '';
      expect(main).not.toContain('Sviluppatore 14');
      const itemList = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
        .map((match) => JSON.parse(match[1]))
        .find((script) => script['@type'] === 'ItemList');
      expect(itemList.numberOfItems).toBe(13);
      expect(itemList.itemListElement).toHaveLength(13);
    } finally {
      setJobSitemapAllowlist(null);
    }
  });

  it('keeps an English profile aligned when the active-detail allowlist has English routes only', async () => {
    // large-dataset-read-ok: fixture di poche righe scritta dal test in una cartella temporanea
    const jobs = JSON.parse(fs.readFileSync(path.join(root, 'data', 'jobs.json'), 'utf-8')) as Array<Record<string, unknown>>;
    const englishOnlyRows = jobs
      .filter(isListingInventoryJob)
      .filter((candidate) => String(candidate.id ?? '').startsWith('english-only-'));
    expect(englishOnlyRows).toHaveLength(3);
    const allowlist = new Set(englishOnlyRows.map((rawJob) => {
      const normalized = normalizeListingIdentity(rawJob);
      return `${BASE_URL}${listingDetailPath('en', normalized)}`;
    }));

    setJobSitemapAllowlist(allowlist);
    try {
      const plugin = employerProfilePagesPlugin(root) as unknown as { closeBundle: () => Promise<void> };
      await plugin.closeBundle();

      const english = read('en/aziende/english-only-co/index.html');
      expect(english).toContain('3 open jobs');
      expect(english).toContain('English role 1');
      const englishItemList = [...english.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
        .map((match) => JSON.parse(match[1]))
        .find((script) => script['@type'] === 'ItemList');
      expect(englishItemList.numberOfItems).toBe(3);
      expect(englishItemList.itemListElement).toHaveLength(3);

      // The post-consumer gets the same locale-specific URL population. It
      // must retain the cards/ItemList whose locale is admitted even though
      // the other three locale routes are absent from this allowlist.
      const filtered = filterEmployerProfileJobLinks(english, allowlist);
      expect((filtered.match(/<article\b[^>]*\bjc-card\b/g) ?? []).length).toBe(3);
      const filteredItemList = [...filtered.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
        .map((match) => JSON.parse(match[1]))
        .find((script) => script['@type'] === 'ItemList');
      expect(filteredItemList.numberOfItems).toBe(3);
      expect(filteredItemList.itemListElement).toHaveLength(3);

      const eocWithoutJobs = read('aziende/eoc-ente-ospedaliero-cantonale/index.html');
      expect(eocWithoutJobs.match(/<title>(.*?)<\/title>/)?.[1]).toContain('rete e carriere');
      expect(eocWithoutJobs).not.toContain('stipendi stimati');

      const italian = read('aziende/english-only-co/index.html');
      expect(italian).toContain('English Only Co ha attualmente 0 posizioni aperte');
      expect(italian).not.toContain('English role 1');
    } finally {
      setJobSitemapAllowlist(null);
    }
  });

  it('retains profile facts and cards in locales unaffected by a localized route collision', async () => {
    // large-dataset-read-ok: fixture di poche righe scritta dal test in una cartella temporanea
    const jobs = JSON.parse(fs.readFileSync(path.join(root, 'data', 'jobs.json'), 'utf-8')) as Array<Record<string, unknown>>;
    const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();
    const ownerJobs = Array.from({ length: 3 }, (_, index) => ({
      ...job(201 + index),
      id: `locale-profile-owner-${index + 1}`,
      slug: `locale-profile-route-${index + 1}`,
      company: 'Locale Profile Co',
      companyKey: 'locale-profile-co',
      title: `Locale owner role ${index + 1}`,
      titleByLocale: { en: `Locale owner role ${index + 1}` },
      datePosted: daysAgo(12 + index),
    }));
    const englishRouteRival = {
      ...job(204),
      id: 'locale-profile-en-route-rival',
      slug: 'locale-profile-rival-route',
      slugByLocale: { en: 'locale-profile-route-1' },
      company: 'Locale Route Rival Co',
      companyKey: 'locale-route-rival-co',
      title: 'Locale route rival role',
      titleByLocale: { en: 'Locale route rival role' },
      datePosted: daysAgo(1),
    };
    fs.writeFileSync(path.join(root, 'data', 'jobs.json'), JSON.stringify([...jobs, ...ownerJobs, englishRouteRival]));
    setJobSitemapAllowlist(null);

    const plugin = employerProfilePagesPlugin(root) as unknown as { closeBundle: () => Promise<void> };
    await plugin.closeBundle();

    const italian = read('aziende/locale-profile-co/index.html');
    const english = read('en/aziende/locale-profile-co/index.html');
    expect(italian).toContain('3 offerte di lavoro aperte');
    expect(italian).toContain('Locale owner role 1');
    expect(english).toContain('2 open jobs');
    expect(english).not.toContain('Locale owner role 1');
    expect((italian.match(/<article\b[^>]*\bjc-card\b/g) ?? []).length).toBe(3);
    expect((english.match(/<article\b[^>]*\bjc-card\b/g) ?? []).length).toBe(2);

    const readItemListCount = (html: string): number => {
      const itemList = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
        .map((match) => JSON.parse(match[1]))
        .find((script) => script['@type'] === 'ItemList');
      return Number(itemList?.numberOfItems ?? 0);
    };
    expect(readItemListCount(italian)).toBe(3);
    expect(readItemListCount(english)).toBe(2);
  });
});
