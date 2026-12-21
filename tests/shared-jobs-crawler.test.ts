import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  looksLikeShortLabelValue,
  extractCompanyFromText,
  extractLocationFromText,
  ensureLocaleFields,
  __testables,
} from '../scripts/lib/shared-jobs-crawler.mjs';
import {
  getMergeExclusionReasons,
  isLikelyJobDetailUrl,
} from '../scripts/lib/dedicated-crawler-common.mjs';

const { buildKnownJobUrlsSet } = __testables;

describe('central job-board detail URLs', () => {
  const listingUrl = 'https://www.swisstiming.com/company/job-offers/';
  const detailUrl = `${listingUrl}?company=81&job=276771`;

  it('distinguishes a query-param detail page from its listing path', () => {
    expect(isLikelyJobDetailUrl(listingUrl)).toBe(false);
    expect(isLikelyJobDetailUrl(detailUrl)).toBe(true);
    expect(isLikelyJobDetailUrl(`${listingUrl}?company=138&job=276771`)).toBe(false);
  });

  it('gives the slow Swiss Timing origin an adapter-scoped timeout', () => {
    const adapter = __testables.loadCompanyAdapters().get('swiss-timing-swatch-group');

    expect(adapter?.requestTimeoutMs).toBe(30_000);
  });

  it('does not treat a generic job query as a detail page', () => {
    expect(isLikelyJobDetailUrl('https://example.test/job-offers/?job=269611')).toBe(false);
    expect(isLikelyJobDetailUrl('https://www.swisstiming.com/company/job-offers/?job=269611')).toBe(false);
  });

  it('recognizes Galenica Solique hash routes only when they carry a numeric vacancy id', () => {
    expect(isLikelyJobDetailUrl('https://jobs.galenica.com/it/jobs/#job.id=3136151.4065791')).toBe(true);
    expect(isLikelyJobDetailUrl('https://jobs.galenica.com/de/jobs/#job.id=12345')).toBe(true);
    expect(isLikelyJobDetailUrl('https://jobs.galenica.com/it/jobs/')).toBe(false);
    expect(isLikelyJobDetailUrl('https://jobs.galenica.com/it/jobs/#job.id=')).toBe(false);
    expect(isLikelyJobDetailUrl('https://jobs.galenica.com/it/jobs/#job.id=search')).toBe(false);
    expect(isLikelyJobDetailUrl('https://jobs.example.test/it/jobs/#job.id=12345')).toBe(false);
  });

  it('recognizes the NAGRA advertisement route only with a numeric vacancy id', () => {
    expect(isLikelyJobDetailUrl('https://careers.nagra.com/?page=advertisement_display&id=15828')).toBe(true);
    expect(isLikelyJobDetailUrl('https://careers.nagra.com/?page=advertisement_display&id=')).toBe(false);
    expect(isLikelyJobDetailUrl('https://careers.nagra.com/?page=advertisement')).toBe(false);
    expect(isLikelyJobDetailUrl('https://careers.nagra.com/')).toBe(false);
  });

  it('recognizes NCore jobposition routes before the merge URL gate', () => {
    const url = 'https://app.ncoreplat.com/jobposition/811972/business-developer-ch/csc-costruzioni-sa';
    expect(isLikelyJobDetailUrl(url)).toBe(true);

    const reasons = getMergeExclusionReasons({
      title: 'Business Developer',
      company: 'CSC Costruzioni SA',
      location: 'Lugano, TI',
      description: 'Coordinate customer relationships and construction projects in the Canton Ticino with the commercial team.',
      url,
    }, { minQualityScore: 0, minDescriptionChars: 0 });
    expect(reasons).not.toContain('non_detail_url');
  });

  it('allows the shared JSON-LD parser to consume the detail page', () => {
    const result = __testables.toJobFromJsonLd(
      {
        '@type': 'JobPosting',
        title: 'Data Scientist (all genders) - On-Site Presence',
        description: 'Build reliable analytics solutions with an interdisciplinary technology team at Swiss Timing.',
        hiringOrganization: { name: 'Swiss Timing LTD' },
        jobLocation: {
          '@type': 'Place',
          address: {
            addressCountry: 'Switzerland',
            addressLocality: 'Corgémont',
            addressRegion: 'BE',
          },
        },
      },
      'Swiss Timing (Swatch Group)',
      detailUrl,
    );

    expect(result.reason).toBeNull();
    expect(result.job).toMatchObject({
      url: detailUrl,
      company: 'Swiss Timing LTD',
      canton: 'BE',
    });
  });

  it('uses a specific job H1 after a generic Swiss Timing Careers heading', () => {
    const html = [
      '<html><head><title>Careers - Swiss Timing</title>',
      '<meta property="og:title" content="Careers - Swiss Timing">',
      '<meta name="description" content="Join our engineering team to develop timing technology for international sports events.">',
      '</head><body><h1>Careers</h1>',
      '<h1>Data Scientist (all genders) - On-Site Presence</h1>',
      '<p>Job description: Build reliable analytics solutions with our technology team.</p>',
      '<p>Location: Rue de l&#39;Envers 1, 2606 Corgémont, Switzerland.</p>',
      '</body></html>',
    ].join('');
    const result = __testables.toJobFromHtmlFallback(
      html,
      detailUrl,
      'Swiss Timing (Swatch Group)',
      'Corgémont',
    );

    expect(result.reason).toBeNull();
    expect(result.job).toMatchObject({
      title: 'Data Scientist (all genders) - On-Site Presence',
      url: detailUrl,
    });
  });

  it('extracts the structured Swiss Timing detail blocks instead of the thin meta description', () => {
    const html = [
      '<html><head><title>Careers - Swiss Timing</title>',
      '<meta name="description" content="Short careers summary."></head><body>',
      '<h1>Careers</h1><h1 class="title">Electronics Engineer (all genders) - On-Site Presence</h1>',
      '<div class="description"><h2>Job description</h2>',
      '<div>first text with more than twenty characters</div>',
      '<div>second text with more than twenty characters</div>',
      '<p>Develop innovative electronic timing technologies and wearable sensors used at international sports events.</p>',
      '<ul><li>Design reliable timing devices.</li><li>Support validation and industrialization.</li></ul></div>',
      '<div class="profile"><h2>Profile</h2><ul><li>Solution-oriented engineer with strong collaboration skills.</li></ul></div>',
      '<div class="requirements"><h2>Professional requirements</h2>',
      '<ul><li>Degree in Electronic Engineering.</li><li>Five years of product-development experience.</li></ul></div>',
      '<div class="language_requirements"><h2>Languages</h2><ul><li>Fluent English and French.</li></ul></div>',
      '<div class="location"><h2>Location</h2><span class="info">Rue de l Envers 1, 2606 Corgémont, Switzerland (Bern)</span></div>',
      '</body></html>',
    ].join('');
    const result = __testables.toJobFromHtmlFallback(
      html,
      detailUrl,
      'Swiss Timing (Swatch Group)',
      'Corgémont',
    );

    expect(result.reason).toBeNull();
    expect(result.job?.description.length).toBeGreaterThan(220);
    expect(result.job?.description).toContain('first text with more than twenty characters');
    expect(result.job?.description).toContain('second text with more than twenty characters');
    expect(result.job?.description).toContain('Professional requirements');
    expect(result.job).toMatchObject({ canton: 'BE' });
  });
});

