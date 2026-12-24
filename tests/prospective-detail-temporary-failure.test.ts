/**
 * A Prospective vacancy page answering 429 / 5xx must not replace the stored
 * description with the shorter listing text: the merge took that for a changed
 * source, dropped the translations and queued the job for retranslation, and
 * the next successful read did it again.
 *
 * The pipeline runs for real from the parser to the slice writer (same merge as
 * production); only I/O and the network are replaced.
 */
import fs, { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  stored: [] as object[],
  writeSlice: vi.fn(async (_key: string, _jobs: object[]) => ({ written: true, shrinkAccepted: false })),
}));

vi.mock('../scripts/assemble-jobs-dataset.mjs', () => ({
  writeJobsCrawlerSlice: vi.fn(),
  writeJobsCrawlerSliceVerified: mocks.writeSlice,
  writeSummaryCrawlerSlice: vi.fn(),
  registerCrawlerSummaryGuard: vi.fn(),
  markCrawlerSummaryAbortKind: vi.fn(),
  assembleJobsDataset: vi.fn(async () => undefined),
  readExistingCrawlerJobs: vi.fn(() => structuredClone(mocks.stored)),
  detectBoilerplateDescriptions: vi.fn(() => ({ boilerplateJobs: [], totalJobs: 1, boilerplateCount: 0, ratio: 0 })),
  isSystemicBoilerplateFailure: vi.fn(() => false),
}));

vi.mock('../scripts/jobs-url-helper.mjs', () => ({
  snapshotJobSlugs: (jobs: Array<{ id?: string }>) => new Map(jobs.map((job) => [job.id, job])),
  computeCrawlDiff: () => ({ newJobs: [], updatedJobs: [], removedJobs: [], unchangedJobs: [], unchangedCount: 0 }),
  printCrawlChangeSummary: vi.fn(),
  writeCrawlChangeSummaryToGH: vi.fn(),
  printPublishedJobUrls: vi.fn(),
  writeJobsSummary: vi.fn(),
  setCrawlerStartTime: vi.fn(),
  getCrawlerElapsedMs: vi.fn(() => 25),
}));

vi.mock('../scripts/lib/expired-jobs-archive.mjs', () => ({
  archiveRemovedJobsToSlice: vi.fn(() => 0),
  readExpiredSlice: vi.fn(() => []),
}));

vi.mock('../scripts/lib/dedicated-crawler-common.mjs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../scripts/lib/dedicated-crawler-common.mjs')>()),
  runDedicatedBaseCrawler: vi.fn(async () => undefined),
  validateDedicatedLocaleCoverage: vi.fn(),
}));

// No 2.5 s platform pacing in tests: the stubbed fetch is the transport.
vi.mock('../scripts/lib/prospective-platform-fetch.mjs', () => ({
  prospectivePlatformFetch: (fetchImpl: unknown) => fetchImpl,
}));

import { runStandardCrawlerPipeline } from '../scripts/lib/crawler-template.mjs';
import { createProspectiveChParser } from '../scripts/lib/prospective-ch-job-parser-common.mjs';
import { deferDetailBody, restoreDeferredDetailBodies } from '../scripts/lib/deferred-detail-body.mjs';

const FIXTURES = path.resolve(process.cwd(), 'tests/fixtures/prospective-detail');
const fixture = (name: string) => readFileSync(path.join(FIXTURES, name), 'utf8');
const COMPANY_KEY = 'prospective-temporary-failure-test';
const SCRATCH_PATH = path.join(os.tmpdir(), `frontaliere-jobs-scratch-${COMPANY_KEY}.json`);

const parser = createProspectiveChParser({
  companyKey: COMPANY_KEY,
  companyName: 'Equans Switzerland',
  companyDomain: 'equans.ch',
  mediumId: '1004089',
  defaultCanton: 'ZH',
  defaultCity: 'Zürich',
  defaultPostalCode: '8005',
  detailPageDescription: true,
});

function stubSource(detail: number | Error) {
  const listing = JSON.parse(fixture('equans-listing-technicien-cvc.json'));
  const html = fixture('equans-technicien-cvc.html');
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('/public/v1/medium/')) return { ok: true, status: 200, json: async () => listing };
    if (detail instanceof Error) throw detail;
    return {
      ok: detail === 200,
      status: detail,
      url,
      headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? 'text/html' : null) },
      text: async () => (detail === 200 ? html : ''),
    };
  }));
}

const TRANSLATIONS = {
  it: {
    title: 'Tecnico di riscaldamento e ventilazione',
    description: 'Sotto la responsabilità del capo settore esegui la manutenzione preventiva e correttiva degli impianti di ventilazione, riscaldamento e climatizzazione presso clienti industriali, del terziario e alberghieri.',
  },
  en: {
    title: 'Heating and ventilation technician',
    description: 'Reporting to the head of section, you carry out preventive and corrective maintenance on ventilation, heating and air conditioning systems at industrial, service sector and hotel sites across the region.',
  },
  de: {
    title: 'Servicetechniker Heizung und Lüftung',
    description: 'Unter der Leitung des Bereichsleiters übernehmen Sie die vorbeugende und korrigierende Wartung von Lüftungs-, Heizungs- und Klimaanlagen an Industrie-, Dienstleistungs- und Hotelstandorten in der Region.',
  },
};

// Page-only text (benefits, employer paragraph). On the tenants that read the
// vacancy page the listing is 9-45 % of it; under the merge's drift floor the
// short text also costs the translations.
const PAGE_ONLY = Array.from({ length: 2000 }, (_, i) => `avantage${i.toString(36)}`).join(' ');

