// @vitest-environment node
/**
 * Unit tests for the no-structured-content ratchet exported by
 * scripts/audit-parser-quality.mjs.
 *
 * The ratchet escalates a `no-structured-content` warning to CRITICAL when:
 *   - the crawler is NEW (no baseline entry) AND has >=95% flat AND >=10 jobs
 *   - the crawler EXISTS in baseline AND its current no-structure RATIO is more
 *     than 10 percentage points higher than the baseline ratio
 *
 * Existing crawlers staying at the same count, or improving, must NOT trigger
 * CRITICAL. Crawlers with <10 jobs must NOT trigger CRITICAL even at 100% flat.
 * Crawlers whose absolute count grows only because they discovered more real
 * jobs (ratio unchanged) must NOT trigger CRITICAL either.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import {
  applyNoStructureRatchet,
  applyDuplicateDescriptionRatchet,
  hasFormChrome,
  fingerprintsForCrawler,
  countDuplicates,
  largestDuplicateBucket,
  effectiveDescription,
  stripHtml,
  sourceLocationMatches,
  extractSourceLocationObservation,
  classifySourceLocationEvidence,
  compareSourceDetail,
  checkSourceDetailsBatch,
  applySourceDetailResults,
  formatSourceDetailObservationLines,
  sourceDetailSeverity,
  issueDrivenSeverity,
  finalizeSourceDetailEvidence,
  runSourceDetailChecks,
  finishAudit,
  SOURCE_DETAIL_UNEXPLAINED_FAILURE_MAX_PCT,
  filledLocaleCount,
  getSourceDetailImplementationVersions,
  SOURCE_DETAIL_EXTRACTOR_ENTRYPOINTS,
  SOURCE_DETAIL_EXTRACTOR_VERSION_FILES,
  SOURCE_DETAIL_NORMALIZER_VERSION_FILES,
  vacancyHeadingSublineFields,
  vacancyHeadingIntroFields,
  vacancyNationwideScopeHeadings,
  workdayPrimaryLocationFromUrl,
  assignSeverity,
  duplicateBucketSourceSample,
  duplicateBucketSampleOutcome,
  largestDuplicateBucketMembers,
  DUPLICATE_BUCKET_SAMPLE_REASON,
  regularSourceSampleIndices,
  sourceDetailSamplesForCrawler,
  countDuplicateListings,
  vacancyPdfLink,
  sharedSourceDocuments,
  fragmentAnchoredBlock,
  fragmentKind,
  textFragmentBlock,
  headingSectionBlock,
  querySharedDocumentCandidates,
  pageDeclaresBareDocument,
  pageListsSharedPostings,
  fetchVacancyPdfText,
  createPdfSafeFetch,
  extractSourceId,
  classifyDuplicateListingGroups,
} from '../../scripts/audit-parser-quality.mjs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { collectRelativeImportClosure } from '../helpers/collectRelativeImportClosure';
import { extractDetailFields, extractJsonLd } from '../../scripts/lib/prospector/extract.mjs';
import {
  SOURCE_DETAIL_EVIDENCE_FAILURE_FORMAT,
  classifySourceDetailObservation,
  createSourceDetailEvidence,
  createSourceDetailEvidenceBundle,
  replaySourceDetailEvidence,
  replaySourceDetailEvidenceBatch,
  replaySourceDetailEvidenceBundle,
  replaySourceDetailEvidenceBundleAsResults,
} from '../../scripts/lib/parser-quality-source-detail-replay.mjs';
import {
  crawlerJobActivity,
  partitionCrawlerJobsForActiveMetrics,
} from '../../scripts/lib/crawler-job-activity.mjs';

type Issue = {
  type: string;
  count: number;
  total: number;
  message: string;
  hidden?: boolean;
  details?: string[];
};

type Entry = {
  total: number;
  issues: Issue[];
  severity: 'CRITICAL' | 'WARNING' | 'OK';
  action?: string;
};

describe('stripHtml entity handling', () => {
  it('decodes named and numeric separators after removing tags', () => {
    expect(stripHtml('<p>Switzerland &gt; Allschwil : H-127</p>'))
      .toContain('Switzerland > Allschwil : H-127');
    expect(stripHtml('<p>Switzerland &#62; Allschwil : H-127</p>'))
      .toContain('Switzerland > Allschwil : H-127');
  });

  it('does not let a decoded entity fabricate a tag before stripping', () => {
    expect(stripHtml('<p>Allschwil &lt;b&gt; Basel</p>'))
      .toContain('Allschwil <b> Basel');
  });
});

describe('active parser-quality population', () => {
  it('keeps live records and reports grace/expired exclusions separately', () => {
    const activeRich = {
      id: 'active-rich',
      description: 'Responsibility '.repeat(60),
      crawlerMissStreak: 0,
    };
    const graceThin = {
      id: 'grace-thin',
      description: 'thin',
      crawlerMissStreak: '1',
    };
    const expired = {
      id: 'expired',
      description: 'thin',
      expiredAt: '2026-08-31T00:00:00.000Z',
    };

    expect(crawlerJobActivity(activeRich)).toBe('active');
    expect(crawlerJobActivity(graceThin)).toBe('grace');
    expect(crawlerJobActivity(expired)).toBe('expired');
    expect(partitionCrawlerJobsForActiveMetrics([activeRich, graceThin, expired])).toEqual({
      activeJobs: [activeRich],
      excluded: { grace: 1, expired: 1, nonPublishable: 0, total: 2 },
    });
  });

  it('excludes metadata-only quarantine rows but keeps route-bearing rows fail-closed', () => {
    const metadataOnly = {
      company: 'International School of Ticino',
      companyKey: 'international-school-of-ticino',
      source: 'ist-inspirededu-crawler',
    };
    const routeBearingWithoutUrl = {
      slug: 'english-teacher-lugano',
      description: 'Responsibility '.repeat(60),
    };

    expect(partitionCrawlerJobsForActiveMetrics([metadataOnly, routeBearingWithoutUrl])).toEqual({
      activeJobs: [routeBearingWithoutUrl],
      excluded: { grace: 0, expired: 0, nonPublishable: 1, total: 1 },
    });
  });

  it('keeps canonical stable-id rows in the active quality population', () => {
    const externalIdOnly = { externalId: 'ext-1', description: 'text' };
    const jobIdOnly = { jobId: 'job-1', description: 'text' };

    expect(partitionCrawlerJobsForActiveMetrics([externalIdOnly, jobIdOnly])).toEqual({
      activeJobs: [externalIdOnly, jobIdOnly],
      excluded: { grace: 0, expired: 0, nonPublishable: 0, total: 0 },
    });
  });

  it('does not hide live records with malformed or non-positive grace metadata', () => {
    const records = [
      { id: 'missing' },
      { id: 'zero', crawlerMissStreak: 0 },
      { id: 'negative', crawlerMissStreak: -1 },
      { id: 'malformed', crawlerMissStreak: 'unknown' },
    ];

    const result = partitionCrawlerJobsForActiveMetrics(records);
    expect(result.activeJobs).toEqual(records);
    expect(result.excluded).toEqual({ grace: 0, expired: 0, nonPublishable: 0, total: 0 });
  });
});

function makeEntry(noStructCount: number, total: number, severity: Entry['severity'] = 'WARNING'): Entry {
  return {
    total,
    severity,
    issues: [
      {
        type: 'no-structured-content',
        count: noStructCount,
        total,
        message: `${noStructCount}/${total} no structured content (no bullets/lists)`,
      },
    ],
  };
}

describe('applyNoStructureRatchet', () => {
  it('escalates a NEW crawler with 100% flat and >=10 jobs to CRITICAL', () => {
    const report: Record<string, Entry> = {
      'new-broken': makeEntry(15, 15),
    };
    const baseline = { generatedAt: null, perCrawler: {} };

    const regressions = applyNoStructureRatchet(report, baseline);

    expect(report['new-broken'].severity).toBe('CRITICAL');
    expect(regressions).toHaveLength(1);
    expect(regressions[0]).toMatchObject({ key: 'new-broken', was: 0, now: 15, total: 15 });
    expect(report['new-broken'].issues[0].message).toMatch(/NEW OFFENDER/);
    expect(report['new-broken'].action).toMatch(/audit:parser-quality:rebaseline/);
  });

  it('does NOT escalate an existing crawler whose count is unchanged from baseline', () => {
    const report: Record<string, Entry> = {
      'flat-but-known': makeEntry(132, 132),
    };
    const baseline = {
      generatedAt: '2026-05-06T00:00:00Z',
      perCrawler: { 'flat-but-known': { noStructureCount: 132, total: 132 } },
    };

    const regressions = applyNoStructureRatchet(report, baseline);

    expect(report['flat-but-known'].severity).toBe('WARNING');
    expect(regressions).toHaveLength(0);
  });

  it('escalates an existing crawler whose count INCREASED above baseline to CRITICAL', () => {
    const report: Record<string, Entry> = {
      'regressed': makeEntry(50, 60),
    };
    const baseline = {
      generatedAt: '2026-05-06T00:00:00Z',
      perCrawler: { 'regressed': { noStructureCount: 30, total: 50 } },
    };

    const regressions = applyNoStructureRatchet(report, baseline);

    expect(report['regressed'].severity).toBe('CRITICAL');
    expect(regressions).toHaveLength(1);
    expect(regressions[0]).toMatchObject({ key: 'regressed', was: 30, now: 50 });
    expect(report['regressed'].issues[0].message).toMatch(/REGRESSION: was 60% \(30\/50\), now 83% \(50\/60\)/);
  });

  it('does NOT escalate an existing crawler whose count grew only because it found more real jobs (ratio unchanged)', () => {
    // Regression case: galenica grew from 12 -> 270 total jobs while its
    // no-structure ratio stayed ~flat (92% -> 99.6%). The old count-based
    // check (269 > 11) falsely flagged this as a regression.
    const report: Record<string, Entry> = {
      'galenica': makeEntry(269, 270),
    };
    const baseline = {
      generatedAt: '2026-05-06T00:00:00Z',
      perCrawler: { 'galenica': { noStructureCount: 11, total: 12 } },
    };

    const regressions = applyNoStructureRatchet(report, baseline);

    expect(report['galenica'].severity).toBe('WARNING');
    expect(regressions).toHaveLength(0);
  });

  it('does NOT escalate an existing crawler whose ratio stayed at 100% while volume grew', () => {
    const report: Record<string, Entry> = {
      'rss-surselva': makeEntry(19, 19),
    };
    const baseline = {
      generatedAt: '2026-05-06T00:00:00Z',
      perCrawler: { 'rss-surselva': { noStructureCount: 15, total: 15 } },
    };

    const regressions = applyNoStructureRatchet(report, baseline);

    expect(report['rss-surselva'].severity).toBe('WARNING');
    expect(regressions).toHaveLength(0);
  });

  it('does NOT escalate a NEW crawler with only 5 jobs at 100% flat', () => {
    const report: Record<string, Entry> = {
      'tiny-crawler': makeEntry(5, 5),
    };
    const baseline = { generatedAt: null, perCrawler: {} };

    const regressions = applyNoStructureRatchet(report, baseline);

    expect(report['tiny-crawler'].severity).toBe('WARNING');
    expect(regressions).toHaveLength(0);
  });

  it('does NOT escalate when the count IMPROVED (went DOWN) vs baseline', () => {
    const report: Record<string, Entry> = {
      'improving': makeEntry(20, 50),
    };
    const baseline = {
      generatedAt: '2026-05-06T00:00:00Z',
      perCrawler: { 'improving': { noStructureCount: 40, total: 50 } },
    };

    const regressions = applyNoStructureRatchet(report, baseline);

    expect(report['improving'].severity).toBe('WARNING');
    expect(regressions).toHaveLength(0);
  });

  it('skips entries that have no no-structured-content issue', () => {
    const report: Record<string, Entry> = {
      'thin-only': {
        total: 10,
        severity: 'WARNING',
        issues: [{ type: 'thin-description', count: 5, total: 10, message: '5/10 thin' }],
      },
    };
    const baseline = { generatedAt: null, perCrawler: {} };

    const regressions = applyNoStructureRatchet(report, baseline);

    expect(report['thin-only'].severity).toBe('WARNING');
    expect(regressions).toHaveLength(0);
  });

  it('does NOT escalate a NEW crawler at 90% flat (below the 95% threshold)', () => {
    const report: Record<string, Entry> = {
      'borderline': makeEntry(9, 10),
    };
    const baseline = { generatedAt: null, perCrawler: {} };

    const regressions = applyNoStructureRatchet(report, baseline);

    expect(report['borderline'].severity).toBe('WARNING');
    expect(regressions).toHaveLength(0);
  });
});

describe('source-detail fidelity checks', () => {
  it('accepts equivalent locality forms without accepting a canton-only overlap', () => {
    expect(sourceLocationMatches('Pfäffikon', 'Pfäffikon, Zürich')).toBe(true);
    expect(sourceLocationMatches('Visp', 'CH - Visp')).toBe(true);
    expect(sourceLocationMatches('St. Moritz', 'Sankt Moritz')).toBe(true);
    expect(sourceLocationMatches('Ginevra', 'Geneva (GVA)')).toBe(true);
    expect(sourceLocationMatches('Zürich', 'Klinik Lengg AG | Bleulerstrasse 60 | 8008 Zürich, Zürich')).toBe(true);
    expect(sourceLocationMatches('Kriens', 'Kreuzstrasse 34 6010 Kriens')).toBe(true);
    expect(sourceLocationMatches(
      'Bielstrasse 45 2543 Lengnau (Bern) Schweiz',
      '2543 Lengnau',
    )).toBe(true);
    expect(sourceLocationMatches(
      'Bielstrasse 45 2543 Lengnau (Bern) Schweiz',
      '2543 Pieterlen',
    )).toBe(false);
    expect(sourceLocationMatches('Pfäffikon', 'Pfäffikon Zürich')).toBe(true);
    expect(sourceLocationMatches('Lengghalde 2, Zürich', 'Zürich, Zürich')).toBe(true);
    expect(sourceLocationMatches('Sede Stabio Svizzera', 'Stabio, 2106')).toBe(true);
    expect(sourceLocationMatches('Bern', 'CHE-BE Bern')).toBe(true);
    expect(sourceLocationMatches('Zürich', 'Winterthur, Zürich')).toBe(false);
    expect(sourceLocationMatches('Bern', 'Lyss, Bern Grossraum')).toBe(false);
    expect(sourceLocationMatches('Lugano', 'Pfäffikon, Zürich')).toBe(false);
    expect(sourceLocationMatches('Basel', 'Basel-Landschaft')).toBe(false);
    expect(sourceLocationMatches('Appenzell', 'Appenzell Ausserrhoden')).toBe(false);
  });

  it('resolves both sides against the BFS municipality list instead of containment', () => {
    // Same commune, wrapped in a street, a site code or a canton prefix. A bare
    // containment predicate was tried and reverted because it also accepted the
    // counter-examples below; resolving each side to a municipality does not.
    expect(sourceLocationMatches('Selzach', 'Solothurn, Selzach Bohnackerweg 1')).toBe(true);
    expect(sourceLocationMatches('Baden', 'Baden 48 (Ärzte GAV & UA)')).toBe(true);
    expect(sourceLocationMatches('Schaffhausen', 'Schaffhausen IIFS')).toBe(true);
    expect(sourceLocationMatches('Winterthur', 'Winterthur Neuwiesen (MC)')).toBe(true);
    expect(sourceLocationMatches('Eglisau', 'Eglisau (MC)')).toBe(true);
    expect(sourceLocationMatches('Sion', 'AG Sion-Valais romand')).toBe(true);
    // A canton name in a middle component is the locality itself when no
    // earlier component named another commune: `CHE` is a country code.
    expect(sourceLocationMatches('Zurich', 'CHE - Zurich - Bahnhofstrasse 20')).toBe(true);
    // …and stays a trailing region when one did.
    expect(sourceLocationMatches('Genève', 'Carouge, Genève')).toBe(false);
    expect(sourceLocationMatches('Zürich', 'Uster, Zürich')).toBe(false);
    expect(sourceLocationMatches('Carouge', 'Carouge La Praille')).toBe(true);
    // Davos Platz and Davos Glaris are aliases for the BFS municipality Davos,
    // not distinct communes. The parent mapping must remain symmetric and must
    // not turn the neighbouring municipality Klosters into Davos.
    expect(sourceLocationMatches('Davos', 'Davos Platz')).toBe(true);
    expect(sourceLocationMatches('Davos Glaris', 'Davos')).toBe(true);
    expect(sourceLocationMatches('Klosters', 'Davos Platz')).toBe(false);
    // Neither side resolves: no municipality, no match.
    expect(sourceLocationMatches('Madrid', 'Madrid Shared Services')).toBe(false);
    expect(sourceLocationMatches('Campus', 'Zürich, Region Zürich')).toBe(false);
    expect(sourceLocationMatches('CH', 'CH - Visp')).toBe(false);
  });

  it('matches certain Swiss multilingual locality aliases bidirectionally', () => {
    for (const aliases of [
      ['Genève', 'Genf', 'Ginevra', 'Geneva'],
      ['Fribourg', 'Freiburg', 'Friburgo'],
      ['Biel', 'Bienne', 'Bienne-Biel'],
      ['Chur', 'Coira', 'Cuira'],
      ['Soletta', 'Solothurn'],
    ]) {
      for (const left of aliases) {
        for (const right of aliases) expect(sourceLocationMatches(left, right), `${left} ↔ ${right}`).toBe(true);
      }
    }
    expect(sourceLocationMatches('Fribourg', 'Freiburg im Breisgau')).toBe(false);
    expect(sourceLocationMatches('Biel', 'Biel-Benken')).toBe(false);
    expect(sourceLocationMatches('Chur', 'Churwalden')).toBe(false);
    expect(sourceLocationMatches('Biel / Solothurn / Mittelland', 'Solothurn')).toBe(false);
  });

  it('distinguishes authoritative location markup from generic page chrome', () => {
    const jsonLd = '<script type="application/ld+json">{"@type":"JobPosting","title":"Role","jobLocation":{"address":{"addressLocality":"Lugano","addressRegion":"Ticino"}}}</script>';
    expect(classifySourceLocationEvidence(jsonLd, 'https://example.test/job')).toBe('jsonld');
    for (const className of [
      'job-location', 'job_location', 'job-detail-location', 'job_detail_location',
      'job-region', 'job_region', 'job-detail-region', 'job_detail_region',
      'vacancy-location', 'vacancy_location', 'vacancy-detail-location', 'vacancy_detail_location',
      'vacancy-region', 'vacancy_region', 'vacancy-detail-region', 'vacancy_detail_region',
    ]) {
      expect(classifySourceLocationEvidence(`<div class="${className}">Lugano</div>`), className).toBe('strong-markup');
    }
    expect(classifySourceLocationEvidence('<article class="job-detail"><span itemprop="addressLocality">Geneva</span></article>')).toBe('strong-markup');
    expect(classifySourceLocationEvidence('<footer><span itemprop="addressLocality">Zürich</span></footer>')).toBe('generic');
    expect(classifySourceLocationEvidence('<div role="region"><span class="aria-jobDescRegionHeader-hidden">Stellenbeschreibung</span></div>')).toBe('generic');
    expect(classifySourceLocationEvidence('<nav><div class="location">Search by Location</div></nav>')).toBe('generic');
  });

  it('does not promote ATS taxonomy chrome as a source location', () => {
    for (const value of [
      'Job Segment: Testing, Java, Developer, Computer Science, Technology',
      'Career Level: Professional',
      'Employment Type: Regular Full Time',
    ]) {
      expect(extractSourceLocationObservation(`<div class="job-location">${value}</div>`), value).toEqual({
        location: '',
        evidence: 'generic',
      });
    }
  });

  it('binds addressLocality to its job-scoped container instead of a footer', () => {
    const html = [
      '<footer><span itemprop="addressLocality">Zürich</span></footer>',
      '<article class="job-detail"><span itemprop="addressLocality">Geneva</span></article>',
    ].join('');
    expect(extractSourceLocationObservation(html)).toEqual({
      location: 'Geneva',
      evidence: 'strong-markup',
    });
    expect(extractSourceLocationObservation('<div class="job-detail-location">Lugano</div>')).toEqual({
      location: 'Lugano',
      evidence: 'strong-markup',
    });
  });

  it('binds source-detail audit evidence to the requested inline JobPosting', async () => {
    const pageUrl = 'https://x.example/stellen/';
    const description = 'Eine ausführliche Stellenbeschreibung mit eigenen Aufgaben und konkreten Anforderungen für diese ausgeschriebene Position. '.repeat(4);
    const posting = (title: string, location: string) => ({
      '@type': 'JobPosting',
      title,
      description,
      jobLocation: { address: { addressLocality: location, addressCountry: 'CH' } },
    });
    const html = [posting('Erste Stelle', 'Chur'), posting('Zweite Stelle', 'Zürich')]
      .map((node) => `<script type="application/ld+json">${JSON.stringify(node)}</script>`)
      .join('');
    const [, second] = extractJsonLd(html, pageUrl);
    const [result] = await checkSourceDetailsBatch([{
      crawlerKey: 'inline-source',
      url: second.url,
      job: {
        url: second.url,
        location: 'Zürich',
        addressLocality: 'Zürich',
        sourceLang: 'de',
        description,
      },
    }], 1, {
      fetchPage: async () => ({
        ok: true,
        status: 200,
        url: pageUrl,
        body: html,
        host: 'x.example',
      }),
    });

    expect(result).toMatchObject({
      sourceLocation: 'Zürich',
      locationEvidence: 'jsonld',
      locationMismatch: false,
      descriptionMismatch: false,
    });
    expect(result.sourceDescriptionLength).toBeGreaterThan(200);
  });

  it('uses SBB vacancy summary metadata instead of the generic headquarters JSON-LD', () => {
    const html = `<html><head>
      <meta name="twitter:description" content="Bellinzona, 01.02.2027, 60-100%">
      <script type="application/ld+json">{"@type":"JobPosting","title":"Tecnico industriale specializzato",
        "jobLocation":{"address":{"addressLocality":"Bern","addressRegion":"Bern","addressCountry":"CH"}}}</script>
      </head><body><h1>Tecnico industriale specializzato</h1></body></html>`;

    expect(extractSourceLocationObservation(html, 'https://jobs.sbb.ch/v2/offene-stellen/tecnico/uuid')).toEqual({
      location: 'Bellinzona',
      evidence: 'job-summary',
    });
    expect(classifySourceLocationEvidence(html, 'https://jobs.sbb.ch/v2/offene-stellen/tecnico/uuid')).toBe('job-summary');
    expect(sourceLocationMatches('Tessin', 'Bellinzona')).toBe(false);
    expect(sourceLocationMatches('Bellinzona', 'Bellinzona')).toBe(true);
    expect(extractSourceLocationObservation(html, 'https://jobs.example.test/v2/offene-stellen/tecnico/uuid').location).toBe('Bern, Bern');
  });

  it('prefers the verified jobs.admin.ch header workplace over its administrative JSON-LD address', () => {
    const jsonLd = '<script type="application/ld+json">{"@type":"JobPosting","title":"Role","jobLocation":{"address":{"addressLocality":"Bern","addressRegion":"Bern","addressCountry":"Schweiz","postalCode":"3003"}}}</script>';
    const pageUrl = 'https://jobs.admin.ch/offene-stellen/role/uuid';
    const zugPage = `<main id="home"><section><h1>Role</h1><p class="meta">Zug, Schweiz (und Homeoffice) | 80-100% |</p></section></main>${jsonLd}`;

    expect(extractSourceLocationObservation(zugPage, pageUrl)).toEqual({
      location: 'Zug',
      evidence: 'job-summary',
    });
    expect(classifySourceLocationEvidence(zugPage, pageUrl)).toBe('job-summary');

    const foreignWorkplaces = `<main id="home"><section><h1>Role</h1><p class="meta">Einsatzorte: Niamey, N&#39;Djamena, Bujumbura, Damaskus und Kiew | 100-100% |</p></section></main>${jsonLd}`;
    expect(extractSourceLocationObservation(foreignWorkplaces, pageUrl)).toEqual({
      location: '',
      evidence: 'generic',
    });

    // Without the verified portal header, keep the existing authoritative
    // JSON-LD path instead of guessing from generic page text.
    expect(extractSourceLocationObservation(jsonLd, pageUrl).location).toBe('Bern, Bern');
  });

  it('accepts the inline SBB start-marker summary before the headquarters JSON-LD', () => {
    const html = `<html><head>
      <meta name="twitter:description" content="Olten, ab sofort oder nach Vereinbarung, 60-100%">
      <script type="application/ld+json">{"@type":"JobPosting","title":"Automatiker:in",
        "jobLocation":{"address":{"addressLocality":"Bern","addressRegion":"Bern","addressCountry":"CH"}}}</script>
      </head><body><h1>Automatiker:in</h1></body></html>`;

    expect(extractSourceLocationObservation(
      html,
      'https://jobs.sbb.ch/v2/offene-stellen/automatiker/uuid',
    )).toEqual({ location: 'Olten', evidence: 'job-summary' });
  });

  it('does not attribute stale single-record schema to a visibly different vacancy', async () => {
    const pageUrl = 'https://giardino.example/talents/en/job-spa-therapist.html';
    const description = 'Deliver tailored spa treatments and advise hotel guests with care and professionalism. '.repeat(8);
    const staleDescription = 'Prepare seasonal dishes and coordinate the kitchen brigade. '.repeat(8);
    const html = `<h1>Spa Therapist (m/f)</h1>
      <script type="application/ld+json">${JSON.stringify({
        '@type': 'JobPosting',
        title: 'Chef de Partie',
        url: pageUrl,
        description: staleDescription,
        jobLocation: { address: { addressLocality: 'St. Moritz', addressCountry: 'CH' } },
      })}</script>
      <main><section class="job-description">${description}</section></main>`;

    const [result] = await checkSourceDetailsBatch([{
      crawlerKey: 'giardino',
      url: pageUrl,
      job: {
        url: pageUrl,
        title: 'Spa Therapist',
        location: 'Champfèr',
        sourceLang: 'en',
        description,
      },
    }], 1, {
      fetchPage: async () => ({
        ok: true,
        status: 200,
        url: pageUrl,
        body: html,
        host: 'giardino.example',
      }),
    });

    expect(result).toMatchObject({
      locationEvidence: 'generic',
      locationMismatch: false,
      descriptionMismatch: false,
      sourceHasStructuredVacancy: true,
    });
    expect(result.sourceDescriptionLength).toBeGreaterThan(200);
  });

  it('attributes the usability gate to JSON-LD versus DOM/label evidence', () => {
    const rejectedJsonLd = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      title: 'Role',
      jobLocation: { address: { addressLocality: 'Campus' } },
    })}</script>`;
    expect(extractSourceLocationObservation(rejectedJsonLd, '', { includeDiagnostics: true })).toEqual({
      location: '',
      evidence: 'generic',
      locationEvidenceCounts: {
        beforeGate: { jsonld: 1, 'strong-markup': 0 },
        afterGate: { jsonld: 0, 'strong-markup': 0 },
      },
    });

    expect(extractSourceLocationObservation(
      '<div class="job-detail-location">Lugano</div>',
      '',
      { includeDiagnostics: true },
    )).toMatchObject({
      location: 'Lugano',
      evidence: 'strong-markup',
      locationEvidenceCounts: {
        beforeGate: { jsonld: 0, 'strong-markup': 1 },
        afterGate: { jsonld: 0, 'strong-markup': 1 },
      },
    });
  });

  it('does not promote related cards or search results as the current vacancy location', () => {
    for (const html of [
      '<section class="job-search-results"><article><span class="job-location">Zürich</span></article></section>',
      '<aside class="related-card"><span class="job-detail-location">Zürich</span></aside>',
      '<div class="job-recommendations"><span itemprop="addressLocality">Zürich</span></div>',
    ]) {
      expect(extractSourceLocationObservation(html)).toEqual({ location: '', evidence: 'generic' });
      const result = compareSourceDetail(
        { location: 'Lugano', description: 'Descrizione completa '.repeat(20) },
        { location: 'Zürich', description: 'Descrizione completa '.repeat(20) },
        { locationEvidence: classifySourceLocationEvidence(html) },
      );
      expect(result.locationMismatch).toBe(false);
      expect(result.locationInconclusive).toBe(true);
    }
  });

  it('does not turn generic page labels into location contradictions', () => {
    const result = compareSourceDetail(
      { location: 'Lausanne', sourceLang: 'fr', description: 'Description complète '.repeat(20) },
      { location: 'Rechercher par lieu', description: 'Description complète '.repeat(20) },
      { locationEvidence: 'generic' },
    );
    expect(result.locationMismatch).toBe(false);
    expect(result.locationInconclusive).toBe(true);
  });

  it('keeps authoritative organization-labelled locations as contradictions', () => {
    for (const [publishedLocation, sourceLocation] of [
      ['Geneva', 'Kantonsspital Aarau, Aarau'],
      ['Lugano', 'HFR Fribourg / HFR Freiburg'],
    ]) {
      const result = compareSourceDetail(
        { location: publishedLocation, sourceLang: 'de', description: 'Ausführliche Stellenbeschreibung '.repeat(20) },
        { location: sourceLocation, description: 'Ausführliche Stellenbeschreibung '.repeat(20) },
        { locationEvidence: 'jsonld' },
      );
      expect(result.locationMismatch, sourceLocation).toBe(true);
      expect(result.locationInconclusive, sourceLocation).toBe(false);
    }
  });

  it('marks structured and visible workplace contradictions as inconclusive', async () => {
    const description = 'Eine ausführliche Stellenbeschreibung mit Aufgaben und Anforderungen. '.repeat(12);
    const coop = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      title: 'Stv. Geschäftsführer:in Region Brig',
      description,
      jobLocation: { address: { addressLocality: 'Bern', addressRegion: 'Bern', addressCountry: 'CH' } },
    })}</script><main><h1>Stv. Geschäftsführer:in Region Brig</h1>
      <h4>Arbeitsort</h4><p>Coop<br>Region Brig, Visp, Zermatt und Goms</p>
      <div class="description">${description}</div></main>`;
    const avaloq = `<main><div itemscope itemtype="https://schema.org/JobPosting">
      <h1 itemprop="title">Solution Manager - Architect</h1>
      <div itemprop="description">${description}</div>
      <div itemprop="jobLocation" itemscope itemtype="https://schema.org/Place">
        <spl-job-location formattedAddress="Strada Regina 40, Bioggio, Canton Ticino, Switzerland"></spl-job-location>
        <meta itemprop="addressCountry" content="Switzerland">
        <meta itemprop="addressLocality" content="Zurich">
        <meta itemprop="postalCode" content="8041">
        <meta itemprop="streetAddress" content="Allmendstrasse 140">
      </div></div></main>`;
    const items = [
      { crawlerKey: 'coop-ticino', url: 'https://jobs.example.test/coop', job: {
        url: 'https://jobs.example.test/coop', addressLocality: 'Region Brig, Visp, Zermatt und Goms', description,
      } },
      { crawlerKey: 'avaloq', url: 'https://jobs.example.test/avaloq', job: {
        url: 'https://jobs.example.test/avaloq', addressLocality: 'Bioggio', description,
      } },
    ];
    const bodies = new Map([[items[0].url, coop], [items[1].url, avaloq]]);
    const results = await checkSourceDetailsBatch(items, 1, {
      fetchPage: async (url: string) => ({
        ok: true, status: 200, url, body: bodies.get(url) || '', host: 'jobs.example.test',
      }),
    });

    expect(results).toHaveLength(2);
    expect(results.every((result) => result.locationMismatch === false)).toBe(true);
    expect(results.every((result) => result.locationInconclusive === true)).toBe(true);
    expect(results.every((result) => result.locationChecked === false)).toBe(true);
    expect(results.every((result) => result.locationAuthority === 'source-internal-conflict')).toBe(true);
    const report = {
      'coop-ticino': { total: 1, issues: [] },
      avaloq: { total: 1, issues: [] },
    };
    const summary = applySourceDetailResults(report, results, results.length);
    expect(summary.locationMismatches).toBe(0);
    expect(summary.inconclusiveLocationObservations).toBe(2);
    expect(report['coop-ticino'].issues).toHaveLength(0);
    expect(report.avaloq.issues).toHaveLength(0);
  });

  it('uses a SuccessFactors CSB city field to explain a conflicting location block', async () => {
    const description = 'Eine ausführliche Stellenbeschreibung mit Aufgaben und Anforderungen. '.repeat(12);
    const url = 'https://karriere.zurzachcare.ch/job/Braunwald/1368019833/';
    const html = `<main><h1>Vacancy Braunwald</h1>
      <span data-careersite-propertyid="city">Braunwald</span>
      <div class="job-detail-location">Basel</div>
      <div class="job-description">${description}</div></main>`;
    const [result] = await checkSourceDetailsBatch([{
      crawlerKey: 'zurzach-care',
      url,
      job: {
        url,
        title: 'Vacancy Braunwald',
        addressLocality: 'Braunwald',
        description,
      },
    }], 1, {
      fetchPage: async (pageUrl: string) => ({
        ok: true, status: 200, url: pageUrl, body: html, host: 'karriere.zurzachcare.ch',
      }),
    });

    expect(result.locationMismatch).toBe(false);
    expect(result.locationInconclusive).toBe(true);
    expect(result.locationChecked).toBe(false);
    expect(result.locationAuthority).toBe('source-internal-conflict');
  });

  it('matches a structured source locality through the vacancy postal code', () => {
    const result = compareSourceDetail(
      {
        location: 'Fontaines, CH, 2046',
        sourceLang: 'fr',
        description: 'Description complète de la fonction et des responsabilités. '.repeat(20),
      },
      {
        location: 'Grosses Fontaines',
        locationCandidates: [{
          location: 'Grosses Fontaines, Font',
          addressCountry: 'CH',
          addressLocality: 'Grosses Fontaines',
          addressRegion: 'Font',
          postalCode: '2046',
        }],
        description: 'Description complète de la fonction et des responsabilités. '.repeat(20),
      },
      { locationEvidence: 'strong-markup' },
    );

    expect(result.locationMismatch).toBe(false);
    expect(result.locationInconclusive).toBe(false);
    expect(result.locationAuthority).toBe('source-detail');
  });

  it('keeps a structured locality mismatch when the postal codes differ', () => {
    const result = compareSourceDetail(
      {
        location: 'Fontaines, CH, 2046',
        sourceLang: 'fr',
        description: 'Description complète de la fonction et des responsabilités. '.repeat(20),
      },
      {
        location: 'Grosses Fontaines',
        locationCandidates: [{
          location: 'Grosses Fontaines, Font',
          addressCountry: 'CH',
          addressLocality: 'Grosses Fontaines',
          addressRegion: 'Font',
          postalCode: '2047',
        }],
        description: 'Description complète de la fonction et des responsabilités. '.repeat(20),
      },
      { locationEvidence: 'strong-markup' },
    );

    expect(result.locationMismatch).toBe(true);
    expect(result.locationInconclusive).toBe(false);
  });

  it('marks description-only corroboration as circular for text-derived jobs', () => {
    const result = compareSourceDetail(
      {
        addressLocality: 'Horgen',
        locationDerivedFrom: 'vacancy-text',
        sourceLang: 'de',
        description: 'Ausführliche Stellenbeschreibung '.repeat(20),
      },
      {
        title: 'Sozialarbeiter/in',
        location: 'Dietikon',
        description: `Unser Team in Horgen sucht Verstärkung. ${'Ausführliche Stellenbeschreibung '.repeat(20)}`,
      },
      { locationEvidence: 'jsonld' },
    );

    expect(result.locationAuthority).toBe('circular');
    expect(result.locationMismatch).toBe(false);
    expect(result.locationChecked).toBe(false);
    expect(result.locationInconclusive).toBe(true);
  });

  it('marks a title that disagrees with structured location as inconclusive', () => {
    const result = compareSourceDetail(
      {
        addressLocality: 'Horgen',
        locationDerivedFrom: 'vacancy-text',
        sourceLang: 'de',
        description: 'Ausführliche Stellenbeschreibung '.repeat(20),
      },
      {
        title: 'Sozialarbeiter/in im kjz Horgen',
        location: 'Dietikon',
        description: 'Unser Team in Horgen sucht Verstärkung.',
      },
      { locationEvidence: 'jsonld' },
    );

    expect(result.locationAuthority).toBe('source-internal-conflict');
    expect(result.locationMismatch).toBe(false);
    expect(result.locationChecked).toBe(false);
    expect(result.locationInconclusive).toBe(true);
  });

  it('keeps a real mismatch when a text-derived locality is never named independently', () => {
    const result = compareSourceDetail(
      {
        addressLocality: 'Horgen',
        locationDerivedFrom: 'vacancy-text',
        sourceLang: 'de',
        description: 'Ausführliche Stellenbeschreibung '.repeat(20),
      },
      {
        title: 'Sozialarbeiter/in',
        location: 'Dietikon',
        description: 'Ausführliche Stellenbeschreibung '.repeat(20),
      },
      { locationEvidence: 'jsonld' },
    );

    expect(result.locationAuthority).toBe('source-detail');
    expect(result.locationMismatch).toBe(true);
  });

  it('leaves description corroboration enabled for a structured-field job', () => {
    const result = compareSourceDetail(
      {
        addressLocality: 'Horgen',
        sourceLang: 'de',
        description: 'Ausführliche Stellenbeschreibung '.repeat(20),
      },
      {
        title: 'Sozialarbeiter/in',
        location: 'Dietikon',
        description: 'Unser Team in Horgen sucht Verstärkung.',
      },
      { locationEvidence: 'jsonld' },
    );

    expect(result.locationAuthority).toBe('source-corroborated');
    expect(result.locationMismatch).toBe(false);
  });

  it('treats non-toponym source labels as inconclusive without dropping foreign places', () => {
    const jsonLd = (location: string, addressCountry = '') => `<script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      title: 'Role',
      jobLocation: { address: { addressLocality: location, addressCountry } },
    })}</script>`;

    for (const location of [
      'Any available EOR location',
      'LPN BO',
      'TOI L 112',
      'Zür-Pfi51',
      'Kantonsspital Uri, Uri',
      'hôpital fribourgeois / freiburger spital',
      'Südostschweiz',
    ]) {
      expect(extractSourceLocationObservation(jsonLd(location)), location).toEqual({
        location: '',
        evidence: 'generic',
      });
    }

    for (const [location, country] of [
      ['Cary', 'US'],
      ['King of Prussia', 'US'],
      ['Germany, Berlin', 'DE'],
    ]) {
      expect(extractSourceLocationObservation(jsonLd(location, country)), location).toEqual({
        location,
        evidence: 'jsonld',
      });
    }
  });

  it('prefers a later Swiss location when JSON-LD lists a foreign primary office first', () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      title: 'Global role',
      jobLocation: [
        { address: { addressLocality: 'Germany, Berlin', addressCountry: 'DE' } },
        { address: { addressLocality: 'Zürich', addressCountry: 'CH' } },
      ],
    })}</script>`;

    expect(extractSourceLocationObservation(html)).toEqual({
      location: 'Zürich',
      evidence: 'jsonld',
    });
  });

  it('recognises the Swiss site in Microsoft multi-location JSON-LD with a country-suffixed region', () => {
    const description = 'A complete source vacancy description with responsibilities and qualifications. '.repeat(8);
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      title: 'Procurement Manager',
      description,
      jobLocation: [
        { address: { addressLocality: 'Milan', addressRegion: 'Lombardy,IT', addressCountry: 'IT' } },
        { address: { addressLocality: 'Madrid', addressRegion: 'MD,ES', addressCountry: 'ES' } },
        { address: { addressLocality: 'Zürich', addressRegion: 'ZH,CH', addressCountry: 'CH' } },
      ],
    })}</script>`;

    expect(extractSourceLocationObservation(html)).toEqual({
      location: 'Zürich, ZH',
      evidence: 'jsonld',
    });
    const result = compareSourceDetail(
      { location: 'Zürich', description },
      { location: 'Zürich, ZH', description },
      { crawlerKey: 'microsoft', locationEvidence: 'jsonld' },
    );
    expect(result.locationMismatch).toBe(false);
    expect(result.locationInconclusive).toBe(false);
  });

  it('does not mistake Swiss canton codes for foreign country evidence', () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      title: 'Role',
      jobLocation: { address: { addressLocality: 'Kantonsspital Graubünden, GR' } },
    })}</script>`;

    expect(extractSourceLocationObservation(html)).toEqual({
      location: '',
      evidence: 'generic',
    });
  });

  it('accepts a Swiss municipality followed by its canton code', () => {
    for (const location of ['Chur, GR', 'Bulle, FR', 'Biel, BE']) {
      const html = `<script type="application/ld+json">${JSON.stringify({
        '@type': 'JobPosting',
        title: 'Role',
        jobLocation: { address: { addressLocality: location } },
      })}</script>`;

      expect(extractSourceLocationObservation(html), location).toEqual({
        location,
        evidence: 'jsonld',
      });
    }
  });

  it('keeps a Swiss locality with a street number when no postal code is present', () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      title: 'Role',
      jobLocation: { address: { addressLocality: 'Zürichstrasse 12, Zürich' } },
    })}</script>`;

    expect(extractSourceLocationObservation(html)).toEqual({
      location: 'Zürichstrasse 12, Zürich',
      evidence: 'jsonld',
    });
  });

  it('marks a visible workplace that disagrees with structured location as inconclusive', () => {
    const result = compareSourceDetail(
      {
        addressLocality: 'Dietikon',
        sourceLang: 'de',
        description: 'Ausführliche Stellenbeschreibung '.repeat(20),
      },
      {
        title: 'Sozialarbeiter/in im kjz Dietikon',
        location: 'Horgen',
        description: 'Ausführliche Stellenbeschreibung '.repeat(20),
      },
      { locationEvidence: 'jsonld' },
    );

    expect(result.locationMismatch).toBe(false);
    expect(result.locationAuthority).toBe('source-internal-conflict');
    expect(result.locationChecked).toBe(false);
    expect(result.locationInconclusive).toBe(true);
  });

  it('keeps a rendered precise workplace beside a broad structured region inconclusive', async () => {
    const description = 'Eine ausführliche Stellenbeschreibung mit Aufgaben und Anforderungen. '.repeat(12);
    const url = 'https://medimeo.ch/job/hausarzt-hausaerztin-3612/';
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      title: 'Hausarzt / Hausärztin',
      description,
      jobLocation: {
        address: {
          addressLocality: 'Biel / Solothurn / Mittelland',
          addressCountry: 'CH',
        },
      },
    })}</script><main><h1>Hausarzt / Hausärztin</h1>
      <div class="job-location">Solothurn</div>
      <div class="job-description">${description}</div></main>`;

    expect(extractDetailFields(html, url).renderedJobLocationFields).toEqual(['Solothurn']);
    const [result] = await checkSourceDetailsBatch([{
      crawlerKey: 'medimeo',
      url,
      job: {
        url,
        title: 'Hausarzt / Hausärztin',
        addressLocality: 'Soletta',
        sourceLang: 'de',
        description,
      },
    }], 1, {
      fetchPage: async (pageUrl: string) => ({
        ok: true,
        status: 200,
        url: pageUrl,
        body: html,
        host: 'medimeo.ch',
      }),
    });

    expect(result).toMatchObject({
      sourceLocation: 'Biel / Solothurn / Mittelland',
      locationMismatch: false,
      locationChecked: false,
      locationInconclusive: true,
      locationAuthority: 'source-internal-conflict',
    });
  });

  it('reads a location from a vacancy metadata sequence below the H1', async () => {
    const description = 'Eine ausführliche Stellenbeschreibung mit Aufgaben und Anforderungen. '.repeat(12);
    const title = 'Oberärztin / Oberarzt Radiologie 80–100% – breites Spektrum ohne Nachtdienste';
    const url = 'https://medimeo.ch/job/oberaerztin-oberarzt-radiologie-80-100-breites-spektrum-ohne-nachtdienste-3628/';
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      title,
      description,
      jobLocation: {
        address: {
          addressLocality: 'Biel / Solothurn / Mittelland',
          addressCountry: 'CH',
        },
      },
    })}</script><main><h1>${title}</h1>
      <div>Festanstellung</div>
      <div>Oberarzt / Oberärztin</div>
      <div>Radiologie</div>
      <div>Region Solothurn</div>
      <h2>Sie haben Ihren Facharzttitel Radiologie erworben</h2>
      <div class="job-description">${description}</div></main>`;

    expect(vacancyHeadingSublineFields(html, title)).toContain('Region Solothurn');
    const [result] = await checkSourceDetailsBatch([{
      crawlerKey: 'medimeo',
      url,
      job: {
        url,
        title,
        addressLocality: 'Soletta',
        sourceLang: 'de',
        description,
      },
    }], 1, {
      fetchPage: async (pageUrl: string) => ({
        ok: true,
        status: 200,
        url: pageUrl,
        body: html,
        host: 'medimeo.ch',
      }),
    });

    expect(result).toMatchObject({
      sourceLocation: 'Biel / Solothurn / Mittelland',
      locationMismatch: false,
      locationChecked: false,
      locationInconclusive: true,
      locationAuthority: 'source-internal-conflict',
    });
  });

  it('treats multiple strong workplace locations on one Holcim vacancy as an internal source conflict', async () => {
    const description = 'Ausführliche Stellenbeschreibung mit Aufgaben und Anforderungen. '.repeat(12);
    const url = 'https://careers.holcimgroup.com/holcim_switzerland/job/koordinator/1358872357/';
    const html = `<main><h1>Koordinator:in Arbeitssicherheit/Gesundheitsschutz Kies&Beton 80-100%</h1>
      <div itemscope itemtype="http://schema.org/JobPosting">
        <span itemprop="jobLocation" itemscope itemtype="http://schema.org/Place">
          <span itemprop="address" itemscope itemtype="http://schema.org/PostalAddress">
            <meta itemprop="addressLocality" content="Mülligen">
            <meta itemprop="addressRegion" content="AG">
            <meta itemprop="postalCode" content="5243">
            <meta itemprop="addressCountry" content="CH">
          </span>
        </span>
      </div>
      <p class="job-location">Mülligen, AG, CH, 5243</p>
      <p class="job-location">Oberdorf, NW, CH, 6370</p>
      <div class="job-description">${description}</div></main>`;

    const detail = extractDetailFields(html, url, {
      recordUrl: url,
      recordTitle: 'Koordinator:in Arbeitssicherheit/Gesundheitsschutz Kies&Beton 80-100%',
    });
    expect(detail.renderedJobLocationFields).toEqual([
      'Mülligen, AG, CH, 5243',
      'Oberdorf, NW, CH, 6370',
    ]);

    const [result] = await checkSourceDetailsBatch([{
      crawlerKey: 'holcim',
      url,
      job: {
        url,
        title: 'Koordinator:in Arbeitssicherheit/Gesundheitsschutz Kies&Beton 80-100%',
        addressLocality: 'Oberdorf',
        sourceLang: 'de',
        description,
      },
    }], 1, {
      fetchPage: async (pageUrl: string) => ({
        ok: true,
        status: 200,
        url: pageUrl,
        body: html,
        host: 'careers.holcimgroup.com',
      }),
    });

    expect(result).toMatchObject({
      sourceLocation: 'Mülligen, AG, CH, 5243',
      locationMismatch: false,
      locationChecked: false,
      locationInconclusive: true,
      locationAuthority: 'source-internal-conflict',
    });
  });

  it('prefers nested vacancy location values over earlier employer microdata', async () => {
    const description = 'Ausführliche Stellenbeschreibung mit Aufgaben und Anforderungen. '.repeat(12);
    const title = 'Koordinator:in Arbeitssicherheit/Gesundheitsschutz Kies&Beton 80-100%';
    const url = 'https://careers.holcimgroup.com/holcim_switzerland/job/koordinator/1358872357/';
    const html = `<main><h1>${title}</h1>
      <div class="jobDisplayShell" itemscope itemtype="http://schema.org/JobPosting">
        <span itemprop="jobLocation" itemscope itemtype="http://schema.org/Place">
          <span itemprop="address" itemscope itemtype="http://schema.org/PostalAddress">
            <meta itemprop="addressLocality" content="Mülligen">
            <meta itemprop="addressRegion" content="AG">
            <meta itemprop="postalCode" content="5243">
            <meta itemprop="addressCountry" content="CH">
          </span>
        </span>
      </div>
      <p id="job-location" class="jobLocation job-location-inline">
        <span class="jobGeoLocation">Oberdorf, NW, CH, 6370</span>
        <span class="jobGeoLocation">Mülligen, AG, CH, 5243</span>
        <span class="jobGeoLocation">Oberdorf, NW, CH, 6370</span>
      </p>
      <div class="job-description">${description}</div></main>`;

    const detail = extractDetailFields(html, url, { recordUrl: url, recordTitle: title });
    expect(detail.renderedJobLocationFields).toEqual([
      'Oberdorf, NW, CH, 6370',
      'Mülligen, AG, CH, 5243',
    ]);
    expect(extractSourceLocationObservation(html, url, {
      recordUrl: url,
      recordTitle: title,
    })).toMatchObject({
      location: 'Oberdorf, NW, CH, 6370',
      evidence: 'strong-markup',
    });

    const [result] = await checkSourceDetailsBatch([{
      crawlerKey: 'holcim',
      url,
      job: {
        url,
        title,
        addressLocality: 'Oberdorf',
        sourceLang: 'de',
        description,
      },
    }], 1, {
      fetchPage: async (pageUrl: string) => ({
        ok: true,
        status: 200,
        url: pageUrl,
        body: html,
        host: 'careers.holcimgroup.com',
      }),
    });

    expect(result).toMatchObject({
      locationMismatch: false,
      locationChecked: false,
      locationInconclusive: true,
      locationAuthority: 'source-internal-conflict',
    });
  });

  it('keeps the mismatch when the source page never names the published place', () => {
    const result = compareSourceDetail(
      {
        addressLocality: 'Dietikon',
        sourceLang: 'de',
        description: 'Ausführliche Stellenbeschreibung '.repeat(20),
      },
      {
        title: 'Sozialarbeiter/in im kjz Horgen',
        location: 'Horgen',
        description: 'Ausführliche Stellenbeschreibung '.repeat(20),
      },
      { locationEvidence: 'jsonld' },
    );

    expect(result.locationMismatch).toBe(true);
    expect(result.locationAuthority).toBe('source-detail');
  });

  it('marks the same structured/visible disagreement on every crawler as inconclusive', async () => {
    const html = fs.readFileSync(
      path.join(process.cwd(), 'tests/fixtures/kanton-zuerich-source-detail-admin-location.html'),
      'utf8',
    );
    const description = 'Ausführliche Stellenbeschreibung '.repeat(20);
    const items = ['kanton-zuerich', 'another-solique-crawler'].map((crawlerKey) => ({
      crawlerKey,
      url: `https://example.test/${crawlerKey}`,
      job: { addressLocality: 'Dietikon', sourceLang: 'de', description },
    }));
    const results = await checkSourceDetailsBatch(items, 2, {
      fetchPage: async (url: string) => ({
        ok: true,
        status: 200,
        url,
        body: html,
        host: 'example.test',
      }),
    });

    for (const result of results) {
      expect(result).toMatchObject({
        sourceLocation: 'Horgen, ZH',
        locationMismatch: false,
        locationChecked: false,
        locationInconclusive: true,
        locationAuthority: 'source-internal-conflict',
      });
    }
  });

  // volg-fenaco / jumbo, issue #7348: the ATS serves the posting company's own
  // seat in `jobLocation`, while the vacancy text names the branch that is
  // actually worked in. The published branch is right and must not be reported
  // as a parser defect.
  it('accepts a branch published against a tenant seat named in the JSON-LD', () => {
    const result = compareSourceDetail(
      {
        addressLocality: 'Wetzikon',
        sourceLang: 'de',
        description: 'Die LANDI Wetzikon-Seegräben sucht Verstärkung im Volg-Laden. '.repeat(6),
      },
      {
        title: 'Verkäufer*in Volg-Laden 80% - fenaco Genossenschaft',
        location: 'Bern, Bern',
        description: 'Die LANDI Wetzikon-Seegräben sucht Verstärkung im Volg-Laden. '.repeat(6),
      },
      { locationEvidence: 'jsonld' },
    );

    expect(result.locationMismatch).toBe(false);
    expect(result.locationAuthority).toBe('source-corroborated');
  });

  // jobs.admin.ch / agroscope, issue #7711: the federal portal states the real
  // workplace ONLY in a rendered labelled field, while its JSON-LD carries the
  // publishing office's seat. The label value is evidence; the bare label is
  // not, and stays in SOURCE_LOCATION_PLACEHOLDERS.
  it('marks a visible Arbeitsort that disagrees with structured location as inconclusive', async () => {
    const html = fs.readFileSync(
      path.join(process.cwd(), 'tests/fixtures/jobs-admin-source-detail-arbeitsort-label.html'),
      'utf8',
    );
    const [result] = await checkSourceDetailsBatch([{
      crawlerKey: 'agroscope',
      url: 'https://jobs.admin.ch/posti-vacanti/praktikum-waldrandbeweidung/1',
      job: {
        addressLocality: 'Zürich',
        sourceLang: 'de',
        description: 'Agroscope forscht entlang der Wertschöpfungskette der Landwirtschaft. '.repeat(6),
      },
    }], 1, {
      fetchPage: async (url: string) => ({
        ok: true, status: 200, url, body: html, host: 'jobs.admin.ch',
      }),
    });

    expect(result).toMatchObject({
      sourceLocation: 'Wädenswil, Wädenswil',
      locationMismatch: false,
      locationChecked: false,
      locationInconclusive: true,
      locationAuthority: 'source-internal-conflict',
    });
  });

  it('keeps the mismatch when the Arbeitsort label carries no usable value', async () => {
    const html = fs.readFileSync(
      path.join(process.cwd(), 'tests/fixtures/jobs-admin-source-detail-arbeitsort-label.html'),
      'utf8',
    );
    const cases = [
      ['<label>Arbeitsort:</label>\n          <span></span>', 'empty value'],
      ['<label>Arbeitsort:</label>\n          <span>Arbeitsort</span>', 'placeholder value'],
    ] as const;
    for (const [field, label] of cases) {
      const body = html.replace(
        '<label>Arbeitsort:</label>\n          <span>Reckenholzstrasse 191, 8046 Zürich</span>',
        field,
      );
      expect(body, label).not.toContain('Reckenholzstrasse');
      const [result] = await checkSourceDetailsBatch([{
        crawlerKey: 'agroscope',
        url: 'https://jobs.admin.ch/posti-vacanti/praktikum-waldrandbeweidung/1',
        job: {
          addressLocality: 'Zürich',
          sourceLang: 'de',
          description: 'Agroscope forscht entlang der Wertschöpfungskette der Landwirtschaft. '.repeat(6),
        },
      }], 1, {
        fetchPage: async (url: string) => ({
          ok: true, status: 200, url, body, host: 'jobs.admin.ch',
        }),
      });

      expect(result, label).toMatchObject({
        locationMismatch: true,
        locationAuthority: 'source-detail',
      });
    }
  });

  it('keeps the mismatch when no field of the page names the published place', async () => {
    const html = fs.readFileSync(
      path.join(process.cwd(), 'tests/fixtures/jobs-admin-source-detail-arbeitsort-label.html'),
      'utf8',
    );
    const [result] = await checkSourceDetailsBatch([{
      crawlerKey: 'agroscope',
      url: 'https://jobs.admin.ch/posti-vacanti/praktikum-waldrandbeweidung/1',
      job: {
        addressLocality: 'Lugano',
        sourceLang: 'de',
        description: 'Agroscope forscht entlang der Wertschöpfungskette der Landwirtschaft. '.repeat(6),
      },
    }], 1, {
      fetchPage: async (url: string) => ({
        ok: true, status: 200, url, body: html, host: 'jobs.admin.ch',
      }),
    });

    expect(result).toMatchObject({
      locationMismatch: true,
      locationAuthority: 'source-detail',
    });
  });

  it('never corroborates a bare canton name, the generic-fallback shape', () => {
    const result = compareSourceDetail(
      {
        addressLocality: 'Argovia',
        sourceLang: 'de',
        description: 'Standorte in Argovia und weiteren Kantonen. '.repeat(10),
      },
      {
        title: 'Servicetechniker*in',
        location: 'Bern, Bern',
        description: 'Standorte in Argovia und weiteren Kantonen. '.repeat(10),
      },
      { locationEvidence: 'jsonld' },
    );

    expect(result.locationMismatch).toBe(true);
    expect(result.locationAuthority).toBe('source-detail');
  });

  // Issue #7713: fourteen region names are also BFS municipalities, so the
  // region guard alone made the busiest cities of the dataset un-corroborable
  // by construction. Per-vacancy postal geography, not the name, is what
  // separates the commune from its canton.
  it('corroborates a canton-homonym city named with its postal code in the prose', () => {
    const result = compareSourceDetail(
      {
        addressLocality: 'Bern',
        sourceLang: 'de',
        description: 'Wir suchen eine Fachperson fuer unsere Filiale. '.repeat(10),
      },
      {
        title: 'Verkaufsberater*in',
        location: 'Dietikon, Dietikon',
        description: 'Arbeitsort: Marktgasse 12, 3011 Bern. '
          + 'Wir suchen eine Fachperson fuer unsere Filiale. '.repeat(10),
      },
      { locationEvidence: 'jsonld' },
    );

    expect(result.locationMismatch).toBe(false);
    expect(result.locationAuthority).toBe('source-corroborated');
  });

  it('corroborates a canton-homonym city from a structured postal address', () => {
    const result = compareSourceDetail(
      {
        addressLocality: 'Zug',
        sourceLang: 'de',
        description: 'Wir suchen eine Fachperson fuer unsere Filiale. '.repeat(10),
      },
      {
        title: 'Verkaufsberater*in',
        location: 'Dietikon, Dietikon',
        description: 'Wir suchen eine Fachperson fuer unsere Filiale. '.repeat(10),
        locationCandidates: [
          { location: 'Dietikon, Dietikon', addressLocality: 'Dietikon', postalCode: '8953' },
          { location: 'Zug', addressLocality: 'Zug', postalCode: '6300' },
        ],
      },
      { locationEvidence: 'jsonld' },
    );

    expect(result.locationMismatch).toBe(false);
    expect(result.locationAuthority).toBe('source-corroborated');
  });

  it('does not corroborate a structured address whose postal locality pair is incoherent', () => {
    const result = compareSourceDetail(
      {
        addressLocality: 'Zürich',
        sourceLang: 'de',
        description: 'Wir suchen eine Fachperson fuer unsere Filiale. '.repeat(10),
      },
      {
        title: 'Verkaufsberater*in',
        location: 'Dietikon, Dietikon',
        description: 'Wir suchen eine Fachperson fuer unsere Filiale. '.repeat(10),
        locationCandidates: [
          {
            location: 'Marktgasse 12, 3011 Bern',
            streetAddress: 'Marktgasse 12',
            addressLocality: 'Zürich',
            postalCode: '3011',
          },
        ],
      },
      { locationEvidence: 'jsonld' },
    );

    expect(result.locationMismatch).toBe(true);
    expect(result.locationAuthority).toBe('source-detail');
  });

  it('uses the first municipality in a duplicated city-canton location', () => {
    const result = compareSourceDetail(
      {
        addressLocality: 'Zurigo, Zurigo',
        sourceLang: 'de',
        description: 'Wir suchen eine Fachperson fuer unsere Filiale. '.repeat(10),
      },
      {
        title: 'Verkaufsberater*in',
        location: 'Dietikon, Dietikon',
        description: 'Arbeitsort: Reckenholzstrasse 191, 8046 Zürich. '
          + 'Wir suchen eine Fachperson fuer unsere Filiale. '.repeat(10),
      },
      { locationEvidence: 'jsonld' },
    );

    expect(result.locationMismatch).toBe(false);
    expect(result.locationAuthority).toBe('source-corroborated');
  });

  it('does not let a duplicated canton label bypass the bare-canton guard', () => {
    const result = compareSourceDetail(
      {
        addressLocality: 'Argovia, Argovia',
        sourceLang: 'de',
        description: 'Wir suchen eine Fachperson fuer unsere Filiale. '.repeat(10),
      },
      {
        title: 'Verkaufsberater*in',
        location: 'Dietikon, Dietikon',
        description: 'Standorte im Kanton Bern e ulteriori sedi. '
          + 'Wir suchen eine Fachperson fuer unsere Filiale. '.repeat(10),
      },
      { locationEvidence: 'jsonld' },
    );

    expect(result.locationMismatch).toBe(true);
    expect(result.locationAuthority).toBe('source-detail');
  });

  it('prioritises an explicit workplace label over a multi-site description', () => {
    const result = compareSourceDetail(
      {
        addressLocality: 'Zürich',
        sourceLang: 'de',
        description: 'Wir suchen una Fachperson fuer unsere Filiale. '.repeat(10),
      },
      {
        title: 'Verkaufsberater*in',
        location: 'Dietikon, Dietikon',
        description: 'Unsere Filialen: 3011 Bern und 8046 Zürich.',
        workplaceLabels: ['Arbeitsort: Marktgasse 12, 3011 Bern'],
      },
      { locationEvidence: 'jsonld' },
    );

    expect(result.locationMismatch).toBe(true);
    expect(result.locationAuthority).toBe('source-detail');
  });

  it('rejects a foreign five-digit postal code while retaining four-digit evidence', () => {
    const foreign = compareSourceDetail(
      {
        addressLocality: 'Fribourg',
        sourceLang: 'de',
        description: 'Wir suchen eine Fachperson fuer unsere Filiale. '.repeat(10),
      },
      {
        title: 'Role',
        location: 'Freiburg im Breisgau',
        description: 'Arbeitsort: 79098 Freiburg im Breisgau. '
          + 'Wir suchen eine Fachperson fuer unsere Filiale. '.repeat(10),
        locationCandidates: [{ addressLocality: 'Fribourg', postalCode: '79098' }],
      },
      { locationEvidence: 'jsonld' },
    );
    expect(foreign.locationMismatch).toBe(true);

    const swiss = compareSourceDetail(
      {
        addressLocality: 'Zug',
        sourceLang: 'de',
        description: 'Wir suchen una Fachperson fuer unsere Filiale. '.repeat(10),
      },
      {
        title: 'Role',
        location: 'Dietikon, Dietikon',
        description: 'Arbeitsort: 6300 Zug. '
          + 'Wir suchen una Fachperson fuer unsere Filiale. '.repeat(10),
        locationCandidates: [{ addressLocality: 'Zug', postalCode: '6300' }],
      },
      { locationEvidence: 'jsonld' },
    );
    expect(swiss.locationMismatch).toBe(false);
  });

  // Issue #7772: the published value is the Italian exonym on the Italian
  // site, the page that carries the address is German or French, so comparing
  // the raw normalised strings left an entire language region falsely red.
  it('corroborates an Italian published name against the German postal address', () => {
    const result = compareSourceDetail(
      {
        addressLocality: 'Zurigo',
        sourceLang: 'de',
        description: 'Wir suchen eine Fachperson fuer unsere Filiale. '.repeat(10),
      },
      {
        title: 'Verkaufsberater*in',
        location: 'Wädenswil, Wädenswil',
        description: 'Arbeitsort: Reckenholzstrasse 191, 8046 Zürich. '
          + 'Wir suchen eine Fachperson fuer unsere Filiale. '.repeat(10),
      },
      { locationEvidence: 'jsonld' },
    );

    expect(result.locationMismatch).toBe(false);
    expect(result.locationAuthority).toBe('source-corroborated');
  });

  it('corroborates an Italian published name against the French postal address', () => {
    const result = compareSourceDetail(
      {
        addressLocality: 'Ginevra',
        sourceLang: 'fr',
        description: 'Nous cherchons une personne pour notre succursale. '.repeat(10),
      },
      {
        title: 'Conseiller*ère de vente',
        location: 'Lausanne, Vaud',
        description: 'Lieu de travail: Rue du Stand 3, 1204 Genève. '
          + 'Nous cherchons une personne pour notre succursale. '.repeat(10),
      },
      { locationEvidence: 'jsonld' },
    );

    expect(result.locationMismatch).toBe(false);
    expect(result.locationAuthority).toBe('source-corroborated');
  });

  it('keeps the mismatch when the postal address names another locality', () => {
    const result = compareSourceDetail(
      {
        addressLocality: 'Zurigo',
        sourceLang: 'de',
        description: 'Wir suchen eine Fachperson fuer unsere Filiale. '.repeat(10),
      },
      {
        title: 'Verkaufsberater*in',
        location: 'Winterthur, Winterthur',
        description: 'Arbeitsort: Technikumstrasse 9, 8400 Winterthur. '
          + 'Wir suchen eine Fachperson fuer unsere Filiale. '.repeat(10),
      },
      { locationEvidence: 'jsonld' },
    );

    expect(result.locationMismatch).toBe(true);
    expect(result.locationAuthority).toBe('source-detail');
  });

  it('matches a detail office against another advertised office on a multi-location posting', () => {
    const result = compareSourceDetail(
      {
        addressLocality: 'Zurich | Lausanne',
        sourceLang: 'en',
        description: 'Complete enterprise sales role. '.repeat(20),
      },
      {
        location: 'Lausanne, Vaud',
        description: 'Complete enterprise sales role. '.repeat(20),
      },
      { locationEvidence: 'jsonld', crawlerKey: 'mistral-ai' },
    );

    expect(result.locationMismatch).toBe(false);
    expect(result.locationInconclusive).toBe(false);
  });

  it('keeps the mismatch when the page names the canton without postal geography', () => {
    const result = compareSourceDetail(
      {
        addressLocality: 'Bern',
        sourceLang: 'de',
        description: 'Wir suchen eine Fachperson fuer unsere Filiale. '.repeat(10),
      },
      {
        title: 'Verkaufsberater*in',
        location: 'Dietikon, Dietikon',
        description: 'Standorte im Kanton Bern und weiteren Kantonen. '
          + 'Wir suchen eine Fachperson fuer unsere Filiale. '.repeat(10),
      },
      { locationEvidence: 'jsonld' },
    );

    expect(result.locationMismatch).toBe(true);
    expect(result.locationAuthority).toBe('source-detail');
  });

  it('never corroborates against rendered job-scoped location markup', () => {
    const result = compareSourceDetail(
      {
        addressLocality: 'Lugano',
        sourceLang: 'de',
        description: 'Unser Standort Lugano sucht Verstärkung. '.repeat(10),
      },
      {
        title: 'Polymechaniker*in',
        location: 'Zug',
        description: 'Unser Standort Lugano sucht Verstärkung. '.repeat(10),
      },
      { locationEvidence: 'strong-markup' },
    );

    expect(result.locationMismatch).toBe(true);
    expect(result.locationAuthority).toBe('source-detail');
  });

  it('flags a wrong published location and a thin published description', () => {
    const result = compareSourceDetail(
      { location: 'Lugano', sourceLang: 'de', description: 'Polymechaniker in Lugano' },
      { location: 'Pfäffikon, Zürich', description: 'Aufgaben Installation, Inbetriebnahme und Wartung von Maschinen. '.repeat(5) },
      { locationEvidence: 'jsonld' },
    );
    expect(result.locationMismatch).toBe(true);
    expect(result.locationInconclusive).toBe(false);
    expect(result.descriptionMismatch).toBe(true);
  });

  it('selects a generic content_overflow main column instead of a contact sidebar', () => {
    const html = fs.readFileSync(
      path.join(process.cwd(), 'tests/fixtures/lhm-luzerner-hohenklinik-montana/detail-koch.html'),
      'utf8',
    );
    const detail = extractDetailFields(
      html,
      'https://www.lhm.ch/de/allgemein/jobs/koch--koechin-efz',
      { recordUrl: 'https://www.lhm.ch/de/allgemein/jobs/koch--koechin-efz' },
    );
    expect(detail.description.startsWith('Zur Ergänzung unseres Teams')).toBe(true);
    expect(detail.description).toContain('Aufgabenbereich');
    expect(detail.description).not.toMatch(/Leiterin Hotellerie|Leiterin Personal|Sie sind hier/);
    expect(detail.description.length).toBeGreaterThan(1000);
  });

  it('compares a published locale against the matching substantive block of an explicitly separated source', () => {
    const fr = 'Nous cherchons une personne autonome pour contribuer aux contenus numériques et aux projets de communication. '.repeat(12);
    const de = 'Wir suchen eine selbstständige Person für digitale Inhalte und Kommunikationsprojekte an der Hochschule. '.repeat(12);
    const result = compareSourceDetail(
      { location: 'Sion', sourceLang: 'fr', description: fr },
      { location: 'Sion', description: `Titre bilingue *** ${fr} *** ${de}` },
      { locationEvidence: 'generic' },
    );
    expect(result.descriptionMismatch).toBe(false);
    expect(result.sourceDescriptionLength).toBeLessThan(fr.length * 1.15);
  });

  describe('description overlap is containment of the shorter text (issue 5253)', () => {
    // microsoft 1970393557002627 on run 36528331656: the JSON-LD holds only the
    // bullets (1 791 chars), the published body is the whole JD (6 140 chars).
    const bullets = 'Design, build and operate large scale distributed services on Azure infrastructure. Partner with product teams to define reliability objectives, capacity models and incident response. Mentor engineers through design reviews, code reviews and on-call rotations. ';
    const overview = 'Overview: Microsoft Cloud Operations brings together engineers who keep the platform running for customers in every region, with a strong culture of learning, inclusion and ownership across teams and geographies. ';
    const qualifications = 'Qualifications: Bachelor degree in computer science or related field with several years of professional experience in software engineering, strong communication skills and experience with cloud platforms. ';
    const observation = (published: string, source: string) => compareSourceDetail(
      { location: 'Zürich', sourceLang: 'en', description: published },
      { location: 'Zürich', description: source },
      { locationEvidence: 'jsonld' },
    );

    it('accepts a published body that carries the whole, shorter source and more', () => {
      const result = observation(`${overview}${bullets}${qualifications}`.repeat(2), bullets.repeat(2));
      expect(result.descriptionMismatch).toBe(false);
      expect(result.overlapRatio).toBe(1);
    });

    it('keeps an unrelated published body a mismatch, whichever side is longer', () => {
      const unrelatedShort = 'Wir suchen eine Pflegefachperson für unsere Bettenstation mit Freude an interprofessioneller Zusammenarbeit, Belastbarkeit und Flexibilität in Nacht- und Wochenenddiensten. ';
      expect(observation(unrelatedShort.repeat(6), bullets.repeat(2)).descriptionMismatch).toBe(true);
      expect(observation(unrelatedShort.repeat(4), `${overview}${bullets}${qualifications}`.repeat(2)).descriptionMismatch).toBe(true);
    });

    it('keeps a published fragment of a longer source a mismatch through the 45 % length rule', () => {
      const result = observation(bullets, `${overview}${bullets}${qualifications}`.repeat(2));
      expect(result.overlapRatio).toBe(1);
      expect(result.publishedDescriptionLength).toBeLessThan(result.sourceDescriptionLength * 0.45);
      expect(result.descriptionMismatch).toBe(true);
    });

    it('replays an observation sealed before sourceWordCount with the published denominator it was sealed with', () => {
      const sealed = {
        location: { checked: true, matchesPublished: true, inconclusive: false, evidence: 'jsonld', authority: 'source-detail' },
        description: { publishedDescriptionLength: 6140, sourceDescriptionLength: 1791, publishedWordCount: 366, overlapWordCount: 111 },
      };
      expect(classifySourceDetailObservation(sealed)).toMatchObject({ descriptionMismatch: true, overlapRatio: 0.3 });
      expect(classifySourceDetailObservation({
        ...sealed,
        description: { ...sealed.description, sourceWordCount: 111 },
      })).toMatchObject({ descriptionMismatch: false, overlapRatio: 1 });
      expect(() => classifySourceDetailObservation({
        ...sealed,
        description: { ...sealed.description, sourceWordCount: 100 },
      })).toThrow(/exceeds the source word set/);
    });
  });

  it('does not flag a sufficiently faithful source description', () => {
    const description = 'Installation, Inbetriebnahme und Wartung von Maschinen. '.repeat(8);
    const result = compareSourceDetail(
      { location: 'Pfäffikon', sourceLang: 'de', description },
      { location: 'Pfäffikon, Zürich', description },
    );
    expect(result.locationMismatch).toBe(false);
    expect(result.descriptionMismatch).toBe(false);
  });

  it('captures one privacy-safe immutable observation from the existing fetch and replays it', async () => {
    const body = [
      '<script type="application/ld+json">',
      '{"@type":"JobPosting","title":"Role","jobLocation":{"address":{"addressLocality":"Zürich"}},',
      '"description":"Ausführliche Stellenbeschreibung mit Aufgaben und Anforderungen."}',
      '</script>',
    ].join('');
    const provenance = {
      repoHeadSha: 'a'.repeat(40),
      datasetLastCommit: { sha: 'b'.repeat(40), committedAt: '2026-09-01T15:59:18Z' },
    };
    const versions = getSourceDetailImplementationVersions();
    let fetches = 0;
    const [result] = await checkSourceDetailsBatch([{
      crawlerKey: 'helsana',
      url: 'https://example.test/job?signed=private-value',
      job: { location: 'Lugano', description: 'Ausführliche Stellenbeschreibung mit Aufgaben und Anforderungen.' },
    }], 1, {
      fetchPage: async (url: string) => {
        fetches++;
        return { ok: true, status: 200, url, body, host: 'example.test' };
      },
      evidenceContext: { provenance, versions },
    });

    expect(fetches).toBe(1);
    expect(versions.extractor).toMatch(/^[a-f0-9]{64}$/);
    expect(versions.normalizer).toMatch(/^[a-f0-9]{64}$/);
    expect(result.sourceDetailEvidence).toMatchObject({
      crawlerKey: 'helsana',
      provenance: { repoHeadSha: provenance.repoHeadSha, datasetCommitSha: provenance.datasetLastCommit.sha },
      versions,
    });
    const serialized = JSON.stringify(result.sourceDetailEvidence);
    expect(serialized).not.toContain(body);
    expect(serialized).not.toContain('signed=private-value');
    expect(serialized).not.toContain('Ausführliche Stellenbeschreibung');
    expect(replaySourceDetailEvidence(result.sourceDetailEvidence, { provenance, versions })).toMatchObject({
      crawlerKey: 'helsana',
      replayed: true,
      locationMismatch: true,
      evidenceProvenance: { repoHeadSha: provenance.repoHeadSha, datasetCommitSha: provenance.datasetLastCommit.sha },
    });

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parser-quality-evidence-'));
    const outPath = path.join(dir, 'report.json');
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const evidenceContext = {
        provenance,
        versions,
        requestedCount: 1,
        requestedSamples: [{ crawlerKey: 'helsana', url: 'https://example.test/job?signed=private-value' }],
      };
      const evidenceBundle = createSourceDetailEvidenceBundle([result], evidenceContext);
      const report = { helsana: { total: 1, issues: [], severity: 'OK' } };
      const sourceDetailSummary = applySourceDetailResults(report, [result], 1);
      report.helsana.severity = sourceDetailSeverity(report.helsana) || report.helsana.severity;
      finishAudit(report, {
        outPath,
        provenance,
        sourceDetailChecksEnabled: true,
        sourceDetailSummary,
        sourceDetailEvidence: evidenceBundle,
      });
      const persisted = JSON.parse(fs.readFileSync(outPath, 'utf8'));
      expect(persisted.sourceDetailEvidence).toEqual(evidenceBundle);
      expect(JSON.stringify(persisted)).not.toContain('signed=private-value');
      expect(persisted.crawlers.helsana.severity).toBe('CRITICAL');
      expect(replaySourceDetailEvidenceBundle(evidenceBundle, evidenceContext)).toHaveLength(1);
    } finally {
      consoleSpy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('binds the bundle to the complete ordered request set and rejects omissions, additions and duplicates', () => {
    const provenance = {
      repoHeadSha: 'a'.repeat(40),
      datasetLastCommit: { sha: 'b'.repeat(40), committedAt: null },
    };
    const versions = { extractor: 'extractor-v1', normalizer: 'normalizer-v1' };
    const requestedSamples = [
      { crawlerKey: 'one', url: 'https://example.test/one' },
      { crawlerKey: 'two', url: 'https://example.test/two' },
    ];
    const context = { provenance, versions, requestedCount: 2, requestedSamples };
    const results = requestedSamples.map((sample) => ({ ...sample, fetchFailed: true, status: 429 }));
    const bundle = createSourceDetailEvidenceBundle(results, context);

    expect(bundle).toMatchObject({ requestedCount: 2, replayableCount: 0 });
    expect(replaySourceDetailEvidenceBundle(bundle, context)).toEqual([
      expect.objectContaining({ crawlerKey: 'one', fetchFailed: true, status: 429 }),
      expect.objectContaining({ crawlerKey: 'two', fetchFailed: true, status: 429 }),
    ]);
    expect(() => createSourceDetailEvidenceBundle([], context)).toThrow(/results are required/);
    expect(() => createSourceDetailEvidenceBundle(results.slice(0, 1), context)).toThrow(/count/);
    expect(() => createSourceDetailEvidenceBundle([...results, results[0]], context)).toThrow(/count/);
    expect(() => createSourceDetailEvidenceBundle([results[0], results[0]], context)).toThrow(/duplicate/);
    expect(() => createSourceDetailEvidenceBundle([
      { ...results[0], processingFailed: true },
      results[1],
    ], context)).toThrow(/exactly one outcome/);
    expect(() => createSourceDetailEvidenceBundle([
      results[0],
      { ...results[1], url: 'https://example.test/replacement' },
    ], context)).toThrow(/identity/);
    expect(() => createSourceDetailEvidenceBundle(results, {
      ...context,
      requestedSamples: [requestedSamples[0], requestedSamples[0]],
    })).toThrow(/duplicate/);
  });

  it('orchestrates an enabled empty source-detail audit into a serialized CRITICAL failure', async () => {
    const provenance = {
      repoHeadSha: 'a'.repeat(40),
      datasetLastCommit: { sha: 'b'.repeat(40), committedAt: null },
    };
    const versions = { extractor: 'extractor-v1', normalizer: 'normalizer-v1' };
    const checkBatch = vi.fn(async () => []);
    const report: Record<string, Entry> = {};
    const { sourceDetailSummary, sourceDetailEvidence } = await runSourceDetailChecks(
      report,
      [],
      { provenance, versions, checkBatch },
    );

    expect(checkBatch).toHaveBeenCalledWith([], 3, {
      evidenceContext: {
        provenance,
        versions,
        requestedCount: 0,
        requestedSamples: [],
      },
    });
    expect(sourceDetailSummary).toMatchObject({
      requested: 0,
      fetched: 0,
      fetchFailed: 0,
      processingFailed: 0,
    });
    expect(sourceDetailEvidence).toMatchObject({
      format: SOURCE_DETAIL_EVIDENCE_FAILURE_FORMAT,
      status: 'invalid',
      requestedCount: 0,
      errorCode: 'missing-evidence',
    });
    expect(report['source-detail-evidence']).toMatchObject({ severity: 'CRITICAL' });

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parser-quality-empty-source-detail-'));
    const outPath = path.join(dir, 'report.json');
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(finishAudit(report, {
        strict: true,
        outPath,
        provenance,
        sourceDetailChecksEnabled: true,
        sourceDetailSummary,
        sourceDetailEvidence,
      })).toBe(1);
      expect(JSON.parse(fs.readFileSync(outPath, 'utf8'))).toMatchObject({
        sourceDetailChecksEnabled: true,
        sourceDetailSummary: { requested: 0 },
        sourceDetailEvidence: { status: 'invalid', errorCode: 'missing-evidence' },
        crawlers: { 'source-detail-evidence': { severity: 'CRITICAL' } },
        summary: { critical: 1 },
      });
    } finally {
      consoleSpy.mockRestore();
      errorSpy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('versions exactly the static import closure of the extractor entry points', () => {
    // A hand-kept list drifted: extract.mjs started importing job-url-host,
    // job-posting-date and source-posting-date, and a change to any of them
    // left the fingerprint — and every sealed replay — as it was. The list is
    // now held to the closure the entry points really import, both ways: a
    // module missing from it is an extractor change the fingerprint cannot
    // see, a module only in it is a stale input nobody reads.
    const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
    expect(SOURCE_DETAIL_EXTRACTOR_ENTRYPOINTS).toContain('scripts/lib/prospector/extract.mjs');
    const closure = new Set(SOURCE_DETAIL_EXTRACTOR_ENTRYPOINTS
      .flatMap((entrypoint) => collectRelativeImportClosure(repoRoot, entrypoint)));
    const listed = new Set(SOURCE_DETAIL_EXTRACTOR_VERSION_FILES);

    expect(listed.size, 'duplicate fingerprint input').toBe(SOURCE_DETAIL_EXTRACTOR_VERSION_FILES.length);
    expect([...closure].filter((input) => !listed.has(input)).sort(), 'imported by the extractor, absent from its fingerprint')
      .toEqual([]);
    expect([...listed].filter((input) => !closure.has(input)).sort(), 'fingerprinted, imported by no extractor entry point')
      .toEqual([]);
  });

  it('changes each implementation fingerprint when any real closure input changes', () => {
    const readFixture = (changedPath = '') => (absolutePath: string) => {
      const relativePath = path.relative(process.cwd(), absolutePath);
      return Buffer.from(`${relativePath}:${relativePath === changedPath ? 'changed' : 'base'}`);
    };
    const baseline = getSourceDetailImplementationVersions({ readFile: readFixture() });

    expect(SOURCE_DETAIL_NORMALIZER_VERSION_FILES).toEqual([
      'scripts/audit-parser-quality.mjs',
      'scripts/lib/parser-quality-source-detail-replay.mjs',
      'scripts/lib/stable-stringify.mjs',
      'scripts/lib/target-swiss-locations.mjs',
      'data/canton-municipalities.json',
      'data/swiss-locality-postal-codes.json',
    ]);
    // The BFS municipality snapshot and its reader are inputs of BOTH closures:
    // the extractor resolves the source geography with them and, since the
    // location predicate resolves both sides against the same list, so does the
    // normalizer. A shared input must move both fingerprints; an exclusive one
    // must move only its own.
    const shared = SOURCE_DETAIL_EXTRACTOR_VERSION_FILES
      .filter((input) => SOURCE_DETAIL_NORMALIZER_VERSION_FILES.includes(input));
    expect(shared).toEqual([
      'scripts/lib/target-swiss-locations.mjs',
      'data/canton-municipalities.json',
      'data/swiss-locality-postal-codes.json',
    ]);
    for (const input of SOURCE_DETAIL_EXTRACTOR_VERSION_FILES) {
      const changed = getSourceDetailImplementationVersions({ readFile: readFixture(input) });
      expect(changed.extractor, input).not.toBe(baseline.extractor);
      if (shared.includes(input)) expect(changed.normalizer, input).not.toBe(baseline.normalizer);
      else expect(changed.normalizer, input).toBe(baseline.normalizer);
    }
    for (const input of SOURCE_DETAIL_NORMALIZER_VERSION_FILES) {
      const changed = getSourceDetailImplementationVersions({ readFile: readFixture(input) });
      expect(changed.normalizer, input).not.toBe(baseline.normalizer);
      if (shared.includes(input)) expect(changed.extractor, input).not.toBe(baseline.extractor);
      else expect(changed.extractor, input).toBe(baseline.extractor);
    }
  });

  it('fails closed for missing, tampered, provenance-mismatched or version-mismatched evidence', () => {
    const provenance = {
      repoHeadSha: 'a'.repeat(40),
      datasetLastCommit: { sha: 'b'.repeat(40), committedAt: null },
    };
    const versions = { extractor: 'extractor-fixture-v1', normalizer: 'normalizer-fixture-v1' };
    const comparison = compareSourceDetail(
      { location: 'Lugano', description: 'Descrizione completa '.repeat(20) },
      { location: 'Zürich', description: 'Descrizione completa '.repeat(20) },
      { locationEvidence: 'jsonld' },
    );
    const valid = createSourceDetailEvidence({
      crawlerKey: 'ardian',
      sourceUrl: 'https://example.test/ardian',
      body: '<main>source detail fixture</main>',
      observation: comparison.replayObservation,
      provenance,
      versions,
    });
    const tampered = { ...valid, bodySha256: '0'.repeat(64) };
    const wrongProvenance = {
      provenance: { ...provenance, datasetLastCommit: { ...provenance.datasetLastCommit, sha: 'c'.repeat(40) } },
      versions,
    };
    const wrongVersion = { provenance, versions: { ...versions, normalizer: 'normalizer-fixture-v2' } };
    const bundleContext = {
      provenance,
      versions,
      requestedCount: 1,
      requestedSamples: [{ crawlerKey: 'ardian', url: 'https://example.test/ardian' }],
    };
    const validResult = {
      crawlerKey: 'ardian',
      url: 'https://example.test/ardian',
      sourceDetailEvidence: valid,
    };
    const bundle = createSourceDetailEvidenceBundle([validResult], bundleContext);
    const missingMember = { ...bundle, samples: [] };
    const tamperedBundle = { ...bundle, samplesSha256: '0'.repeat(64) };

    expect(() => replaySourceDetailEvidence(null, { provenance, versions })).toThrow(/evidence is required/);
    expect(() => replaySourceDetailEvidence(tampered, { provenance, versions })).toThrow(/digest does not match/);
    expect(() => replaySourceDetailEvidence(valid, wrongProvenance)).toThrow(/commit or dataset/);
    expect(() => replaySourceDetailEvidence(valid, wrongVersion)).toThrow(/version/);
    expect(() => replaySourceDetailEvidenceBundle(null, bundleContext)).toThrow(/bundle is required/);
    expect(() => replaySourceDetailEvidenceBundle(missingMember, bundleContext)).toThrow(/sample count/);
    expect(() => replaySourceDetailEvidenceBundle(tamperedBundle, bundleContext)).toThrow(/digest/);

    const rejected = [
      ...replaySourceDetailEvidenceBatch([null, tampered], { provenance, versions }),
      ...replaySourceDetailEvidenceBatch([valid], wrongProvenance),
      ...replaySourceDetailEvidenceBatch([valid], wrongVersion),
      ...replaySourceDetailEvidenceBundleAsResults(null, bundleContext),
      ...replaySourceDetailEvidenceBundleAsResults(missingMember, bundleContext),
      ...replaySourceDetailEvidenceBundleAsResults(tamperedBundle, bundleContext),
    ];
    const report: Record<string, Entry> = {};
    for (const result of rejected) {
      if (!report[result.crawlerKey]) report[result.crawlerKey] = { total: 1, issues: [], severity: 'OK' };
    }
    applySourceDetailResults(report, rejected, rejected.length);
    expect(rejected.every((result) => result.processingFailed)).toBe(true);
    expect(Object.values(report).every((entry) => entry.severity === 'CRITICAL')).toBe(true);
    expect(JSON.stringify(rejected)).not.toMatch(/private-value|source detail fixture/);
  });

  it('finalizes tampered or version-mismatched live evidence as an invalid CRITICAL artifact', () => {
    const provenance = {
      repoHeadSha: 'a'.repeat(40),
      datasetLastCommit: { sha: 'b'.repeat(40), committedAt: null },
    };
    const versions = { extractor: 'extractor-v1', normalizer: 'normalizer-v1' };
    const requestedSamples = [{ crawlerKey: 'medbase', url: 'https://example.test/medbase' }];
    const comparison = compareSourceDetail(
      { location: 'Lugano', description: 'Descrizione completa '.repeat(20) },
      { location: 'Zürich', description: 'Descrizione completa '.repeat(20) },
      { locationEvidence: 'jsonld' },
    );
    const valid = createSourceDetailEvidence({
      crawlerKey: 'medbase',
      sourceUrl: requestedSamples[0].url,
      body: '<main>source detail fixture</main>',
      observation: comparison.replayObservation,
      provenance,
      versions,
    });
    const cases = [
      {
        result: { ...requestedSamples[0], sourceDetailEvidence: { ...valid, bodySha256: '0'.repeat(64) } },
        context: { provenance, versions, requestedCount: 1, requestedSamples },
        errorCode: 'tampered-evidence',
      },
      {
        result: { ...requestedSamples[0], sourceDetailEvidence: valid },
        context: {
          provenance,
          versions: { ...versions, normalizer: 'normalizer-v2' },
          requestedCount: 1,
          requestedSamples,
        },
        errorCode: 'version-mismatch',
      },
    ];

    for (const testCase of cases) {
      const report: Record<string, Entry> = {
        medbase: { total: 1, issues: [], severity: 'OK' },
      };
      const evidenceBundle = finalizeSourceDetailEvidence(report, [testCase.result], testCase.context);
      expect(evidenceBundle).toMatchObject({
        format: SOURCE_DETAIL_EVIDENCE_FAILURE_FORMAT,
        status: 'invalid',
        requestedCount: 1,
        errorCode: testCase.errorCode,
      });
      expect(report.medbase).toMatchObject({ severity: 'CRITICAL' });
      expect(replaySourceDetailEvidenceBundleAsResults(evidenceBundle, testCase.context)[0])
        .toMatchObject({ processingFailed: true });
    }
  });

  it('serializes missing live provenance as a fail-closed report instead of aborting before the writer', async () => {
    const evidenceContext = {
      provenance: { repoHeadSha: null, datasetLastCommit: { sha: null, committedAt: null } },
      versions: { extractor: 'extractor-v1', normalizer: 'normalizer-v1' },
      requestedCount: 1,
      requestedSamples: [{ crawlerKey: 'swiss-life', url: 'https://example.test/job' }],
    };
    const [result] = await checkSourceDetailsBatch([{
      crawlerKey: 'swiss-life',
      url: 'https://example.test/job',
      job: { location: 'Sion', description: 'Descrizione completa '.repeat(20) },
    }], 1, {
      fetchPage: async (url: string) => ({
        ok: true,
        status: 200,
        url,
        body: '<div class="job-detail-location">Zürich</div>',
        host: 'example.test',
      }),
      evidenceContext,
    });

    expect(result).toMatchObject({ crawlerKey: 'swiss-life', processingFailed: true });
    expect(result.sourceDetailEvidence).toBeUndefined();

    const report = { 'swiss-life': { total: 1, issues: [], severity: 'OK' as const } };
    const summary = applySourceDetailResults(report, [result], 1);
    const evidenceBundle = finalizeSourceDetailEvidence(report, [result], evidenceContext);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parser-quality-missing-provenance-'));
    const outPath = path.join(dir, 'report.json');
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(evidenceBundle).toMatchObject({
        format: SOURCE_DETAIL_EVIDENCE_FAILURE_FORMAT,
        status: 'invalid',
        requestedCount: 1,
        errorCode: 'invalid-provenance',
      });
      expect(finishAudit(report, {
        strict: true,
        outPath,
        sourceDetailChecksEnabled: true,
        sourceDetailSummary: summary,
        sourceDetailEvidence: evidenceBundle,
      })).toBe(1);
      const persisted = JSON.parse(fs.readFileSync(outPath, 'utf8'));
      expect(persisted.sourceDetailEvidence).toEqual(evidenceBundle);
      expect(persisted.crawlers['swiss-life']).toMatchObject({ severity: 'CRITICAL' });
      expect(replaySourceDetailEvidenceBundleAsResults(evidenceBundle, evidenceContext)[0])
        .toMatchObject({ processingFailed: true });
    } finally {
      consoleSpy.mockRestore();
      errorSpy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a THROWN policy or robots refusal keeps its own cause instead of «unreachable»', async () => {
    // #7536 follow-up: the `catch` branch carried only `transportError`, so a
    // fetcher that THROWS a public-fetch-policy error — our own bug, a
    // non-public URL emitted by a crawler — collapsed to `transport-other`,
    // landed in the `source-unreachable` family and was promoted to a
    // source-level finding, i.e. subtracted from the number --strict watches.
    const items = [
      { crawlerKey: 'our-url-bug', url: 'https://example.test/policy/1', job: { location: 'Lugano' } },
      { crawlerKey: 'our-url-bug', url: 'https://example.test/policy/2', job: { location: 'Lugano' } },
      { crawlerKey: 'robots-says-no', url: 'https://example.test/robots/1', job: { location: 'Lugano' } },
      { crawlerKey: 'robots-says-no', url: 'https://example.test/robots/2', job: { location: 'Lugano' } },
    ];
    const results = await checkSourceDetailsBatch(items, 2, {
      fetchPage: async (url: string) => {
        // Undici hides the real error one `.cause` link down: both must be
        // recognised through the wrapper, not on the surface.
        if (url.includes('/policy/')) {
          throw new TypeError('fetch failed', {
            cause: Object.assign(new Error('unsafe prospector target'), { code: 'ERR_PUBLIC_FETCH_POLICY' }),
          });
        }
        throw new TypeError('fetch failed', {
          cause: Object.assign(new Error(`robots.txt disallows prospector URL: ${url}`), { name: 'RobotsDeniedError' }),
        });
      },
    });

    expect(results.map((r: any) => [r.policyBlocked, r.blockedByRobots])).toEqual([
      [true, undefined], [true, undefined], [undefined, true], [undefined, true],
    ]);

    const report = {
      'our-url-bug': { total: 2, issues: [], severity: 'OK' },
      'robots-says-no': { total: 2, issues: [], severity: 'OK' },
    };
    const summary = applySourceDetailResults(report, results, items.length);
    expect(summary.fetchFailureCauses).toEqual({ 'blocked-by-policy': 2, 'blocked-by-robots': 2 });
    // Only the source's own «no» is promoted; ours stays unexplained.
    expect(Object.keys(summary.sourceLevelFailures.sources)).toEqual(['robots-says-no']);
    expect(summary.unexplainedFetchFailures).toBe(2);
  });

  it('accounts for worker exceptions separately from network failures and makes strict fail', async () => {
    const items = [
      { crawlerKey: 'fixture', url: 'https://example.test/network', job: { location: 'Lugano' } },
      { crawlerKey: 'fixture', url: 'https://example.test/processing', job: { location: 'Lugano' } },
    ];
    const results = await checkSourceDetailsBatch(items, 2, {
      fetchPage: async (url: string) => {
        if (url.endsWith('/network')) throw new TypeError('network unavailable');
        return { ok: true, status: 200, url, body: '<main>fixture</main>', host: 'example.test' };
      },
      extractDetail: () => {
        throw new Error('parser exploded at /sensitive/source/file and https://internal.invalid/token');
      },
    });

    expect(results).toHaveLength(items.length);
    expect(results[0]).toMatchObject({ crawlerKey: 'fixture', fetchFailed: true, status: 0 });
    expect(results[0].processingFailed).not.toBe(true);
    expect(results[1]).toMatchObject({ crawlerKey: 'fixture', processingFailed: true });
    expect(results[1].fetchFailed).not.toBe(true);
    expect(results[1].processingError).not.toMatch(/sensitive|internal\.invalid/);

    const report = { fixture: { total: 2, issues: [], severity: 'OK' } };
    const summary = applySourceDetailResults(report, results, items.length);
    expect(summary.requested).toBe(summary.fetched + summary.fetchFailed + summary.processingFailed);
    expect(summary).toMatchObject({ requested: 2, fetched: 0, fetchFailed: 1, processingFailed: 1 });
    expect(report.fixture.severity).toBe('CRITICAL');
    expect(report.fixture.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'parse-error', count: 1, processingFailed: 1 }),
    ]));

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parser-quality-processing-'));
    const outPath = path.join(dir, 'report.json');
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(finishAudit(report, { strict: true, outPath, sourceDetailSummary: summary })).toBe(1);
      expect(JSON.parse(fs.readFileSync(outPath, 'utf8'))).toMatchObject({
        summary: { critical: 1 },
        sourceDetailSummary: { requested: 2, fetchFailed: 1, processingFailed: 1 },
        crawlers: { fixture: { severity: 'CRITICAL' } },
      });
    } finally {
      consoleSpy.mockRestore();
      errorSpy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes the complete JSON report before returning a strict failure', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parser-quality-report-'));
    const outPath = path.join(dir, 'report.json');
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const report = {
        broken: {
          total: 1,
          severity: 'CRITICAL',
          issues: [{ type: 'parse-error', message: 'broken fixture' }],
        },
      };
      const exitCode = finishAudit(report, {
        strict: true,
        outPath,
        provenance: { repoHeadSha: 'fixture', datasetLastCommit: { sha: 'fixture', committedAt: null } },
        urlChecksEnabled: false,
        sourceDetailChecksEnabled: true,
        sourceDetailSummary: {
          requested: 1,
          fetched: 1,
          fetchFailed: 0,
          authoritativeLocationChecks: 1,
          locationMatches: 0,
          locationMismatches: 1,
          inconclusiveLocationObservations: 0,
          descriptionMismatches: 0,
        },
      });

      expect(exitCode).toBe(1);
      expect(JSON.parse(fs.readFileSync(outPath, 'utf8'))).toMatchObject({
        crawlersChecked: 1,
        sourceDetailSummary: { locationMismatches: 1 },
        summary: { critical: 1, warning: 0, ok: 0 },
        crawlers: { broken: { severity: 'CRITICAL' } },
      });
    } finally {
      consoleSpy.mockRestore();
      errorSpy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('source-detail location measurement (issue 5253)', () => {
  const desc = 'Ausführliche Stellenbeschreibung '.repeat(20);
  const compare = (published: string, source: string, url = '') => compareSourceDetail(
    { url, location: published, sourceLang: 'de', description: desc },
    { location: source, description: desc },
    { locationEvidence: 'jsonld', crawlerKey: 'fixture' },
  );

  it('reads the Italian exonym and the hybrid-work suffix as the same locality', () => {
    // helsana: pubblicato `San Gallo`, la fonte scrive `Standort: St. Gallen & Homeoffice`.
    expect(sourceLocationMatches('San Gallo', 'Standort: St. Gallen & Homeoffice')).toBe(true);
    expect(sourceLocationMatches('San Gallo', 'St. Gallen')).toBe(true);
    expect(sourceLocationMatches('Worblaufen', 'Standort: Worblaufen & Homeoffice')).toBe(true);
    // Un altro comune resta una contraddizione, e l'alias non riapre il
    // contenimento revertito (`Fribourg` ⊄ `Freiburg im Breisgau`).
    expect(sourceLocationMatches('Zurigo', 'Standort: Worblaufen & Homeoffice')).toBe(false);
    expect(sourceLocationMatches('San Gallo', 'Wil SG')).toBe(false);
    expect(sourceLocationMatches('Fribourg', 'Freiburg im Breisgau')).toBe(false);
  });

  it('treats a bare "Remote" source as inconclusive but keeps a foreign remote as a contradiction', () => {
    const swissRemote = compare('Zürich', 'Switzerland, Remote');
    expect(swissRemote.locationMismatch).toBe(false);
    expect(swissRemote.locationInconclusive).toBe(true);
    expect(compare('Zürich', 'Germany, Remote').locationMismatch).toBe(true);
  });

  it('does not let a canton-only source contradict a commune of that canton', () => {
    // capri-holdings: Workday dice solo `Graubünden`, la vacancy è lo store di Landquart.
    const sameCanton = compare('Landquart', 'Graubünden');
    expect(sameCanton.locationMismatch).toBe(false);
    expect(sameCanton.locationInconclusive).toBe(true);
    expect(compare('Zürich', 'Graubünden').locationMismatch).toBe(true);
    // Il caso inverso — pubblicare il cantone al posto del comune — resta un difetto.
    expect(compare('Graubunden', 'Seewis').locationMismatch).toBe(true);
  });

  it('reads the Workday primary location from the vacancy URL against a requisition-org JSON-LD', () => {
    const medtronic = 'https://medtronic.wd1.myworkdayjobs.com/en-US/MedtronicCareers/job/Luzern-Luzern-Switzerland/Sales-Representative-Endoscopy--m-w-d-_R70257-1';
    expect(workdayPrimaryLocationFromUrl(medtronic)).toBe('Luzern Luzern Switzerland');
    expect(workdayPrimaryLocationFromUrl('https://medtronic.wd1.myworkdayjobs.com/en-US/MedtronicCareers/job/Only-Slug')).toBe('');
    expect(workdayPrimaryLocationFromUrl('https://jobs.example.ch/job/Luzern/Sales_R1')).toBe('');
    const luzern = compare('Luzern', 'CHE-BE Bern', medtronic);
    expect(luzern.locationMismatch).toBe(false);
    expect(luzern.locationAuthority).toBe('source-corroborated');
    // L'HQ di ripiego non è il luogo primario: resta una contraddizione.
    expect(compare('Tolochenaz', 'CHE-BE Bern', medtronic).locationMismatch).toBe(true);
    const swissLife = 'https://swisslife.wd3.myworkdayjobs.com/en-US/Swiss_Life_Career_Site/job/Buchs-SG/Sales-Support--w-m-d--40----60--Generalagentur-Glarus-Rheintal_R10449-1';
    expect(compare('Buchs SG', 'GA Glarus-Rheintal', swissLife).locationMismatch).toBe(false);
    expect(compare('St. Gallen', 'GA Glarus-Rheintal', swissLife).locationMismatch).toBe(true);
  });

  it('reads the location field of the line under the vacancy title against a tenant-seat JSON-LD', async () => {
    // jobs.sbb.ch: JSON-LD con la sede SBB (Hilfikerstrasse 1, 3000 Bern) per
    // ogni vacancy; la località è il primo campo della riga sotto l'H1, che il
    // sito ripete anche nell'header sticky.
    const sbb = `<html><head><script type="application/ld+json">{"@context":"https://schema.org","@type":"JobPosting",
      "title":"Quereinstieg Rangierspezialist:in","description":"${desc}",
      "jobLocation":{"@type":"Place","address":{"@type":"PostalAddress","addressLocality":"Bern","addressRegion":"Bern","streetAddress":"Hilfikerstrasse 1","postalCode":"3000","addressCountry":"Schweiz"}}}</script></head>
      <body><header><div class="sticky-header"><h1>Quereinstieg Rangierspezialist:in</h1><div id="social-stickyheader"><div>Share</div></div></div></header>
      <div id="titel-box"><h1><span>Quereinstieg Rangierspezialist:in</span></h1>
      <div id="subtitel"> Zürich, 01.05.2027, 60-100% </div></div></body></html>`;
    // jobs.livit.ch: JSON-LD con la sede Livit a Zürich, località nell'<h2> sotto l'H1.
    const livit = `<html><head><script type="application/ld+json">{"@context":"https://schema.org","@type":"JobPosting",
      "title":"Gérant/e d'immeubles","description":"${desc}",
      "jobLocation":{"@type":"Place","address":{"@type":"PostalAddress","addressLocality":"Zürich","addressRegion":"Zürich","streetAddress":"Altstetterstrasse 124","postalCode":"8048"}}}</script></head>
      <body><h1 id="stellenTitel"><span class="extraTitle">Superjobs</span><br>Gérant/e d'immeubles</h1>
      <h2 class="ortHeader"> Gérance <br> Genève | <span>Taux d&#39;occupation: 100%</span></h2></body></html>`;
    const run = async (body: string, published: string) => {
      const url = 'https://jobs.example.ch/offene-stellen/x/2dffeba3';
      const [result] = await checkSourceDetailsBatch(
        [{ url, crawlerKey: 'fixture', job: { url, location: published, description: desc } }],
        1,
        { fetchPage: async () => ({ ok: true, status: 200, body, url, host: 'jobs.example.ch' }) },
      );
      return result;
    };
    expect((await run(sbb, 'Zürich')).locationMismatch).toBe(false);
    expect((await run(sbb, 'Winterthur')).locationMismatch).toBe(true);
    expect((await run(livit, 'Genève')).locationMismatch).toBe(false);
    expect((await run(livit, 'Lausanne')).locationMismatch).toBe(true);
    // Una riga dopo un H1 che non è il titolo della vacancy non è un campo della vacancy.
    expect(vacancyHeadingSublineFields('<h1>Karriere bei uns</h1><p>Zürich, Basel, Bern</p>', 'Chef de Rang')).toEqual([]);
    // Una prosa indipendente subito dopo un H1 non diventa metadata solo
    // perché nomina una città.
    expect(vacancyHeadingSublineFields('<h1>Chef de Rang</h1><div>Work in Zürich.</div>', 'Chef de Rang')).toEqual([]);
    expect(vacancyHeadingSublineFields(
      '<h1>Role</h1><div>Work in Zürich</div><div>Join our team</div>',
      'Role',
    )).toEqual([]);
  });

  // Fixture anonimizzate dal markup reale delle due pagine che il 2026-10-04
  // tenevano rosso lo strict (issue 5253): in entrambe il JSON-LD porta la sede
  // dell'azienda e la pagina stessa dice un'altra cosa.
  const fixtureRun = async (fixture: string, url: string, published: string) => {
    const body = fs.readFileSync(path.join(process.cwd(), 'tests/fixtures/parser-quality', fixture, 'sample-detail.html'), 'utf8');
    const [result] = await checkSourceDetailsBatch(
      [{ url, crawlerKey: 'fixture', job: { url, location: published, addressLocality: published, description: desc } }],
      1,
      { fetchPage: async () => ({ ok: true, status: 200, body, url, host: new URL(url).hostname }) },
    );
    return result;
  };

  it('reads the intro line before the vacancy title against a head-office JSON-LD', async () => {
    // jobs.sbb.ch, template delle società affiliate: JSON-LD con la sede SBB
    // (3000 Bern), riga sotto l'H1 vuota, luogo di lavoro nella frase che
    // precede l'H1 («Steig ein bei uns – in Stansstad –»).
    const url = 'https://jobs.sbb.ch/v2/offene-stellen/fachspezialist-in-umwelt/00000000-0000-4000-8000-000000000001';
    const stansstad = await fixtureRun('sbb-subsidiary-intro', url, 'Stansstad');
    expect(stansstad.locationMismatch).toBe(false);
    expect(stansstad.locationAuthority).toBe('source-internal-conflict');
    // Un comune che la pagina non nomina resta una contraddizione autorevole.
    expect((await fixtureRun('sbb-subsidiary-intro', url, 'Winterthur')).locationMismatch).toBe(true);
    // Il blocco prima di un H1 che non è il titolo della vacancy non è suo.
    expect(vacancyHeadingIntroFields('<p>Arbeiten in Zürich</p><h1>Karriere bei uns</h1>', 'Chef de Rang')).toEqual([]);
    expect(vacancyHeadingIntroFields('<div class="text">Steig ein – in Chur – per sofort.</div><h1>Chef de Rang</h1>', 'Chef de Rang'))
      .toEqual(['Steig ein – in Chur – per sofort.']);
  });

  it('reads a nationwide heading of the vacancy page against an employer-seat JSON-LD', async () => {
    // premiumpflege24: JobPosting con la sede (4553 Subingen, anche nel
    // footer); la pagina dice «Jobs in der ganzen Schweiz» e il crawler
    // pubblica la portata nazionale «Schweiz».
    const url = 'https://premiumpflege24.ch/job-registrierung/';
    const nationwide = await fixtureRun('nationwide-care-application', url, 'Schweiz');
    expect(nationwide.locationMismatch).toBe(false);
    expect(nationwide.locationAuthority).toBe('source-internal-conflict');
    // Una città pubblicata che la pagina non nomina resta una contraddizione.
    expect((await fixtureRun('nationwide-care-application', url, 'Olten')).locationMismatch).toBe(true);
    // Il paese al posto della città, senza una dichiarazione nazionale nel
    // contenuto della vacancy, resta il difetto che il controllo esiste a
    // sollevare: header, nav e footer (logo, elenco delle aree servite) non
    // sono la vacancy.
    const chromeOnly = fs.readFileSync(
      path.join(process.cwd(), 'tests/fixtures/parser-quality/nationwide-care-application/sample-detail.html'),
      'utf8',
    ).replace('Jobs in der ganzen Schweiz', 'Jobs bei uns');
    expect(vacancyNationwideScopeHeadings(chromeOnly)).toEqual([]);
    const [countryFallback] = await checkSourceDetailsBatch(
      [{ url, crawlerKey: 'fixture', job: { url, location: 'Schweiz', addressLocality: 'Schweiz', description: desc } }],
      1,
      { fetchPage: async () => ({ ok: true, status: 200, body: chromeOnly, url, host: 'premiumpflege24.ch' }) },
    );
    expect(countryFallback.locationMismatch).toBe(true);
    expect(vacancyNationwideScopeHeadings('<h2>Postes dans toute la Suisse</h2>')).toEqual(['Postes dans toute la Suisse']);
    expect(vacancyNationwideScopeHeadings('<h2>Lavoro in Svizzera</h2>')).toEqual([]);
  });
});

describe('unexplained source-detail failure ceiling', () => {
  /**
   * The two live runs that stamped the rate, sealed here so the ceiling can
   * never drift back above the band they define (#7630, item 2). Both are
   * posterior to the #7536 merge that introduced the measure; the second is
   * posterior to the #7673 merge, i.e. classified by the code under test.
   */
  const LIVE_MEASUREMENTS = [
    { run: '33997497767', unexplained: 40, requested: 1077, ratePct: 3.714 },
    { run: '34020480797', unexplained: 36, requested: 1077, ratePct: 3.3426 },
  ];

  function gate(ratePct: number): number {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parser-quality-ceiling-'));
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      return finishAudit({ fixture: { total: 1, issues: [], severity: 'OK' } }, {
        strict: true,
        outPath: path.join(dir, 'report.json'),
        sourceDetailChecksEnabled: true,
        sourceDetailSummary: {
          requested: 1077,
          fetched: 958,
          fetchFailed: 119,
          unexplainedFetchFailures: Math.round((ratePct / 100) * 1077),
          unexplainedFetchFailureRatePct: ratePct,
        },
      });
    } finally {
      consoleSpy.mockRestore();
      errorSpy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  it('accepts every rate the live runs actually measured', () => {
    for (const measurement of LIVE_MEASUREMENTS) {
      expect(Number((100 * measurement.unexplained / measurement.requested).toFixed(4)))
        .toBe(measurement.ratePct);
      expect(measurement.ratePct).toBeLessThan(SOURCE_DETAIL_UNEXPLAINED_FAILURE_MAX_PCT);
      expect(gate(measurement.ratePct)).toBe(0);
    }
  });

  it('refuses the band the pre-#7630 ceiling accepted', () => {
    // 4,6 % passed under the 5 % ceiling and fails under this one: without the
    // tightening this expectation is red, which is the whole point of the item.
    expect(SOURCE_DETAIL_UNEXPLAINED_FAILURE_MAX_PCT).toBeLessThan(5);
    expect(gate(4.6)).toBe(1);
    expect(gate(5)).toBe(1);
  });

  it('keeps enough headroom over the worst live run to survive sampling noise', () => {
    // The sampler draws 2 details per crawler out of 1077, so one crawler is
    // worth ~0,19 pp: a ceiling pinned to the measurement would flap.
    const worst = Math.max(...LIVE_MEASUREMENTS.map((m) => m.ratePct));
    const headroomPct = SOURCE_DETAIL_UNEXPLAINED_FAILURE_MAX_PCT - worst;
    expect(headroomPct).toBeGreaterThan(4 * (2 / 1077) * 100);
    expect(headroomPct).toBeLessThan(1);
  });
});

