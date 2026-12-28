import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * «The source says it is closed» against «this run could not use it».
 *
 * 2026-12-24: 112 vacancies still in the listing left the site in a run that
 * reported success, because the parser dropped them without a trace and two
 * such runs exhaust the miss grace. The pipeline runs for real here, with the
 * real merge; only I/O and network are stubbed.
 */
const COMPANY_KEY = 'listed-retention-test';

const mocks = vi.hoisted(() => ({
  archiveRemovedJobsToSlice: vi.fn((jobs: object[]) => jobs.length),
  assembleJobsDataset: vi.fn(async () => undefined),
  readExistingCrawlerJobs: vi.fn((): object[] => []),
  runDedicatedBaseCrawler: vi.fn(async () => undefined),
  validateDedicatedLocaleCoverage: vi.fn(() => undefined),
  writeJobsCrawlerSlice: vi.fn(),
  writeJobsCrawlerSliceVerified: vi.fn(async () => ({ written: true, shrinkAccepted: false })),
  writeSummaryCrawlerSlice: vi.fn(() => undefined),
  registerCrawlerSummaryGuard: vi.fn(),
  markCrawlerSummaryAbortKind: vi.fn(),
  isConnectionLevelFetchError: vi.fn(() => false),
  detectBoilerplateDescriptions: vi.fn(() => ({ boilerplateJobs: [], totalJobs: 1, boilerplateCount: 0, ratio: 0 })),
  isSystemicBoilerplateFailure: vi.fn(() => false),
}));

vi.mock('../scripts/jobs-url-helper.mjs', () => ({
  snapshotJobSlugs: (jobs: Array<{ id?: string }>) => new Map(jobs.map((job) => [job.id, job])),
  computeCrawlDiff: (before: Map<string, object>, after: Map<string, object>) => ({
    newJobs: [],
    updatedJobs: [],
    removedJobs: [...before.entries()]
      .filter(([id]) => !after.has(id))
      .map(([, job]) => job),
    unchangedJobs: [],
    unchangedCount: 0,
  }),
  printCrawlChangeSummary: vi.fn(),
  writeCrawlChangeSummaryToGH: vi.fn(),
  printPublishedJobUrls: vi.fn(),
  writeJobsSummary: vi.fn(),
  setCrawlerStartTime: vi.fn(),
  getCrawlerElapsedMs: vi.fn(() => 25),
}));

vi.mock('../scripts/assemble-jobs-dataset.mjs', () => ({
  writeJobsCrawlerSlice: mocks.writeJobsCrawlerSlice,
  writeJobsCrawlerSliceVerified: mocks.writeJobsCrawlerSliceVerified,
  writeSummaryCrawlerSlice: mocks.writeSummaryCrawlerSlice,
  registerCrawlerSummaryGuard: mocks.registerCrawlerSummaryGuard,
  markCrawlerSummaryAbortKind: mocks.markCrawlerSummaryAbortKind,
  assembleJobsDataset: mocks.assembleJobsDataset,
  readExistingCrawlerJobs: mocks.readExistingCrawlerJobs,
  detectBoilerplateDescriptions: mocks.detectBoilerplateDescriptions,
  isSystemicBoilerplateFailure: mocks.isSystemicBoilerplateFailure,
}));

vi.mock('../scripts/lib/dedicated-crawler-common.mjs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../scripts/lib/dedicated-crawler-common.mjs')>()),
  runDedicatedBaseCrawler: mocks.runDedicatedBaseCrawler,
  validateDedicatedLocaleCoverage: mocks.validateDedicatedLocaleCoverage,
}));

vi.mock('../scripts/lib/expired-jobs-archive.mjs', () => ({
  archiveRemovedJobsToSlice: mocks.archiveRemovedJobsToSlice,
  readExpiredSlice: vi.fn(() => []),
}));