describe('shared locale normalization', () => {
  it('does not heuristically publish an unsupported Romansh source into supported slots', () => {
    const romansh = 'Ils candidats vegnan a lavurar cun nossa equipa e porschan in servetsch precis.';
    const out = ensureLocaleFields({
      title: 'Fufragnadi',
      description: romansh,
      sourceLang: 'rm',
      sourceLangOriginal: 'rm',
      titleByLocale: { rm: 'Fufragnadi' },
      descriptionByLocale: { rm: romansh },
      slugByLocale: { rm: 'fufragnadi' },
    });

    expect(out.titleByLocale).toEqual({
      rm: 'Fufragnadi',
      it: 'Posizione',
      en: 'Job opening',
      de: 'Stellenangebot',
      fr: "Offre d'emploi",
    });
    expect(out.descriptionByLocale).toEqual({ rm: romansh });
    expect(out.needsRetranslation).toBe(true);
  });

  it('repairs a short unsupported-source slot before the completeness floor', () => {
    const out = ensureLocaleFields({
      title: 'Fufragnadi',
      description: 'Ils candidats vegnan a lavurar cun nossa equipa e porschan in servetsch precis.',
      sourceLang: 'rm',
      sourceLangOriginal: 'rm',
      titleByLocale: { rm: 'Fufragnadi', it: 'x' },
      descriptionByLocale: {},
      slugByLocale: {},
    });

    expect(out.titleByLocale.it).toBe('Posizione');
    expect(['it', 'en', 'de', 'fr'].every((locale) => out.titleByLocale[locale].length >= 3)).toBe(true);
    expect(out.needsRetranslation).toBe(true);
  });

  it('uses the reviewed Romansh role-title fallback for known SRG/RTR titles', () => {
    const out = ensureLocaleFields({
      title: 'Redactura / Redactur Surselva',
      description: 'La redacziun coordinescha ils cussegls editorials e publitgescha '
        + 'cuntegn per la Svizra rumantscha.',
      sourceLang: 'rm',
      sourceLangOriginal: 'rm',
      titleByLocale: { rm: 'Redactura / Redactur Surselva' },
      descriptionByLocale: { rm: 'La redacziun coordinescha ils cussegls editorials e publitgescha '
        + 'cuntegn per la Svizra rumantscha.' },
      slugByLocale: { rm: 'redactura-redactur-surselva' },
    });

    expect(out.titleByLocale).toMatchObject({
      rm: 'Redactura / Redactur Surselva',
      it: 'Redattrice / Redattore Surselva',
      en: 'Editor Surselva',
      de: 'Redaktorin / Redaktor Surselva',
      fr: 'Rédactrice / Rédacteur Surselva',
    });
  });
});

describe('crawlWorkdayJobs — concrete Swiss location default (#9210)', () => {
  it('drops country-only records and keeps records with a concrete Swiss locality by default', async () => {
    const source = {
      endpoint: 'https://example.wd5.myworkdayjobs.com/wday/cxs/example/External/jobs',
      origin: 'https://example.wd5.myworkdayjobs.com',
      appliedFacets: {},
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === source.endpoint) {
        return new Response(JSON.stringify({
          total: 2,
          jobPostings: [
            {
              title: 'Senior Finance Analyst',
              externalPath: '/job/Switzerland/senior-finance-analyst',
              locationsText: 'Switzerland',
              postedOn: 'Posted Today',
            },
            {
              title: 'Senior Finance Engineer',
              externalPath: '/job/Lugano/senior-finance-engineer',
              locationsText: 'Lugano, Switzerland',
              postedOn: 'Posted Today',
            },
          ],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('', { status: 404 });
    });

    const jobs = await __testables.crawlWorkdayJobs(
      { name: 'Example Company' },
      source,
      { aiLocalizationEnabled: false },
    );

    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      title: 'Senior Finance Engineer',
      location: 'Lugano, Switzerland',
      canton: 'TI',
    });
  });
});

describe('generic link discovery — quote-balanced hrefs (#6574)', () => {
  const { absoluteLinks, absoluteSameHostLinks } = __testables;
  const baseUrl = 'https://careers.example.ch/jobs/';
  const href = "/jobs/dell'impiego?role=R&D&level=2#apply";

  it('keeps apostrophes, query parameters and non-leading anchors in absoluteLinks', () => {
    const links = absoluteLinks(
      `<a onclick="window.location.href='/jobs/decoy'" class='job' data-kind="detail" href="${href}">Lavoro</a>`
        + '<a href="#navigation">Indice</a>',
      baseUrl,
    );
    expect(links).toEqual([`https://careers.example.ch${href}`]);
  });

  it('does the same for same-host hinted links and ignores fragment-only anchors', () => {
    const links = absoluteSameHostLinks(
      `<a href="${href}" class='job' data-template='href="/jobs/decoy"'>Offerta d'impiego</a>`
        + '<a href="#jobs">Jobs</a>'
        + '<a href="https://other.example/jobs/42">Jobs</a>',
      baseUrl,
      /(job|offerta)/i,
    );
    expect(links).toEqual([`https://careers.example.ch${href}`]);
  });
});

describe('looksLikeShortLabelValue — prose-fragment sanity guard (#4587)', () => {
  it('rejects real production garbage captured by the loose label regexes', () => {
    const garbage = [
      "und Dokumentation des Designprozesses Enge Zusammenarbeit mit internen Fachbereichen zur Abstimmung von visuellen Materialien Das bringst du",
      "that's experiencing real growth transformation, you share commitment making tangible difference taking continuous st",
      'by promoting practical use cases success stories. Deliver tailored, cost-effective solutions using appropriate methodologies, including',
      '; Gold AWEI Employer',
      '2050 highest-possible ESG rating from MSCI',
      'attentionné',
      'where your ideas valued',
    ];
    for (const g of garbage) {
      expect(looksLikeShortLabelValue(g), `expected to reject: ${g}`).toBe(false);
    }
  });

  it('accepts real company/location names', () => {
    const legit = [
      'Zurich Insurance (sede Ticino)',
      'PostFinance AG',
      'Ernst & Young Ltd',
      'PricewaterhouseCoopers AG',
      'Lugano',
      'Zürich',
      'Bellinzona',
      'Kriens',
      '8001 Zürich',
      '6900 Lugano',
    ];
    for (const v of legit) {
      expect(looksLikeShortLabelValue(v), `expected to accept: ${v}`).toBe(true);
    }
  });
});

describe('extractCompanyFromText — does not let stray label keywords in body prose corrupt the company field (#4587)', () => {
  it('falls back to the trusted crawler-known company name when the only match is a "Company Description" paragraph', () => {
    // Mirrors the real zurich-insurance-sede-ticino corruption: a
    // "Company Description" heading followed by marketing prose (not a
    // short company name) is the only thing the loose label regex can find
    // on the page — no JSON-LD hiringOrganization, no og:site_name.
    const html = `
      <html><body>
        <h1>AI Tech Lead</h1>
        <p>Company Description: that's experiencing real growth transformation, you share commitment making tangible difference taking continuous steps.</p>
      </body></html>
    `;
    expect(extractCompanyFromText(html, 'Zurich Insurance (sede Ticino)')).toBe('Zurich Insurance (sede Ticino)');
  });

  it('still trusts a genuinely short, well-formed hiringOrganization label match', () => {
    const html = `
      <html><body>
        <h1>Underwriter</h1>
        <p>Hiring Organization: Zurich Insurance Company Ltd</p>
      </body></html>
    `;
    expect(extractCompanyFromText(html, 'fallback')).toBe('Zurich Insurance Company Ltd');
  });
});