describe('source-detail observation counters (#7714)', () => {
  it('prints the corroborated observations and their share of the authoritative checks', () => {
    const description = 'Die LANDI Wetzikon-Seegräben sucht Verstärkung im Volg-Laden. '.repeat(6);
    const result = compareSourceDetail(
      {
        addressLocality: 'Wetzikon',
        sourceLang: 'de',
        description,
      },
      {
        title: 'Verkäufer*in Volg-Laden 80% - fenaco Genossenschaft',
        location: 'Bern, Bern',
        description,
      },
      { locationEvidence: 'jsonld' },
    );
    expect(result.locationAuthority).toBe('source-corroborated');

    const report = { 'kanton-zuerich': { total: 1, issues: [], severity: 'OK' as const } };
    const summary = applySourceDetailResults(report, [result], 1);
    expect(summary.authoritativeLocationChecks).toBe(1);
    expect(summary.authoritativeLocationChecksByEvidence).toEqual({
      jsonld: 1,
      'strong-markup': 0,
      other: 0,
    });
    expect(summary.sourceCorroboratedLocationObservations).toBe(1);

    // The reader the counter lacked: a pass earned by page corroboration is
    // now visible next to the authoritative checks, so widening the rule
    // shows up in stdout instead of only in the JSON report.
    const lines = formatSourceDetailObservationLines(summary);
    expect(lines.join('\n')).toContain('corroborated by other page evidence: 1/1 (100.0 % of authoritative checks)');
    expect(lines.join('\n')).toContain('evidence: JSON-LD 1, DOM/label 0');
  });

  it('splits authoritative checks by JSON-LD versus DOM/label evidence', () => {
    const report = { fixture: { total: 2, issues: [], severity: 'OK' as const } };
    const base = {
      crawlerKey: 'fixture',
      sourceDescriptionLength: 400,
      publishedDescriptionLength: 400,
      locationChecked: true,
      locationMismatch: false,
      locationAuthority: 'source-detail',
      descriptionMismatch: false,
    };
    const summary = applySourceDetailResults(report, [
      {
        ...base,
        url: 'https://example.test/jsonld',
        sourceLocation: 'Bern',
        publishedLocation: 'Bern',
        locationEvidence: 'jsonld',
        locationEvidenceCounts: {
          beforeGate: { jsonld: 1, 'strong-markup': 0 },
          afterGate: { jsonld: 1, 'strong-markup': 0 },
        },
      },
      {
        ...base,
        url: 'https://example.test/dom',
        sourceLocation: 'Lugano',
        publishedLocation: 'Lugano',
        locationEvidence: 'strong-markup',
        locationEvidenceCounts: {
          beforeGate: { jsonld: 0, 'strong-markup': 1 },
          afterGate: { jsonld: 0, 'strong-markup': 1 },
        },
      },
    ], 2);

    expect(summary.authoritativeLocationChecksByEvidence).toEqual({
      jsonld: 1,
      'strong-markup': 1,
      other: 0,
    });
    expect(summary.locationEvidenceBeforeGateByEvidence).toEqual({
      jsonld: 1,
      'strong-markup': 1,
    });
    expect(summary.locationEvidenceAfterGateByEvidence).toEqual({
      jsonld: 1,
      'strong-markup': 1,
    });
    expect(formatSourceDetailObservationLines(summary)).toContain(
      '  evidence: JSON-LD 1, DOM/label 1',
    );
    expect(formatSourceDetailObservationLines(summary)).toContain(
      '  evidence gate: JSON-LD 1→1, DOM/label 1→1',
    );
  });

  it('keeps circular corroboration visible as an inconclusive observation', () => {
    const report = { fixture: { total: 1, issues: [], severity: 'OK' as const } };
    const summary = applySourceDetailResults(report, [{
      crawlerKey: 'fixture',
      url: 'https://example.test/fixture',
      sourceLocation: 'Bern',
      publishedLocation: 'Lugano',
      locationChecked: false,
      locationInconclusive: true,
      locationAuthority: 'circular',
      locationEvidence: 'jsonld',
      sourceDescriptionLength: 400,
      publishedDescriptionLength: 400,
      descriptionMismatch: false,
    }], 1);

    expect(summary).toMatchObject({
      inconclusiveLocationObservations: 1,
      circularCorroborationObservations: 1,
    });
    expect(formatSourceDetailObservationLines(summary)).toContain(
      '  circular corroboration: 1 (inconclusive)',
    );
    expect(report.fixture.issues[0]).toMatchObject({
      type: 'source-detail-unobserved',
      circularCorroborationObservations: 1,
    });
  });

  it('reports the share over the authoritative checks, not over the fetched pages', () => {
    const lines = formatSourceDetailObservationLines({
      requested: 40, fetched: 30,
      processed: 2,
      authoritativeLocationChecks: 8,
      locationMatches: 7,
      locationMismatches: 1,
      sourceCorroboratedLocationObservations: 2,
      inconclusiveLocationObservations: 5,
      descriptionMismatches: 4,
      processingFailed: 2,
    });
    expect(lines).toEqual([
      'Source detail location observations: 7/8 authoritative checks matched, 1 mismatched',
      '  corroborated by other page evidence: 2/8 (25.0 % of authoritative checks)',
      '  inconclusive: 5',
      'Source detail description mismatches: 4',
      'Source detail processing failures: 2/2',
    ]);
  });

  it('does not count an inconsistent corroboration as a corroborated pass', () => {
    const report = { fixture: { total: 1, issues: [], severity: 'OK' as const } };
    const summary = applySourceDetailResults(report, [{
      crawlerKey: 'fixture',
      url: 'https://example.test/fixture',
      sourceLocation: 'Bern',
      publishedLocation: 'Lugano',
      locationChecked: true,
      locationMismatch: true,
      locationAuthority: 'source-corroborated',
      locationEvidence: 'jsonld',
      sourceDescriptionLength: 400,
      publishedDescriptionLength: 400,
      descriptionMismatch: false,
    }], 1);

    expect(summary).toMatchObject({
      authoritativeLocationChecks: 1,
      locationMismatches: 1,
      sourceCorroboratedLocationObservations: 0,
    });
  });

  it('says nothing when no location observation was made', () => {
    expect(formatSourceDetailObservationLines({ requested: 3, fetched: 0, fetchFailed: 3 })).toEqual([]);
    expect(formatSourceDetailObservationLines()).toEqual([]);
  });

  it('is actually called by the source-detail printing block', () => {
    // The bug this closes was a value written and never read: an exported
    // formatter that main() forgets to call would reproduce it exactly.
    const source = fs.readFileSync(
      path.join(process.cwd(), 'scripts/audit-parser-quality.mjs'),
      'utf8',
    );
    expect(source).toMatch(/for \(const line of formatSourceDetailObservationLines\(sourceDetailSummary\)\) console\.log\(line\);/);
  });
});