vi.mock('../scripts/lib/transient-fetch.mjs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../scripts/lib/transient-fetch.mjs')>();
  return {
    RETRYABLE_STATUS: new Set([500, 502, 503, 504]),
    WAF_IP_BLOCK_STATUS: new Set([403]),
    isTransientFetchError: vi.fn(() => false),
    isConnectionLevelFetchError: mocks.isConnectionLevelFetchError,
    fetchWithRetry: vi.fn(),
    isRetryBudgetExhausted: actual.isRetryBudgetExhausted,
  };
});

vi.mock('../scripts/lib/jina-proxy.mjs', () => ({
  fetchHtmlViaJinaWithRetry: vi.fn(),
  rescueHtmlIfChallenged: vi.fn(),
}));

vi.mock('../scripts/lib/prospector/public-fetch-policy.mjs', () => ({
  fetchFollowingValidatedRedirects: vi.fn(),
}));

vi.mock('../scripts/lib/slug-truncate.mjs', () => ({
  truncateSlugAtWordBoundary: (value: string, maxLength: number) => value.slice(0, maxLength),
}));

import {
  runStandardCrawlerPipeline,
} from '../scripts/lib/crawler-template.mjs';
import { listedUnpublishedWarning, splitListedUnpublished } from '../scripts/lib/listed-vacancy-retention.mjs';
import { keepSlugsUnique } from '../scripts/lib/unique-slug-guard.mjs';

const SCRATCH_PATH = path.join(os.tmpdir(), `frontaliere-jobs-scratch-${COMPANY_KEY}.json`);
const SOURCE_BODY = Array(60).fill('source').join(' ');
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
const url = (n: number) => `https://example.com/offene-stellen/stelle-${n}`;

const job = (n: number, extra: Record<string, unknown> = {}) => ({
  id: `job-${n}`,
  slug: `stored-job-${n}`,
  slugByLocale: { de: `stored-job-${n}` },
  title: `Stelle ${n}`,
  titleByLocale: { de: `Stelle ${n}` },
  url: url(n),
  company: 'Example AG',
  companyKey: COMPANY_KEY,
  location: 'Luzern',
  canton: 'LU',
  sourceLang: 'de',
  description: SOURCE_BODY,
  descriptionByLocale: { de: SOURCE_BODY },
  crawledAt: hoursAgo(30),
  ...extra,
});
// Already charged one miss, more than the minimum interval ago: the next one retires it.
const onItsLastMiss = (n: number) => job(n, { crawlerMissStreak: 1, crawlerMissAt: hoursAgo(30) });

async function written(listedVacancyUrls: string[] | undefined, config: { closureCheck?: boolean } = {}) {
  mocks.readExistingCrawlerJobs.mockReturnValue([job(1), onItsLastMiss(2), onItsLastMiss(3)]);
  await runStandardCrawlerPipeline({
    companyKey: COMPANY_KEY,
    companyLabel: 'Example AG',
    root: os.tmpdir(),
    fetchJobs: async () => Object.assign([job(1, { slug: 'stored-job-1' })], { listedVacancyUrls, discoveredCount: 3 }),
    isCompanyJob: (row: { companyKey?: string }) => row.companyKey === COMPANY_KEY,
    defaultSourceLang: 'de',
    ...config,
  });
  const [, jobs] = mocks.writeJobsCrawlerSliceVerified.mock.calls.at(-1) as unknown as [string, any[]];
  return jobs;
}