describe('extractLocationFromText — does not let stray label keywords in body prose corrupt the location field (#4587)', () => {
  it('falls back to the empty/caller default when the only "Workplace" match is a prose fragment', () => {
    const html = `
      <html><body>
        <h1>Junior Credit Analyst</h1>
        <p>Workplace: where your ideas valued and everyone feels welcome as part of our global team.</p>
      </body></html>
    `;
    expect(extractLocationFromText(html, '')).toBe('');
  });

  it('still trusts a genuinely short, well-formed location label match', () => {
    const html = `
      <html><body>
        <h1>Underwriter</h1>
        <p>Sede di lavoro: Lugano</p>
      </body></html>
    `;
    expect(extractLocationFromText(html, '')).toBe('Lugano');
  });

  it('reads the Italian workplace label used by the Coop detail page', () => {
    const html = `
      <html><body>
        <h1>Impiegata o impiegato del commercio al dettaglio</h1>
        <h4>Luogo di lavoro</h4>
        <p>Mendrisio</p>
      </body></html>
    `;
    expect(extractLocationFromText(html, '')).toBe('Mendrisio');
  });
});

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

describe('extractLocationFromText — page chrome never becomes the location (audit-parser-quality, issue 5253)', () => {
  // Pagine reali swatchgroup.com (2026-09-24). Il JSON-LD ha newline grezzi
  // nella description, quindi il crawler condiviso lo scarta e ricade sul
  // testo della pagina: lì la scansione `NPA …` sceglieva la riga più lunga,
  // cioè l'orologio (`+0200 Français Rechercher …`) o il footer
  // (`© 2026 The Swatch Group Ltd Remonter`), invece del blocco #jl.
  it('reads the #jl workplace block instead of the header clock (Comadur, Le Locle)', () => {
    const html = readFileSync(path.join(FIXTURES, 'swatchgroup-comadur-detail-page-chrome.html'), 'utf8');
    expect(extractLocationFromText(html, '')).toBe('Le Locle');
  });

  it('publishes a BFS homonym with its canton code instead of the whole address (Rado, Lengnau BE)', () => {
    const html = readFileSync(path.join(FIXTURES, 'swatchgroup-rado-detail-homonym.html'), 'utf8');
    expect(extractLocationFromText(html, '')).toBe('Lengnau BE');
  });

  it('keeps an unambiguous #jl locality bare and ignores the footer copyright year (Nivarox shape)', () => {
    const html = `
      <html><body>
        <h1><span class="field f-n-title">Apprentissage Logisticien / Logisticienne CFC</span></h1>
        <div id="jl" class="mb-4"> <p class="blue-bold mb-0">Lieu de travail</p> Avenue du Collège 10<br /> 2400 Le Locle (Neuchatel)<br /> Suisse </div>
        <div class="footer__address"> © 2026 The Swatch Group Ltd <span class="back-to-top__button--text">Remonter</span></div>
      </body></html>
    `;
    expect(extractLocationFromText(html, '')).toBe('Le Locle');
  });

  it('drops a postal-looking year and takes the postal locality from the labelled workplace (jobs.admin.ch)', () => {
    const html = `
      <html><body>
        <div class="item"><label>Eintrittsdatum:</label><span>01.08.2027</span></div>
        <div class="item"><label>Anstellungsart:</label><span>befristet</span></div>
        <div class="item"><label>Arbeitsort:</label><span>Militärflugplatz, 3857 Meiringen</span></div>
        <p>Diesen Beitrag kannst du leisten</p>
      </body></html>
    `;
    expect(extractLocationFromText(html, '')).toBe('3857 Meiringen');
  });

  it('ignores a clearing/VAT number and lets the labelled slot answer (Bank Cler)', () => {
    const html = `
      <html><body>
        <span class="JobDetail__item-slot">Arbeitsort</span>
        <span class="JobDetail__item-slot">St. Gallen</span>
        <footer><p>Clearing-Nr. 8440</p><p>MWST CHE-116.267.704</p></footer>
      </body></html>
    `;
    expect(extractLocationFromText(html, '')).toBe('St. Gallen');
  });

  it('does not read a copyright year followed by a prose-homonym commune as a location', () => {
    // `Alle` (JU) è anche «alle»: la stessa esclusione del recupero dal testo libero.
    const html = '<html><body><h1>Verkäufer/in</h1><footer>© 2026 Alle Rechte vorbehalten</footer></body></html>';
    expect(extractLocationFromText(html, '')).toBe('');
  });

  it('trims the trailing header word after a real postal locality (ETA, Grenchen)', () => {
    const html = `
      <html><body>
        <p>ETA SA Manufacture Horlogère Suisse</p>
        <p>Schild-Rust-Strasse 17 - CH-2540 Grenchen</p><p>Phone: +41 32 655 71 11</p>
        <h1>MASCHINENOPERATEUR/IN TDA</h1>
      </body></html>
    `;
    expect(extractLocationFromText(html, '')).toBe('2540 Grenchen');
  });
});

describe('buildKnownJobUrlsSet — skip-optimization must not trust jobs with a pending crawler miss (issue 4826)', () => {
  it('excludes a job with an active crawlerMissStreak so it gets re-fetched instead of blindly skipped', () => {
    const preloadedJobs = [
      { url: 'https://www.rado.com/careers/watchmaker', crawlerMissStreak: 1 },
      { url: 'https://www.rado.com/careers/sales-associate', crawlerMissStreak: 2 },
    ];
    const knownJobUrls = buildKnownJobUrlsSet(preloadedJobs);
    expect(knownJobUrls.has('https://www.rado.com/careers/watchmaker')).toBe(false);
    expect(knownJobUrls.has('https://www.rado.com/careers/sales-associate')).toBe(false);
    expect(knownJobUrls.size).toBe(0);
  });

  it('keeps the skip-optimization for jobs with no miss streak (normal, healthy case)', () => {
    const preloadedJobs = [
      { url: 'https://www.rado.com/careers/watchmaker' },
      { url: 'https://www.rado.com/careers/designer', crawlerMissStreak: 0 },
    ];
    const knownJobUrls = buildKnownJobUrlsSet(preloadedJobs);
    expect(knownJobUrls.has('https://www.rado.com/careers/watchmaker')).toBe(true);
    expect(knownJobUrls.has('https://www.rado.com/careers/designer')).toBe(true);
    expect(knownJobUrls.size).toBe(2);
  });

  it('excludes a job whose heartbeat is past the shared retirement window (#9470)', () => {
    const nowMs = Date.now();
    const staleCrawledAt = new Date(nowMs - (61 * 24 * 60 * 60 * 1000)).toISOString();
    const freshCrawledAt = new Date(nowMs - (1 * 24 * 60 * 60 * 1000)).toISOString();
    const preloadedJobs = [
      {
        url: 'https://www.rado.com/careers/stale-watchmaker',
        crawledAt: staleCrawledAt,
      },
      {
        url: 'https://www.rado.com/careers/fresh-designer',
        crawledAt: freshCrawledAt,
      },
    ];

    const knownJobUrls = buildKnownJobUrlsSet(preloadedJobs, nowMs);

    expect(knownJobUrls.has('https://www.rado.com/careers/stale-watchmaker')).toBe(false);
    expect(knownJobUrls.has('https://www.rado.com/careers/fresh-designer')).toBe(true);
    expect(knownJobUrls.size).toBe(1);
  });

  it('handles a mixed batch: only the streak-free job survives into the skip set', () => {
    const preloadedJobs = [
      { url: 'https://www.rado.com/careers/watchmaker', crawlerMissStreak: 1 },
      { url: 'https://www.rado.com/careers/designer' },
    ];
    const knownJobUrls = buildKnownJobUrlsSet(preloadedJobs);
    expect(knownJobUrls.has('https://www.rado.com/careers/watchmaker')).toBe(false);
    expect(knownJobUrls.has('https://www.rado.com/careers/designer')).toBe(true);
  });

  it('is defensive against a non-array input (mirrors production null-preload fallback)', () => {
    expect(buildKnownJobUrlsSet(null).size).toBe(0);
    expect(buildKnownJobUrlsSet(undefined).size).toBe(0);
  });
});