/** The record a run with a readable page stored, after translation. */
async function storedRecord() {
  stubSource(200);
  const [job] = await parser.fetchAllJobs();
  delete job.needsRetranslation;
  job.description = `${job.description}\n${PAGE_ONLY}`;
  job.descriptionByLocale[job.sourceLang] = job.description;
  for (const [locale, text] of Object.entries(TRANSLATIONS)) {
    job.titleByLocale[locale] = text.title;
    job.descriptionByLocale[locale] = text.description;
    job.slugByLocale[locale] = `${text.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-equans`;
  }
  return job;
}

async function crawl(detail: number | Error) {
  stubSource(detail);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prospective-temporary-root-'));
  try {
    await runStandardCrawlerPipeline({
      companyKey: COMPANY_KEY,
      companyLabel: 'Prospective Temporary Failure Test',
      root,
      fetchJobs: parser.fetchAllJobs,
      isCompanyJob: () => true,
      isTrustedDomain: () => true,
      defaultSourceLang: 'fr',
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  const written = mocks.writeSlice.mock.calls.at(-1)?.[1] as Array<Record<string, any>>;
  expect(written).toHaveLength(1);
  return written[0];
}

afterEach(() => {
  mocks.stored = [];
  mocks.writeSlice.mockClear();
  fs.rmSync(SCRATCH_PATH, { force: true });
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('Prospective vacancy page temporarily unreadable', () => {
  it.each([
    ['HTTP 408', 408],
    ['HTTP 425', 425],
    ['HTTP 429', 429],
    ['HTTP 503', 503],
    ['a network error', new TypeError('fetch failed')],
    ['a timeout', new DOMException('The operation was aborted due to timeout', 'TimeoutError')],
  ])('keeps the stored description and translations on %s', async (_label, detail) => {
    vi.stubEnv('JOBS_CRAWLER_RETRIES', '0');
    const stored = await storedRecord();
    mocks.stored = [stored];

    const job = await crawl(detail);

    expect(job.description).toBe(stored.description);
    expect(job.descriptionByLocale).toEqual(stored.descriptionByLocale);
    expect(job.needsRetranslation).toBeFalsy();
  });

  it('keeps today behaviour when the page is gone (404): listing text, translations redone', async () => {
    const stored = await storedRecord();
    mocks.stored = [stored];

    const job = await crawl(404);

    expect(job.description).toContain('Aufgaben:');
    expect(job.description).not.toContain('Voici ce que nous vous offrons');
    expect(Object.keys(job.descriptionByLocale)).toEqual([stored.sourceLang]);
    expect(job.needsRetranslation).toBe(true);
  });

  it('invents nothing for a new vacancy on 429: the listing text, read again next run', async () => {
    const job = await crawl(429);

    expect(job.description).toContain('Aufgaben:');
    expect(job.description).not.toContain('Voici ce que nous vous offrons');
    expect(job.needsRetranslation).toBe(true);
  });

  it('does not restore under a reused requisition: same URL, another source title', async () => {
    const stored = await storedRecord();
    // Same employer, same page address, same boilerplate: only the role differs.
    stored.title = 'Chef de projet ventilation H/F';
    stored.titleByLocale = { ...stored.titleByLocale, [stored.sourceLang]: stored.title };
    mocks.stored = [stored];

    const job = await crawl(429);

    expect(job.description).toContain('Aufgaben:');
    expect(job.description).not.toContain('Voici ce que nous vous offrons');
  });

  it('does not restore a stored body that belongs to another vacancy', async () => {
    const stored = await storedRecord();
    stored.description = Array(80).fill('Ganz andere Stelle im Lager.').join(' ');
    stored.descriptionByLocale = { ...stored.descriptionByLocale, [stored.sourceLang]: stored.description };
    mocks.stored = [stored];

    const job = await crawl(429);

    expect(job.description).toContain('Aufgaben:');
    expect(job.description).not.toContain('Ganz andere Stelle');
  });
});

describe('restoreDeferredDetailBodies', () => {
  const URL_A = 'https://jobs.example.ch/offene-stellen/careers';
  const storedRow = (title: string) => ({
    url: URL_A, title, sourceLang: 'de', titleByLocale: { de: title },
    description: 'Gespeicherte Stellenbeschreibung', descriptionByLocale: { de: 'Gespeicherte Stellenbeschreibung' },
  });
  const freshRow = (title: string, { deferred = true } = {}) => {
    const job = { url: URL_A, title, sourceLang: 'de', description: 'Kurztext', descriptionByLocale: { de: 'Kurztext' } };
    if (deferred) deferDetailBody(job, () => true);
    return job;
  };

  it('gives no body to two fresh records that share one identity', () => {
    const jobs = [freshRow('Pflegefachperson'), freshRow('Pflegefachperson')];

    expect(restoreDeferredDetailBodies(jobs, [storedRow('Pflegefachperson')])).toBe(0);
    expect(jobs.map((job) => job.description)).toEqual(['Kurztext', 'Kurztext']);
  });

  it('counts a readable twin too: the identity is ambiguous either way', () => {
    const jobs = [freshRow('Pflegefachperson'), freshRow('Pflegefachperson', { deferred: false })];

    expect(restoreDeferredDetailBodies(jobs, [storedRow('Pflegefachperson')])).toBe(0);
  });

  it('matches the source title across case, punctuation and entity encoding', () => {
    const jobs = [freshRow('Fachperson Pflege &amp; Betreuung (a)')];

    expect(restoreDeferredDetailBodies(jobs, [storedRow('Fachperson  pflege & Betreuung a')])).toBe(1);
  });

  it('keeps the mark through object spreads, the only copy the runners make', () => {
    const jobs = [{ ...freshRow('Pflegefachperson') }];

    expect(restoreDeferredDetailBodies(jobs, [storedRow('Pflegefachperson')])).toBe(1);
  });
});
