import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readRepoFile = (relativePath: string) => fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8');

const mocks = vi.hoisted(() => ({
  archiveRemovedJobsToSlice: vi.fn(() => 1),
  assembleJobsDataset: vi.fn(async () => undefined),
  readExistingCrawlerJobs: vi.fn(() => [{
    id: 'test-old-1',
    slug: 'old-job',
    companyKey: 'authoritative-empty-test',
  }]),
  runDedicatedBaseCrawler: vi.fn(async () => undefined),
  mergePreserveLocaleData: vi.fn((existing: object[], fresh: object[], opts: { retainMissingJobs?: boolean } = {}) => (
    opts.retainMissingJobs === false ? fresh : [...fresh, ...existing]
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

import {
  evaluateAuthoritativeSnapshot,
  exitCrawlerOnError,
  runStandardCrawlerPipeline,
  SNAPSHOT_VALIDATED_PARTIAL,
} from '../scripts/lib/crawler-template.mjs';
import { markAuthoritativeEmptySnapshot } from '../scripts/lib/authoritative-empty-snapshot.mjs';
import {
  hasAuthoritativeListingPageEvidence,
  hasExplicitEmptyJobListing,
} from '../scripts/lib/job-listing-evidence.mjs';
import { JSDOM } from 'jsdom';

const COMPANY_KEY = 'authoritative-empty-test';
const SCRATCH_PATH = path.join(os.tmpdir(), `frontaliere-jobs-scratch-${COMPANY_KEY}.json`);
const SOURCE_BODY = Array(60).fill('source').join(' ');

afterEach(() => {
  vi.clearAllMocks();
  fs.rmSync(SCRATCH_PATH, { force: true });
});

describe('standard crawler authoritative-empty policy', () => {
  it('records a connection bail-out in the exit-guard counters (#8376)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'connection-outcome-root-'));
    mocks.isConnectionLevelFetchError.mockReturnValueOnce(true);
    try {
      await runStandardCrawlerPipeline({
        companyKey: COMPANY_KEY,
        companyLabel: 'Connection Outcome Test',
        root,
        fetchJobs: async () => {
          throw new TypeError('fetch failed');
        },
        isCompanyJob: () => true,
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }

    const [, , counts] = mocks.registerCrawlerSummaryGuard.mock.calls.at(-1);
    expect(counts.lastFetchOutcome).toBe('connection_error');
    expect(counts.abortKind).toBe('connection-level-fetch');
  });

  it('classifies an exhausted anti-bot fence as a connection bail-out (#7784)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anti-bot-abort-root-'));
    try {
      await runStandardCrawlerPipeline({
        companyKey: COMPANY_KEY,
        companyLabel: 'Anti-Bot Abort Test',
        root,
        fetchJobs: async () => {
          throw Object.assign(new Error('HTTP 403 after all anti-bot fallbacks'), {
            antiBotExhausted: true,
          });
        },
        isCompanyJob: () => true,
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }

    const [, , counts] = mocks.registerCrawlerSummaryGuard.mock.calls.at(-1);
    expect(counts.lastFetchOutcome).toBe('connection_error');
    expect(counts.abortKind).toBe('connection-level-fetch');
  });

  it('pins the fail-closed no-jobs bail-out in the exit-guard counters (#7784)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'no-jobs-abort-root-'));
    try {
      await runStandardCrawlerPipeline({
        companyKey: COMPANY_KEY,
        companyLabel: 'No Jobs Abort Test',
        root,
        fetchJobs: async () => [],
        isCompanyJob: () => true,
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }

    const [, , counts] = mocks.registerCrawlerSummaryGuard.mock.calls.at(-1);
    expect(counts.abortKind).toBe('no-jobs-parsed');
  });

  it('records an unavailable feed endpoint in the exit-guard counters (#8375)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feed-outcome-root-'));
    try {
      await runStandardCrawlerPipeline({
        companyKey: COMPANY_KEY,
        companyLabel: 'Feed Outcome Test',
        root,
        fetchJobs: async () => {
          const error = new Error('feed redirected to the vendor homepage') as Error & {
            feedEndpointUnavailable?: boolean;
          };
          error.feedEndpointUnavailable = true;
          throw error;
        },
        isCompanyJob: () => true,
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }

    const [, , counts] = mocks.registerCrawlerSummaryGuard.mock.calls.at(-1);
    expect(counts.lastFetchOutcome).toBe('feed_endpoint_unavailable');
    expect(counts.abortKind).toBe('connection-level-fetch');
    expect(mocks.writeJobsCrawlerSliceVerified).not.toHaveBeenCalled();
    expect(mocks.archiveRemovedJobsToSlice).not.toHaveBeenCalled();
  });

  it('records an exhausted retry response in the exit-guard counters (#7854)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exhausted-retry-outcome-root-'));
    try {
      await runStandardCrawlerPipeline({
        companyKey: COMPANY_KEY,
        companyLabel: 'Exhausted Retry Test',
        root,
        fetchJobs: async () => {
          throw Object.assign(new Error('HTTP 503'), {
            status: 503,
            retryBudgetExhausted: true,
          });
        },
        isCompanyJob: () => true,
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }

    const [, , counts] = mocks.registerCrawlerSummaryGuard.mock.calls.at(-1);
    expect(counts.lastFetchOutcome).toBe('exhausted_retry');
    expect(counts.abortKind).toBe('retryable-http-response');
  });

  it('marks custom-main soft exits with their fetch-boundary cause (#7784)', () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as never);
    try {
      expect(() => exitCrawlerOnError(
        Object.assign(new Error('feed unavailable'), { feedEndpointUnavailable: true }),
        'Custom-main feed test',
      )).toThrow('exit:0');
      expect(mocks.markCrawlerSummaryAbortKind).toHaveBeenCalledWith('connection-level-fetch');

      mocks.markCrawlerSummaryAbortKind.mockClear();
      expect(() => exitCrawlerOnError(
        Object.assign(new Error('HTTP 503'), { status: 503, retryBudgetExhausted: true }),
        'Custom-main retry test',
      )).toThrow('exit:0');
      expect(mocks.markCrawlerSummaryAbortKind).toHaveBeenCalledWith('retryable-http-response');
    } finally {
      exit.mockRestore();
    }
  });

  it('allows zero only when both the source validator and explicit opt-in agree', () => {
    const validator = vi.fn(() => true);
    expect(evaluateAuthoritativeSnapshot([], {
      validateAuthoritativeSnapshot: validator,
      allowAuthoritativeEmptySnapshot: true,
      companyLabel: 'Test',
    })).toEqual({
      authoritativeSnapshotVerified: true,
      authoritativeEmptySnapshot: true,
    });
    expect(validator).toHaveBeenCalledOnce();
  });

  it('refuses a filtered zero when the source read or location classification is unproven', () => {
    const unproven = Object.assign([], {
      sourceReadComplete: false,
      terminationProven: false,
      unrecognizedLocationCount: 1,
    });
    const predicate = (batch: typeof unproven) => (
      batch.sourceReadComplete === true
      && batch.terminationProven === true
      && batch.unrecognizedLocationCount === 0
    );

    expect(() => evaluateAuthoritativeSnapshot(unproven, {
      validateAuthoritativeSnapshot: predicate,
      allowAuthoritativeEmptySnapshot: true,
      authoritativeSnapshotScope: 'empty-only',
      companyLabel: 'Unproven Empty Test',
    })).toThrow(/Unproven Empty Test: authoritative snapshot validator did not return true/);
  });

  it('requires an explicit listing marker rather than an empty parser result', () => {
    const visible = new JSDOM(
      '<div id="listing"><p class="empty-state">No open positions are currently available.</p></div>',
    ).window.document.querySelector('#listing');
    expect(hasExplicitEmptyJobListing(visible, {
      scopedToListing: true,
    })).toBe(true);
    expect(hasExplicitEmptyJobListing('No open positions are currently available.')).toBe(false);
    expect(hasExplicitEmptyJobListing('')).toBe(false);
  });

  it('recognizes the localized Italian no-open-positions marker', () => {
    const visible = new JSDOM(
      '<div id="listing"><p>Attualmente non ci sono posizioni aperte.</p></div>',
    ).window.document.querySelector('#listing');
    expect(hasExplicitEmptyJobListing(visible, {
      scopedToListing: true,
    })).toBe(true);
  });

  it('rejects localized conditional prose while keeping affirmative empty-state copy', () => {
    const result = (text: string) => {
      const document = new JSDOM(`<main><p>${text}</p></main>`).window.document;
      return hasExplicitEmptyJobListing(document.querySelector('main'), { scopedToListing: true });
    };

    expect(result('Se non ci sono posizioni aperte, consulta le offerte.')).toBe(false);
    expect(result('Attualmente non ci sono posizioni aperte')).toBe(true);
    expect(result('Wenn es keine offenen Stellen gibt, informieren Sie sich über unsere Angebote.')).toBe(false);
    expect(result('Derzeit haben wir keine offenen Stellen.')).toBe(true);
  });

  it('does not use hidden or template empty-state copy as source evidence', () => {
    const hidden = new JSDOM(
      '<div id="listing"><div class="empty-state" style="display:none">No open positions are currently available.</div></div>',
    ).window.document.querySelector('#listing');
    const template = new JSDOM(
      '<div id="listing"><template><p>No open positions are currently available.</p></template></div>',
    ).window.document.querySelector('#listing');
    const hiddenChild = new JSDOM(
      '<div id="listing"><div class="empty-state"><span hidden>No open positions are currently available.</span></div></div>',
    ).window.document.querySelector('#listing');

    expect(hasExplicitEmptyJobListing(hidden, { scopedToListing: true })).toBe(false);
    expect(hasExplicitEmptyJobListing(template, { scopedToListing: true })).toBe(false);
    expect(hasExplicitEmptyJobListing(hiddenChild, { scopedToListing: true })).toBe(false);
  });

  it('requires listing evidence on the page that proved termination', () => {
    expect(hasAuthoritativeListingPageEvidence({
      isTerminalPage: false,
      listingMarkupSeen: true,
    })).toBe(false);
    expect(hasAuthoritativeListingPageEvidence({
      isTerminalPage: true,
      listingMarkupSeen: true,
      listingRowsSeen: true,
      paginationIntegrityProven: true,
    })).toBe(true);
    expect(hasAuthoritativeListingPageEvidence({
      isTerminalPage: true,
      listingMarkupSeen: true,
      listingRowsSeen: false,
    })).toBe(false);
    expect(hasAuthoritativeListingPageEvidence({
      isTerminalPage: true,
      emptyStateObserved: true,
      paginationIntegrityProven: true,
    })).toBe(true);
    expect(hasAuthoritativeListingPageEvidence({
      isTerminalPage: true,
    })).toBe(false);
  });

  it('does not treat a full Board page without a next link as terminal evidence', () => {
    const source = readRepoFile('scripts/update-board-jobs.mjs');
    expect(source).toContain('hasBoardShortListingPageProof');
    expect(source).toContain('isTerminalPage: shortPage');
    expect(source).toContain('hasBoardTerminalPageEvidence(discovered, paginationIntegrity.proven)');
  });

  it.each([
    'scripts/update-board-jobs.mjs',
    'scripts/update-alten-jobs.mjs',
    'scripts/update-damiani-jobs.mjs',
    'scripts/update-delvitech-jobs.mjs',
    'scripts/update-fincons-jobs.mjs',
    'scripts/update-rittmeyer-jobs.mjs',
    'scripts/update-skyguide-jobs.mjs',
    'scripts/update-sunrise-jobs.mjs',
  ])('%s wires the source-proof predicate into zero publication', (runner) => {
    const source = readRepoFile(runner);
    expect(source).toContain('evaluateAuthoritativeSnapshot');
    expect(source).toContain('writeJobsCrawlerSliceVerified');
    expect(source).toContain('failWhenNoJobs: !authoritativeEmptySnapshot');
    expect(source).toContain('skipShrinkGuard: authoritativeEmptySnapshot && authoritativeSnapshotVerified');
  });

  it('publishes a verified zero, archives prior identities, and skips localization', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'authoritative-empty-root-'));
    try {
      await runStandardCrawlerPipeline({
        companyKey: COMPANY_KEY,
        companyLabel: 'Authoritative Empty Test',
        root,
        fetchJobs: async () => [],
        isCompanyJob: () => true,
        validateAuthoritativeSnapshot: () => true,
        allowAuthoritativeEmptySnapshot: true,
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }

    expect(mocks.runDedicatedBaseCrawler).not.toHaveBeenCalled();
    expect(mocks.validateDedicatedLocaleCoverage).toHaveBeenCalledWith(
      expect.objectContaining({ failWhenNoJobs: false }),
    );
    expect(mocks.archiveRemovedJobsToSlice).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 'test-old-1', slug: 'old-job' })],
      COMPANY_KEY,
      { activeJobs: expect.any(Array), retainedLive: expect.any(Array) },
    );
    // Verified zero: no active twin can exist, so nothing is retained and every
    // prior identity goes to the archive exactly as before.
    const [archivedPrior, , archiveOpts] = mocks.archiveRemovedJobsToSlice.mock.calls[0] as unknown as [
      Array<{ id: string }>, string, { activeJobs: unknown[]; retainedLive: unknown[] },
    ];
    expect(archivedPrior.map((job) => job.id)).toEqual(['test-old-1']);
    expect(archiveOpts.activeJobs).toEqual([]);
    expect(archiveOpts.retainedLive).toEqual([]);
    expect(mocks.writeJobsCrawlerSliceVerified).toHaveBeenCalledWith(
      COMPANY_KEY,
      [],
      expect.objectContaining({ skipShrinkGuard: true }),
    );
    expect(mocks.assembleJobsDataset).toHaveBeenCalledOnce();
    // #7324: the proof must reach the summary slice, otherwise
    // check-crawler-health.mjs reads this published zero as a dead selector
    // (`discovered: 0`, so the #5945 filtered-empty rule cannot fire either)
    // and accrues a broken streak no parser fix can clear.
    expect(mocks.writeSummaryCrawlerSlice).toHaveBeenCalledWith(
      expect.objectContaining({ key: COMPANY_KEY, total: 0, authoritativeEmptySnapshot: true }),
    );
  });

  it('keeps the anti-shrink guard for non-empty authoritative snapshots (#9398)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'authoritative-non-empty-root-'));
    try {
      await runStandardCrawlerPipeline({
        companyKey: COMPANY_KEY,
        companyLabel: 'Authoritative Non-Empty Test',
        root,
        fetchJobs: async () => [{
          id: 'test-new-1',
          slug: 'new-job',
          url: 'https://example.com/new-job',
          description: SOURCE_BODY,
        }],
        isCompanyJob: () => true,
        validateAuthoritativeSnapshot: () => true,
        allowAuthoritativeEmptySnapshot: true,
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }

    expect(mocks.writeJobsCrawlerSliceVerified).toHaveBeenCalledWith(
      COMPANY_KEY,
      expect.any(Array),
      expect.objectContaining({ skipShrinkGuard: false }),
    );
    expect(mocks.writeSummaryCrawlerSlice).toHaveBeenCalledWith(
      expect.objectContaining({ authoritativeEmptySnapshot: false }),
    );
  });

  it('does not publish an unproven empty snapshot', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'unproven-empty-root-'));
    try {
      await expect(runStandardCrawlerPipeline({
        companyKey: COMPANY_KEY,
        companyLabel: 'Unproven Empty Test',
        root,
        fetchJobs: async () => [],
        isCompanyJob: () => true,
        validateAuthoritativeSnapshot: () => false,
        allowAuthoritativeEmptySnapshot: true,
        authoritativeSnapshotScope: 'empty-only',
      })).rejects.toThrow(/Unproven Empty Test: authoritative snapshot validator did not return true/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }

    expect(mocks.writeJobsCrawlerSliceVerified).not.toHaveBeenCalled();
    expect(mocks.writeSummaryCrawlerSlice).not.toHaveBeenCalled();
    expect(mocks.assembleJobsDataset).not.toHaveBeenCalled();
  });

  it('reports the post-parser count so a pipeline-level emptying is not read as filtered-empty (#7707)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'post-parser-count-root-'));
    // The parser hands 2 jobs to the pipeline; a post-parser stage drops them
    // all. Without `parsed`, the slice reads `discovered > 0, written === 0` —
    // the exact shape of a legitimate geographic filter-empty — and
    // check-crawler-health classifies a broken crawler as healthy.
    mocks.mergePreserveLocaleData.mockImplementationOnce(() => []);
    const parsedJobs = Object.assign(
      [
        { id: 'test-new-1', slug: 'new-job', url: 'https://example.com/new-job', description: SOURCE_BODY },
        { id: 'test-new-2', slug: 'other-job', url: 'https://example.com/other-job', description: SOURCE_BODY },
      ],
      { discoveredCount: 7 },
    );
    try {
      await runStandardCrawlerPipeline({
        companyKey: COMPANY_KEY,
        companyLabel: 'Authoritative Empty Test',
        root,
        fetchJobs: async () => parsedJobs,
        isCompanyJob: () => true,
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }

    expect(mocks.writeSummaryCrawlerSlice).toHaveBeenCalledWith(
      expect.objectContaining({ discovered: 7, parsed: 2, written: 0 }),
    );
  });

  it('reports parsed alongside written on a run that published every parsed job', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'post-parser-count-root-'));
    try {
      await runStandardCrawlerPipeline({
        companyKey: COMPANY_KEY,
        companyLabel: 'Authoritative Empty Test',
        root,
        fetchJobs: async () => [
          { id: 'test-new-1', slug: 'new-job', url: 'https://example.com/new-job', description: SOURCE_BODY },
        ],
        isCompanyJob: (job: { id?: string }) => job.id === 'test-new-1',
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }

    expect(mocks.writeSummaryCrawlerSlice).toHaveBeenCalledWith(
      expect.objectContaining({ parsed: 1, written: 1 }),
    );
  });

  it('carries a Coop detail-drop observation into the standard summary', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'detail-drop-summary-root-'));
    const parsedJobs = Object.assign(
      [{ id: 'test-new-1', slug: 'new-job', url: 'https://example.com/new-job', description: SOURCE_BODY }],
      { detailDrop: { candidates: 10, gone: 1, rejected: 1 } },
    );
    try {
      await runStandardCrawlerPipeline({
        companyKey: COMPANY_KEY,
        companyLabel: 'Detail Drop Summary Test',
        root,
        fetchJobs: async () => parsedJobs,
        isCompanyJob: () => true,
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }

    expect(mocks.writeSummaryCrawlerSlice).toHaveBeenCalledWith(
      expect.objectContaining({
        detailCandidates: 10,
        detailGone: 1,
        detailRejected: 1,
      }),
    );
  });

  it('preserves structured fetch metadata in the summary slice', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'structured-fetch-result-root-'));
    mocks.readExistingCrawlerJobs.mockReturnValueOnce([{
      id: 'test-old-1',
      slug: 'old-job',
      companyKey: COMPANY_KEY,
      description: SOURCE_BODY,
    }]);
    try {
      await runStandardCrawlerPipeline({
        companyKey: COMPANY_KEY,
        companyLabel: 'Structured Fetch Result Test',
        root,
        fetchJobs: async () => ({
          jobs: [{ id: 'test-new-1', slug: 'new-job', url: 'https://example.com/new-job', description: SOURCE_BODY }],
          fetchOutcome: 'selector_miss',
        }),
        isCompanyJob: () => true,
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }

    expect(mocks.writeSummaryCrawlerSlice).toHaveBeenCalledWith(
      expect.objectContaining({ lastFetchOutcome: 'selector_miss', parsed: 1, written: 2 }),
    );
  });

  it('preserves an anti-bot verdict when the spec returns an unproven zero', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anti-bot-empty-summary-root-'));
    try {
      await runStandardCrawlerPipeline({
        companyKey: COMPANY_KEY,
        companyLabel: 'Anti-Bot Empty Summary Test',
        root,
        fetchJobs: async () => ({
          jobs: [],
          discoveredCount: 0,
          fetchOutcome: 'anti_bot_block',
        }),
        isCompanyJob: () => true,
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }

    const [, , counts] = mocks.registerCrawlerSummaryGuard.mock.calls.at(-1);
    expect(counts).toMatchObject({
      discovered: 0,
      parsed: 0,
      lastFetchOutcome: 'anti_bot_block',
      abortKind: 'no-jobs-parsed',
    });
  });

  it('keeps the existing slice when missing detail URLs exceed the source-loss quota', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'missing-detail-url-root-'));
    try {
      await runStandardCrawlerPipeline({
        companyKey: COMPANY_KEY,
        companyLabel: 'Missing Detail URL Test',
        root,
        fetchJobs: async () => ({
          jobs: [{ id: 'test-new-1', slug: 'new-job', url: 'https://example.com/new-job', description: SOURCE_BODY }],
          missingDetailUrlCount: 1,
        }),
        isCompanyJob: () => true,
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }

    expect(mocks.mergePreserveLocaleData).not.toHaveBeenCalled();
    expect(mocks.writeJobsCrawlerSliceVerified).not.toHaveBeenCalled();
    expect(mocks.writeSummaryCrawlerSlice).not.toHaveBeenCalled();
  });

  it('allows exactly the source-loss quota, but not a larger drop', async () => {
    mocks.readExistingCrawlerJobs.mockReturnValueOnce(
      Array.from({ length: 5 }, (_, index) => ({
        id: `test-old-${index}`,
        slug: `old-job-${index}`,
        companyKey: COMPANY_KEY,
      })),
    );
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'missing-detail-url-boundary-root-'));
    try {
      await runStandardCrawlerPipeline({
        companyKey: COMPANY_KEY,
        companyLabel: 'Missing Detail URL Boundary Test',
        root,
        fetchJobs: async () => ({
          jobs: [{ id: 'test-new-1', slug: 'new-job', url: 'https://example.com/new-job', description: SOURCE_BODY }],
          missingDetailUrlCount: 2,
        }),
        isCompanyJob: () => true,
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }

    expect(mocks.mergePreserveLocaleData).toHaveBeenCalled();
  });

  it('does not claim an authoritative empty snapshot on a run that published jobs', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'authoritative-empty-root-'));
    try {
      await runStandardCrawlerPipeline({
        companyKey: COMPANY_KEY,
        companyLabel: 'Authoritative Empty Test',
        root,
        fetchJobs: async () => [{ id: 'test-new-1', slug: 'new-job', url: 'https://example.com/new-job', description: SOURCE_BODY }],
        isCompanyJob: () => true,
        validateAuthoritativeSnapshot: () => true,
        allowAuthoritativeEmptySnapshot: true,
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }

    expect(mocks.writeSummaryCrawlerSlice).toHaveBeenCalledWith(
      expect.objectContaining({ authoritativeEmptySnapshot: false }),
    );
  });

  it('keeps the legacy zero policy when the caller does not explicitly opt in', () => {
    expect(evaluateAuthoritativeSnapshot([], {
      validateAuthoritativeSnapshot: () => true,
      companyLabel: 'Test',
    })).toEqual({
      authoritativeSnapshotVerified: true,
      authoritativeEmptySnapshot: false,
    });
  });

  it('does not let the opt-in replace a proof: an unstamped zero stays unverified', () => {
    expect(evaluateAuthoritativeSnapshot([], {
      allowAuthoritativeEmptySnapshot: true,
      companyLabel: 'Test',
    })).toEqual({
      authoritativeSnapshotVerified: false,
      authoritativeEmptySnapshot: false,
    });
  });

  it('honours a parser-stamped zero by default when the runner wires no validator', () => {
    const stamped = markAuthoritativeEmptySnapshot([], 'listing states it has no open positions');
    expect(evaluateAuthoritativeSnapshot(stamped, { companyLabel: 'Test' })).toEqual({
      authoritativeSnapshotVerified: true,
      authoritativeEmptySnapshot: true,
    });
    // The explicit opt-out, and a batch rebuilt after stamping, stay fail-closed.
    expect(evaluateAuthoritativeSnapshot(stamped, {
      allowAuthoritativeEmptySnapshot: false,
      companyLabel: 'Test',
    }).authoritativeEmptySnapshot).toBe(false);
    expect(evaluateAuthoritativeSnapshot([...stamped], { companyLabel: 'Test' })).toEqual({
      authoritativeSnapshotVerified: false,
      authoritativeEmptySnapshot: false,
    });
  });

  it('rejects validators that do not prove the snapshot', () => {
    expect(() => evaluateAuthoritativeSnapshot([], {
      validateAuthoritativeSnapshot: () => false,
      allowAuthoritativeEmptySnapshot: true,
      companyLabel: 'Test',
    })).toThrow(/Test: authoritative snapshot validator did not return true/);
  });

  it('never classifies non-empty snapshots as authoritative empty', () => {
    expect(evaluateAuthoritativeSnapshot([{ id: 'job-1' }], {
      validateAuthoritativeSnapshot: () => true,
      allowAuthoritativeEmptySnapshot: true,
      companyLabel: 'Test',
    }).authoritativeEmptySnapshot).toBe(false);
  });

  it('keeps miss grace for non-empty partial batches when authority is empty-only', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'authoritative-partial-root-'));
    mocks.readExistingCrawlerJobs.mockReturnValueOnce([{
      id: 'test-old-1',
      slug: 'old-job',
      companyKey: COMPANY_KEY,
      description: SOURCE_BODY,
    }]);
    const validator = vi.fn(() => true);
    const freshJob = {
      id: 'test-fresh-1',
      slug: 'fresh-job',
      companyKey: COMPANY_KEY,
      title: 'Fresh job',
      description: SOURCE_BODY,
      location: 'Lugano',
      canton: 'TI',
      url: 'https://example.com/jobs/fresh',
    };
    try {
      await runStandardCrawlerPipeline({
        companyKey: COMPANY_KEY,
        companyLabel: 'Authoritative Partial Test',
        root,
        fetchJobs: async () => [freshJob],
        isCompanyJob: () => true,
        validateAuthoritativeSnapshot: validator,
        allowAuthoritativeEmptySnapshot: true,
        authoritativeSnapshotScope: 'empty-only',
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }

    expect(mocks.mergePreserveLocaleData).toHaveBeenCalledWith(
      expect.any(Array),
      [freshJob],
      {},
    );
    expect(validator).not.toHaveBeenCalled();
    expect(mocks.archiveRemovedJobsToSlice).toHaveBeenCalledWith(
      [],
      COMPANY_KEY,
      { activeJobs: expect.any(Array), retainedLive: expect.any(Array) },
    );
    expect(mocks.writeJobsCrawlerSliceVerified).toHaveBeenCalledWith(
      COMPANY_KEY,
      expect.arrayContaining([
        expect.objectContaining({ id: 'test-fresh-1' }),
        expect.objectContaining({ id: 'test-old-1' }),
      ]),
      expect.any(Object),
    );
  });

  it('hands a failure fetchOutcome to the merge so a partial batch charges no miss', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'partial-failure-outcome-root-'));
    mocks.readExistingCrawlerJobs.mockReturnValueOnce([{
      id: 'test-old-1',
      slug: 'old-job',
      companyKey: COMPANY_KEY,
      description: SOURCE_BODY,
    }]);
    try {
      await runStandardCrawlerPipeline({
        companyKey: COMPANY_KEY,
        companyLabel: 'Partial Failure Outcome Test',
        root,
        fetchJobs: async () => ({
          jobs: [{ id: 'test-new-1', slug: 'new-job', url: 'https://example.com/new-job', description: SOURCE_BODY }],
          fetchOutcome: 'connection_error',
        }),
        isCompanyJob: () => true,
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }

    expect(mocks.mergePreserveLocaleData).toHaveBeenCalledWith(
      expect.any(Array),
      expect.any(Array),
      expect.objectContaining({ fetchOutcome: 'connection_error' }),
    );
  });

  it('classifies a validated partial verdict as neither authoritative nor empty-proof', () => {
    expect(evaluateAuthoritativeSnapshot([{ id: 'job-1' }], {
      validateAuthoritativeSnapshot: () => SNAPSHOT_VALIDATED_PARTIAL,
      allowAuthoritativeEmptySnapshot: true,
      companyLabel: 'Test',
    })).toEqual({
      authoritativeSnapshotVerified: false,
      partialSnapshotValidated: true,
      authoritativeEmptySnapshot: false,
    });
    // A partial read can never prove a zero.
    expect(evaluateAuthoritativeSnapshot([], {
      validateAuthoritativeSnapshot: () => SNAPSHOT_VALIDATED_PARTIAL,
      allowAuthoritativeEmptySnapshot: true,
      companyLabel: 'Test',
    }).authoritativeEmptySnapshot).toBe(false);
  });

  it('keeps miss grace when the validator proves accounting but reports a partial snapshot', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'validated-partial-root-'));
    mocks.readExistingCrawlerJobs.mockReturnValueOnce([{
      id: 'test-old-1',
      slug: 'old-job',
      companyKey: COMPANY_KEY,
      description: SOURCE_BODY,
    }]);
    const validator = vi.fn(() => SNAPSHOT_VALIDATED_PARTIAL);
    const freshJob = {
      id: 'test-fresh-1',
      slug: 'fresh-job',
      companyKey: COMPANY_KEY,
      title: 'Fresh job',
      description: SOURCE_BODY,
      location: 'Lugano',
      canton: 'TI',
      url: 'https://example.com/jobs/fresh',
    };
    try {
      await runStandardCrawlerPipeline({
        companyKey: COMPANY_KEY,
        companyLabel: 'Validated Partial Test',
        root,
        fetchJobs: async () => [freshJob],
        isCompanyJob: () => true,
        validateAuthoritativeSnapshot: validator,
        allowAuthoritativeEmptySnapshot: true,
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }

    // The validator ran (accounting stays fail-closed) …
    expect(validator).toHaveBeenCalledTimes(1);
    // … but the merge keeps the stored job under miss grace instead of
    // retiring it with `retainMissingJobs: false`.
    expect(mocks.mergePreserveLocaleData).toHaveBeenCalledWith(
      expect.any(Array),
      [freshJob],
      {},
    );
    expect(mocks.archiveRemovedJobsToSlice).toHaveBeenCalledWith(
      [],
      COMPANY_KEY,
      { activeJobs: expect.any(Array), retainedLive: expect.any(Array) },
    );
    expect(mocks.writeJobsCrawlerSliceVerified).toHaveBeenCalledWith(
      COMPANY_KEY,
      expect.arrayContaining([
        expect.objectContaining({ id: 'test-fresh-1' }),
        expect.objectContaining({ id: 'test-old-1' }),
      ]),
      expect.objectContaining({ skipShrinkGuard: false }),
    );
    expect(mocks.writeSummaryCrawlerSlice).toHaveBeenCalledWith(
      expect.objectContaining({
        snapshotCoverage: 'partial',
        authoritativeEmptySnapshot: false,
        resurrectedJobs: 0,
      }),
    );
  });

  it('passes the stored company snapshot to source-specific fetchers', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-existing-snapshot-root-'));
    const stored = {
      id: 'test-old-1',
      slug: 'old-job',
      companyKey: COMPANY_KEY,
      url: 'https://example.com/jobs/old',
      description: SOURCE_BODY,
    };
    mocks.readExistingCrawlerJobs.mockReturnValueOnce([stored]);
    let received: { existingJobs?: object[] } | undefined;
    try {
      await runStandardCrawlerPipeline({
        companyKey: COMPANY_KEY,
        companyLabel: 'Fetch Context Test',
        root,
        fetchJobs: async (context) => {
          received = context;
          return [{
            id: 'test-new-1',
            slug: 'new-job',
            companyKey: COMPANY_KEY,
            title: 'Fresh job',
            description: SOURCE_BODY,
            location: 'Lugano',
            canton: 'TI',
            url: 'https://example.com/jobs/fresh',
          }];
        },
        isCompanyJob: () => true,
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }

    expect(received).toEqual({ existingJobs: [stored] });
  });
});