describe('toJobFromJsonLd — declared addressCountry outranks the adapter seed canton', () => {
  const { toJobFromJsonLd, isJsonLdCountryExplicitlyForeign } = __testables;

  const DESCRIPTION = [
    'We are looking for an experienced advisor to join the team.',
    'You will manage a portfolio of clients and report to the branch lead.',
    'Requirements: 5 years of experience, excellent communication skills,',
    'fluent English and a relevant degree.',
  ].join(' ');

  const DETAIL_URL = 'https://careers.example.com/job/48219-wealth-management-advisor';

  // A Ticino-scoped adapter seed: exactly the shape that used to stamp `TI`
  // onto every posting the seed returned, whatever the posting itself said.
  const TICINO_SEED = { canton: 'TI', location: 'Lugano', company: 'Example Insurance (sede Ticino)' };

  function node(address: Record<string, unknown> | Record<string, unknown>[]) {
    return {
      '@type': 'JobPosting',
      title: 'Wealth Management Advisor',
      description: DESCRIPTION,
      hiringOrganization: { name: 'Example Insurance' },
      jobLocation: Array.isArray(address)
        ? address.map((a) => ({ '@type': 'Place', address: a }))
        : { '@type': 'Place', address },
    };
  }

  it('rejects a posting that declares a non-CH country, instead of tagging it with the seed canton', () => {
    // Springfield is not on any foreign-city blacklist, so the pre-existing
    // string checks cannot catch this posting — asserting the exact reason
    // proves the addressCountry rule is what fired, not an earlier guard.
    const result = toJobFromJsonLd(
      node({ addressLocality: 'Springfield', addressRegion: 'Illinois', addressCountry: 'United States of America' }),
      'Example Insurance',
      DETAIL_URL,
      { seedMeta: TICINO_SEED },
    );
    expect(result.job).toBe(null);
    expect(result.reason).toBe('jsonld_address_country_foreign');
  });

  it('rejects it for the same reason when the country arrives as a Country object rather than a string', () => {
    const result = toJobFromJsonLd(
      // Springfield again, so the country OBJECT is the only foreign signal.
      node({ addressLocality: 'Springfield', addressCountry: { '@type': 'Country', name: 'Canada' } }),
      'Example Insurance',
      DETAIL_URL,
      { seedMeta: TICINO_SEED },
    );
    expect(result.job).toBe(null);
    expect(result.reason).toBe('jsonld_address_country_foreign');
  });

  it('leaves the seed canton winning when the posting declares no country at all', () => {
    // Zürich locality against a TI seed: with no declared country the seed
    // still wins, exactly as before the fix. Absence is not evidence.
    const result = toJobFromJsonLd(
      node({ addressLocality: 'Zürich' }),
      'Example Insurance',
      DETAIL_URL,
      { seedMeta: TICINO_SEED },
    );
    expect(result.job).not.toBe(null);
    expect(result.job.canton).toBe('TI');
  });

  it('changes nothing when an explicit CH country agrees with the seed', () => {
    const result = toJobFromJsonLd(
      node({ addressLocality: 'Lugano', addressRegion: 'Ticino', addressCountry: 'CH' }),
      'Example Insurance',
      DETAIL_URL,
      { seedMeta: TICINO_SEED },
    );
    expect(result.job).not.toBe(null);
    expect(result.job.canton).toBe('TI');
  });

  it('accepts the spelled-out and alpha-3 Swiss spellings as CH', () => {
    for (const country of ['Switzerland', 'Schweiz', 'Svizzera', 'Suisse', 'CHE', '756']) {
      const result = toJobFromJsonLd(
        node({ addressLocality: 'Lugano', addressCountry: country }),
        'Example Insurance',
        DETAIL_URL,
        { seedMeta: TICINO_SEED },
      );
      expect(result.job, `expected ${country} to be accepted as CH`).not.toBe(null);
      expect(result.job.canton).toBe('TI');
    }
  });

  it('keeps a multi-site posting when any one of its locations is Swiss', () => {
    const result = toJobFromJsonLd(
      node([
        { addressLocality: 'Milano', addressCountry: 'Italy' },
        { addressLocality: 'Lugano', addressCountry: 'CH' },
      ]),
      'Example Insurance',
      DETAIL_URL,
      { seedMeta: TICINO_SEED },
    );
    expect(result.job).not.toBe(null);
    expect(result.job.canton).toBe('TI');
  });

  describe('canton codes that collide with ISO country codes stay ambiguous, never foreign', () => {
    // FR/GR/LU/BE/NE/SO/SG/TG/AR/GL/SZ/BS are simultaneously ISO country codes
    // and Swiss canton codes. Reading a bare colliding token as a country would
    // delete legitimate Fribourg, Graubünden and Luzern jobs — the exact
    // "potential damage" this rule must not cause.
    for (const [code, locality] of [
      ['FR', 'Fribourg'],
      ['GR', 'Chur'],
      ['LU', 'Luzern'],
      ['BE', 'Bern'],
    ] as const) {
      it(`keeps a posting whose addressCountry is the bare code "${code}"`, () => {
        const result = toJobFromJsonLd(
          node({ addressLocality: locality, addressCountry: code }),
          'Example Insurance',
          DETAIL_URL,
          { seedMeta: { canton: code, location: locality, company: 'Example Insurance' } },
        );
        expect(result.job).not.toBe(null);
        expect(result.job.canton).toBe(code);
      });
    }

    it('still rejects the unambiguous spelled-out name of a colliding country', () => {
      const result = toJobFromJsonLd(
        node({ addressLocality: 'Munsbach', addressCountry: 'Luxembourg' }),
        'Example Insurance',
        DETAIL_URL,
        { seedMeta: TICINO_SEED },
      );
      expect(result.job).toBe(null);
      expect(result.reason).toBe('jsonld_address_country_foreign');
    });
  });

  describe('isJsonLdCountryExplicitlyForeign — the predicate in isolation', () => {
    const withCountry = (addressCountry: unknown) => ({ jobLocation: { address: { addressCountry } } });

    it('treats a missing country as no evidence', () => {
      expect(isJsonLdCountryExplicitlyForeign({})).toBe(false);
      expect(isJsonLdCountryExplicitlyForeign({ jobLocation: {} })).toBe(false);
      expect(isJsonLdCountryExplicitlyForeign({ jobLocation: { address: {} } })).toBe(false);
      expect(isJsonLdCountryExplicitlyForeign(withCountry(''))).toBe(false);
      expect(isJsonLdCountryExplicitlyForeign(withCountry(null))).toBe(false);
    });

    it('flags unambiguously foreign declarations', () => {
      for (const c of ['US', 'USA', 'Canada', 'IT', 'Italy', 'Germany', 'Poland', 'India', 'ES']) {
        expect(isJsonLdCountryExplicitlyForeign(withCountry(c)), `expected ${c} foreign`).toBe(true);
      }
    });

    it('never flags Switzerland, however it is spelled', () => {
      for (const c of ['CH', 'che', 'Switzerland', 'Schweiz', 'Suisse', 'Svizzera', 756, 'Switzerland (CH)']) {
        expect(isJsonLdCountryExplicitlyForeign(withCountry(c)), `expected ${c} Swiss`).toBe(false);
      }
    });

    it('never flags a token that is itself a Swiss canton', () => {
      for (const c of ['FR', 'GR', 'LU', 'BE', 'NE', 'SO', 'SG', 'TG', 'TI', 'Ticino', 'Fribourg']) {
        expect(isJsonLdCountryExplicitlyForeign(withCountry(c)), `expected ${c} ambiguous`).toBe(false);
      }
    });
  });
});