describe('filledLocaleCount', () => {
  it('counts valid localized titles of ten characters or fewer', () => {
    expect(filledLocaleCount({
      it: 'Avvocato',
      en: 'Lawyer',
      de: 'Jurist/in',
      fr: 'Avocat',
    }, { minLength: 1 })).toBe(4);
  });

  it('does not count explicit placeholders as localized titles', () => {
    expect(filledLocaleCount({
      it: '-',
      en: 'N/A',
      de: 'TBD',
      fr: 'Avocat',
    }, { minLength: 1 })).toBe(1);
  });

  it('keeps the substantial-content threshold for localized descriptions', () => {
    expect(filledLocaleCount({ it: 'Avvocato', de: 'Descrizione completa' })).toBe(1);
  });
});

/**
 * The duplicate-description ratchet now distinguishes two signals:
 *   1. `duplicate-descriptions` (title-aware fingerprint, ≥80%) — real source
 *      duplicates: same title AND same body across multiple records.
 *   2. `duplicate-descriptions-desc-only` (chrome fingerprint, ≥95%) — chrome
 *      scraping: identical bodies across records with distinct titles.
 *
 * Motivating regression: Moncucco shipped 9/9 jobs with an identical 4 125-char
 * blob (the page nav/megamenu). The titles WERE distinct, so this is the chrome
 * case — both signals would have fired, but in a real run the chrome signal is
 * the one we want surfaced (the action item is "fix the parser selectors", not
 * "dedupe duplicate listings"). Tests below set both signals when simulating
 * the moncucco case to verify chrome-scraping detection still works.
 */