describe('a vacancy the source still lists', () => {
  afterEach(() => {
    vi.clearAllMocks();
    fs.rmSync(SCRATCH_PATH, { force: true });
  });

  it('keeps even old unobserved rows in an opt-in partial detail write', async () => {
    const retained = onItsLastMiss(2);
    const veryOld = job(3, { crawledAt: hoursAgo(90 * 24), crawlerMissStreak: 2 });
    const fresh = job(1);
    mocks.readExistingCrawlerJobs.mockReturnValue([retained, veryOld]);
    await runStandardCrawlerPipeline({
      companyKey: COMPANY_KEY,
      companyLabel: 'Example AG',
      root: os.tmpdir(),
      fetchJobs: async () => ({
        jobs: [fresh], listedVacancyUrls: [fresh.url, retained.url],
        fetchOutcome: 'source_extraction_failed', incompleteDetailSnapshot: true,
      }),
      isCompanyJob: (row: { companyKey?: string }) => row.companyKey === COMPANY_KEY,
      defaultSourceLang: 'de',
      preserveExistingOnIncompleteDetail: true,
    });
    expect(mocks.writeJobsCrawlerSlice).toHaveBeenCalledWith(
      COMPANY_KEY,
      expect.arrayContaining([expect.objectContaining({ id: veryOld.id, crawledAt: veryOld.crawledAt, crawlerMissStreak: 2 })]),
      expect.objectContaining({
        forbidRetirement: true, skipRetiredArchive: true,
        observedJobs: [expect.objectContaining({ id: fresh.id })],
      }),
    );
    expect(mocks.writeJobsCrawlerSliceVerified).not.toHaveBeenCalled();
    expect(mocks.archiveRemovedJobsToSlice).not.toHaveBeenCalled();
  });

  it('stays, unchanged and with its miss streak cleared, while the unlisted one retires', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const jobs = await written([url(1), `${url(2)}/`]);
    expect(jobs.map((row) => row.id).sort()).toEqual(['job-1', 'job-2']);
    const kept = jobs.find((row) => row.id === 'job-2');
    expect(kept).toMatchObject({ slug: 'stored-job-2', url: url(2), location: 'Luzern' });
    expect(kept).not.toHaveProperty('crawlerMissStreak');
    expect(kept).not.toHaveProperty('crawlerMissAt');
    expect(warn.mock.calls.flat().join('\n')).toContain('left 1/2 listed vacancies unpublished');
    expect(mocks.writeSummaryCrawlerSlice.mock.calls.at(-1)?.[0 as never])
      .toMatchObject({ listedUnpublishedCount: 1, listedRetainedCount: 1 });
    warn.mockRestore();
  });

  it('changes nothing for a parser that reports no listing', async () => {
    const jobs = await written(undefined);
    expect(jobs.map((row) => row.id)).toEqual(['job-1']);
  });
});

describe('a vacancy gone from the listing', () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fs.rmSync(SCRATCH_PATH, { force: true });
  });

  it('is read on its own page before it retires', async () => {
    vi.stubEnv('CRAWLER_CLOSURE_CHECK', '1');
    const page = `<script type="application/ld+json">{"@type":"JobPosting","title":"Stelle 2"}</script>`;
    const read = vi.fn(async (input: string) => (String(input) === url(2)
      ? new Response(page, { status: 200 })
      : new Response('', { status: 404 })));
    vi.stubGlobal('fetch', read);
    const jobs = await written([url(1)], { closureCheck: true });
    expect(jobs.map((row) => row.id).sort()).toEqual(['job-1', 'job-2']);
    expect(jobs.find((row) => row.id === 'job-2')).toMatchObject({ slug: 'stored-job-2', url: url(2) });
    expect(jobs.find((row) => row.id === 'job-2')).not.toHaveProperty('crawlerMissStreak');
    expect(read.mock.calls.map(([input]) => String(input)).sort()).toEqual([url(2), url(3)]);
  });

  it('gets no extension from a source that is not declared', async () => {
    vi.stubEnv('CRAWLER_CLOSURE_CHECK', '1');
    const read = vi.fn(async () => new Response('', { status: 200 }));
    vi.stubGlobal('fetch', read);
    const jobs = await written([url(1)]);
    expect(jobs.map((row) => row.id)).toEqual(['job-1']);
    expect(read).not.toHaveBeenCalled();
  });
});

describe('splitListedUnpublished', () => {
  const keyOf = (row: { url?: string }) => String(row.url || '').replace(/\/$/, '');

  it('warns only above one listed vacancy in five', () => {
    const fresh = [1, 2, 3, 4].map((n) => ({ url: url(n) }));
    const listedUrls = [1, 2, 3, 4, 5].map(url);
    const atLimit = splitListedUnpublished({ stored: [], fresh, listedUrls, keyOf });
    expect(listedUnpublishedWarning('X', atLimit)).toBe('');
    const above = splitListedUnpublished({ stored: [], fresh: fresh.slice(1), listedUrls, keyOf });
    expect(listedUnpublishedWarning('X', above)).toContain('2/5');
  });
});