describe('toJobFromJsonLd — explicit adapter detail URLs', () => {
  const { toJobFromJsonLd } = __testables;
  const frenchFustUrl = 'https://jobs.fust.ch/postes-vacants/conseiller-de-vente/d7dc248c-e5eb-4e25-b42a-93c2a9e445d6';
  const node = {
    '@type': 'JobPosting',
    title: 'Conseillère ou conseiller de vente électroménager',
    description: 'Conseiller notre clientèle, gérer les commandes et travailler avec une équipe expérimentée. Exigences: expérience dans la vente et sens du service.',
    hiringOrganization: { name: 'Fust | Swiss Household Services AG' },
    jobLocation: {
      '@type': 'Place',
      address: {
        addressCountry: 'Suisse',
        addressLocality: 'Crissier',
        addressRegion: 'VD',
      },
    },
  };

  it('keeps the generic URL classifier strict for an undeclared French route', () => {
    expect(toJobFromJsonLd(node, 'Fust', frenchFustUrl)).toMatchObject({
      job: null,
      reason: 'jsonld_not_detail_url',
    });
  });

  it('accepts the same real posting when its adapter declares that exact detail URL', () => {
    const result = toJobFromJsonLd(node, 'Fust', frenchFustUrl, {
      isSeedDetail: true,
      seedMeta: { location: 'Crissier', canton: 'VD', company: 'Fust' },
    });
    expect(result.reason).toBeNull();
    expect(result.job).toMatchObject({
      url: frenchFustUrl,
      applyUrl: frenchFustUrl,
      company: 'Fust',
      location: 'Crissier, VD',
      canton: 'VD',
    });
  });

  it('does not let a declared page bless a different JSON-LD URL', () => {
    expect(toJobFromJsonLd(
      { ...node, url: 'https://jobs.fust.ch/fr/carriere' },
      'Fust',
      frenchFustUrl,
      { isSeedDetail: true },
    )).toMatchObject({ job: null, reason: 'jsonld_not_detail_url' });
  });

  it('accepts a canonical/shortlink JSON-LD url variant carrying the same job identity (#7026 item 2)', () => {
    // Same UUID as frenchFustUrl, but under a `/s/{uuid}` shell that
    // isLikelyJobDetailUrl() does NOT recognise as a detail URL on its own
    // (no `/job/`, `/jobs/…`, `/vacanc…`, `/offene-stellen/…` etc. segment) —
    // so on the OLD code this is rejected via BOTH declaredSeedDetail (exact
    // string mismatch) AND the isLikelyJobDetailUrl() fallback, isolating the
    // new extractJobIdentityFromUrl() branch as what makes this pass.
    const shortlinkUrl = 'https://jobs.fust.ch/s/d7dc248c-e5eb-4e25-b42a-93c2a9e445d6';
    const result = toJobFromJsonLd(
      { ...node, url: shortlinkUrl },
      'Fust',
      frenchFustUrl,
      { isSeedDetail: true, seedMeta: { location: 'Crissier', canton: 'VD', company: 'Fust' } },
    );
    expect(result.reason).toBeNull();
    expect(result.job).toMatchObject({ company: 'Fust', canton: 'VD' });
  });

  it('routes a detail-only adapter through JSON-LD even when its homepage is unavailable', async () => {
    const { processCompany, setCompanyAdaptersForTests } = __testables;
    setCompanyAdaptersForTests(new Map([['fust', {
      enabled: true,
      crawlerModes: ['html', 'jsonld'],
      seedDetailUrls: [frenchFustUrl],
      seedMetaByUrl: {
        [frenchFustUrl]: { location: 'Crissier', canton: 'VD', company: 'Fust' },
      },
    }]]));
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === frenchFustUrl) {
        return new Response(
          `<script type="application/ld+json">${JSON.stringify(node)}</script>`,
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      }
      return new Response('not found', { status: 404 });
    });

    const result = await processCompany(
      { key: 'fust', name: 'Fust', website: 'https://www.fust.ch/', city: 'Oberbüren' },
      /(job|career|vacanc|stellen|emploi)/i,
      {
        sourceSeeds: { byDomain: {}, byName: {} },
        companyCrawlerMode: { fust: ['html', 'jsonld'] },
        webDiscoveryEnabled: false,
        minQualityScore: 0,
        minDescriptionChars: 0,
      },
    );

    expect(result.extractedJobs).toHaveLength(1);
    expect(result.extractedJobs[0]).toMatchObject({
      url: frenchFustUrl,
      companyKey: 'fust',
      canton: 'VD',
    });
    expect(result.filteredOutByReason.jsonld_not_detail_url).toBeUndefined();
    expect(result.scrapedJobPages).toBe(1);
  });

  it('reuses a just-verified detail page before refetching a client-rendered shell', async () => {
    const detailUrl = 'https://app.ncoreplat.com/jobposition/811972/business-developer-ch/csc-costruzioni-sa';
    const verifiedHtml = [
      '<html><head><title>Business Developer</title></head><body>',
      '<h1>Business Developer</h1>',
      '<p>We are looking for an experienced business developer to support our construction projects, coordinate customer relationships, and grow a collaborative team across the region.</p>',
      '<p>Location: Via Cantonale 10, 6900 Lugano, Switzerland.</p>',
      '</body></html>',
    ].join('');
    __testables.setCompanyAdaptersForTests(new Map([['csc-costruzioni', {
      enabled: true,
      crawlerModes: ['html'],
      seedDetailUrls: [detailUrl],
    }]]));
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === detailUrl) {
        return new Response('<!doctype html><html><body><div id="app">Loading position…</div></body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
      return new Response('not found', { status: 404 });
    });

    const result = await __testables.processCompany(
      { key: 'csc-costruzioni', name: 'CSC Costruzioni SA', website: 'https://csc-sa.ch/', city: 'Lugano' },
      /(job|career|vacanc|stellen|emploi)/i,
      {
        sourceSeeds: { byDomain: {}, byName: {} },
        companyCrawlerMode: { 'csc-costruzioni': ['html'] },
        webDiscoveryEnabled: false,
        minQualityScore: 0,
        minDescriptionChars: 0,
      },
      new Set(),
      {
        detailPageCache: new Map([[detailUrl, { html: verifiedHtml, responseUrl: detailUrl }]]),
      },
    );

    expect(result.extractedJobs).toHaveLength(1);
    expect(result.extractedJobs[0]).toMatchObject({ url: detailUrl, title: 'Business Developer' });
    expect(fetchSpy.mock.calls.map(([input]) => String(input))).not.toContain(detailUrl);
  });

  it('uses the visible Migros workplace when stale JSON-LD still names the previous canton', async () => {
    const detailUrl = 'https://jobs.migros.ch/de/unsere-unternehmen/job/activ-fitness/masseurin-physiotherapeutin-osteopathin/cfa3560b-5496-4c27-a752-7653a8532449';
    const staleJsonLd = {
      '@type': 'JobPosting',
      title: 'Masseur*in, Physiotherapeut*in, Osteopath*in',
      description: 'Im Rahmen unserer neuen Organisation suchen wir eine erfahrene Fachperson für professionelle Massagen und die persönliche Betreuung unserer Mitglieder.',
      hiringOrganization: { name: 'ACTIV FITNESS' },
      jobLocation: {
        '@type': 'Place',
        address: {
          addressCountry: 'CH',
          addressLocality: 'Rüti ZH',
          addressRegion: 'ZH',
        },
      },
      url: detailUrl,
    };
    const html = `
      <script type="application/ld+json">${JSON.stringify(staleJsonLd)}</script>
      <section id="overview">
        <div class="typo-body1">Im Rahmen unserer neuen Organisation suchen wir eine erfahrene Fachperson für professionelle Massagen.</div>
        <address><p>ACTIV FITNESS</p><p>Lachen</p><div>Hintere Bahnhofstrasse 15</div><div><span>8853 Lachen SZ</span></div></address>
      </section>
      <section id="tasks"><p class="text-pretty">Du führst professionelle Massagen aus und betreust unsere Mitglieder.</p></section>
      <section id="skills"><h4>Ausbildung</h4><p>Anerkannte Ausbildung als Masseur*in.</p></section>
      <section id="benefits"><h4>Zentraler Arbeitsort</h4><p>Gut erschlossene Lage.</p></section>
    `;

    __testables.setCompanyAdaptersForTests(new Map([['migros-ticino', {
      enabled: true,
      crawlerModes: ['html', 'jsonld'],
      seedDetailUrls: [detailUrl],
    }]]));
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(html, {
      status: 200,
      headers: { 'content-type': 'text/html' },
    }));

    const result = await __testables.processCompany(
      { key: 'migros-ticino', name: 'Migros Ticino', website: 'https://jobs.migros.ch/', city: 'Bellinzona' },
      /(job|career|vacanc|stellen|emploi)/i,
      {
        sourceSeeds: { byDomain: {}, byName: {} },
        companyCrawlerMode: { 'migros-ticino': ['html', 'jsonld'] },
        webDiscoveryEnabled: false,
        minQualityScore: 0,
        minDescriptionChars: 0,
      },
    );

    expect(result.extractedJobs).toHaveLength(1);
    expect(result.extractedJobs[0]).toMatchObject({
      location: 'Lachen',
      canton: 'SZ',
      addressLocality: 'Lachen',
      addressRegion: 'SZ',
      url: detailUrl,
    });
  });
});