function makeDuplicateEntry(dupeCount: number, total: number, severity: Entry['severity'] = 'WARNING', kind: 'chrome' | 'listings' = 'chrome'): Entry {
  // Default to chrome-style: distinct titles, identical bodies. Only the
  // hidden desc-only signal fires; the visible duplicate-descriptions issue
  // is synthesized by the ratchet itself when chrome is detected.
  const issues: Entry['issues'] = [];
  if (kind === 'listings') {
    issues.push({
      type: 'duplicate-descriptions',
      count: dupeCount,
      total,
      message: `${dupeCount}/${total} duplicate descriptions`,
    });
  } else {
    issues.push({
      type: 'duplicate-descriptions-desc-only',
      count: dupeCount,
      total,
      message: '',
      hidden: true,
    });
  }
  return {
    total,
    severity,
    issues,
  };
}

describe('applyDuplicateDescriptionRatchet', () => {
  it('escalates a crawler with 100% duplicate descriptions and >=5 jobs to CRITICAL', () => {
    const report: Record<string, Entry> = {
      'moncucco-style': makeDuplicateEntry(9, 9),
    };

    const regressions = applyDuplicateDescriptionRatchet(report);

    expect(report['moncucco-style'].severity).toBe('CRITICAL');
    expect(regressions).toHaveLength(1);
    expect(regressions[0]).toMatchObject({ key: 'moncucco-style', count: 9, total: 9, kind: 'chrome-scraping' });
    expect(regressions[0].ratio).toBeCloseTo(1, 5);
    // The chrome path synthesizes a visible duplicate-descriptions issue and
    // appends the chrome warning to its message. The original hidden chrome
    // signal stays in issues[0]; the visible message is the non-hidden one.
    const visible = report['moncucco-style'].issues.find((i) => !i.hidden);
    expect(visible?.message).toMatch(/PARSER LIKELY GRABBING CHROME/);
    expect(report['moncucco-style'].action).toMatch(/page chrome/i);
  });

  it('escalates at exactly 80% duplicate ratio with >=5 jobs (title-aware listings signal)', () => {
    // 80% is the threshold for the title-aware "duplicate listings" signal,
    // which catches feeds publishing the same role multiple times (bitfinex
    // posts each opening 9× via Recruitee). Chrome scraping uses a stricter
    // 95% threshold to avoid false-positives on legitimately templated
    // sources (reboot-monkey: 142 city-specific listings sharing a template).
    const report: Record<string, Entry> = {
      'eighty-pct': makeDuplicateEntry(8, 10, 'WARNING', 'listings'),
    };

    const regressions = applyDuplicateDescriptionRatchet(report);

    expect(report['eighty-pct'].severity).toBe('CRITICAL');
    expect(regressions).toHaveLength(1);
    expect(regressions[0].kind).toBe('duplicate-listings');
  });

  it('does NOT escalate below 80% duplicate ratio', () => {
    const report: Record<string, Entry> = {
      'mild-dupes': makeDuplicateEntry(7, 10),
    };

    const regressions = applyDuplicateDescriptionRatchet(report);

    expect(report['mild-dupes'].severity).toBe('WARNING');
    expect(regressions).toHaveLength(0);
  });

  it('does NOT escalate small crawlers (<5 jobs) even at 100% duplicate', () => {
    const report: Record<string, Entry> = {
      'tiny': makeDuplicateEntry(4, 4),
    };

    const regressions = applyDuplicateDescriptionRatchet(report);

    expect(report['tiny'].severity).toBe('WARNING');
    expect(regressions).toHaveLength(0);
  });

  it('skips crawlers with no duplicate-descriptions issue', () => {
    const report: Record<string, Entry> = {
      'no-dupes': { total: 20, severity: 'OK', issues: [] },
    };

    const regressions = applyDuplicateDescriptionRatchet(report);

    expect(report['no-dupes'].severity).toBe('OK');
    expect(regressions).toHaveLength(0);
  });

  it('preserves an existing action prefix when escalating', () => {
    const entry = makeDuplicateEntry(10, 10, 'WARNING');
    entry.action = 'Existing hint.';
    const report: Record<string, Entry> = { 'with-action': entry };

    applyDuplicateDescriptionRatchet(report);

    expect(report['with-action'].action).toMatch(/^Existing hint\. /);
    expect(report['with-action'].action).toMatch(/page chrome/i);
  });

  it('does NOT false-positive on templated sources (chrome signal between 80% and 95%)', () => {
    // reboot-monkey case: 142 city-specific data-center-technician listings
    // sharing a templated body. Title-aware fingerprint dropped the duplicate
    // ratio from 90% to 41% (each city → distinct title). The chrome signal
    // (desc-only) is still ~90%, but a templated parser should not be flagged
    // as chrome scraping unless duplicates are essentially universal (≥95%).
    const report: Record<string, Entry> = {
      'templated-source': {
        total: 142,
        severity: 'WARNING',
        issues: [
          { type: 'duplicate-descriptions', count: 58, total: 142, message: '58/142 duplicate descriptions' },
          { type: 'duplicate-descriptions-desc-only', count: 128, total: 142, message: '', hidden: true },
        ],
      },
    };

    const regressions = applyDuplicateDescriptionRatchet(report);

    expect(report['templated-source'].severity).toBe('WARNING');
    expect(regressions).toHaveLength(0);
  });

  it('does NOT false-positive when TWO distinct templates sum past 95% but neither dominates alone (#3721 new-yorker)', () => {
    // new-yorker case: 50/55 jobs share one "Verkaufsmitarbeiter" template
    // (six title variants — 80%/70%/60%/50%/100% workload + "Aushilfe" — all
    // templated identically) and 3/55 share a separate "Filialleitung"
    // template. Two genuinely distinct real per-role templates. The old
    // sum-based count (50 + 3 = 53/55 = 96%) tripped the ≥95% chrome ratchet;
    // the corrected count uses the LARGEST single bucket (50/55 = 91%),
    // which stays below the threshold.
    const report: Record<string, Entry> = {
      'new-yorker': {
        total: 55,
        severity: 'WARNING',
        issues: [
          { type: 'duplicate-descriptions-desc-only', count: 50, total: 55, message: '', hidden: true },
        ],
      },
    };

    const regressions = applyDuplicateDescriptionRatchet(report);

    expect(report['new-yorker'].severity).toBe('WARNING');
    expect(regressions).toHaveLength(0);
  });
});

