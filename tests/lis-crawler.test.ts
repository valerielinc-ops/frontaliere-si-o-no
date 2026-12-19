/**
 * LIS (Lugano Istituti Sociali) — Arca24 ATS parser tests
 *
 * Tests parseArca24ListingPage(), parseArca24DetailPage(), and buildLisJob()
 * using HTML fixtures matching the real Arca24 structure at lavoraconnoi.lugano-lis.ch.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';

import {
  fetchLisJobUrls,
  parseArca24ListingPage,
  parseArca24DetailPage,
  buildLisJob as buildLisJobSource,
  normalizeSpace,
  stripHtml,
  slugify,
  extractLisSalary,
} from '@/scripts/lib/lis-lugano-istituti-sociali-job-parser.mjs';

const LIS_UPDATER = readFileSync(new URL('../scripts/update-lis-jobs.mjs', import.meta.url), 'utf8');

afterEach(() => vi.unstubAllGlobals());

const OBSERVED_AT = new Date('2026-10-04T12:00:00.000Z');
const buildLisJob = (url: string, parsed: any) => buildLisJobSource(url, parsed, OBSERVED_AT);

// ── Fixture: Arca24 listing page with 2 job results ──

const LISTING_HTML = `
<html lang="it">
<head><title>Trova il tuo lavoro con LIS</title></head>
<body>
<div class="searchresults forCandidates" id="searchResults">
  <div class="searchResultsBody" role="list">
    <div class="singleResult responsiveOnly" role="listitem">
      <div class="operation"></div>
      <div class="details">
        <div class="dataContainer">
          <a href="../job/view-job.php?id=25-capireparto-pregassona&language=it" target="_parent">
            <h3>Capireparto</h3>
          </a>
          <div class="detailsHead">
            <table>
              <tr>
                <th><span class="glyphicon google-maps"></span><label>Luogo di lavoro:</label></th>
                <td>
                  <span>
                    <span>Svizzera</span>, <span>Ticino</span>, <span class="citySpan">Pregassona</span>
                  </span>
                </td>
              </tr>
            </table>
          </div>
          <div class="detailsData">
            <div class="descriptionContainer">
              <p>Il Consiglio di Amministrazione apre il concorso pubblico per capireparto alle condizioni del ROCIS.</p>
            </div>
            <span class="continue">...</span>
          </div>
        </div>
        <div class="date right">
          <span class="date">26/01/2026 - 13/12/2026</span>
        </div>
      </div>
    </div>
    <div class="smallspacer"></div>
    <div class="singleResult responsiveOnly" role="listitem">
      <div class="operation"></div>
      <div class="details">
        <div class="dataContainer">
          <a href="../job/view-job.php?id=29-infermieri-pregassona&language=it" target="_parent">
            <h3>Infermieri</h3>
          </a>
          <div class="detailsHead">
            <table>
              <tr>
                <th><span class="glyphicon google-maps"></span><label>Luogo di lavoro:</label></th>
                <td>
                  <span>
                    <span>Svizzera, Ticino</span>, <span class="citySpan">Pregassona</span>
                  </span>
                </td>
              </tr>
            </table>
          </div>
          <div class="detailsData">
            <div class="descriptionContainer">
              <p>Il Consiglio di Amministrazione apre il concorso pubblico per infermieri.</p>
            </div>
            <span class="continue">...</span>
          </div>
        </div>
        <div class="date right">
          <span class="date">26&sol;01&sol;2026 - 13&sol;12&sol;2026</span>
        </div>
      </div>
    </div>
  </div>
</div>
</body>
</html>
`;

// ── Fixture: Arca24 detail page ──

const DETAIL_HTML = `
<html lang="it">
<head>
  <title>Capireparto - LIS &ndash; Lugano Istituti Sociali</title>
  <meta property="og:title" content="Capireparto - Svizzera Ticino Pregassona - LIS &ndash; Lugano Istituti Sociali" />
  <script type="application/ld+json">
    {"@context": "http://schema.org", "@type": "TravelAction", "toLocation": {"@type": "City", "name": "Pregassona"}}
  </script>
</head>
<body>
<h1 itemprop="title" class="title">
  <span style="display:none">
    <span itemprop="hiringOrganization" itemscope itemtype="http://schema.org/Organization">
      <a itemprop="url" href="https://lavoraconnoi.lugano-lis.ch">
        <span itemprop="name">LIS &ndash; Lugano Istituti Sociali</span>
      </a>
    </span>
  </span>
  Capireparto
  <a href="whatsapp://send" class="wa_btn" style="display:none">Invia</a>
</h1>
<div class="detailsHead">
  <table>
    <tr itemprop="jobLocation" itemscope itemtype="http://schema.org/Place">
      <th>Luogo di lavoro:</th>
      <td>
        <span itemprop="address" itemscope itemtype="http://schema.org/PostalAddress">
          <span itemprop="addressCountry">Svizzera</span>,
          <span itemprop="addressRegion">Ticino</span>,
          <span itemprop="addressLocality">Pregassona</span>
          <span itemprop="streetAddress" class="hidden">Via alla Bozzoreda 15</span>
        </span>
      </td>
    </tr>
    <tr>
      <th>Settore:</th>
      <td><span itemprop="industry">Ospedaliero/Medicale/Sanitario/Educativo</span></td>
    </tr>
    <tr>
      <th>Ruolo:</th>
      <td><span itemprop="occupationalCategory">Medicina/Salute</span></td>
    </tr>
    <tr class="smaller">
      <th><span>Data ultimo aggiornamento:</span></th>
      <td>
        <strong itemprop="datePosted">26/01/2026</strong>
        <span>Data di scadenza:</span>
        <strong itemprop="validThrough">&nbsp;13/12/2026</strong>
      </td>
    </tr>
  </table>
</div>
<div itemprop="description">
  <p>Il Consiglio di Amministrazione dell'Ente Autonomo Lugano Istituti Sociali apre il concorso pubblico (valido per l'anno 2026) per l'assunzione di capireparto alle condizioni del Regolamento Organico dei Collaboratori (ROCIS) dell'Ente Autonomo Lugano Istituti Sociali (LIS) e del capitolato di concorso.</p>
  <p>Il Consiglio di Amministrazione puo prevedere delle classi stipendiali comprese tra la classe 7 min. CHF 64'017 / max. CHF 82'602 e la classe 9 min. CHF 72'636 / max. CHF 93'731 della tabella degli stipendi secondo ROCIS.</p>
  <p>La documentazione completa relativa al concorso e le condizioni di assunzione sono consultabili sul sito www.lugano-lis.ch. Le candidature dovranno essere inoltrate esclusivamente per il tramite del sito internet.</p>
</div>
<div class="descriptionContainer">
  <span>Short snippet from related jobs section that should NOT be used as description.</span>
</div>
<div class="descriptionContainer ">
  <span>Another short snippet from related jobs.</span>
</div>
</body>
</html>
`;

// ── Fixture: detail page reproducing the real view-job.php layout, where
// `itemprop="description"` appears THREE times — a void `<meta>` in the
// head, the real `<div>` container, and a `<p>` inside the login modal —
// same Arca24 template/tenant order as PKB (#6363/#6395: verified live on
// lavoraconnoi.lugano-lis.ch that the real `<div>` always precedes the
// modal `<p>`, across multiple job pages).

const DETAIL_HTML_VOID_META_COLLISION = `
<html><head>
<meta itemprop="description" content="Luogo: Svizzera Ticino Pregassona | Settore: Ospedaliero/Medicale">
<script>var alertM = { wrongFileSize: "Il file che stai cercando di caricare e troppo grande." };</script>
<style>.descriptionContainer { padding: 12px; margin: 0 auto; display: block; }</style>
</head><body>
<h1 itemprop="title">Capireparto <a>Invia</a></h1>
<span itemprop="addressLocality">Pregassona</span>
<span itemprop="datePosted">26/01/2026</span>
<div itemprop="description">
  <p>Il Consiglio di Amministrazione dell'Ente Autonomo Lugano Istituti Sociali apre il concorso pubblico per capireparto.</p>
  <p>alle condizioni del Regolamento Organico dei Collaboratori (ROCIS) e del capitolato di concorso.</p>
</div>
<div class="loginModal">
  <p itemprop="description">Inserisci il tuo indirizzo mail e la tua password per accedere al tuo profilo</p>
</div>
</body></html>`;

// ── Fixture: detail page with HTML entities (common in Arca24) ──

const DETAIL_HTML_ENTITIES = `
<html lang="it">
<head>
  <title>Infermieri - LIS &ndash; Lugano Istituti Sociali</title>
  <meta property="og:title" content="Infermieri - Svizzera Ticino Pregassona" />
</head>
<body>
<h1 itemprop="title" class="title">
  <span style="display:none">
    <span itemprop="hiringOrganization" itemscope itemtype="http://schema.org/Organization">
      <span itemprop="name">LIS &ndash; Lugano Istituti Sociali</span>
    </span>
  </span>
  Infermieri
  <a class="wa_btn" style="display:none">Invia</a>
</h1>
<div class="detailsHead">
  <table>
    <tr itemprop="jobLocation" itemscope itemtype="http://schema.org/Place">
      <th>Luogo di lavoro:</th>
      <td>
        <span itemprop="address" itemscope itemtype="http://schema.org/PostalAddress">
          <span itemprop="addressCountry">Svizzera</span>,
          <span itemprop="addressRegion">Ticino</span>,
          <span itemprop="addressLocality">Pregassona</span>
          <span itemprop="streetAddress" class="hidden">Via alla Bozzoreda 15</span>
        </span>
      </td>
    </tr>
    <tr class="smaller">
      <th><span>Data ultimo aggiornamento:</span></th>
      <td>
        <strong itemprop="datePosted">26/01/2026</strong>
        <span>Data di scadenza:</span>
        <strong itemprop="validThrough">&nbsp;13/12/2026</strong>
      </td>
    </tr>
  </table>
</div>
<div itemprop="description">
  <span>Il Consiglio di Amministrazione dell&apos;Ente Autonomo Lugano Istituti Sociali apre il concorso pubblico &lpar;valido per l&apos;anno 2026&rpar; per l&apos;assunzione di&NewLine;&NewLine;infermieri&NewLine;&NewLine;alle condizioni del Regolamento Organico dei Collaboratori &lpar;ROCIS&rpar;.</span>
</div>
<div class="descriptionContainer ">
  <span>Short related-job snippet that should not be used.</span>
</div>
</body>
</html>
`;

// ── Tests ────────────────────────────────────────────────────

describe('LIS Arca24 parser — listing page', () => {
  it('extracts job URLs and titles from Arca24 listing HTML', () => {
    const jobs = parseArca24ListingPage(LISTING_HTML, 'https://lavoraconnoi.lugano-lis.ch/jobs.php');
    expect(jobs.length).toBe(2);

    expect(jobs[0].title).toBe('Capireparto');
    expect(jobs[0].url).toContain('view-job.php?id=25-capireparto-pregassona');
    expect(jobs[0].location).toBe('Pregassona');

    expect(jobs[1].title).toBe('Infermieri');
    expect(jobs[1].url).toContain('view-job.php?id=29-infermieri-pregassona');
    expect(jobs[1].location).toBe('Pregassona');
  });

  it('resolves relative URLs to absolute', () => {
    const jobs = parseArca24ListingPage(LISTING_HTML, 'https://lavoraconnoi.lugano-lis.ch/jobs.php');
    expect(jobs[0].url).toMatch(/^https:\/\/lavoraconnoi\.lugano-lis\.ch\//);
  });

  it('extracts description snippets', () => {
    const jobs = parseArca24ListingPage(LISTING_HTML, 'https://lavoraconnoi.lugano-lis.ch/jobs.php');
    expect(jobs[0].snippet).toContain('concorso pubblico');
    expect(jobs[0].snippet).toContain('capireparto');
  });

  it('returns empty array for non-listing HTML', () => {
    const jobs = parseArca24ListingPage('<html><body><p>No jobs</p></body></html>');
    expect(jobs).toEqual([]);
  });
});

describe('LIS Arca24 fetch outcome', () => {
  it('marks reachable pages without listing blocks as selector misses', async () => {
    vi.stubGlobal('fetch', async () => new Response('<html><body>no listing blocks</body></html>'));

    const result = await fetchLisJobUrls({ timeoutMs: 100 });

    expect(result).toMatchObject({ jobs: [], succeeded: 2, failed: 0, fetchOutcome: 'selector_miss' });
  });

  it('preserves an anti-bot response even when another listing page succeeds', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', async () => {
      calls += 1;
      return calls === 1 ? new Response(LISTING_HTML) : new Response('', { status: 403 });
    });

    const result = await fetchLisJobUrls({ timeoutMs: 100 });

    expect(result).toMatchObject({ jobs: expect.any(Array), succeeded: 1, failed: 1, fetchOutcome: 'anti_bot_block' });
    expect(result.jobs).toHaveLength(2);
  });
});

describe('LIS Arca24 summary guard wiring', () => {
  it('publishes the summary only after verified source coverage is persisted', () => {
    expect(LIS_UPDATER).toContain("registerCrawlerSummaryGuard(LIS_KEY, 'LIS', summaryCounts)");
    expect(LIS_UPDATER).toContain('crawlArca24Direct(summaryCounts)');
    expect(LIS_UPDATER).toContain('if (!arca24Result.snapshotComplete)');
    expect(LIS_UPDATER).toContain('await writeJobsCrawlerSliceVerified(LIS_KEY, _sliceJobs,');
    expect(LIS_UPDATER.indexOf("registerCrawlerSummaryGuard(LIS_KEY, 'LIS', summaryCounts)")).toBeGreaterThan(
      LIS_UPDATER.indexOf('await writeJobsCrawlerSliceVerified(LIS_KEY, _sliceJobs,'),
    );
    expect(LIS_UPDATER).toContain('lastFetchOutcome: summaryCounts.lastFetchOutcome');
    expect(LIS_UPDATER).toContain('sourceCoverage: arca24Result.coverage');
  });
});

describe('LIS Arca24 parser — detail page', () => {
  it('extracts title from H1 with itemprop', () => {
    const parsed = parseArca24DetailPage(DETAIL_HTML, 'https://lavoraconnoi.lugano-lis.ch/job/view-job.php?id=25');
    expect(parsed).not.toBeNull();
    expect(parsed!.title).toBe('Capireparto');
  });

  it('strips company prefix and "Invia" suffix from title', () => {
    const parsed = parseArca24DetailPage(DETAIL_HTML);
    // The H1 has hidden spans with company name and "Invia" button
    // The parser should extract only "Capireparto"
    expect(parsed!.title).not.toContain('LIS');
    expect(parsed!.title).not.toContain('Invia');
  });

  it('extracts location from microdata', () => {
    const parsed = parseArca24DetailPage(DETAIL_HTML);
    expect(parsed!.location).toBe('Pregassona');
    expect(parsed!.region).toBe('Ticino');
    expect(parsed!.streetAddress).toBe('Via alla Bozzoreda 15');
  });

  it('extracts sector and role', () => {
    const parsed = parseArca24DetailPage(DETAIL_HTML);
    expect(parsed!.sector).toContain('Ospedaliero');
    expect(parsed!.role).toContain('Medicina');
  });

  it('extracts dates in ISO format', () => {
    const parsed = parseArca24DetailPage(DETAIL_HTML);
    expect(parsed!.datePosted).toBe('2026-01-26');
    expect(parsed!.validThrough).toBe('2026-12-13');
  });

  it('prefers itemprop="description" over descriptionContainer', () => {
    const parsed = parseArca24DetailPage(DETAIL_HTML);
    // The description should come from itemprop="description", not from descriptionContainer
    expect(parsed!.description).toContain('Regolamento Organico dei Collaboratori');
    expect(parsed!.description).toContain('La documentazione completa');
    expect(parsed!.description.length).toBeGreaterThan(200);
    // Must NOT contain the short snippet from descriptionContainer
    expect(parsed!.description).not.toContain('Short snippet from related jobs');
  });

  it('reads description from the real <div>, skipping the void <meta> and the login modal (#6395)', () => {
    const parsed = parseArca24DetailPage(
      DETAIL_HTML_VOID_META_COLLISION,
      'https://lavoraconnoi.lugano-lis.ch/job/view-job.php?id=25-capireparto-pregassona',
    );
    expect(parsed).not.toBeNull();
    // The real role text wins...
    expect(parsed!.description).toContain('concorso pubblico per capireparto');
    expect(parsed!.description).toContain('Regolamento Organico dei Collaboratori');
    // ...never the void <meta> content or the login-modal snippet.
    expect(parsed!.description).not.toContain('alertM');
    expect(parsed!.description).not.toContain('descriptionContainer');
    expect(parsed!.description).not.toContain('Inserisci il tuo indirizzo mail');
  });

  it('falls back to descriptionContainer when itemprop="description" is absent', () => {
    // Build a page with only descriptionContainer (no itemprop="description")
    const htmlNoItemprop = `
      <html><body>
      <h1 itemprop="title">Test Job <a>Invia</a></h1>
      <span itemprop="addressLocality">Pregassona</span>
      <span itemprop="datePosted">01/01/2026</span>
      <div class="descriptionContainer">
        <p>This is a sufficiently long description from the descriptionContainer fallback path that should be extracted when no itemprop description is available.</p>
      </div>
      </body></html>
    `;
    const parsed = parseArca24DetailPage(htmlNoItemprop);
    expect(parsed).not.toBeNull();
    expect(parsed!.description).toContain('sufficiently long description');
  });

  it('extracts salary from description', () => {
    const parsed = parseArca24DetailPage(DETAIL_HTML);
    expect(parsed!.salary).not.toBeNull();
    // Should pick the highest salary range (classe 9)
    expect(parsed!.salary!.salaryClass).toBe('9');
    expect(parsed!.salary!.min).toBe(72636);
    expect(parsed!.salary!.max).toBe(93731);
    expect(parsed!.salary!.currency).toBe('CHF');
  });

  it('handles HTML entities in description', () => {
    const parsed = parseArca24DetailPage(DETAIL_HTML_ENTITIES);
    expect(parsed).not.toBeNull();
    expect(parsed!.title).toBe('Infermieri');
    expect(parsed!.description).toContain('Ente Autonomo Lugano Istituti Sociali');
    // HTML entities should be decoded
    expect(parsed!.description).not.toContain('&apos;');
    expect(parsed!.description).not.toContain('&NewLine;');
  });

  it('returns null for empty or non-job HTML', () => {
    expect(parseArca24DetailPage('')).toBeNull();
    expect(parseArca24DetailPage('<html><body><h1>About Us</h1></body></html>')).toBeNull();
  });

  it('does not truncate itemprop="description" at the first nested </div> (regression: WYSIWYG wrapper div closing early, sibling of #2823)', () => {
    const htmlNestedDivs = `
      <html><body>
      <h1 itemprop="title">Capireparto <a>Invia</a></h1>
      <span itemprop="addressLocality">Pregassona</span>
      <span itemprop="datePosted">01/01/2026</span>
      <div itemprop="description">
        <div>
          <div><p>Premier paragraphe avec des détails importants sur le poste et les responsabilités.</p></div>
        </div>
        <div><p>Deuxième paragraphe qui serait tronqué par un regex non-greedy naïf sur le premier div fermant.</p></div>
        <div><p>Troisième paragraphe, le vrai contenu se termine ici avec les conditions d'engagement.</p></div>
      </div>
      </body></html>
    `;
    const parsed = parseArca24DetailPage(htmlNestedDivs);
    expect(parsed).not.toBeNull();
    expect(parsed!.description).toContain('Premier paragraphe');
    expect(parsed!.description).toContain('Deuxième paragraphe');
    expect(parsed!.description).toContain('Troisième paragraphe, le vrai contenu se termine ici');
  });
});

describe('LIS Arca24 parser — extractLisSalary', () => {
  it('extracts salary from ROCIS-style text with multiple classes', () => {
    const text = 'classi stipendiali comprese tra la classe 7 min. CHF 64\'017 / max. CHF 82\'602 e la classe 9 min. CHF 72\'636 / max. CHF 93\'731';
    const salary = extractLisSalary(text);
    expect(salary).not.toBeNull();
    // Should pick the highest (classe 9)
    expect(salary!.salaryClass).toBe('9');
    expect(salary!.min).toBe(72636);
    expect(salary!.max).toBe(93731);
    expect(salary!.currency).toBe('CHF');
  });

  it('extracts salary from single class pattern', () => {
    const text = 'la classe 5: min. CHF 55\'000 / max. CHF 70\'000 secondo ROCIS';
    const salary = extractLisSalary(text);
    expect(salary).not.toBeNull();
    expect(salary!.salaryClass).toBe('5');
    expect(salary!.min).toBe(55000);
    expect(salary!.max).toBe(70000);
  });

  it('returns null when no salary pattern found', () => {
    expect(extractLisSalary('Nessun riferimento stipendiale.')).toBeNull();
    expect(extractLisSalary('')).toBeNull();
    expect(extractLisSalary(null as any)).toBeNull();
  });
});

describe('LIS Arca24 parser — buildLisJob', () => {
  it('requires an explicit source crawl observation instead of the posting date', () => {
    const parsed = parseArca24DetailPage(DETAIL_HTML, 'https://lavoraconnoi.lugano-lis.ch/job/view-job.php?id=25')!;
    expect(buildLisJobSource('https://lavoraconnoi.lugano-lis.ch/job/view-job.php?id=25', parsed)).toBeNull();

    const job = buildLisJobSource(
      'https://lavoraconnoi.lugano-lis.ch/job/view-job.php?id=25',
      { ...parsed, datePosted: '2026-10-02' },
      OBSERVED_AT,
    );
    expect(job!.crawledAt).toBe(OBSERVED_AT.toISOString());
    expect(job!.crawledAt).not.toBe(job!.datePosted);
  });

  it('builds a complete job object from parsed detail data', () => {
    const parsed = parseArca24DetailPage(DETAIL_HTML, 'https://lavoraconnoi.lugano-lis.ch/job/view-job.php?id=25');
    const job = buildLisJob('https://lavoraconnoi.lugano-lis.ch/job/view-job.php?id=25', parsed!);
    expect(job).not.toBeNull();
    expect(job!.title).toBe('Capireparto');
    expect(job!.company).toBe('LIS \u2013 Lugano Istituti Sociali');
    expect(job!.companyKey).toBe('lis-lugano-istituti-sociali');
    expect(job!.canton).toBe('TI');
    expect(job!.country).toBe('CH');
    expect(job!.location).toBe('Pregassona');
    expect(job!.streetAddress).toBe('Via alla Bozzoreda 15');
    expect(job!.slug).toBe('capireparto');
    expect(job!.source).toBe('arca24');
    expect(job!.datePosted).toBe('2026-01-26');
    expect(Number.isFinite(Date.parse(job!.crawledAt))).toBe(true);
  });

  it('includes salary fields when salary is present in description', () => {
    const parsed = parseArca24DetailPage(DETAIL_HTML, 'https://lavoraconnoi.lugano-lis.ch/job/view-job.php?id=25');
    const job = buildLisJob('https://lavoraconnoi.lugano-lis.ch/job/view-job.php?id=25', parsed!);
    expect(job).not.toBeNull();
    expect(job!.salaryMin).toBe(72636);
    expect(job!.salaryMax).toBe(93731);
    expect(job!.salaryCurrency).toBe('CHF');
    expect(job!.salaryClass).toBe('9');
  });

  it('returns null when parsed data is null', () => {
    expect(buildLisJob('https://example.com', null as any)).toBeNull();
  });

  it('sets titleByLocale and slugByLocale for all 4 locales', () => {
    const parsed = parseArca24DetailPage(DETAIL_HTML);
    const job = buildLisJob('https://example.com', parsed!);
    expect(Object.keys(job!.titleByLocale)).toEqual(['it', 'en', 'de', 'fr']);
    expect(Object.keys(job!.slugByLocale)).toEqual(['it', 'en', 'de', 'fr']);
  });
});

describe('LIS Arca24 parser — utility functions', () => {
  it('normalizeSpace collapses whitespace', () => {
    expect(normalizeSpace('  hello   world  ')).toBe('hello world');
    expect(normalizeSpace('\n\ttab\n')).toBe('tab');
  });

  it('stripHtml removes HTML tags and decodes entities', () => {
    expect(stripHtml('<p>Hello &amp; world</p>')).toContain('Hello & world');
    expect(stripHtml('<script>alert("x")</script>text')).toBe('text');
  });

  it('stripHtml decodes Arca24-specific entities', () => {
    const result = stripHtml('path&sol;to&comma;file&ndash;name');
    expect(result).toContain('/');
    expect(result).toContain(',');
  });

  it('slugify produces URL-safe slugs', () => {
    expect(slugify('Capireparto')).toBe('capireparto');
    expect(slugify('Operatori socioassistenziali')).toBe('operatori-socioassistenziali');
    expect(slugify('Fisioterapisti/Ergoterapisti')).toBe('fisioterapisti-ergoterapisti');
  });
});