describe('toJobFromJsonLd — employer workplace and multi-site locations (#9210)', () => {
  const { toJobFromJsonLd, toJobFromHtmlFallback } = __testables;
  const DESCRIPTION = [
    'We are looking for an experienced specialist to join the team.',
    'You will manage daily operations and collaborate with colleagues.',
    'Requirements: professional experience, excellent communication skills,',
    'fluent English and a relevant degree.',
  ].join(' ');

  const posting = (jobLocation: unknown) => ({
    '@type': 'JobPosting',
    title: 'Experienced Operations Specialist',
    description: DESCRIPTION,
    hiringOrganization: { name: 'Example Employer' },
    jobLocation,
  });

  it('chooses the Swiss ABB site from a multi-site JSON-LD posting and strips the canton suffix', () => {
    const result = toJobFromJsonLd(
      posting([
        {
          '@type': 'Place',
          address: {
            addressCountry: 'United States of America',
            addressLocality: 'Richmond',
            addressRegion: 'Virginia',
          },
        },
        {
          '@type': 'Place',
          address: {
            addressCountry: 'Switzerland',
            addressLocality: 'Quartino, Ticino',
            addressRegion: 'Ticino',
            postalCode: '6572',
            streetAddress: 'Via Luserte Sud 9',
          },
        },
      ]),
      'ABB',
      'https://careers.abb/global/en/job/ABB1GLOBALJR00045264EXTERNALENGLOBAL/R-D-Hardware-Engineer_JR00045264',
      { seedMeta: { location: 'Untersiggenthal, Aargau, Switzerland', canton: 'AG' } },
    );

    expect(result.job).toMatchObject({ location: 'Quartino', canton: 'TI' });
  });

  it('prefers the Coop workplace metadata over the administrative JSON-LD location', () => {
    const result = toJobFromJsonLd(
      posting({
        '@type': 'Place',
        address: {
          addressCountry: 'Svizzera',
          addressLocality: 'Gossau',
          addressRegion: 'Gossau',
          postalCode: '9200',
          streetAddress: 'Industriestrasse 109',
        },
      }),
      'Coop',
      'https://jobs.coopjobs.ch/posti-vacanti/impiegata-o-del-commercio-al-dettaglio/ec40ee71-3b7d-4a3a-8bd2-a593aa2df109',
      {
        isSeedDetail: true,
        seedMeta: {
          canton: 'TI',
          'sza_workplace.city': 'Mendrisio',
          'sza_workplace.zip': '6850',
          'sza_workplace.street': 'Via Ligornetto 1',
        },
      },
    );

    expect(result.job).toMatchObject({ location: 'Mendrisio', canton: 'TI' });
  });

  it('keeps the workplace city in the HTML fallback branch', () => {
    const html = `
      <html><head><title>Experienced Operations Specialist</title></head><body>
        <h1>Experienced Operations Specialist</h1>
        <h4>Luogo di lavoro</h4><p>Mendrisio</p>
        <h2>Responsabilità</h2>
        <p>In this role you will support daily operations, coordinate colleagues, and maintain reliable service for customers across the region.</p>
        <h2>Requisiti</h2>
        <p>Professional experience, good communication skills, attention to detail, and a relevant vocational or academic qualification are required.</p>
      </body></html>
    `;
    const result = toJobFromHtmlFallback(
      html,
      'https://jobs.coopjobs.ch/posti-vacanti/impiegata-o-del-commercio-al-dettaglio/ec40ee71-3b7d-4a3a-8bd2-a593aa2df109',
      'Coop',
      'Gossau',
      {
        isSeedDetail: true,
        seedMeta: { canton: 'TI', 'sza_workplace.city': 'Mendrisio' },
      },
    );

    expect(result.job).toMatchObject({ location: 'Mendrisio', canton: 'TI' });
  });

  it('keeps the historical Ticino fallback when no location field is readable', () => {
    const result = toJobFromJsonLd(
      posting({ '@type': 'Place', address: {} }),
      'Example Employer',
      'https://careers.example.com/job/experienced-operations-specialist',
      { seedMeta: { canton: 'TI' } },
    );

    expect(result.job).toMatchObject({ location: 'Ticino', canton: 'TI' });
  });
});