describe('one body for several roles that the source lists on one page (grotto-ca-nostra)', () => {
  const titles = ['Cameriere', 'Barista', 'Runner', 'Pizzaiolo', 'Lavapiatti', 'Aiuto cuoco'];
  const text = 'Contratto annuale o stagionale, cinque settimane di ferie e orari flessibili concordati con la squadra. '
    + 'Cerchiamo persone puntuali e organizzate, con almeno un anno di esperienza nella ristorazione. '
    + 'Per la cucina chiediamo una formazione completa, conoscenza delle derrate alimentari e delle procedure di igiene.';
  const fullText = `Posizioni aperte ${titles.join(' ')} Cosa offriamo ${text}`;
  const page = `<html><body><nav>Menu Prenota Dove siamo</nav><main><article><h2>Lavora con noi</h2><p>Posizioni aperte</p>
    <ul>${titles.map((title) => `<li>${title}</li>`).join('')}</ul><p>Cosa offriamo</p><p>${text}</p></article></main></body></html>`;
  const jobsWith = (description: string, url = (i: number) => `https://grotto.example/lavora-con-noi/?jobid=${i}#:~:text=x`) => titles
    .map((title, i) => ({ title, description, url: url(i), location: 'Brione', sourceLang: 'it' }));
  type Page = { ok: boolean; status: number; url: string; body: string; host: string };
  const ratchet = async (jobs: ReturnType<typeof jobsWith>, answer: (url: string) => Partial<Page> = () => ({})) => {
    const report: Record<string, Entry> = { grotto: makeDuplicateEntry(jobs.length, jobs.length) };
    const samples = sourceDetailSamplesForCrawler('grotto', jobs);
    const results = await checkSourceDetailsBatch(samples, 1, {
      fetchPage: async (url: string) => ({ ok: true, status: 200, url, body: page, host: 'grotto.example', ...answer(url) }),
    });
    applySourceDetailResults(report, results, samples.length);
    return applyDuplicateDescriptionRatchet(report);
  };

  it('does not call it chrome when the fetched pages prove the body is the whole source text', async () => {
    expect(await ratchet(jobsWith(fullText))).toEqual([]);
  });

  it.each([
    ['the body is an excerpt of the page', jobsWith(text), undefined],
    ['the body carries the page navigation too', jobsWith(`${fullText} ${'menu prenota dove siamo gallerie eventi newsletter contatti privacy cookie lingua '.repeat(2)} telefono mappa parcheggio terrazza`), undefined],
    ['each job has a page of its own', jobsWith(fullText, (i) => `https://grotto.example/lavoro/${i}`), undefined],
    ['the page does not list the other roles', jobsWith(text), () => ({ body: `<html><body><main><h1>Cameriere</h1><p>${text}</p></main></body></html>` })],
    ['the request ends on another document', jobsWith(fullText), () => ({ url: 'https://grotto.example/' })],
    ['one of the sampled pages cannot be read', jobsWith(fullText), (url: string) => (url.includes('jobid=1') ? { ok: false, status: 503, body: '' } : {})],
  ] as const)('still escalates when %s', async (_reason, jobs, answer) => {
    expect(await ratchet([...jobs], answer)).toMatchObject([{ key: 'grotto', kind: 'chrome-scraping' }]);
  });

  it('still escalates without the source-detail pass', () => {
    const report: Record<string, Entry> = { grotto: makeDuplicateEntry(6, 6) };
    expect(applyDuplicateDescriptionRatchet(report)).toHaveLength(1);
  });
});

describe('fingerprintsForCrawler (location-aware title-aware mode)', () => {
  // Regression: fielmann (Workday store-chain) ships the same role title verbatim
  // across many stores — 37 "Augenoptiker (w/m/d)" across 35 cities with a
  // templated body. The original title-only fingerprint collided on all of them
  // (82% "duplicate listings") and tripped the ≥80% ratchet to CRITICAL even
  // though each is a legitimate distinct per-store opening. Including the
  // location in the fingerprint keeps them distinct.
  const templatedBody =
    'Wir suchen für unseren Standort eine Augenoptikerin oder einen Augenoptiker. ' +
    'Sie beraten unsere Kundschaft und führen Sehtests durch. Wir bieten ein modernes Umfeld.';

  function storeListing(city: string) {
    return { title: 'Augenoptiker (w/m/d)', description: templatedBody, location: city };
  }

  it('does NOT collide for the same templated role across distinct cities', () => {
    const jobs = ['Lugano', 'Zürich', 'Bern', 'Genève', 'Chur', 'Sion'].map(storeListing);
    const dupes = countDuplicates(fingerprintsForCrawler(jobs, 'title-aware'));
    expect(dupes).toBe(0);
  });

  it('STILL flags the same role re-posted at the SAME city (real duplicate)', () => {
    // Same title + same body + same location twice = a genuine duplicate listing.
    const jobs = [
      storeListing('Lugano'),
      storeListing('Lugano'),
      storeListing('Zürich'),
      storeListing('Bern'),
    ];
    const dupes = countDuplicates(fingerprintsForCrawler(jobs, 'title-aware'));
    expect(dupes).toBe(2); // the two Lugano postings
  });

  it('desc-only mode stays location-blind (chrome-scraping signal intact)', () => {
    // Chrome scraping makes every body identical regardless of title OR location;
    // the desc-only fingerprint must still collapse them so the ≥95% chrome
    // ratchet keeps firing.
    const jobs = [
      { title: 'Role A', description: templatedBody, location: 'Lugano' },
      { title: 'Role B', description: templatedBody, location: 'Zürich' },
      { title: 'Role C', description: templatedBody, location: 'Bern' },
    ];
    const dupes = countDuplicates(fingerprintsForCrawler(jobs, 'desc-only'));
    expect(dupes).toBe(3);
  });
});

