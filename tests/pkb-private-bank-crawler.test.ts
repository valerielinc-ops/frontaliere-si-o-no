import { afterEach, describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { planPkbAuthoritativeSnapshot } from '../scripts/update-pkb-private-bank-jobs.mjs';
import {
  PKB_KEY,
  COMPANY_NAME,
  HQ,
  fetchPkbJobUrls,
  parsePkbListingPage,
  parsePkbDetailPage,
  buildPkbJob,
  isPkbAuthoritativeEmptyListing,
  extractExactPkbSourceId,
} from '../scripts/lib/pkb-private-bank-job-parser.mjs';

const PKB_UPDATER = readFileSync(new URL('../scripts/update-pkb-private-bank-jobs.mjs', import.meta.url), 'utf8');

afterEach(() => vi.unstubAllGlobals());

const LISTING_HTML = `
<html><body>
<div class="singleResult responsiveOnly" role="listitem">
  <a href="../job/view-job.php?id=123-senior-compliance-officer&language=it"><h3>Senior Compliance Officer</h3></a>
  <span class="citySpan">Lugano</span>
  <div class="descriptionContainer"><p>Ruolo di compliance in banca privata.</p></div>
  <span class="date">09/07/2026 - 09/09/2026</span>
</div>
<div class="singleResult responsiveOnly" role="listitem">
  <a href="../job/view-job.php?id=456-junior-assistant&language=it"><h3>Junior Private Banking Assistant</h3></a>
  <span class="citySpan">Lugano</span>
  <div class="descriptionContainer"><p>Supporto ai consulenti della clientela.</p></div>
  <span class="date">02/07/2026 - 02/09/2026</span>
</div>
<footer>trailing markup so the last block has no clean closing boundary</footer>
</body></html>`;

const DETAIL_HTML = `
<html><body>
<h1 itemprop="title">PKB Private Bank SA Senior Compliance Officer <a>Invia</a></h1>
<span itemprop="addressLocality">Lugano</span>
<span itemprop="addressRegion">Ticino</span>
<span itemprop="streetAddress">Via Serafino Balestra 1</span>
<span itemprop="industry">Banking</span>
<span itemprop="datePosted">09/07/2026</span>
<strong itemprop="validThrough">09/09/2026</strong>
<div itemprop="description"><p>Cerchiamo un Senior Compliance Officer con esperienza in ambito FATCA, QI e AEOI/CRS per la nostra sede di Lugano.</p></div>
</body></html>`;

// Reproduces the real `view-job.php` layout, where `itemprop="description"`
// appears THREE times: a void `<meta>` in the head, the real `<div>` container,
// and a `<p>` inside the login modal. `locateTagByAttribute` without
// `{ skipVoidTags: true }` stops on the `<meta>`, and since a void element has
// no `</meta>`, `extractBalancedTagBlock` scans forward to its cap and returns
// the surrounding head markup/scripts as the "description".
const DETAIL_HTML_VOID_META_COLLISION = `
<html><head>
<meta itemprop="description" content="PKB Private Bank SA - offerta di lavoro">
<script>var alertM = { wrongFileSize: "Il file che stai cercando di caricare e troppo grande.", zeroFileSize: "Il file e vuoto.", sicuroRifiutareInvito: "Sei sicuro di voler declinare l'invito?" };</script>
<style>.descriptionContainer { padding: 12px; margin: 0 auto; display: block; }</style>
</head><body>
<h1 itemprop="title">PKB Private Bank SA Senior Compliance Officer <a>Invia</a></h1>
<span itemprop="addressLocality">Lugano</span>
<span itemprop="datePosted">09/07/2026</span>
<div itemprop="description">
  <p>Descrizione del ruolo</p>
  <p>Per la nostra sede di Lugano ricerchiamo un Senior Compliance Officer con consolidata esperienza nell'ambito della Client Tax Compliance e del relativo reporting regolamentare FATCA, QI, AEOI/CRS, AML/CDB.</p>
</div>
<div class="loginModal">
  <p itemprop="description">Inserisci il tuo indirizzo mail per accedere al portale e candidarti alle nostre offerte di lavoro.</p>
</div>
</body></html>`;

const EMPTY_LISTING_HTML = `
<div class="searchResultsBody" role="list">
  <div class="btnContainer"><h3 class="noResults">Non ci sono risultati ...</h3></div>
  <div class="hidden" id="totalResultsCount">0</div>
</div>`;

describe('PKB Private Bank crawler parser', () => {
  it('exports valid company key and name', () => {
    expect(PKB_KEY).toBe('pkb-private-bank');
    expect(COMPANY_NAME).toBe('PKB Private Bank SA');
  });

  describe('parsePkbListingPage', () => {
    it('extracts every job block including the last one', () => {
      const jobs = parsePkbListingPage(LISTING_HTML, 'https://careers.pkb.ch');
      expect(jobs).toHaveLength(2);
      expect(jobs[0].title).toBe('Senior Compliance Officer');
      expect(jobs[1].title).toBe('Junior Private Banking Assistant');
      expect(jobs[0].location).toBe('Lugano');
      expect(jobs[0].url).toContain('view-job.php?id=123-senior-compliance-officer');
    });

    it('returns empty array for empty/invalid HTML', () => {
      expect(parsePkbListingPage('')).toEqual([]);
      expect(parsePkbListingPage('<html><body>bounce snippet</body></html>')).toEqual([]);
    });

    it('recognizes Arca24 explicit empty-state evidence', () => {
      expect(isPkbAuthoritativeEmptyListing(EMPTY_LISTING_HTML)).toBe(true);
      expect(isPkbAuthoritativeEmptyListing('<div id="totalResultsCount">0</div>')).toBe(false);
    });
  });

  describe('parsePkbDetailPage', () => {
    it('extracts structured fields from Arca24 microdata', () => {
      const parsed = parsePkbDetailPage(DETAIL_HTML, 'https://careers.pkb.ch/job/view-job.php?id=123');
      expect(parsed).not.toBeNull();
      expect(parsed!.title).toBe('Senior Compliance Officer');
      expect(parsed!.location).toBe('Lugano');
      expect(parsed!.datePosted).toBe('2026-07-09');
      expect(parsed!.validThrough).toBe('2026-09-09');
      expect(parsed!.description).toContain('FATCA');
    });

    it('reads the description from the real <div>, skipping the void <meta> and the login modal', () => {
      const parsed = parsePkbDetailPage(
        DETAIL_HTML_VOID_META_COLLISION,
        'https://careers.pkb.ch/job/view-job.php?id=27-senior-compliance-officer-lugano',
      );
      expect(parsed).not.toBeNull();
      // The real role text wins...
      expect(parsed!.description).toContain('Descrizione del ruolo');
      expect(parsed!.description).toContain('Client Tax Compliance');
      // ...and the block STOPS at that <div>'s close tag. Without
      // `skipVoidTags` the scan starts at the void <meta> and runs past every
      // later element, so these three markers — head markup before the <div>
      // and the login modal after it — are what the overscan drags in.
      expect(parsed!.description).not.toContain('alertM');
      expect(parsed!.description).not.toContain('descriptionContainer');
      expect(parsed!.description).not.toContain('Inserisci il tuo indirizzo mail');
      // Exact boundary: nothing but the <div>'s own two paragraphs.
      expect(parsed!.description.replace(/\s+/g, ' ').trim()).toBe(
        "Descrizione del ruolo Per la nostra sede di Lugano ricerchiamo un Senior Compliance Officer "
        + "con consolidata esperienza nell'ambito della Client Tax Compliance e del relativo reporting "
        + 'regolamentare FATCA, QI, AEOI/CRS, AML/CDB.',
      );
    });

    it('returns null when no usable title is present', () => {
      expect(parsePkbDetailPage('<html><body></body></html>')).toBeNull();
    });
  });

  describe('buildPkbJob', () => {
    const url = 'https://careers.pkb.ch/job/view-job.php?id=123';
    const parsed = parsePkbDetailPage(DETAIL_HTML, url)!;

    it('preserves both publication aliases with source provenance', () => {
      const job = buildPkbJob(url, parsed)!;
      expect(job).toMatchObject({ datePosted: '2026-07-09', postedDate: '2026-07-09', postingDateSource: 'reported' });
    });

    it('keeps the date unknown when the source has no publication', () => {
      const job = buildPkbJob(url, { ...parsed, datePosted: '', postedDate: '', postingDateSource: 'unknown' })!;
      expect(job).toMatchObject({ datePosted: '', postedDate: '', postingDateSource: 'unknown' });
    });

    it('fills HQ defaults and company identity', () => {
      const job = buildPkbJob(url, parsed)!;
      expect(job.companyKey).toBe(PKB_KEY);
      expect(job.canton).toBe(HQ.canton);
      expect(job.location).toBe('Lugano');
      expect(job.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });

    it('returns null for empty parse results', () => {
      expect(buildPkbJob(url, null)).toBeNull();
    });

    it('publishes the Arca24 text in its own language slot', () => {
      const job = buildPkbJob(url, parsed)!;
      expect(job.description).toBe(parsed.description);
      expect(job.descriptionByLocale).toEqual({ [job.sourceLang]: parsed.description });
    });

    it('gives a posting without text no description instead of a paragraph about PKB', () => {
      const job = buildPkbJob(url, { ...parsed, description: '' })!;
      expect(job.description).toBe('');
      expect(job.descriptionByLocale).toEqual({ it: '' });
      expect(JSON.stringify(job)).not.toContain('Posizione aperta');
    });
  });

  describe('fetchPkbJobUrls fetch outcome', () => {
    it('marks a reachable page without known listing blocks as a selector miss', async () => {
      vi.stubGlobal('fetch', async () => new Response('<html><body>no listing blocks</body></html>'));

      const result = await fetchPkbJobUrls({ timeoutMs: 100 });

      expect(result).toMatchObject({ jobs: [], succeeded: 1, failed: 0, fetchOutcome: 'selector_miss' });
    });

    it('marks an explicit Arca24 no-results page as an authoritative empty snapshot', async () => {
      vi.stubGlobal('fetch', async () => new Response(EMPTY_LISTING_HTML));

      const result = await fetchPkbJobUrls({ timeoutMs: 100 });

      expect(result).toMatchObject({
        jobs: [],
        succeeded: 1,
        failed: 0,
        fetchOutcome: 'filtered_empty',
        authoritativeEmptySnapshot: true,
      });
    });

    it('preserves an anti-bot response as a fetch failure instead of an empty board', async () => {
      vi.stubGlobal('fetch', async () => new Response('', { status: 403 }));

      const result = await fetchPkbJobUrls({ timeoutMs: 100 });

      expect(result).toMatchObject({ jobs: [], succeeded: 0, failed: 1, fetchOutcome: 'anti_bot_block' });
    });

  });

  it('publishes only complete Arca24 coverage through the verified slice writer', () => {
    expect(PKB_UPDATER).toContain("registerCrawlerSummaryGuard(PKB_KEY, 'PKB', summaryCounts)");
    expect(PKB_UPDATER).toContain('fetchAndParsePkbJobs(summaryCounts)');
    expect(PKB_UPDATER).toContain('if (!coverageComplete)');
    expect(PKB_UPDATER).toContain('refusing to merge or publish the partial snapshot');
    expect(PKB_UPDATER).toContain('abortKindForFetchOutcome(fetchOutcome) ?? \'connection-level-fetch\'');
    expect(PKB_UPDATER).toContain('summaryCounts.lastFetchOutcome = fetchOutcome;');
    expect(PKB_UPDATER).toContain('lastFetchOutcome: summaryCounts.lastFetchOutcome');
    expect(PKB_UPDATER).toContain('authoritativeEmptySnapshot: true');
    expect(PKB_UPDATER).toContain('publishAuthoritativeEmptySnapshot');
    const emptyWriter = PKB_UPDATER.indexOf('await writeJobsCrawlerSliceVerified(PKB_KEY, [],');
    const emptyGuard = PKB_UPDATER.indexOf("registerCrawlerSummaryGuard(PKB_KEY, 'PKB', summaryCounts)", emptyWriter);
    const positiveWriter = PKB_UPDATER.indexOf('await writePkbAuthoritativeSlice(_sliceJobs, priorJobs, activeSourceIds)');
    const positiveGuard = PKB_UPDATER.indexOf("registerCrawlerSummaryGuard(PKB_KEY, 'PKB', summaryCounts)", positiveWriter);
    expect(emptyGuard).toBeGreaterThan(emptyWriter);
    expect(positiveGuard).toBeGreaterThan(positiveWriter);
    expect(PKB_UPDATER).toContain('sourceCoverage: summaryCounts.sourceCoverage');
  });

  it('fails closed before writing on incomplete coverage or ambiguous prior tenant identity', () => {
    const job = (id: number) => ({
      id: `pkb-${id}`,
      url: `https://careers.pkb.ch/job/view-job.php?id=${id}-job&language=it`,
    });
    const [a, old, b] = [31, 32, 33].map(job);
    const complete = { complete: true, declaredTotal: 2, detailsParsed: 2, detailsBuilt: 2 };
    expect(() => planPkbAuthoritativeSnapshot([a, old, b], [a, b], { ...complete, complete: false }))
      .toThrow('snapshot is incomplete');
    expect(() => planPkbAuthoritativeSnapshot([a, old, b], [a], complete))
      .toThrow('snapshot is incomplete');
    expect(() => planPkbAuthoritativeSnapshot([a, old, b], [a, a], complete))
      .toThrow('identity is missing or ambiguous');
    expect(() => planPkbAuthoritativeSnapshot(
      [a, { ...old, url: old.url.replace('careers.pkb.ch', 'other-tenant.example') }, b], [a, b], complete,
    )).toThrow('identity is missing or ambiguous');
    expect(() => planPkbAuthoritativeSnapshot([a, old, { ...old, id: 'duplicate' }, b], [a, b], complete))
      .toThrow('identity is missing or ambiguous');
    expect(extractExactPkbSourceId(a.url + '&id=99')).toBe('');
    expect(extractExactPkbSourceId(a.url.replace('/job/view-job.php', '/jobs.php'))).toBe('');
  });
});