afterEach(() => {
  __testables.setCompanyAdaptersForTests(new Map());
  vi.restoreAllMocks();
});

describe('pruneStaleCrawlerJobs — only a successful crawl may charge a missed observation', () => {
  const { pruneStaleCrawlerJobs } = __testables;
  const host = 'careers.example.test';
  const stored = (over: Record<string, unknown> = {}) => ({
    id: 'stored',
    companyKey: 'acme',
    source: 'Company Careers Crawler',
    url: `https://${host}/jobs/stored-role`,
    ...over,
  });
  const listed = { url: `https://${host}/jobs/listed-role`, companyKey: 'acme', source: 'Company Careers Crawler' };
  const run = (over: Record<string, unknown> = {}) => ({
    companyKey: 'acme',
    companyDomain: host,
    processedCandidates: 1,
    scrapedJobPages: 1,
    sourceFetchFailures: 0,
    ...over,
  });
  const streakOf = (rows: Array<Record<string, unknown>>) => rows.find((job) => job.id === 'stored')?.crawlerMissStreak;

  const t0 = Date.parse('2026-12-10T21:00:00Z');
  const hours = (n: number) => n * 3_600_000;

  it('charges one miss to a job a successful crawl did not list, and retires it at the crawl 24 h later', () => {
    const first = pruneStaleCrawlerJobs([stored()], [listed], [run()], { nowMs: t0 });
    expect(streakOf(first.prunedExisting)).toBe(1);
    expect(first.removed).toBe(0);
    const second = pruneStaleCrawlerJobs(first.prunedExisting, [listed], [run()], { nowMs: t0 + hours(24) });
    expect(second.removed).toBe(1);
    expect(second.prunedExisting.some((job: { id?: string }) => job.id === 'stored')).toBe(false);
  });

  it('two successful crawls 12 h apart do NOT retire a job: the second miss waits for the minimum interval', () => {
    const first = pruneStaleCrawlerJobs([stored()], [listed], [run()], { nowMs: t0 });
    const second = pruneStaleCrawlerJobs(first.prunedExisting, [listed], [run()], { nowMs: t0 + hours(12) });
    expect(second.removed).toBe(0);
    expect(streakOf(second.prunedExisting)).toBe(1);
    const third = pruneStaleCrawlerJobs(second.prunedExisting, [listed], [run()], { nowMs: t0 + hours(24) });
    expect(third.removed).toBe(1);
  });

  it('a row carrying a streak from before crawlerMissAt existed restarts the interval', () => {
    const first = pruneStaleCrawlerJobs([stored({ crawlerMissStreak: 1 })], [listed], [run()], { nowMs: t0 });
    expect(first.removed).toBe(0);
    expect(first.prunedExisting.find((job: { id?: string }) => job.id === 'stored')).toMatchObject({
      crawlerMissStreak: 1,
      crawlerMissAt: new Date(t0).toISOString(),
    });
  });

  it.each([
    ['a failed transport / timeout / block counted by the run', { sourceFetchFailures: 2 }],
    ['a failure fetchOutcome of a feed', { fetchOutcome: 'connection_error' }],
    ['an anti-bot block outcome', { fetchOutcome: 'anti_bot_block' }],
    ['an unavailable feed endpoint', { fetchOutcome: 'feed_endpoint_unavailable' }],
  ])('keeps the job and its streak untouched after %s', (_label, over) => {
    const clean = pruneStaleCrawlerJobs([stored()], [listed], [run(over)]);
    expect(clean.removed).toBe(0);
    expect(clean.prunedExisting.find((job: { id?: string }) => job.id === 'stored')).not.toHaveProperty('crawlerMissStreak');

    const atCeiling = pruneStaleCrawlerJobs([stored({ crawlerMissStreak: 1 })], [listed], [run(over)]);
    expect(atCeiling.removed).toBe(0);
    expect(streakOf(atCeiling.prunedExisting)).toBe(1);
  });

  it('does not touch the jobs of a company whose run observed nothing at all (empty parse)', () => {
    const { prunedExisting, removed } = pruneStaleCrawlerJobs(
      [stored({ crawlerMissStreak: 1 })],
      [],
      [run({ processedCandidates: 0, scrapedJobPages: 0, discardedCount: 0, sourceFetchFailures: 1 })],
    );
    expect(removed).toBe(0);
    expect(streakOf(prunedExisting)).toBe(1);
  });

  it('still clears the streak of a job a later run lists again, even if that run had failed requests', () => {
    const { prunedExisting } = pruneStaleCrawlerJobs(
      [stored({ crawlerMissStreak: 1, crawlerMissAt: new Date(t0).toISOString() })],
      [{ ...listed, url: `https://${host}/jobs/stored-role` }],
      [run({ sourceFetchFailures: 1 })],
    );
    const reappeared = prunedExisting.find((job: { id?: string }) => job.id === 'stored');
    expect(reappeared).not.toHaveProperty('crawlerMissStreak');
    expect(reappeared).not.toHaveProperty('crawlerMissAt');
  });
});

describe('transport failures in the shared crawler — HTTP 401 is a failed fetch, not an observation', () => {
  const { processCompany, pruneStaleCrawlerJobs, setCompanyAdaptersForTests } = __testables;
  const okUrl = 'https://jobs.fust.ch/postes-vacants/conseiller-de-vente/d7dc248c-e5eb-4e25-b42a-93c2a9e445d6';
  const walledUrl = 'https://jobs.fust.ch/postes-vacants/conseiller-de-vente/aaaaaaaa-e5eb-4e25-b42a-93c2a9e445d6';
  const node = {
    '@type': 'JobPosting',
    title: 'Conseillère ou conseiller de vente électroménager',
    description: 'Conseiller notre clientèle, gérer les commandes et travailler avec une équipe expérimentée. Exigences: expérience dans la vente et sens du service.',
    hiringOrganization: { name: 'Fust | Swiss Household Services AG' },
    jobLocation: { '@type': 'Place', address: { addressCountry: 'Suisse', addressLocality: 'Crissier', addressRegion: 'VD' } },
  };
  const crawl = async (walledStatus: number) => {
    setCompanyAdaptersForTests(new Map([['fust', {
      enabled: true,
      crawlerModes: ['html', 'jsonld'],
      seedDetailUrls: [okUrl, walledUrl],
      seedMetaByUrl: {
        [okUrl]: { location: 'Crissier', canton: 'VD', company: 'Fust' },
        [walledUrl]: { location: 'Crissier', canton: 'VD', company: 'Fust' },
      },
    }]]));
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === okUrl) {
        return new Response(
          `<script type="application/ld+json">${JSON.stringify(node)}</script>`,
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      }
      if (url === walledUrl) return new Response('', { status: walledStatus });
      return new Response('not found', { status: 404 });
    });
    return processCompany(
      { key: 'fust', name: 'Fust', website: 'https://www.fust.ch/', city: 'Oberbüren' },
      /(job|career|vacanc|stellen|emploi)/i,
      {
        sourceSeeds: { byDomain: {}, byName: {} },
        companyCrawlerMode: { fust: ['html', 'jsonld'] },
        webDiscoveryEnabled: false,
        minQualityScore: 0,
        minDescriptionChars: 0,
      },
    );
  };

  it('counts a 401 detail page next to a successful sibling as a failed fetch and leaves the stored job untouched', async () => {
    const result = await crawl(401);
    expect(result.extractedJobs).toHaveLength(1);
    expect(result.sourceFetchFailures).toBeGreaterThan(0);

    const stored = {
      id: 'stored',
      companyKey: 'fust',
      source: 'Company Careers Crawler',
      url: 'https://www.fust.ch/jobs/stored-role',
    };
    const { prunedExisting, removed } = pruneStaleCrawlerJobs([stored], result.extractedJobs, [result]);
    expect(removed).toBe(0);
    const kept = prunedExisting.find((job: { id?: string }) => job.id === 'stored');
    expect(kept).toBeDefined();
    expect(kept).not.toHaveProperty('crawlerMissStreak');
    expect(kept).not.toHaveProperty('crawlerMissAt');
  });

  it('still treats a 404 detail page as an answer, not a failed fetch', async () => {
    const result = await crawl(404);
    expect(result.extractedJobs).toHaveLength(1);
    expect(result.sourceFetchFailures).toBe(0);
  });
});