describe('largestDuplicateBucket', () => {
  it('returns the full count for a single universal blob (true chrome-scraping)', () => {
    const jobs = Array.from({ length: 9 }, (_, i) => ({
      title: `Role ${i}`,
      description: 'Same nav/footer chrome text on every job page.',
      location: `City ${i}`,
    }));
    const fps = fingerprintsForCrawler(jobs, 'desc-only');
    expect(largestDuplicateBucket(fps)).toBe(9);
  });

  it('returns the size of the LARGEST bucket, not the sum, when two distinct templates exist (#3721 new-yorker)', () => {
    const verkaufTemplate = 'DAS SIND WIR Als erfolgreiches Young Fashion Unternehmen ist NEW YORKER... (Verkauf role duties)';
    const filialleitungTemplate = 'DAS SIND WIR Als erfolgreiches Young Fashion Unternehmen ist NEW YORKER... (Filialleitung role duties, distinct from Verkauf)';
    const verkaufJobs = Array.from({ length: 50 }, (_, i) => ({
      title: `MITARBEITER (M/W/D) IM VERKAUF ${i % 5 === 0 ? '80%' : '50%'}`,
      description: verkaufTemplate,
      location: `Store ${i}`,
    }));
    const filialleitungJobs = Array.from({ length: 3 }, (_, i) => ({
      title: 'Stellvertretende Filialleitung (m/w/d)',
      description: filialleitungTemplate,
      location: `Store ${i}`,
    }));
    const jobs = [...verkaufJobs, ...filialleitungJobs];
    const fps = fingerprintsForCrawler(jobs, 'desc-only');
    // Sum across both buckets (53) would trip a ≥95% sum-based threshold on
    // 55 total; the largest single bucket (50) stays below it.
    expect(countDuplicates(fps)).toBe(53);
    expect(largestDuplicateBucket(fps)).toBe(50);
  });
});

describe('source-distinct duplicate listings (owner decision 2026-09-30, issue 5253)', () => {
  const body = 'Aufgaben: Beratung und Betreuung der Kundschaft, sorgfältige Dokumentation und Zusammenarbeit im Team. Anforderungen: passende Ausbildung und zuverlässige Arbeitsweise. '.repeat(2);
  const posting = (overrides: Record<string, unknown> = {}) => ({
    title: 'Elektroinstallateur EFZ 80-100%',
    location: 'Visp',
    description: body,
    ...overrides,
  });
  const groupsFor = (jobs: Record<string, unknown>[]) => classifyDuplicateListingGroups(
    jobs,
    fingerprintsForCrawler(jobs, 'title-aware'),
  );

  it('extracts explicit and URL source ids, normalizing repost suffixes', () => {
    expect(extractSourceId({ requisitionId: 'R76184-1' })).toBe('r76184');
    expect(extractSourceId({ jobReqId: 'R76397' })).toBe('r76397');
    expect(extractSourceId({ url: 'https://otis.wd504.myworkdayjobs.com/en/job/Role_20169212-1' })).toBe('20169212');
    expect(extractSourceId({ url: 'https://careers.mediclinic.com/Hirslanden/job/Role/1235316601/' })).toBe('1235316601');
    expect(extractSourceId({ url: 'https://jobs.fenaco.com/offene-stellen/role/92eaa547-a563-4f58-8a50-4eaf74529cae' }))
      .toBe('92eaa547-a563-4f58-8a50-4eaf74529cae');
    expect(extractSourceId({ id: 'company-cg4cm', url: 'https://example.test/jobs/plain' })).toBe('');
  });

  it('classifies Lonza R76184-1 and R76397 as informational', () => {
    const jobs = [
      posting({ url: 'https://lonza.wd3.myworkdayjobs.com/en/Lonza_Careers/job/CH---Visp/Role_R76184-1' }),
      posting({ url: 'https://lonza.wd3.myworkdayjobs.com/en/Lonza_Careers/job/CH---Visp/Role_R76397' }),
    ];
    expect(groupsFor(jobs)).toMatchObject([{ sourceDistinct: true, sourceDistinctCount: 2, duplicateCount: 0 }]);
    expect(countDuplicateListings(jobs, fingerprintsForCrawler(jobs, 'title-aware'))).toBe(0);
    expect(issueDrivenSeverity({ issues: [{ type: 'source-distinct-duplicates', informational: true }] })).toBe('OK');
  });

  it('keeps R78157-1 and R78157 as a true duplicate warning', () => {
    const jobs = [
      posting({ url: 'https://lonza.wd3.myworkdayjobs.com/en/Lonza_Careers/job/CH---Visp/Role_R78157-1' }),
      posting({ url: 'https://lonza.wd3.myworkdayjobs.com/en/Lonza_Careers/job/CH---Visp/Role_R78157' }),
    ];
    expect(groupsFor(jobs)).toMatchObject([{ sourceDistinct: false, duplicateCount: 2 }]);
    expect(countDuplicateListings(jobs, fingerprintsForCrawler(jobs, 'title-aware'))).toBe(2);
  });

  it('classifies Otis numeric Workday ids as informational', () => {
    const jobs = [
      posting({ url: 'https://otis.wd504.myworkdayjobs.com/en-US/REC_Ext_Gateway/job/Wallisellen/Role_20169211' }),
      posting({ url: 'https://otis.wd504.myworkdayjobs.com/en-US/REC_Ext_Gateway/job/Wallisellen/Role_20169212-1' }),
    ];
    expect(groupsFor(jobs)).toMatchObject([{ sourceDistinct: true, sourceDistinctCount: 2 }]);
    expect(countDuplicateListings(jobs, fingerprintsForCrawler(jobs, 'title-aware'))).toBe(0);
  });

  it('classifies SuccessFactors ids and Volg UUIDs as informational', () => {
    const hirslanden = [
      posting({ url: 'https://careers.mediclinic.com/Hirslanden/job/Role/1145097801/' }),
      posting({ url: 'https://careers.mediclinic.com/Hirslanden/job/Role/1235316601/' }),
    ];
    const volg = [
      posting({ url: 'https://jobs.fenaco.com/offene-stellen/role/92eaa547-a563-4f58-8a50-4eaf74529cae' }),
      posting({ url: 'https://jobs.fenaco.com/offene-stellen/role/1d9c36f8-1d3f-4e0c-b0c9-3e267e9d8b7f' }),
    ];
    expect(countDuplicateListings(hirslanden, fingerprintsForCrawler(hirslanden, 'title-aware'))).toBe(0);
    expect(countDuplicateListings(volg, fingerprintsForCrawler(volg, 'title-aware'))).toBe(0);
    expect(groupsFor(hirslanden)[0].sourceDistinct).toBe(true);
    expect(groupsFor(volg)[0].sourceDistinct).toBe(true);
  });

  it('keeps a common source reference such as Coop sza_reference_code as a warning', () => {
    const jobs = [
      posting({ sza_reference_code: 'COOP-REF-42', url: 'https://jobs.example.test/coop/a' }),
      posting({ sza_reference_code: 'COOP-REF-42', url: 'https://jobs.example.test/coop/b' }),
    ];
    expect(extractSourceId(jobs[0])).toBe('coop-ref-42');
    expect(countDuplicateListings(jobs, fingerprintsForCrawler(jobs, 'title-aware'))).toBe(2);
  });

  it('keeps identical canonical URLs and missing source ids as warnings', () => {
    const sameUrl = [
      posting({ url: 'https://jobs.example.test/role' }),
      posting({ url: 'https://jobs.example.test/role/' }),
    ];
    const missingId = [
      posting({ url: 'https://jobs.example.test/role/a' }),
      posting({ url: 'https://jobs.example.test/role/b' }),
    ];
    expect(countDuplicateListings(sameUrl, fingerprintsForCrawler(sameUrl, 'title-aware'))).toBe(2);
    expect(countDuplicateListings(missingId, fingerprintsForCrawler(missingId, 'title-aware'))).toBe(2);
  });

  it('declassifies a bitfinex-like bucket of nine distinct source ids', () => {
    const jobs = Array.from({ length: 9 }, (_, index) => posting({
      sourceId: `bitfinex-${index + 1}`,
      url: `https://jobs.example.test/bitfinex/${index + 1}`,
    }));
    const groups = groupsFor(jobs);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ sourceDistinct: true, sourceDistinctCount: 9, duplicateCount: 0 });
    expect(countDuplicateListings(jobs, fingerprintsForCrawler(jobs, 'title-aware'))).toBe(0);
  });

  it('does not change the desc-only chrome ratchet', () => {
    const report = {
      bitfinexLike: {
        total: 9,
        severity: 'OK',
        issues: [
          { type: 'source-distinct-duplicates', count: 9, total: 9, message: 'informational', informational: true },
          { type: 'duplicate-descriptions-desc-only', count: 9, total: 9, message: '', hidden: true },
        ],
      },
    };
    const regressions = applyDuplicateDescriptionRatchet(report);
    expect(report.bitfinexLike.severity).toBe('CRITICAL');
    expect(regressions).toMatchObject([{ kind: 'chrome-scraping', count: 9, total: 9 }]);
  });
});

describe('desc-only fingerprint compares the whole body (issue 5253, run 36528331656)', () => {
  // Geometry of klinik-lengg on that run: two variants of one nursing role share
  // a long head, which set the crawler-wide slice offset; two unrelated roles of
  // the same length end with the clinic's closing paragraph. The old 500-char
  // window of those two landed inside the shared paragraph and "collided".
  const footer = 'Die Klinik ist das Kompetenzzentrum für Epileptologie und neurologische Rehabilitation. Es ist unser Anspruch, Patientinnen und Patienten mit neurologischen Erkrankungen eine möglichst weitgehende Rehabilitation zu ermöglichen und eine genaue Diagnose und nachhaltige Behandlung sicherzustellen. Rund 300 Mitarbeitende engagieren sich menschlich, kompetent, innovativ und zuverlässig dafür, dass unsere Patientinnen und Patienten grösstmögliche Selbständigkeit wiedererlangen. Werden Sie Teil eines unserer interdisziplinären und interprofessionellen Teams.';
  const nursingHead = 'Aufgaben: Sie pflegen und betreuen Patientinnen und Patienten mit neurologischen Erkrankungen und Epilepsie auf der Bettenstation, planen die Pflege nach dem Pflegeprozess, arbeiten eng mit Ärztinnen, Ärzten und Therapeutinnen zusammen, begleiten Lernende und Studierende, übernehmen die Tagesverantwortung und dokumentieren sorgfältig im klinischen Informationssystem. Anforderungen: Diplom als Pflegefachperson HF oder FH, Berufserfahrung in der Neurologie oder Rehabilitation von Vorteil, Freude an interprofessioneller Zusammenarbeit, hohe Sozialkompetenz, Belastbarkeit und Flexibilität. ';
  const internship = 'Aufgaben: Kennenlernen der neuropsychologischen Diagnostik und Therapie, Durchführung von Einzel- und Gruppentherapie unter Supervision. Anforderungen: abgeschlossenes Bachelor-Studium in Psychologie, Interesse an klinischer Neuropsychologie. ';
  const apprenticeshipBase = 'Aufgaben: Als Fachfrau oder Fachmann Gesundheit pflegen und betreuen Sie Menschen mit neurologischen Erkrankungen. Anforderungen: Schulabschluss Sek. A oder B, Bereitschaft für unregelmässige Arbeitszeiten, Multicheck';
  // Same length as `internship`, as on the live run (1459 chars both).
  const apprenticeship = `${apprenticeshipBase}${', Freude am Umgang mit Menschen und Teamgeist'.slice(0, internship.length - apprenticeshipBase.length - 2)}. `;
  const clinicJobs = [
    { title: 'Dipl. Pflegefachperson 80-100%', description: `${nursingHead}Pensum 80-100 %, Station Nord. ${footer}` },
    { title: 'Dipl. Pflegefachperson 40-60%', description: `${nursingHead}Teilzeit 40-60 % in der Nachtwache, Station Süd. ${footer}` },
    { title: 'Praktikum Neuropsychologie (a)', description: `${internship}${footer}` },
    { title: 'Lehrstelle Fachfrau / Fachmann Gesundheit EFZ (a) 2027', description: `${apprenticeship}${footer}` },
  ];

  it('does not collide two different roles that only share the closing paragraph', () => {
    expect(apprenticeship.length).toBe(internship.length);
    const fps = fingerprintsForCrawler(clinicJobs, 'desc-only');
    expect(largestDuplicateBucket(fps)).toBe(1);
    expect(largestDuplicateBucketMembers(fps)).toHaveLength(1);
  });

  it('counts identical bodies that a crawler-wide slice offset used to push past their end', () => {
    // jumbo on that run: 30 byte-identical bodies, desc-only count 2.
    const shortTemplate = 'Wir suchen für unsere Filiale eine motivierte Verkaufsperson. Du berätst Kundinnen und Kunden, bewirtschaftest die Ware und arbeitest an der Kasse. Du bringst eine abgeschlossene Ausbildung im Detailhandel mit. Wir bieten dir ein junges Team und attraktive Einkaufsrabatte.';
    const jobs = [
      clinicJobs[0],
      clinicJobs[1],
      { title: 'Verkäufer/in 100% Zürich', description: shortTemplate },
      { title: 'Verkäufer/in 60% Bern', description: shortTemplate },
      { title: 'Aushilfe Verkauf Basel', description: shortTemplate },
    ];
    const fps = fingerprintsForCrawler(jobs, 'desc-only');
    expect(largestDuplicateBucket(fps)).toBe(3);
    expect(largestDuplicateBucketMembers(fps)).toEqual([2, 3, 4]);
  });

  it('keys duplicate listings on title, place and the whole body', () => {
    const fps = fingerprintsForCrawler(clinicJobs, 'title-aware');
    expect(fps.every((fp) => fp.split('||').length === 3)).toBe(true);
    expect(fps[0].split('||')[2]).toBe(fingerprintsForCrawler(clinicJobs, 'desc-only')[0]);
  });
});

describe('duplicate listings compare the whole body (reboot-monkey, selecta — run 36571839273)', () => {
  // reboot-monkey publishes each Data Center Technician role twice per city,
  // full-time and freelance; the bodies differ in one word near the start
  // (before the crawler-wide offset the old window skipped) or in the
  // requirements list 3 000 characters in (after the 500-character window).
  const intro = (kind: string) => `Reboot Monkey is hiring a Data Center Technician in Chiasso, Switzerland. This is a ${kind}, on-site position where you'll support critical infrastructure at world-class data center facilities. `;
  const duties = 'Responsibilities: rack and stack servers, replace failed components, run structured cabling, follow change procedures and document every intervention in the ticketing system. '.repeat(6);
  const requirementsFull = 'Requirements: associate or bachelor degree in computer science or a related field is preferred, two years of data center experience. ';
  const requirementsFreelance = 'Requirements: data center or IT infrastructure experience, server hardware and networking knowledge, reliable and professional with clients. ';
  const role = (kind: string, requirements: string, url: string) => ({
    title: 'Data Center Technician - Switzerland - Chiasso - On-site',
    location: 'Chiasso',
    url,
    description: `${intro(kind)}${duties}${requirements}`,
  });
  // Two other roles sharing a long head set the old crawler-wide offset past
  // the word that tells the Chiasso postings apart.
  const zurichHead = 'Reboot Monkey operates colocation and hyperscale sites across Switzerland and keeps them running around the clock for its customers. '.repeat(3);
  const zurich = (shift: string) => ({
    title: `Data Center Technician - Zurich - ${shift}`,
    location: 'Zurich',
    description: `${zurichHead}${`The ${shift} shift covers remote hands, audits and incident response for the Zurich campus. `.repeat(8)}`,
  });

  it('does not count a full-time and a freelance posting of one role as a duplicate', () => {
    const jobs = [
      role('full-time', requirementsFull, 'https://jobs.example.test/o/dct-chiasso-on-site'),
      role('freelance', requirementsFull, 'https://jobs.example.test/o/dct-chiasso-on-site-1'),
      zurich('early'),
      zurich('late'),
    ];
    expect(countDuplicateListings(jobs, fingerprintsForCrawler(jobs, 'title-aware'))).toBe(0);
  });

  it('does not count two postings that differ only after the first 500 characters', () => {
    const jobs = [
      role('full-time', requirementsFull, 'https://jobs.example.test/o/dct-chiasso-on-site-3'),
      role('full-time', requirementsFreelance, 'https://jobs.example.test/o/dct-chiasso-on-site-4'),
    ];
    expect(jobs[0].description.slice(0, 500)).toBe(jobs[1].description.slice(0, 500));
    expect(countDuplicateListings(jobs, fingerprintsForCrawler(jobs, 'title-aware'))).toBe(0);
  });

  it('does not count two shifts of one driver role at one depot (selecta Job/4600 and Job/4601)', () => {
    const head = 'Für unser Team suchen wir eine zuverlässige Person mit Führerausweis Kat. C und E, die unsere Kundinnen und Kunden pünktlich beliefert und die Automaten mit frischen Produkten versorgt. '.repeat(4);
    const shift = (hours: string) => `Arbeitsort Kirchberg BE (Montag bis Freitag von ${hours}). Hauptaufgaben: Anlieferung und Einlagerung von Waren.`;
    const jobs = ['05:00 Uhr bis 15:00 Uhr', '12:00 Uhr bis 22:00 Uhr'].map((hours) => ({
      title: 'Chauffeur Kat. C und E (m/w/d)', location: 'Kirchberg BE', description: `${head}${shift(hours)}`,
    }));
    expect(countDuplicateListings(jobs, fingerprintsForCrawler(jobs, 'title-aware'))).toBe(0);
  });

  it('still counts the same posting published twice, however long its body', () => {
    const posting = role('full-time', requirementsFull, 'https://jobs.example.test/o/dct-chiasso-on-site');
    const jobs = [posting, { ...posting, url: `${posting.url}-2` }, zurich('early')];
    expect(countDuplicateListings(jobs, fingerprintsForCrawler(jobs, 'title-aware'))).toBe(2);
  });
});

describe('duplicate listings: a crawler-wide prefix never empties a body (liebherr, issue 5253)', () => {
  // Two long variants of one role share a 900-char head, which sets the
  // crawler-wide prefix; the German and English «Initialbewerbung» are
  // shorter than that prefix and differ from the second character on.
  const head = 'Ihre Aufgaben: Montage und Inbetriebnahme von Baumaschinen, Fehlerdiagnose an hydraulischen und elektrischen Systemen, Wartung und Reparatur beim Kunden vor Ort, Dokumentation der Arbeiten im Servicesystem, Beratung der Kundschaft zu Ersatzteilen und Wartungsverträgen. '.repeat(4);
  const job = (title: string, description: string) => ({ title, description, location: 'Reiden' });
  const jobs = [
    job('Servicetechniker Baumaschinen 100%', `${head}${'Einsatzgebiet Zentralschweiz mit Firmenfahrzeug, Pikettdienst im Turnus und Weiterbildung im Werk. '.repeat(4)}`),
    job('Servicetechniker Baumaschinen 80%', `${head}${'Einsatzgebiet Mittelland in Teilzeit, flexible Arbeitszeiten und Schulungen beim Hersteller. '.repeat(4)}`),
    job('Initialbewerbung Liebherr-Baumaschinen AG', 'Initialbewerbung: Sie haben keine passende Stelle gefunden? Senden Sie uns Ihre Bewerbung, wir melden uns bei Ihnen, sobald eine passende Position frei wird. Wir freuen uns auf Ihre Unterlagen und darauf, Sie kennenzulernen.'),
    job('Initialbewerbung Liebherr-Baumaschinen AG', 'Unsolicited application: you did not find a suitable position? Send us your application and we will contact you as soon as a suitable position becomes available. We look forward to receiving your documents.'),
  ];

  it('keeps the body of a posting shorter than the crawler-wide prefix', () => {
    expect(jobs[2].description.length).toBeLessThan(head.length);
    const fps = fingerprintsForCrawler(jobs, 'title-aware');
    expect(fps[2].split('||')[2].length).toBeGreaterThan(0);
    expect(countDuplicateListings(jobs, fps)).toBe(0);
  });

  it('does not let two empty bodies collide on title and place alone', () => {
    const empty = [job('Initialbewerbung Liebherr-Baumaschinen AG', ''), job('Initialbewerbung Liebherr-Baumaschinen AG', '<p> </p>')];
    const fps = fingerprintsForCrawler(empty, 'title-aware');
    expect(fps).toEqual(['', '']);
    expect(countDuplicateListings(empty, fps)).toBe(0);
  });

  it('still counts the same posting published twice', () => {
    const twice = [...jobs, jobs[2]];
    expect(countDuplicateListings(twice, fingerprintsForCrawler(twice, 'title-aware'))).toBe(2);
  });
});

describe('duplicate listings: two declared postal codes are two workplaces (denner, issue 5253)', () => {
  // denner on run 36528331656: «Verkäufer*in» in Basel 4058 and Basel 4057 —
  // two shops, one locality key, and a 500-char window that never reaches the
  // part of the body naming the shop.
  const body = 'Frischprodukte, die ihren Namen verdienen. Regale gefüllt. Bestellungen rechtzeitig ausgelöst. Fläche sauber. Kasse stimmt. Kundinnen und Kunden zufrieden. Das ist unser Laden.';
  const posting = (postalCode: string) => ({ title: 'Verkäufer*in', location: 'Basel', postalCode, description: body });
  const listings = (codes: string[]) => {
    const jobs = codes.map(posting);
    return countDuplicateListings(jobs, fingerprintsForCrawler(jobs, 'title-aware'));
  };

  it('does not count two branches of one town that declare different postal codes', () => {
    expect(listings(['4058', '4057'])).toBe(0);
  });

  it('still counts the same posting published twice at the same postal code', () => {
    expect(listings(['4058', '4058'])).toBe(2);
  });

  it('still counts a re-posting that carries no postal code', () => {
    expect(listings(['4058', ''])).toBe(2);
    expect(listings(['4058', '4057', ''])).toBe(3);
  });
});

describe('duplicate listings: two declared street addresses are two workplaces', () => {
  const body = 'Frischprodukte, die ihren Namen verdienen. Regale gefüllt. Bestellungen rechtzeitig ausgelöst. Fläche sauber. Kasse stimmt. Kundinnen und Kunden zufrieden. Das ist unser Laden.';
  const posting = (streetAddress: string) => ({
    title: 'Elektroinstallateur/in EFZ',
    location: 'Davos Platz',
    postalCode: '7270',
    streetAddress,
    description: body,
  });

  it('does not count two same-role postings at different source streets', () => {
    const jobs = [posting('Obere Strasse 19'), posting('Brämabüelstrasse 4A')];
    expect(countDuplicateListings(jobs, fingerprintsForCrawler(jobs, 'title-aware'))).toBe(0);
  });

  it('still counts the same source street published twice', () => {
    const jobs = [posting('Obere Strasse 19'), posting('Obere Strasse 19')];
    expect(countDuplicateListings(jobs, fingerprintsForCrawler(jobs, 'title-aware'))).toBe(2);
  });

  it('keeps the fail-closed collision when one record lacks a street', () => {
    const jobs = [posting('Obere Strasse 19'), posting('')];
    expect(countDuplicateListings(jobs, fingerprintsForCrawler(jobs, 'title-aware'))).toBe(2);
  });
});