describe('keepSlugsUnique', () => {
  const keyOf = (row: { url?: string }) => String(row.url || '');
  const posting = (n: number, slug: string, previous: string[] = []) => ({
    url: url(n),
    slug,
    slugByLocale: { it: `posto-${n}`, de: slug },
    previousSlugsByLocale: { de: previous },
  });

  it('keeps the stored slugs of two postings a merge moved onto one', () => {
    const stored = [posting(1, 'stelle-luzern'), posting(2, 'stelle-luzern-b2')];
    const merged = [
      posting(1, 'stelle-ostschweiz', ['stelle-luzern']),
      posting(2, 'stelle-ostschweiz', ['stelle-luzern-b2']),
    ];
    expect(keepSlugsUnique({ stored, merged, keyOf })).toBe(2);
    expect(merged.map((row) => row.slugByLocale.de)).toEqual(['stelle-luzern', 'stelle-luzern-b2']);
    expect(merged.map((row) => row.slug)).toEqual(['stelle-luzern', 'stelle-luzern-b2']);
    expect(merged[0].previousSlugsByLocale.de).toEqual([]);
  });

  it('suffixes from the id when the new slug and the old one are both taken', () => {
    const stored = [posting(1, 'x'), posting(2, 'x-holder'), posting(3, 'z'), posting(4, 'z-holder')];
    stored[1].slugByLocale.de = 'x';
    stored[3].slugByLocale.de = 'z';
    const merged = [posting(1, 'y', ['x']), posting(2, 'x'), posting(3, 'y', ['z']), posting(4, 'z')];
    keepSlugsUnique({ stored, merged, keyOf });
    const slugs = merged.map((row) => row.slugByLocale.de);
    expect(new Set(slugs).size).toBe(4);
    expect(slugs[0]).toMatch(/^y-[0-9a-f]{8}$/);
    expect(slugs.slice(1)).toEqual(['x', 'y', 'z']);
    expect(merged[0].slug).toBe(slugs[0]);
  });

  it('does not freeze a slug printed from a program value', () => {
    const stored = [posting(1, 'stelle-object-object')];
    const merged = [
      posting(1, 'stelle-luzern'),
      posting(2, 'stelle-luzern'),
    ];
    keepSlugsUnique({ stored, merged, keyOf });
    expect(merged[0].slugByLocale.de).toMatch(/^stelle-luzern-[0-9a-f]{8}$/);
    expect(merged[0].previousSlugsByLocale.de).toContain('stelle-object-object');
    expect(merged[1].slugByLocale.de).toBe('stelle-luzern');
  });

  it('suffixes a clean base when the shared slug prints a program value', () => {
    const stored = [posting(1, 'alt'), posting(2, 'alt-holder')];
    stored[1].slugByLocale.de = 'alt';
    const named = (row: ReturnType<typeof posting>) => ({
      ...row, title: 'Maler undefined', company: 'Muster AG', location: 'Bern',
    });
    const merged = [
      named(posting(1, 'maler-undefined-muster-ag-bern')),
      named(posting(2, 'alt')),
      named(posting(3, 'maler-undefined-muster-ag-bern')),
    ];
    keepSlugsUnique({ stored, merged, keyOf });
    expect(merged[0].slugByLocale.de).toMatch(/^maler-muster-ag-bern-[0-9a-f]{8}$/);
    expect(merged[2].slugByLocale.de).toBe('maler-undefined-muster-ag-bern');
  });

  it('lets a slug change that collides with nothing', () => {
    const merged = [posting(1, 'stelle-ostschweiz', ['stelle-luzern'])];
    expect(keepSlugsUnique({ stored: [posting(1, 'stelle-luzern')], merged, keyOf })).toBe(0);
    expect(merged[0].slugByLocale.de).toBe('stelle-ostschweiz');
  });
});