describe('web discovery search fallback', () => {
  afterEach(() => vi.unstubAllGlobals());

  const company = { name: 'Example', website: 'https://example.test/' };
  const config = { webDiscoveryEnabled: true };
  const rss = (links: string[]) => `<rss>${links.map((link) => `<item><link>${link}</link></item>`).join('')}</rss>`;
  const html = (links: string[]) => links.map((link) => `<a class="result__a" href="${link}">result</a>`).join('');

  it('uses DuckDuckGo when Bing returns only filtered URLs', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('bing.com')) return new Response(rss(['https://unrelated.test/jobs', 'https://example.test/jobs/file.pdf']));
      if (url.includes('duckduckgo.com')) return new Response(html(['https://example.test/jobs/engineer', 'https://unrelated.test/jobs']));
      throw new Error(`Unexpected fetch: ${url}`);
    }));
    const result = await __testables.discoverCareerUrlsFromWebSearch(company, config);
    expect(result.urls).toEqual(['https://example.test/jobs/engineer']);
    expect(result.hits).toBe(result.queries);
    expect(calls.filter((url) => url.includes('duckduckgo.com'))).toHaveLength(result.queries);
  });

  it('keeps useful Bing results and honors its result cap', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      if (!url.includes('bing.com')) throw new Error(`Unexpected fetch: ${url}`);
      return new Response(rss(Array.from({ length: 15 }, (_, index) => `https://example.test/jobs/${index}`)));
    }));
    const result = await __testables.discoverCareerUrlsFromWebSearch(company, config);
    expect(result.urls).toHaveLength(8);
    expect(result.hits).toBe(result.queries * 8);
    expect(calls).toHaveLength(result.queries);
  });

  it('uses DuckDuckGo after a Bing error', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('bing.com')) return new Response('', { status: 503 });
      if (url.includes('duckduckgo.com')) return new Response(html(['https://example.test/careers/role']));
      throw new Error(`Unexpected fetch: ${url}`);
    }));
    const result = await __testables.discoverCareerUrlsFromWebSearch(company, config);
    expect(result.urls).toEqual(['https://example.test/careers/role']);
  });
});

describe('job location geocoding without Google', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('resolves Swiss CAP and Italian border municipalities without a fetch', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('GOOGLE_MAPS_API_KEY', 'unused-legacy-key');

    await expect(__testables.geocodeLocation('CH-6500 Bellinzona')).resolves.toMatchObject({ country: 'CH', source: 'local' });
    await expect(__testables.geocodeLocation('Agra (VA), Italia')).resolves.toMatchObject({
      country: 'IT', province: 'varese', source: 'local',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses an exact Swiss GeoAdmin match and ignores fuzzy matches', async () => {
    const fetchMock = vi.fn(async () => Response.json({
      results: [
        { attrs: { origin: 'gg25', label: '<b>Ein anderer Ort</b> (BE)' } },
        { attrs: { origin: 'zipcode', label: '3986 <b>Testalpe</b> (VS)' } },
      ],
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(__testables.geocodeLocation('3986 Testalpe, Svizzera')).resolves.toMatchObject({
      country: 'CH', cantonShort: 'VS', source: 'geoadmin',
    });
    await __testables.geocodeLocation('3986 Testalpe, Svizzera');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url] = fetchMock.mock.calls[0] as unknown as [URL];
    expect(url.hostname).toBe('api3.geo.admin.ch');
    expect(url.searchParams.get('searchText')).toBe('3986 Testalpe');
  });

  it('keeps the public Nominatim endpoint out of unattended crawls', async () => {
    vi.stubEnv('JOBS_NOMINATIM_SEARCH_URL', 'https://nominatim.openstreetmap.org/search');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(__testables.geocodeLocation('Località Sconosciuta, Italia')).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses the configured fallback from the batch filter', async () => {
    vi.useFakeTimers();
    vi.stubEnv('JOBS_NOMINATIM_SEARCH_URL', 'https://geocoder.example.test/search');
    const fetchMock = vi.fn(async (url: URL) => {
      expect(url.hostname).toBe('geocoder.example.test');
      return Response.json([{
        lat: '41.9', lon: '12.5', address: { country_code: 'it', state: 'Lazio', county: 'Roma' },
      }]);
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = __testables.filterJobsByGeolocation([{
      title: 'Offer', company: 'Example', location: 'Roma, Italia',
    }]);

    await vi.advanceTimersByTimeAsync(1200);
    await expect(result).resolves.toMatchObject({ filtered: [], removedCount: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('falls back to configured Nominatim after ambiguous GeoAdmin and rejects ambiguous geography', async () => {
    vi.useFakeTimers();
    vi.stubEnv('JOBS_NOMINATIM_SEARCH_URL', 'https://geocoder.example.test/search');
    const row = (state: string) => ({
      address: { country_code: 'ch', state }, lat: '47', lon: '8',
    });
    const fetchMock = vi.fn(async (url: URL) => {
      if (url.hostname === 'api3.geo.admin.ch') return Response.json({
        results: ['ZH', 'BE'].map((canton) => ({ attrs: { origin: 'gg25', label: `<b>Testweiler</b> (${canton})` } })),
      });
      if (url.hostname === 'geocoder.example.test') {
        return Response.json(url.searchParams.get('q')?.includes('Testweiler')
          ? [row('Zurich')] : [row('Zurich'), row('Bern')]);
      }
      throw new Error(`Unexpected provider ${url.hostname}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const fallback = __testables.geocodeLocation('Testweiler, Schweiz');
    await vi.advanceTimersByTimeAsync(1200);
    await expect(fallback).resolves.toMatchObject({ country: 'CH', canton: 'zurich', source: 'nominatim' });
    const ambiguous = __testables.geocodeLocation('Testtal');
    await vi.advanceTimersByTimeAsync(1200);
    await expect(ambiguous).resolves.toBeNull();
    expect(fetchMock.mock.calls.map(([url]) => url.hostname)).toEqual([
      'api3.geo.admin.ch', 'geocoder.example.test', 'geocoder.example.test',
    ]);
  });
});