describe('source detail on a document several postings share (ehnv, klinik-gut)', () => {
  const role = (name: string) => `Aufgaben: ${name} — Betreuung der Patientinnen und Patienten, interdisziplinäre Zusammenarbeit und sorgfältige Dokumentation im klinischen Informationssystem. Anforderungen: abgeschlossene Ausbildung und Freude an der Arbeit im Team. `;

  it('finds the documents that only a URL fragment tells apart', () => {
    const shared = sharedSourceDocuments([
      { url: 'https://www.ehnv.ch/emplois#offer/4094/une-medecin-agreee' },
      { url: 'https://www.ehnv.ch/emplois#offer/4402/une-medecin-associee' },
      { url: 'https://jobs.example.test/stelle/1#apply' },
      { url: 'https://jobs.example.test/stelle/2#apply' },
      { url: 'https://jobs.example.test/stelle/3' },
    ]);
    expect([...shared]).toEqual(['https://www.ehnv.ch/emplois']);
    // the same posting recorded twice is not two postings on one document
    expect(sharedSourceDocuments([{ url: 'https://a.test/x#1' }, { url: 'https://a.test/x#1' }]).size).toBe(0);
  });

  it('reads the element the fragment names and compares only that ad', () => {
    const page = `<html><body><main>
<div id="drz-accordion-id-1581"><h3>Pflegefachperson</h3><p>${role('Pflegefachperson').repeat(3)}</p></div>
<div id="drz-accordion-id-4367"><h3>Physiotherapeut/in</h3><div><p>${role('Physiotherapie')}</p><ul><li>Behandlung ambulanter Patientinnen</li></ul></div></div>
</main></body></html>`;
    const block = fragmentAnchoredBlock(page, 'https://www.klinik-gut.ch/de/offene-stellen#drz-accordion-id-4367');
    expect(block).toContain('Physiotherapie');
    expect(block).not.toContain('Pflegefachperson');
    expect(fragmentAnchoredBlock(page, 'https://www.klinik-gut.ch/de/offene-stellen#offer/4094/x')).toBe('');
  });

  const check = (published: string, url: string, page: string) => checkSourceDetailsBatch([{
    crawlerKey: 'shared-fixture',
    url,
    sharedDocument: true,
    job: { url, location: 'Chur', sourceLang: 'de', description: published },
  }], 1, {
    fetchPage: async () => ({ ok: true, status: 200, url: url.split('#')[0], body: page, host: 'jobs.example.test' }),
  });

  it('keeps the check able to fail on an anchored ad', async () => {
    const page = `<html><body><main><div id="job-a">${role('A').repeat(4)}</div><div id="job-b">${role('B').repeat(4)}</div></main></body></html>`;
    const [complete] = await check(role('B').repeat(4), 'https://jobs.example.test/stellen#job-b', page);
    expect(complete).toMatchObject({ sourceScope: 'fragment-anchor', descriptionMismatch: false });
    const [teaser] = await check(role('B').slice(0, 140), 'https://jobs.example.test/stellen#job-b', page);
    expect(teaser).toMatchObject({ sourceScope: 'fragment-anchor', descriptionMismatch: true });
  });

  it('records a client-side route as not attributable: no verdict, no unobserved warning', async () => {
    // Johdi Suite: the list page even serves a JobPosting — of someone else.
    const page = `<html><head><script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting', title: 'Autre poste', description: role('Autre').repeat(3),
      jobLocation: { address: { addressLocality: 'Yverdon-les-Bains', addressCountry: 'CH' } },
    })}</script></head><body><div id="app"></div></body></html>`;
    const [result] = await check(role('Médecin').repeat(3), 'https://www.ehnv.ch/emplois#offer/4094/une-medecin', page);
    expect(fragmentKind('https://www.ehnv.ch/emplois#offer/4094/une-medecin')).toBe('client-route');
    expect(result).toMatchObject({ sourceScope: 'client-route', descriptionMismatch: false, locationMismatch: false });
    const report: Record<string, { total: number; issues: Issue[]; severity?: string; sourceDetailUnattributable?: number }> = { 'shared-fixture': { total: 16, issues: [] } };
    const summary = applySourceDetailResults(report, [result], 1);
    assignSeverity(report['shared-fixture']);
    expect(report['shared-fixture'].issues).toEqual([]);
    expect(report['shared-fixture'].severity).toBe('OK');
    expect(report['shared-fixture'].sourceDetailUnattributable).toBe(1);
    expect(summary.sharedDocumentSamples).toEqual({ fragmentAnchored: 0, titleHeading: 0, clientRoute: 1, anchorMissing: 0 });
    expect(summary.unobserved).toBe(0);
    expect(formatSourceDetailObservationLines(summary)).toContain('Source detail samples on a page several postings share: 0 read from the element their URL fragment names, 0 read from the section under their title, 1 on an app route with no static page per posting (informational), 0 behind an anchor or a query that does not lead to the posting (source-detail-anchor-missing)');
  });

  it('keeps an anchor the shared page does not have visible as a WARNING', async () => {
    // oscam-castelrotto / klinik-seeschau shape: every ad is on one static
    // page, the published anchors name no element of it.
    const page = `<html><body><main><h2>Concorso generale 2026</h2><p>${role('Medici assistenti').repeat(3)}</p><h2>Concorso infermieri</h2><p>${role('Infermieri').repeat(3)}</p></main></body></html>`;
    const url = 'https://www.oscam.example/lavoraconnoi/#concorso-generale-2026';
    expect(fragmentKind(url)).toBe('anchor');
    const [result] = await check(role('Medici assistenti').repeat(3), url, page);
    expect(result).toMatchObject({ sourceScope: 'anchor-missing', descriptionMismatch: false, locationMismatch: false });
    const report: Record<string, { total: number; issues: Issue[]; severity?: string }> = { 'shared-fixture': { total: 2, issues: [] } };
    const summary = applySourceDetailResults(report, [result], 1);
    assignSeverity(report['shared-fixture']);
    expect(report['shared-fixture'].issues).toMatchObject([{ type: 'source-detail-anchor-missing', count: 1, total: 1 }]);
    expect(report['shared-fixture'].severity).toBe('WARNING');
    expect(summary.sharedDocumentSamples).toEqual({ fragmentAnchored: 0, titleHeading: 0, clientRoute: 0, anchorMissing: 1 });
  });

  it('resolves every non-text fragment as an element id before calling it an app route', async () => {
    // HTML ids may contain `/`, `=`, `?`, `&` or start with a digit.
    const text = 'source text long enough to compare '.repeat(8);
    const [route] = await check(text, 'https://x.test/#offer/4094', `<html><body><div id="offer/4094">${text}</div><div id="offer/4095">${role('Andere').repeat(3)}</div></body></html>`);
    expect(route.sourceScope).toBe('fragment-anchor');
    expect(route.descriptionMismatch).toBe(false);
    expect(fragmentAnchoredBlock(`<section id="4367"><p>${text}</p></section>`, 'https://x.test/jobs#4367')).toContain('source text');
    expect(fragmentAnchoredBlock(`<li id="job?id=7&amp;lang=de">${text}</li>`, 'https://x.test/jobs#job?id=7&lang=de')).toContain('source text');
    // absent from the page: a path or key=value is an app route (informational),
    // anything else is an anchor the page does not have (WARNING)
    expect(fragmentKind('https://x.test/#offer/4094')).toBe('client-route');
    expect(fragmentKind('https://x.test/#job.id=3137592')).toBe('client-route');
    expect(fragmentKind('https://x.test/#4367')).toBe('anchor');
    expect(fragmentKind('https://x.test/#job-a,b')).toBe('anchor');
    const [absent] = await check(text, 'https://x.test/#offer/4094', '<html><body><div id="app"></div></body></html>');
    expect(absent.sourceScope).toBe('client-route');
    const [missing] = await check(text, 'https://x.test/jobs#4367', '<html><body><p>Liste</p></body></html>');
    expect(missing.sourceScope).toBe('anchor-missing');
  });

  it('addresses a heading-per-ad list page through a text fragment (klinik-seeschau)', async () => {
    // Joomla list: every ad is an <h2> + body, no id, no per-ad URL.
    const page = `<html><body><main><ul>
<li class="mod-entry"><h2 class="mod-entry-title">Dipl. Pflegefachfrau/-mann (HF) ab 50 %</h2><div class="mod-entry-desc"><p>${role('Pflege').repeat(3)}</p></div></li>
<li class="mod-entry"><h2 class="mod-entry-title">Neu: Ausbildung zur Dipl. Pflegefachperson HF bei uns!</h2><div class="mod-entry-desc"><p>${role('Ausbildung').repeat(3)}</p></div></li>
</ul></main></body></html>`;
    const at = (title: string) => `https://www.klinik-seeschau.example/offene-stellen.html/59#:~:text=${encodeURIComponent(title).replace(/-/g, '%2D')}`;
    const url = at('Dipl. Pflegefachfrau/-mann (HF) ab 50 %');
    expect(fragmentKind(url)).toBe('text-fragment');
    expect(textFragmentBlock(page, url)).toContain('Pflege');
    expect(textFragmentBlock(page, url)).not.toContain('Neu: Ausbildung zur Dipl');
    const [complete] = await check(`Dipl. Pflegefachfrau/-mann (HF) ab 50 % ${role('Pflege').repeat(3)}`, url, page);
    expect(complete).toMatchObject({ sourceScope: 'fragment-anchor', descriptionMismatch: false });
    const [teaser] = await check(role('Pflege').slice(0, 140), url, page);
    expect(teaser.descriptionMismatch).toBe(true);
    const [absent] = await check(role('Pflege').repeat(3), at('Stelle, die es nicht gibt'), page);
    expect(absent.sourceScope).toBe('anchor-missing');
  });

  it('reads a published PDF URL as the source itself (oscam-castelrotto bando)', async () => {
    const url = 'https://www.oscam.example/wp-content/uploads/2026/02/Concorso-generale-2026.pdf';
    const bando = role('Medici assistenti').repeat(4);
    const read = await checkSourceDetailsBatch([{ crawlerKey: 'pdf-url', url, job: { url, location: 'Castelrotto', sourceLang: 'it', description: bando } }], 1, {
      fetchPage: async () => { throw new Error('the page fetcher must not read a PDF URL'); },
      fetchVacancyPdf: async () => ({ text: bando, bodySha256: 'd'.repeat(64) }),
    });
    expect(read[0]).toMatchObject({ descriptionMismatch: false, vacancyPdf: { outcome: 'read', direct: true } });
    const refused = await checkSourceDetailsBatch([{ crawlerKey: 'pdf-url', url, job: { url, sourceLang: 'it', description: bando } }], 1, {
      fetchVacancyPdf: async () => ({ text: '', error: 'robots.txt disallows it' }),
    });
    expect(refused[0]).toMatchObject({ fetchFailed: true, blockedByRobots: true });
  });

  it('leaves a sample without the shared-document mark exactly as before', async () => {
    const page = `<html><body><main><div class="job-description">${role('Andere Stelle').repeat(4)}</div></main></body></html>`;
    const [result] = await checkSourceDetailsBatch([{
      crawlerKey: 'plain', url: 'https://jobs.example.test/stelle/9#apply',
      job: { url: 'https://jobs.example.test/stelle/9#apply', location: 'Chur', sourceLang: 'de', description: 'Wir suchen eine Fachperson Gesundheit für die Nachtwache mit Freude an der Pflege und an der Zusammenarbeit im Team der Station.' },
    }], 1, { fetchPage: async () => ({ ok: true, status: 200, url: 'https://jobs.example.test/stelle/9', body: page, host: 'jobs.example.test' }) });
    expect(result.sourceScope).toBeUndefined();
    expect(result.descriptionMismatch).toBe(true);
  });
});

describe('source detail on a page several postings share through a query it ignores (la-fonte, dxt — run 36571839273)', () => {
  const role = (name: string) => `${name}: accompagnamento degli utenti nella vita quotidiana, collaborazione con l'équipe educativa e partecipazione ai progetti della fondazione. `;
  const page = (canonical: string) => `<html><head><link rel="canonical" href="${canonical}"><script>var tracking = "${'x'.repeat(4000)}";</script></head><body>
<header><nav>Chi siamo News Contatti</nav></header>
<main><h2>Inizia con noi</h2><p>${'La fondazione accoglie persone con disabilità in strutture abitative e laboratori protetti. '.repeat(12)}</p>
<h4><strong>Stagiaire</strong></h4><div><p>${role('Stage').repeat(4)}</p></div>
<h4>Apprendisti/e operatori/trici socioassistenziali AFC</h4><div><p>${role('Apprendistato').repeat(4)}</p></div>
</main><footer><h3>Contatti</h3><p>${'Via Lavizzari, Lugano. Telefono e orari degli uffici. '.repeat(10)}</p><script>window.cookieBanner = "${'y'.repeat(3000)}";</script></footer></body></html>`;
  const at = (role: string) => `https://www.lafonte.example/inizia-con-noi?role=${role}`;
  const jobs = [
    { title: 'Stagiaire', url: at('stagiaire-la-fonte'), location: 'Lugano', sourceLang: 'it', description: role('Stage').repeat(4) },
    { title: 'Apprendisti/e operatori/trici socioassistenziali AFC', url: at('apprendisti-afc'), location: 'Lugano', sourceLang: 'it', description: role('Apprendistato').repeat(4) },
  ];
  const fetchFrom = (body: string) => async (url: string) => ({ ok: true, status: 200, url, body, host: 'www.lafonte.example' });
  const run = (items: Array<Record<string, unknown>>, body: string) => checkSourceDetailsBatch(items, 1, { fetchPage: fetchFrom(body) });

  it('marks postings that only a query tells apart as candidates, never a fragment-only or single URL', () => {
    expect([...querySharedDocumentCandidates(jobs)]).toEqual(['https://www.lafonte.example/inizia-con-noi']);
    expect(querySharedDocumentCandidates([jobs[0]]).size).toBe(0);
    expect(querySharedDocumentCandidates([jobs[0], { url: `${jobs[0].url}#apply` }]).size).toBe(0);
    const samples = sourceDetailSamplesForCrawler('la-fonte', jobs);
    expect(samples.map((sample) => sample.sharedDocumentCandidate)).toEqual(['query', 'query']);
  });

  it('confirms the shared page only through a canonical without the query', () => {
    expect(pageDeclaresBareDocument(page('https://www.lafonte.example/inizia-con-noi'), at('x'))).toBe(true);
    expect(pageDeclaresBareDocument(page('/inizia-con-noi/'), at('x'))).toBe(true);
    expect(pageDeclaresBareDocument(page('https://www.lafonte.example/inizia-con-noi?role=x'), at('x'))).toBe(false);
    expect(pageDeclaresBareDocument(page('https://www.lafonte.example/altro'), at('x'))).toBe(false);
    expect(pageDeclaresBareDocument('<html><body></body></html>', at('x'))).toBe(false);
  });

  it('compares each posting with the section under its own title and reports the URL', async () => {
    const body = page('https://www.lafonte.example/inizia-con-noi');
    const results = await run(sourceDetailSamplesForCrawler('la-fonte', jobs), body);
    for (const result of results) {
      expect(result).toMatchObject({ sourceScope: 'title-heading', sharedBy: 'query', urlAddressesPosting: false, descriptionMismatch: false });
    }
    // the whole page (intro, both roles, footer) is not either posting's source
    expect(results[0].sourceDescriptionLength).toBeLessThan(700);
    const report: Record<string, { total: number; issues: Issue[]; severity?: string }> = { 'la-fonte': { total: 2, issues: [] } };
    const summary = applySourceDetailResults(report, results, 2);
    assignSeverity(report['la-fonte']);
    expect(report['la-fonte'].issues).toMatchObject([{ type: 'source-detail-anchor-missing', count: 2, total: 2 }]);
    expect(report['la-fonte'].issues[0].details?.[0]).toContain('ignores the query');
    expect(summary.sharedDocumentSamples).toEqual({ fragmentAnchored: 0, titleHeading: 2, clientRoute: 0, anchorMissing: 2 });
    expect(summary.descriptionMismatches).toBe(0);
  });

  it('reads the place a fragment gives the posting on a query-shared page, and the URL leads there', async () => {
    const body = page('https://www.lafonte.example/inizia-con-noi');
    const withFragments = jobs.map((job) => ({ ...job, url: `${job.url}#:~:text=${encodeURIComponent(job.title).replace(/-/g, '%2D')}` }));
    const results = await run(sourceDetailSamplesForCrawler('la-fonte', withFragments), body);
    for (const result of results) {
      expect(result).toMatchObject({ sourceScope: 'fragment-anchor', sharedBy: 'query', descriptionMismatch: false });
      expect(result.urlAddressesPosting).toBeUndefined();
    }
    const report: Record<string, { total: number; issues: Issue[]; severity?: string }> = { 'la-fonte': { total: 2, issues: [] } };
    applySourceDetailResults(report, results, 2);
    assignSeverity(report['la-fonte']);
    expect(report['la-fonte'].issues).toEqual([]);
    expect(report['la-fonte'].severity).toBe('OK');
    // dxt-commodities shape: an accordion whose panels have ids
    const accordion = `<html><head><link rel="canonical" href="https://dxt.example/careers/"></head><body><main>
<div class="panel" id="offset_20897_1"><h4><a href="#collapse_20897_1">Junior Power Analyst</a></h4><div id="collapse_20897_1">${role('Power').repeat(4)}</div></div>
<div class="panel" id="offset_20897_2"><h4><a href="#collapse_20897_2">Junior Accountant</a></h4><div id="collapse_20897_2">${role('Accounting').repeat(4)}</div></div>
</main><footer><h3>Offices</h3></footer></body></html>`;
    const dxtJobs = [['Junior Power Analyst', 1, 'Power'], ['Junior Accountant', 2, 'Accounting']].map(([title, n, body]) => ({
      title, url: `https://dxt.example/careers/?panel=20897_${n}#offset_20897_${n}`, location: 'Lugano', sourceLang: 'en', description: role(String(body)).repeat(4),
    }));
    const dxt = await checkSourceDetailsBatch(sourceDetailSamplesForCrawler('dxt', dxtJobs), 1, { fetchPage: fetchFrom(accordion) });
    expect(dxt.map((result) => [result.sourceScope, result.sharedBy, result.descriptionMismatch, result.urlAddressesPosting]))
      .toEqual([['fragment-anchor', 'query', false, undefined], ['fragment-anchor', 'query', false, undefined]]);
  });

  it('keeps the check able to fail on a posting that publishes part of its section', async () => {
    const [teaser] = await run([{ ...sourceDetailSamplesForCrawler('la-fonte', jobs)[0], job: { ...jobs[0], description: role('Stage').slice(0, 150) } }], page('https://www.lafonte.example/inizia-con-noi'));
    expect(teaser).toMatchObject({ sourceScope: 'title-heading', descriptionMismatch: true });
  });

  it('measures a query candidate whose page does not declare the bare document as its own page', async () => {
    const body = page('https://www.lafonte.example/inizia-con-noi?role=stagiaire-la-fonte');
    const [result] = await run(sourceDetailSamplesForCrawler('la-fonte', jobs).slice(0, 1), body);
    expect(result.sourceScope).toBeUndefined();
    expect(result.sharedBy).toBeUndefined();
    expect(result.urlAddressesPosting).toBeUndefined();
  });

  it('keeps an app shell that declares its bare URL canonical a per-vacancy page (BrassRing HomeWithPreLoad)', async () => {
    const shell = `<html><head><link rel="canonical" href="https://jobs.bank.example/Search/Home/HomeWithPreLoad"></head><body><div id="app"></div><div class="jobdetails">${role('Stage').repeat(4)}</div></body></html>`;
    const url = 'https://jobs.bank.example/Search/Home/HomeWithPreLoad?jobid=348358&PageType=jobdetails';
    const sibling = 'https://jobs.bank.example/Search/Home/HomeWithPreLoad?jobid=348353&PageType=jobdetails';
    const bankJobs = [{ ...jobs[0], url }, { ...jobs[1], url: sibling }];
    expect(pageDeclaresBareDocument(shell, url)).toBe(true);
    expect(pageListsSharedPostings(shell, url, bankJobs[0].title, [bankJobs[1].title])).toBe(false);
    const [result] = await run(sourceDetailSamplesForCrawler('bank', bankJobs).slice(0, 1), shell);
    expect(result.sharedBy).toBeUndefined();
    expect(result.sourceScope).toBeUndefined();
  });

  it('ends a section at the next heading of the same or a higher rank, without scripts', () => {
    const block = headingSectionBlock(page('https://www.lafonte.example/inizia-con-noi'), 'Apprendisti/e operatori/trici socioassistenziali AFC');
    expect(block).toContain('Apprendistato');
    expect(block).not.toContain('Contatti');
    expect(block).not.toContain('cookieBanner');
    expect(headingSectionBlock(page(''), 'Ruolo che non esiste')).toBe('');
  });

  it('compares a fragment-shared posting under its title when its anchor is missing (grischapersonal)', async () => {
    const list = `<html><body><table><tbody>
<tr><td><h1>CAD-ZEICHNER (m/w/d)</h1><div>${role('CAD').repeat(4)}</div></td><td><h2>Kontakt</h2></td></tr>
<tr><td><h1>METALLBAUMONTEUR (m/w/d)</h1><div>${role('Metallbau').repeat(4)}</div></td></tr>
</tbody></table></body></html>`;
    const url = 'https://grischapersonal.example/stellen/#job-a49cb87c8254';
    const [result] = await checkSourceDetailsBatch([{
      crawlerKey: 'grischapersonal', url, sharedDocument: true,
      job: { title: 'CAD-ZEICHNER (m/w/d)', url, location: 'Chur', sourceLang: 'de', description: role('CAD').repeat(4) },
    }], 1, { fetchPage: async () => ({ ok: true, status: 200, url: url.split('#')[0], body: list, host: 'grischapersonal.example' }) });
    expect(result).toMatchObject({ sourceScope: 'title-heading', sharedBy: 'fragment', urlAddressesPosting: false, descriptionMismatch: false });
    const report: Record<string, { total: number; issues: Issue[]; severity?: string }> = { grischapersonal: { total: 38, issues: [] } };
    applySourceDetailResults(report, [result], 1);
    assignSeverity(report.grischapersonal);
    expect(report.grischapersonal.issues).toMatchObject([{ type: 'source-detail-anchor-missing', count: 1 }]);
    expect(report.grischapersonal.severity).toBe('WARNING');
  });
});

