import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The standard pipeline with its collaborators mocked (same approach as
// crawler-template-authoritative-empty.test.ts); spontaneous-channels is REAL.
const mocks = vi.hoisted(() => ({
  archiveRemovedJobsToSlice: vi.fn(() => 0),
  assembleJobsDataset: vi.fn(async () => undefined),
  readExistingCrawlerJobs: vi.fn((): object[] => []),
  runDedicatedBaseCrawler: vi.fn(async () => undefined),
  // fresh wins; stored rows the feed did not carry are kept (miss grace) unless the run is authoritative
  mergePreserveLocaleData: vi.fn((existing: Array<{ url: string }>, fresh: Array<{ url: string }>, opts: { retainMissingJobs?: boolean } = {}) => (
    opts.retainMissingJobs === false
      ? fresh
      : [...fresh, ...existing.filter((job) => !fresh.some((f) => f.url === job.url))]
  )),
  validateDedicatedLocaleCoverage: vi.fn(() => undefined),
  writeJobsCrawlerSliceVerified: vi.fn(async () => ({ written: true, shrinkAccepted: false })),
  writeSummaryCrawlerSlice: vi.fn(() => undefined),
  registerCrawlerSummaryGuard: vi.fn(),
  markCrawlerSummaryAbortKind: vi.fn(),
  isConnectionLevelFetchError: vi.fn(() => false),
}));

vi.mock('../scripts/jobs-url-helper.mjs', () => ({
  snapshotJobSlugs: (jobs: Array<{ id?: string }>) => new Map(jobs.map((job) => [job.id, job])),
  computeCrawlDiff: (before: Map<string, object>, after: Map<string, object>) => ({
    newJobs: [],
    updatedJobs: [],
    removedJobs: [...before.entries()].filter(([id]) => !after.has(id)).map(([, job]) => job),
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
  writeJobsCrawlerSlice: vi.fn(),
  writeJobsCrawlerSliceVerified: mocks.writeJobsCrawlerSliceVerified,
  writeSummaryCrawlerSlice: mocks.writeSummaryCrawlerSlice,
  registerCrawlerSummaryGuard: mocks.registerCrawlerSummaryGuard,
  markCrawlerSummaryAbortKind: mocks.markCrawlerSummaryAbortKind,
  assembleJobsDataset: mocks.assembleJobsDataset,
  readExistingCrawlerJobs: mocks.readExistingCrawlerJobs,
}));

vi.mock('../scripts/lib/dedicated-crawler-common.mjs', () => ({
  runDedicatedBaseCrawler: mocks.runDedicatedBaseCrawler,
  validateDedicatedLocaleCoverage: mocks.validateDedicatedLocaleCoverage,
  mergePreserveLocaleData: mocks.mergePreserveLocaleData,
  detectLang: vi.fn(() => 'it'),
  deriveLocalizedSlug: vi.fn(() => 'slug'),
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

import { runStandardCrawlerPipeline } from '../scripts/lib/crawler-template.mjs';
import {
  flushSpontaneousChannels,
  pendingSpontaneousSightings,
  resetSpontaneousSightings,
} from '../scripts/lib/spontaneous-channels.mjs';

const COMPANY_KEY = 'pipeline-spontanee-test';
const SCRATCH_PATH = path.join(os.tmpdir(), `frontaliere-jobs-scratch-${COMPANY_KEY}.json`);
const BODY = Array(60).fill('mansione').join(' ');
const COMPANY = 'Esempio Costruzioni SA';

function mkJob(id: string, title: string) {
  return {
    id,
    slug: id,
    title,
    company: COMPANY,
    companyKey: COMPANY_KEY,
    location: 'Lugano',
    url: `https://careers.esempio-costruzioni.ch/jobs/${id}`,
    description: BODY,
    sourceLang: 'it',
  };
}
const ad = (id: string) => mkJob(id, `Capocantiere ${id}`);
const spontaneous = (id = 'spont') => mkJob(id, 'Candidatura spontanea');

async function run(extra: Record<string, unknown> = {}, feed: object[] = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spontaneous-pipeline-root-'));
  try {
    await runStandardCrawlerPipeline({
      companyKey: COMPANY_KEY,
      companyLabel: 'Pipeline Spontanee Test',
      root,
      fetchJobs: async () => feed,
      isCompanyJob: () => true,
      ...extra,
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

type WriterCall = [string, Array<{ id: string }>, Record<string, unknown>];
const lastWrite = () => mocks.writeJobsCrawlerSliceVerified.mock.calls.at(-1) as unknown as WriterCall;
const lastSummary = () => mocks.writeSummaryCrawlerSlice.mock.calls.at(-1)![0] as unknown as Record<string, unknown>;

beforeEach(() => resetSpontaneousSightings());
afterEach(() => {
  vi.clearAllMocks();
  resetSpontaneousSightings();
  fs.rmSync(SCRATCH_PATH, { force: true });
});

describe('runStandardCrawlerPipeline: spontaneous applications leave the vacancies', () => {
  it('employer with ads and one spontaneous entry: the entry goes to the channel, the ads stay', async () => {
    mocks.readExistingCrawlerJobs.mockReturnValueOnce([ad('a1'), ad('a2'), spontaneous()]);
    await run({}, [ad('a1'), ad('a2'), spontaneous()]);

    const [key, jobs, options] = lastWrite();
    expect(key).toBe(COMPANY_KEY);
    expect(jobs.map((job) => job.id)).toEqual(['a1', 'a2']);
    // The stored spontaneous row is the only removal with proof; the source check stays on for the rest.
    expect(options.housekeepingProof).toEqual([
      expect.objectContaining({ reason: 'spontaneous-application-channel', definitive: true, job: expect.objectContaining({ id: 'spont' }) }),
    ]);
    expect(options.verifyUnprovenHousekeeping).toBe(true);
    // Same path as any retired ad: archived as expired.
    expect(mocks.archiveRemovedJobsToSlice).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 'spont' })], COMPANY_KEY, expect.anything(),
    );

    const sightings = pendingSpontaneousSightings({ sourceCrawler: COMPANY_KEY });
    expect(sightings).toHaveLength(1);
    expect(sightings[0]).toMatchObject({ company: COMPANY, title: 'Candidatura spontanea', seenInFeed: true });

    // counts describe the feed as it is
    const [, , counts] = mocks.registerCrawlerSummaryGuard.mock.calls.at(-1) as unknown as [string, string, { parsed: number }];
    expect(counts.parsed).toBe(3);
    expect(lastSummary()).toMatchObject({ parsed: 3, spontaneousChannels: 1 });
  });

  it('a feed with no spontaneous entry is untouched: no proof, no summary field', async () => {
    mocks.readExistingCrawlerJobs.mockReturnValueOnce([ad('a1')]);
    await run({}, [ad('a1'), ad('a2')]);
    const [, , options] = lastWrite();
    expect(options.housekeepingProof).toBeUndefined();
    expect(options.verifyUnprovenHousekeeping).toBeUndefined();
    expect(lastSummary()).not.toHaveProperty('spontaneousChannels');
    expect(pendingSpontaneousSightings()).toHaveLength(0);
  });

  it('a feed made only of spontaneous entries is a successful run with zero vacancies', async () => {
    mocks.readExistingCrawlerJobs.mockReturnValueOnce([spontaneous()]);
    await run({}, [spontaneous()]);

    const [, jobs, options] = lastWrite();
    expect(jobs).toEqual([]);
    expect(options.housekeepingProof).toHaveLength(1);
    expect(mocks.validateDedicatedLocaleCoverage).toHaveBeenCalledWith(expect.objectContaining({ failWhenNoJobs: false }));
    expect(mocks.runDedicatedBaseCrawler).not.toHaveBeenCalled();
    const [, , counts] = mocks.registerCrawlerSummaryGuard.mock.calls.at(-1) as unknown as [string, string, { abortKind: string | null }];
    expect(counts.abortKind).toBeNull();
    expect(lastSummary()).toMatchObject({ parsed: 1, spontaneousChannels: 1 });
    expect(pendingSpontaneousSightings()).toHaveLength(1);
  });

  it('the other stored ads are not retired by a feed of spontaneous entries (miss grace as before)', async () => {
    mocks.readExistingCrawlerJobs.mockReturnValueOnce([ad('a1'), spontaneous()]);
    await run({}, [spontaneous()]);
    const [, jobs, options] = lastWrite();
    expect(jobs.map((job) => job.id)).toEqual(['a1']);
    expect(options.housekeepingProof).toEqual([expect.objectContaining({ job: expect.objectContaining({ id: 'spont' }) })]);
  });

  it('a real drop in the same run is not covered by the spontaneous proof', async () => {
    mocks.readExistingCrawlerJobs.mockReturnValueOnce([ad('a1'), ad('a2'), ad('a3'), spontaneous()]);
    // authoritative snapshot: stored rows the feed does not carry are dropped, not graced
    await run({ validateAuthoritativeSnapshot: () => true }, [ad('a1'), spontaneous()]);

    const [, jobs, options] = lastWrite();
    expect(jobs.map((job) => job.id)).toEqual(['a1']);
    const proofIds = (options.housekeepingProof as Array<{ job: { id: string } }>).map((entry) => entry.job.id);
    expect(proofIds).toEqual(['spont']);
    expect(options.verifyUnprovenHousekeeping).toBe(true);
  });

  it('a stored spontaneous row kept by the miss grace is a channel but not seen in this feed', async () => {
    mocks.readExistingCrawlerJobs.mockReturnValueOnce([ad('a1'), spontaneous()]);
    await run({}, [ad('a1')]);
    const sightings = pendingSpontaneousSightings({ sourceCrawler: COMPANY_KEY });
    expect(sightings).toHaveLength(1);
    expect(sightings[0].seenInFeed).toBe(false);
  });

  it('a failed round leaves the stored spontaneous row where it is and records nothing', async () => {
    mocks.readExistingCrawlerJobs.mockReturnValueOnce([ad('a1'), spontaneous()]);
    mocks.isConnectionLevelFetchError.mockReturnValueOnce(true);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spontaneous-pipeline-fail-'));
    try {
      await runStandardCrawlerPipeline({
        companyKey: COMPANY_KEY,
        companyLabel: 'Pipeline Spontanee Test',
        root,
        fetchJobs: async () => { throw new TypeError('fetch failed'); },
        isCompanyJob: () => true,
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
    expect(mocks.writeJobsCrawlerSliceVerified).not.toHaveBeenCalled();
    expect(pendingSpontaneousSightings()).toHaveLength(0);
  });

  it('an empty feed (no jobs parsed) exits early and does not touch the stored spontaneous row', async () => {
    mocks.readExistingCrawlerJobs.mockReturnValueOnce([ad('a1'), spontaneous()]);
    await run({}, []);
    expect(mocks.writeJobsCrawlerSliceVerified).not.toHaveBeenCalled();
    expect(pendingSpontaneousSightings()).toHaveLength(0);
  });

  it('two identical rounds write the channel sidecar once', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spontaneous-pipeline-sidecar-'));
    try {
      mocks.readExistingCrawlerJobs.mockReturnValueOnce([ad('a1'), spontaneous()]);
      await run({}, [ad('a1'), spontaneous()]);
      const first = flushSpontaneousChannels(COMPANY_KEY, { dir, now: new Date('2026-12-01T10:00:00Z') });
      expect(first).toMatchObject({ written: true, count: 1 });
      const before = fs.readFileSync(path.join(dir, `${COMPANY_KEY}.json`), 'utf8');

      // second round: the spontaneous row is no longer stored, the feed still carries it
      mocks.readExistingCrawlerJobs.mockReturnValueOnce([ad('a1')]);
      await run({}, [ad('a1'), spontaneous()]);
      const second = flushSpontaneousChannels(COMPANY_KEY, { dir, now: new Date('2026-12-01T16:00:00Z') });
      expect(second).toMatchObject({ written: false, reason: 'unchanged' });
      expect(fs.readFileSync(path.join(dir, `${COMPANY_KEY}.json`), 'utf8')).toBe(before);
      // and the second round has nothing to retire
      expect(lastWrite()[2].housekeepingProof).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