describe('source detail that presents the vacancy as a PDF (gemeinde-st-moritz, csvm-mustair)', () => {
  const pageUrl = 'https://www.gemeinde.example/offene-stellen/detail/gemeindeschreiber-100';
  const teaserPage = [
    '<html><body><main><p>Schalter-Öffnungszeiten OFFENE STELLEN 17. August 2026</p>',
    '<p>Für die Gemeinde suchen wir einen Gemeindeschreiber 100% (m/w).</p>',
    '<a href="/fileadmin/dokumente/abstimmungsresultate/Wahl_2026.pdf">Download PDF</a>',
    '<a href="/fileadmin/dokumente/stellenausschreibungen/Gemeindeschreiber_2026.pdf">Stelleninserat herunterladen</a>',
    '</main></body></html>',
  ].join('');
  const fullAd = [
    'Verantwortung übernehmen, Wirkung entfalten – für eine moderne und dienstleistungsorientierte Gemeinde. Für die Gemeinde suchen wir einen Gemeindeschreiber 100% (m/w).',
    'Ihre Aufgaben: Leitung der Gemeindekanzlei und Führung der Mitarbeitenden, Protokollführung im Gemeindevorstand und im Gemeinderat, Vorbereitung der Geschäfte und Umsetzung der Beschlüsse, Beratung der Behörden in rechtlichen und organisatorischen Fragen.',
    'Ihr Profil: abgeschlossene Ausbildung als Gemeindeschreiber oder gleichwertige Weiterbildung in der öffentlichen Verwaltung, mehrjährige Führungserfahrung, stilsicheres Deutsch sowie gute Italienischkenntnisse.',
    'Wir bieten: eine vielseitige Kaderfunktion, fortschrittliche Anstellungsbedingungen und ein motiviertes Team.',
  ].join(' ');
  const pdfSha = 'c'.repeat(64);
  const check = (published: string, fetchVacancyPdf: (url: string) => Promise<Record<string, unknown>>, body = teaserPage) => checkSourceDetailsBatch([{
    crawlerKey: 'pdf-fixture',
    url: pageUrl,
    job: { url: pageUrl, location: 'St. Moritz', sourceLang: 'de', description: published },
  }], 1, {
    fetchPage: async () => ({ ok: true, status: 200, url: pageUrl, body, host: 'www.gemeinde.example' }),
    fetchVacancyPdf,
  });

  it('finds the PDF the page names as its job ad, not the other PDFs on it', () => {
    expect(vacancyPdfLink(teaserPage, pageUrl)).toEqual({
      url: 'https://www.gemeinde.example/fileadmin/dokumente/stellenausschreibungen/Gemeindeschreiber_2026.pdf',
      embedded: false,
    });
    expect(vacancyPdfLink('<iframe src="/images/easyblog_articles/319/Pflegehelferin.pdf"></iframe>', pageUrl)).toEqual({
      url: 'https://www.gemeinde.example/images/easyblog_articles/319/Pflegehelferin.pdf',
      embedded: true,
    });
    expect(vacancyPdfLink('<a href="/datenschutz.pdf">Datenschutzerklärung</a>', pageUrl)).toBeNull();
  });

  it('compares a published PDF ad with the PDF instead of the HTML teaser', async () => {
    const fetched: string[] = [];
    const [result] = await check(fullAd, async (url) => { fetched.push(url); return { text: fullAd, bodySha256: pdfSha }; });
    expect(fetched).toEqual(['https://www.gemeinde.example/fileadmin/dokumente/stellenausschreibungen/Gemeindeschreiber_2026.pdf']);
    expect(result).toMatchObject({ descriptionMismatch: false, vacancyPdf: { outcome: 'read', embedded: false } });
    expect(result.sourceDescriptionLength).toBe(fullAd.length);
  });

  it('still flags a parser that publishes only the teaser of a PDF ad', async () => {
    const [result] = await check(
      'Für die Gemeinde suchen wir einen Gemeindeschreiber 100% (m/w). Ab sofort oder nach Vereinbarung, Bewerbung per E-Mail an die Gemeindekanzlei.',
      async () => ({ text: fullAd, bodySha256: pdfSha }),
    );
    expect(result.descriptionMismatch).toBe(true);
  });

  it('keeps the HTML reading when a linked PDF cannot be read, and drops it for an embedded one', async () => {
    const [linked] = await check(fullAd, async () => ({ text: '', error: 'robots.txt disallows it' }));
    expect(linked.vacancyPdf).toMatchObject({ outcome: 'unreadable', embedded: false, reason: 'robots.txt disallows it' });
    expect(linked.sourceDescriptionLength).toBeGreaterThan(0);

    // The frame around the embedded PDF is long enough to be compared: read as
    // the vacancy, it would call the published ad unrelated.
    const frame = 'Neues aus dem CSVM Drucken Donnerstag, 21. Mai 2026 Aktuelles Jobs 2633 Aufrufe Dein Browser unterstützt kein PDF PDF Datei herunterladen Gib deinen Text hier ein Markiert in: job arbeit Agüdanta da chüra Sanitar da salvamaint sün la Val Müstair. ';
    const framePage = `<html><body><main><p>${frame.repeat(2)}</p><iframe src="/images/easyblog_articles/319/Pflegehelferin.pdf"></iframe></main></body></html>`;
    const [withoutRule] = await check(fullAd, null as never, framePage);
    expect(withoutRule.sourceDescriptionLength).toBeGreaterThanOrEqual(200);
    expect(withoutRule.descriptionMismatch).toBe(true);
    const [embedded] = await check(fullAd, async () => ({ text: '', error: 'robots.txt disallows it' }), framePage);
    expect(embedded.vacancyPdf).toMatchObject({ outcome: 'unreadable', embedded: true });
    expect(embedded.sourceDescriptionLength).toBe(0);
    expect(embedded.descriptionMismatch).toBe(false);
    const summary = applySourceDetailResults({ 'pdf-fixture': { total: 1, issues: [] } }, [linked, embedded], 2);
    expect(summary.vacancyPdfPages).toEqual({ read: 0, unreadable: 2, shorterThanPage: 0 });
  });

  // A one-page PDF with a real text layer, built here so the test needs no
  // binary fixture: pdf.js (via unpdf) reads it like any other PDF.
  const minimalPdf = (text: string) => {
    const stream = `BT /F1 12 Tf 40 700 Td (${text.replace(/[()\\]/g, (c) => `\\${c}`)}) Tj ET`;
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    ];
    let out = '%PDF-1.4\n';
    const offsets: number[] = [];
    objects.forEach((body, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
    const xref = out.length;
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
    out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  };
  // Follows redirects through the injected `fetchImpl`, like politeFetch.
  const politeLike = async (url: string, opts: { fetchImpl: (u: string, i: object) => Promise<Response> }) => {
    let current = url;
    for (let hop = 0; hop < 4; hop++) {
      const res = await opts.fetchImpl(current, {});
      if (res.status >= 300 && res.status < 400) {
        current = new URL(res.headers.get('location') || '', current).href;
        continue;
      }
      return { ok: res.ok, status: res.status, url: current, body: await res.text() };
    }
    return { ok: false, status: 0, url: current, body: '' };
  };

  it('keeps the PDF bytes when a .pdf link redirects to an extension-less octet-stream download', async () => {
    const bytes = minimalPdf('Stelleninserat Gemeindeschreiber 100 Prozent Leitung der Gemeindekanzlei und Protokollfuehrung');
    const baseFetch = async (url: string) => (url.endsWith('.pdf')
      ? new Response(null, { status: 302, headers: { location: '/download?id=42' } })
      : new Response(bytes, { status: 200, headers: { 'content-type': 'application/octet-stream' } }));
    const pdf = await fetchVacancyPdfText('https://www.gemeinde.example/stellenausschreibungen/Gemeindeschreiber_2026.pdf', {
      fetchPage: politeLike as never,
      baseFetch: baseFetch as never,
    });

    expect(pdf.text).toContain('Stelleninserat Gemeindeschreiber');
    expect(pdf.bodySha256).toMatch(/^[a-f0-9]{64}$/);
    expect(pdf.bodySha256).toBe(createHash('sha256').update(bytes).digest('hex'));
  });

  it('decides on the %PDF- signature: an HTML error page is not a PDF, robots.txt stays text', async () => {
    const htmlError = async () => new Response('<html><body>404 – Dokument nicht gefunden</body></html>', { status: 200, headers: { 'content-type': 'application/pdf' } });
    expect(await fetchVacancyPdfText('https://www.gemeinde.example/a.pdf', { fetchPage: politeLike as never, baseFetch: htmlError as never }))
      .toEqual({ text: '', error: 'not a pdf' });
    const robots = await createPdfSafeFetch(async () => new Response('User-agent: *\nDisallow: /images/\n', { status: 200 }))('https://www.csvm.example/robots.txt', {});
    expect(await robots.text()).toBe('User-agent: *\nDisallow: /images/\n');
  });

  it('versions the PDF reader with the extractor, so a changed PDF reading invalidates old evidence', () => {
    expect(SOURCE_DETAIL_EXTRACTOR_VERSION_FILES).toContain('scripts/lib/pdf-job-content.mjs');
  });

  it('binds the PDF it read into the replayable evidence', async () => {
    const provenance = { repoHeadSha: 'a'.repeat(40), datasetLastCommit: { sha: 'b'.repeat(40), committedAt: '2026-09-29T05:50:47Z' } };
    const versions = getSourceDetailImplementationVersions();
    const [result] = await checkSourceDetailsBatch([{
      crawlerKey: 'pdf-fixture',
      url: pageUrl,
      job: { url: pageUrl, location: 'St. Moritz', sourceLang: 'de', description: fullAd },
    }], 1, {
      fetchPage: async () => ({ ok: true, status: 200, url: pageUrl, body: teaserPage, host: 'www.gemeinde.example' }),
      fetchVacancyPdf: async () => ({ text: fullAd, bodySha256: pdfSha }),
      evidenceContext: { provenance, versions },
    });
    expect(result.sourceDetailEvidence.linkedDocument).toEqual({
      urlSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      bodySha256: pdfSha,
    });
    expect(replaySourceDetailEvidence(result.sourceDetailEvidence, { provenance, versions })).toMatchObject({ descriptionMismatch: false });
  });
});

describe('source-detail manifest never repeats a request (pwc, run 36562995006)', () => {
  // pwc on 2026-09-29: the first two jobs were the same internship published
  // twice, same URL. jobs.slice(0, 2) requested it twice, the evidence bundle
  // refused the duplicate identity and every sampled crawler became CRITICAL.
  const body = 'Du unterstützt unser Audit-Team bei der Prüfung von Jahresabschlüssen, analysierst Geschäftsprozesse und erstellst Prüfberichte. '.repeat(3);
  const internship = 'https://jobs.pwc.ch/job-vacancies/intern-in-audit-november-2026-bis-april-2027/1f7684c9';
  const pwc = [
    { title: 'Intern in Audit', url: internship, location: 'Zürich', sourceLang: 'de', description: body },
    { title: 'Intern in Audit', url: internship, location: 'Zürich', sourceLang: 'de', description: body },
    { title: 'Consultant Tax', url: 'https://jobs.pwc.ch/job-vacancies/consultant-tax/2a', location: 'Zürich', sourceLang: 'de', description: `${body} Steuern.` },
    { title: 'Consultant Deals', url: 'https://jobs.pwc.ch/job-vacancies/consultant-deals/3b', location: 'Zürich', sourceLang: 'de', description: `${body} Deals.` },
  ];
  const identities = (items: Array<{ crawlerKey: string; url: string }>) => items.map(({ crawlerKey, url }) => `${crawlerKey}:${url}`);
  const page = (description: string) => `<html><head><script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', title: 'Stelle', description, jobLocation: { address: { addressLocality: 'Zürich', addressCountry: 'CH' } } })}</script></head><body></body></html>`;
  const sealedRun = async (items: Array<{ crawlerKey: string; url: string; job: { description: string } }>) => {
    const report: Record<string, { total: number; issues: Issue[]; severity?: string }> = {};
    const { sourceDetailSummary, sourceDetailEvidence } = await runSourceDetailChecks(report, items, {
      provenance: { repoHeadSha: 'a'.repeat(40), datasetLastCommit: { sha: 'b'.repeat(40), committedAt: null } },
      versions: { extractor: 'extractor-v1', normalizer: 'normalizer-v1' },
      checkBatch: (batch: unknown[], concurrency: number, options: object) => checkSourceDetailsBatch(batch as never, concurrency, {
        ...options,
        fetchPage: async (url: string) => ({ ok: true, status: 200, url, body: page(body), host: 'jobs.pwc.ch' }),
      }),
    });
    return { report, sourceDetailSummary, sourceDetailEvidence };
  };

  it('samples the first jobs with distinct URLs, skipping a re-posting for the next job', () => {
    expect(regularSourceSampleIndices(pwc)).toEqual([0, 2]);
    expect(regularSourceSampleIndices([{ url: '' }, { url: 'https://a.test/1' }, { url: 'https://a.test/1' }])).toEqual([1]);
    const items = sourceDetailSamplesForCrawler('pwc', pwc);
    expect(new Set(identities(items)).size).toBe(items.length);
    expect(items.map((item) => item.url)).toEqual([internship, 'https://jobs.pwc.ch/job-vacancies/consultant-tax/2a']);
  });

  it('seals the evidence bundle for that slice: no parse-error, no CRITICAL', async () => {
    const { report, sourceDetailSummary, sourceDetailEvidence } = await sealedRun(sourceDetailSamplesForCrawler('pwc', pwc));
    expect(sourceDetailEvidence).toMatchObject({ requestedCount: 2 });
    expect(sourceDetailEvidence.format).toBe('frontaliere.source-detail-observation-bundle/v1');
    expect(Object.values(report).flatMap((entry) => entry.issues).filter((issue) => issue.type === 'parse-error')).toEqual([]);
    expect(sourceDetailSummary.duplicateRequestsDropped).toBe(0);
  });

  it('keeps distinct identities for postings on one document told apart by their fragment', async () => {
    const shared = [
      { title: 'Infirmier', url: 'https://www.ehnv.example/emplois#offer/4094', location: 'Yverdon-les-Bains', sourceLang: 'fr', description: body },
      { title: 'Médecin', url: 'https://www.ehnv.example/emplois#offer/4402', location: 'Yverdon-les-Bains', sourceLang: 'fr', description: `${body} Médecine.` },
    ];
    const items = sourceDetailSamplesForCrawler('ehnv', shared);
    expect(items).toHaveLength(2);
    expect(items.every((item) => item.sharedDocument)).toBe(true);
    expect(new Set(identities(items)).size).toBe(2);
    const { sourceDetailEvidence } = await sealedRun(items);
    expect(sourceDetailEvidence.format).toBe('frontaliere.source-detail-observation-bundle/v1');
  });

  it('drops a duplicate request that reaches the manifest anyway, and counts it', async () => {
    const [first] = sourceDetailSamplesForCrawler('pwc', pwc);
    const { sourceDetailSummary, sourceDetailEvidence } = await sealedRun([first, { ...first }]);
    expect(sourceDetailEvidence).toMatchObject({ requestedCount: 1 });
    expect(sourceDetailEvidence.format).toBe('frontaliere.source-detail-observation-bundle/v1');
    expect(sourceDetailSummary.duplicateRequestsDropped).toBe(1);
    expect(formatSourceDetailObservationLines(sourceDetailSummary)).toContain('Source detail requests dropped as duplicates of a request of the same crawler: 1 (same URL sampled twice — a sampler defect)');
  });
});

describe('identical-description bucket: severity contract and source verification', () => {
  const hiddenBucket = (count: number, total: number) => ({
    type: 'duplicate-descriptions-desc-only', count, total, message: '', hidden: true,
  });

  it('a crawler whose only finding is the hidden bucket signal is OK, not an unexplained WARNING', () => {
    // 55 crawlers of run 36528331656 (axa-svizzera 2/3, jysk 23/70, …) were
    // WARNING with no printed line: the only issue was this hidden one.
    const entry: Record<string, unknown> & { issues: Issue[] } = { total: 70, issues: [hiddenBucket(23, 70)] };
    expect(issueDrivenSeverity(entry)).toBe('OK');
    assignSeverity(entry);
    expect(entry.severity).toBe('OK');
  });

  it('a visible issue next to the hidden one still makes the crawler WARNING', () => {
    const entry: Record<string, unknown> & { issues: Issue[] } = {
      total: 70,
      issues: [
        hiddenBucket(23, 70),
        { type: 'missing-locales', count: 3, total: 70, message: '3/70 missing 2+ locales' },
      ],
    };
    expect(issueDrivenSeverity(entry)).toBe('WARNING');
    assignSeverity(entry);
    expect(entry.severity).toBe('WARNING');
  });

  it('the chrome ratchet still escalates a universal blob through the hidden signal', () => {
    const report: Record<string, Entry> = { chrome: makeDuplicateEntry(9, 9, 'OK') };
    applyDuplicateDescriptionRatchet(report);
    expect(report.chrome.severity).toBe('CRITICAL');
  });

  describe('duplicateBucketSourceSample', () => {
    const template = 'Du berätst unsere Kundschaft in allen Fragen rund um Versicherung und Vorsorge und baust dein eigenes Netzwerk in der Region auf.';
    const job = (i: number, description: string, url = `https://jobs.example.test/${i}`) => ({
      title: `Stelle ${i}`,
      description,
      url,
    });

    it('picks the first member of the largest bucket outside the regular sample', () => {
      const jobs = [job(0, 'Eigene Beschreibung null mit genug Text'), job(1, 'Eigene Beschreibung eins mit genug Text'), job(2, template), job(3, template)];
      expect(duplicateBucketSourceSample(jobs, fingerprintsForCrawler(jobs, 'desc-only'))).toEqual({ index: 2, bucketSize: 2 });
    });

    it('adds nothing when the regular sample already verifies a bucket member', () => {
      const jobs = [job(0, template), job(1, 'Eigene Beschreibung eins mit genug Text'), job(2, template)];
      expect(duplicateBucketSourceSample(jobs, fingerprintsForCrawler(jobs, 'desc-only'))).toBeNull();
    });

    it('never requests a URL the regular sample already requests', () => {
      const jobs = [
        job(0, 'Eigene Beschreibung null mit genug Text', 'https://jobs.example.test/shared'),
        job(1, 'Eigene Beschreibung eins mit genug Text'),
        job(2, template, 'https://jobs.example.test/shared'),
        job(3, template),
      ];
      expect(duplicateBucketSourceSample(jobs, fingerprintsForCrawler(jobs, 'desc-only'))).toEqual({ index: 3, bucketSize: 2 });
    });

    it('adds nothing when no body repeats', () => {
      const jobs = [job(0, 'Eigene Beschreibung null mit genug Text'), job(1, 'Eigene Beschreibung eins mit genug Text'), job(2, template)];
      expect(duplicateBucketSourceSample(jobs, fingerprintsForCrawler(jobs, 'desc-only'))).toBeNull();
    });
  });

  // End to end through the same fetch → extract → compare path as the audit.
  // The published body is the one both bucket members carry; the source page
  // is the one the sampled member links to.
  const companyBlurb = 'Engel & Völkers ist ein weltweit führendes Dienstleistungsunternehmen in der Vermittlung von hochwertigen Immobilien. Unsere langjährige Erfahrung kombiniert ein starkes regionales und weltweites Netzwerk. Menschen und Immobilien sind uns eine Herzensangelegenheit.';
  const roleBody = [
    'Ihre Aufgaben: Akquise und Aufbau von Neukundenbeziehungen in Ihrem eigenen Farminggebiet. Beratung und Begleitung des gesamten Verkaufsprozesses. Durchführung von Objektbesichtigungen und Verkaufsverhandlungen. Eigenständige Abwicklung der Verkäufe bis zur Beurkundung.',
    'Ihr Profil: Sie sind bereits über fünf Jahre als Immobilienmaklerin oder Immobilienmakler tätig, verfügen über fundierte Markt- und Fachkenntnisse und gehen engagiert auf die individuellen Bedürfnisse Ihrer Kundschaft ein. Einwandfreie Deutschkenntnisse und ein gültiger Führerausweis der Kategorie B werden vorausgesetzt.',
    'Unser Angebot: Sie verantworten in Ihrem Farminggebiet die Immobilienvermarktung, gestalten Ihren Arbeitsalltag flexibel, nutzen das weltweite Netzwerk und bilden sich an der internen Academy weiter. Festanstellung mit leistungsorientierter Provision.',
  ].join(' ');
  const sourcePage = (description: string) => `<html><head><script type="application/ld+json">${JSON.stringify({
    '@type': 'JobPosting',
    title: 'Senior Immobilienmakler/in 100%',
    description,
    jobLocation: { address: { addressLocality: 'Schaffhausen', addressCountry: 'CH' } },
  })}</script></head><body><h1>Senior Immobilienmakler/in 100%</h1></body></html>`;
  const verify = async (published: string, sourceDescription: string) => {
    const url = 'https://jobs.example.test/senior-immobilienmakler';
    const results = await checkSourceDetailsBatch([{
      crawlerKey: 'bucket-fixture',
      url,
      sampleReason: DUPLICATE_BUCKET_SAMPLE_REASON,
      bucketSize: 2,
      job: { url, location: 'Schaffhausen', addressLocality: 'Schaffhausen', sourceLang: 'de', description: published },
    }], 1, {
      fetchPage: async () => ({ ok: true, status: 200, url, body: sourcePage(sourceDescription), host: 'jobs.example.test' }),
    });
    const report: Record<string, { total: number; issues: Issue[]; severity?: string }> = {
      'bucket-fixture': { total: 10, issues: [hiddenBucket(2, 10) as Issue] },
    };
    const summary = applySourceDetailResults(report, results, results.length);
    assignSeverity(report['bucket-fixture']);
    return { entry: report['bucket-fixture'], summary, result: results[0] };
  };

  it('a legitimate template (the source carries the same body) is not a WARNING', async () => {
    const templateBody = `${companyBlurb} ${roleBody}`;
    const { entry, summary, result } = await verify(templateBody, templateBody);
    expect(duplicateBucketSampleOutcome(result)).toBe('matched');
    expect(entry.issues.filter((issue) => !issue.hidden)).toEqual([]);
    expect(entry.severity).toBe('OK');
    expect(summary.duplicateBucketSamples).toMatchObject({ requested: 1, matched: 1, mismatched: 0 });
    expect((entry.issues[0] as Issue & { sourceVerification?: { outcome: string } }).sourceVerification?.outcome).toBe('matched');
  });

  it('a generic fallback (company blurb instead of the role body) stays flagged', async () => {
    const { entry, summary, result } = await verify(companyBlurb, `${companyBlurb} ${roleBody}`);
    expect(duplicateBucketSampleOutcome(result)).toBe('mismatched');
    const mismatch = entry.issues.find((issue) => issue.type === 'source-detail-mismatch') as Issue & { details?: string[] };
    expect(mismatch).toMatchObject({ descriptionMismatches: 1 });
    expect(mismatch.details?.[0]).toMatch(/body shared verbatim by 2 jobs/);
    expect(entry.severity).toBe('WARNING');
    expect(summary.duplicateBucketSamples).toMatchObject({ requested: 1, matched: 0, mismatched: 1 });
  });

  it('a source body too short to contradict anything proves nothing and is counted as such', () => {
    expect(duplicateBucketSampleOutcome({ sourceDescriptionLength: 0 })).toBe('notComparable');
    expect(duplicateBucketSampleOutcome({ fetchFailed: true })).toBe('fetchFailed');
    expect(duplicateBucketSampleOutcome({ processingFailed: true })).toBe('processingFailed');
  });

  it('prints the bucket outcomes on every run', () => {
    const lines = formatSourceDetailObservationLines({
      duplicateBucketSamples: { requested: 87, matched: 46, mismatched: 27, notComparable: 8, fetchFailed: 6, processingFailed: 0 },
    });
    expect(lines).toContain('Identical-description buckets checked against the source: 87 sampled — 46 carry their source body (template), 27 contradicted by it (source-detail-mismatch), 8 source body < 200 chars (proves nothing), 6 fetch failed, 0 processing failed');
  });
});

describe('hasFormChrome', () => {
  // Each pattern came from the 2026-05-18 Centiel After-Sales Technician
  // regression: the regex-split parser ran past the last accordion and
  // swept in WordPress Contact Form 7 widget HTML + footer chrome.
  it('flags the wpcf7 form-control class', () => {
    expect(hasFormChrome('Some text wpcf7-form-control here')).toBe(true);
  });

  it('flags the privacy-checkbox label verbatim', () => {
    expect(hasFormChrome('I agree to the treatment of my personal information.')).toBe(true);
  });

  it('flags the exact CV-upload field label', () => {
    expect(hasFormChrome('Attachment: CV in PDF format, maximum weight 3 Mb')).toBe(true);
  });

  it('flags the "A brief presentation *" placeholder', () => {
    expect(hasFormChrome('A brief presentation *')).toBe(true);
  });

  it('flags the CORPORATE ENQUIRIES footer block', () => {
    expect(hasFormChrome('CORPORATE ENQUIRIES Media & Investor Enquiries')).toBe(true);
  });

  it('does NOT flag legitimate apply-instruction copy from a role PDF', () => {
    // The Centiel role PDFs all end with this sentence. It is legitimate
    // role content (the apply-to address) and must not trigger the chrome
    // signal — that would force a parser fix where none is needed.
    const pdfTail = 'If you identify with this role, please send your application, indicating "After-Sales Technician" in the subject line, to: hr@hq.centiel.com';
    expect(hasFormChrome(pdfTail)).toBe(false);
  });

  it('does NOT flag a generic role description', () => {
    const desc = 'We are looking for a Senior Engineer to join our team in Lugano. Responsibilities include designing systems, reviewing code, and mentoring junior engineers.';
    expect(hasFormChrome(desc)).toBe(false);
  });
});

describe('effectiveDescription (issue #3432 — burkhalter-group false positive)', () => {
  it('prefers descriptionByLocale over a stale/thin top-level description', () => {
    const richIt =
      'Per il nostro cliente cerchiamo un elettricista qualificato con esperienza in impianti industriali. ' +
      'Le responsabilità includono la manutenzione, la diagnosi guasti e la posa di nuovi impianti elettrici in tutta la regione.';
    const job = {
      // Stale placeholder left behind by a crawler re-run that failed to
      // refresh the top-level field (the burkhalter-group merge-function gap).
      description: 'Elettricista presso Burkhalter, Lugano',
      descriptionByLocale: { it: richIt, en: '', de: '', fr: '' },
    };
    expect(effectiveDescription(job)).toBe(richIt);
  });

  it('checks locales in it, en, de, fr order and returns the first rich candidate', () => {
    const richEn =
      'We are looking for a qualified electrician with experience in industrial installations. ' +
      'Responsibilities include maintenance, fault diagnosis, and installation of new electrical systems.';
    const job = {
      description: 'thin',
      descriptionByLocale: { it: 'troppo corto', en: richEn, de: '', fr: '' },
    };
    expect(effectiveDescription(job)).toBe(richEn);
  });

  it('falls back to the top-level description when no locale slot is rich enough', () => {
    const job = {
      description: 'the only content available',
      descriptionByLocale: { it: 'corto', en: '', de: '', fr: '' },
    };
    expect(effectiveDescription(job)).toBe('the only content available');
  });

  it('falls back to the top-level description when descriptionByLocale is absent', () => {
    const job = { description: 'legacy-only job with no locale map' };
    expect(effectiveDescription(job)).toBe('legacy-only job with no locale map');
  });

  it('falls back to an empty string when neither field carries content', () => {
    expect(effectiveDescription({})).toBe('');
    expect(effectiveDescription(null)).toBe('');
  });
});

describe('source-detail unobserved split by source observability', () => {
  // A source that serves no `JobPosting` node cannot be read wrong, so
  // `unobserved` on it is a true statement about the source, not a parser
  // defect. These pin the BEHAVIOUR of that split — which issues come out and
  // which severity the audit's own rule then derives — because the severity
  // chain turns ANY remaining issue into a WARNING, so the only way to stop
  // being a WARNING is to emit no issue at all.
  const unobservedSample = (overrides: Record<string, unknown>) => ({
    crawlerKey: 'fixture',
    url: 'https://example.test/fixture',
    sourceLocation: '',
    publishedLocation: 'Lugano',
    locationChecked: false,
    locationInconclusive: false,
    sourceDescriptionLength: 0,
    publishedDescriptionLength: 400,
    descriptionMismatch: false,
    ...overrides,
  });
  const freshEntry = () => ({ total: 1, issues: [] as Issue[], severity: 'OK' as const });
  const derivedSeverity = (entry: Entry) =>
    sourceDetailSeverity(entry) || issueDrivenSeverity(entry);

  it('raises no issue for a source that served no JobPosting node', () => {
    const report = { fixture: freshEntry() };
    const summary = applySourceDetailResults(
      report,
      [unobservedSample({ sourceHasStructuredVacancy: false })],
      1,
    );

    expect(report.fixture.issues).toEqual([]);
    expect(derivedSeverity(report.fixture as Entry)).not.toBe('WARNING');
    expect(summary).toMatchObject({ unobserved: 1, unobservedSourceMute: 1 });
    expect(formatSourceDetailObservationLines(summary)).toContain(
      'Source detail unobserved split: 1 source served no JobPosting structured data (no issue raised), 0 served one and still read as nothing (parser finding)',
    );
  });

  it('keeps the unobserved warning when a JobPosting was served and read as nothing', () => {
    const report = { fixture: freshEntry() };
    const summary = applySourceDetailResults(
      report,
      [unobservedSample({ sourceHasStructuredVacancy: true })],
      1,
    );

    expect(report.fixture.issues).toHaveLength(1);
    expect(report.fixture.issues[0]).toMatchObject({
      type: 'source-detail-unobserved',
      unobserved: 1,
    });
    expect(derivedSeverity(report.fixture as Entry)).toBe('WARNING');
    expect(summary).toMatchObject({ unobserved: 1, unobservedSourceMute: 0 });
  });

  it('treats a missing observability flag as the parser case, never as silence', () => {
    const report = { fixture: freshEntry() };
    const summary = applySourceDetailResults(report, [unobservedSample({})], 1);

    expect(report.fixture.issues[0]).toMatchObject({ type: 'source-detail-unobserved' });
    expect(derivedSeverity(report.fixture as Entry)).toBe('WARNING');
    expect(summary).toMatchObject({ unobservedSourceMute: 0 });
  });

  it('splits the old unobserved total without losing a single sample', () => {
    const report = {
      mute: freshEntry(),
      leaky: freshEntry(),
      mixed: freshEntry(),
    };
    const results = [
      unobservedSample({ crawlerKey: 'mute', sourceHasStructuredVacancy: false }),
      unobservedSample({ crawlerKey: 'mute', sourceHasStructuredVacancy: false }),
      unobservedSample({ crawlerKey: 'leaky', sourceHasStructuredVacancy: true }),
      unobservedSample({ crawlerKey: 'mixed', sourceHasStructuredVacancy: false }),
      unobservedSample({ crawlerKey: 'mixed', sourceHasStructuredVacancy: true }),
      // Observable sample: must stay out of both counters.
      unobservedSample({
        crawlerKey: 'mixed',
        sourceLocation: 'Lugano',
        sourceHasStructuredVacancy: true,
      }),
    ];
    const summary = applySourceDetailResults(report, results, results.length);

    // The reclassification may not lose cases: every sample the old single
    // counter would have taken is still in exactly one of the two.
    const parserFindings = report.mute.issues.concat(report.leaky.issues, report.mixed.issues)
      .filter((issue) => issue.type === 'source-detail-unobserved')
      .reduce((sum, issue) => sum + Number((issue as { unobserved?: number }).unobserved || 0), 0);
    expect(summary.unobservedSourceMute + parserFindings).toBe(summary.unobserved);
    expect(summary.unobserved).toBe(5);
    expect(summary.unobservedSourceMute).toBe(3);

    expect(report.mute.issues).toEqual([]);
    expect(derivedSeverity(report.mute as Entry)).not.toBe('WARNING');
    expect(derivedSeverity(report.leaky as Entry)).toBe('WARNING');
    expect(derivedSeverity(report.mixed as Entry)).toBe('WARNING');
  });
});
