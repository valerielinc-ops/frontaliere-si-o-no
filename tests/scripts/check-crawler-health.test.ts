// @vitest-environment node
/**
 * Unit tests for the state-transition logic in
 * `scripts/check-crawler-health.mjs`.
 *
 * The monitor distinguishes four statuses:
 *   - healthy     — freshness OK AND (jobs > 0 OR has prior history)
 *   - stale       — `freshnessAt` older than 7 days
 *   - broken      — 3+ consecutive empty observations
 *   - warming_up  — first observation, fresh-empty, no prior state
 *
 * Freshness is derived from a TWO-TIER signal:
 *   1. PRIMARY  → summary slice `generatedAt`
 *      (`data/jobs-crawler-summaries/by-crawler/{slug}.json`), written on
 *      every workflow run including "Keeping existing" zero-job runs.
 *   2. FALLBACK → by-crawler slice `assembledAt`
 *      (`data/jobs/by-crawler/{slug}.json`), used when the summary is
 *      missing. This timestamp freezes for weeks on "Keeping existing"
 *      runs, so it is only trusted in absence of a summary.
 *
 * These cases cover the false-positive bugs the daily monitor was
 * generating before the fix:
 *   1. fresh-empty crawler on first run was flagged "stale" (Infinity
 *      ageMs). Now → warming_up.
 *   2. legitimately-empty source (BancaStato) re-observed daily stays
 *      healthy until the 3-empty-runs gate.
 *   3. truly stale slice (no run in > 7d) is correctly flagged stale.
 *   4. "Keeping existing" crawler with fresh summary + stale by-crawler
 *      slice stays healthy (the summary-vs-by-crawler timestamp split).
 */

import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  buildHealthScheda,
  corpusObservationFromPayloads,
  nextCrawlerState,
  readHealthState,
  selectNewestCrawlerObservation,
  TRANSPORT_ABORT_STALE_FLOOR_DAYS,
} from '../../scripts/check-crawler-health.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;

// Anchor "now" so the tests are deterministic regardless of clock.
const NOW_MS = Date.parse('2026-05-13T06:30:00.000Z');
const NOW_ISO = new Date(NOW_MS).toISOString();

describe('readHealthState', () => {
  it('treats an absent monitor state as a first run', async () => {
    const file = path.join(os.tmpdir(), `crawler-health-state-missing-${process.pid}.json`);
    await expect(readHealthState(file)).resolves.toBeNull();
  });

  it('refuses malformed or structurally invalid state instead of resetting streak history', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crawler-health-state-'));
    const file = path.join(root, 'crawler-health.json');
    try {
      await fs.writeFile(file, '{ not json', 'utf8');
      await expect(readHealthState(file)).rejects.toThrow(/Malformed crawler health state/);
      expect(await fs.readFile(file, 'utf8')).toBe('{ not json');

      const invalid = JSON.stringify({ crawlers: { 'empty-ok': [] } });
      await fs.writeFile(file, invalid, 'utf8');
      await expect(readHealthState(file)).rejects.toThrow(/Invalid crawler health state shape/);
      expect(await fs.readFile(file, 'utf8')).toBe(invalid);

      const invalidCounter = JSON.stringify({ crawlers: { 'empty-ok': { consecutiveEmptyRuns: '2' } } });
      await fs.writeFile(file, invalidCounter, 'utf8');
      await expect(readHealthState(file)).rejects.toThrow(/Invalid crawler health state shape/);
      expect(await fs.readFile(file, 'utf8')).toBe(invalidCounter);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

interface Observation {
  slug: string;
  jobCount: number;
  freshnessAt: string | null;
  freshnessSource: 'summary' | 'by-crawler' | 'mtime' | 'none';
  generatedAt: string | null;
  assembledAt: string | null;
  abortKind?: 'no-jobs-parsed' | 'connection-level-fetch' | 'retryable-http-response' | 'robots-disallowed' | 'crash' | null;
  failureDiagnostic?: { failureStage?: string; failureKind?: string; failureStatus?: number } | null;
}

/** Convenience builder mirroring `inspectCrawler` output. */
function obs(
  freshnessAt: string | null,
  jobCount: number,
  opts: Partial<Omit<Observation, 'slug' | 'jobCount' | 'freshnessAt'>> = {},
): Observation {
  const source = opts.freshnessSource ?? 'summary';
  return {
    slug: 'test',
    jobCount,
    freshnessAt,
    freshnessSource: source,
    generatedAt: opts.generatedAt ?? (source === 'summary' ? freshnessAt : null),
    assembledAt:
      opts.assembledAt ?? (source === 'by-crawler' ? freshnessAt : null),
    ...(opts.failureDiagnostic ? { failureDiagnostic: opts.failureDiagnostic } : {}),
  };
}

describe('nextCrawlerState', () => {
  it('flags warming_up on first observation when fresh-empty and no prior state', () => {
    const { status, reason } = nextCrawlerState(
      undefined,
      obs(new Date(NOW_MS - 3 * 60 * 60 * 1000).toISOString(), 0), // 3h ago
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('warming_up');
    expect(reason).toBeNull();
  });

  it('reports healthy on first observation when fresh and has jobs', () => {
    const { status, state } = nextCrawlerState(
      undefined,
      obs(new Date(NOW_MS - 5 * 60 * 60 * 1000).toISOString(), 12),
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('healthy');
    expect(state.lastNonZeroJobs).toBe(12);
    expect(state.consecutiveEmptyRuns).toBe(0);
    expect(state.lastSuccessfulRunAt).not.toBeNull();
  });

  it('keeps a fresh-empty crawler healthy on subsequent runs while empty streak is below the gate', () => {
    // BancaStato pattern: slice refreshed daily, jobs always 0.
    const prev = {
      lastSuccessfulRunAt: null,
      lastNonZeroJobs: 0,
      consecutiveEmptyRuns: 1,
      lastFailureReason: null,
      status: 'warming_up',
      _lastObservedAt: new Date(NOW_MS - DAY_MS).toISOString(),
      _lastObservedJobs: 0,
      _lastObservedAssembledAt: new Date(NOW_MS - DAY_MS).toISOString(),
    };
    const { status, state } = nextCrawlerState(
      prev,
      obs(new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(), 0),
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('healthy');
    expect(state.consecutiveEmptyRuns).toBe(2);
  });

  it('flags broken after 3 consecutive empty observations', () => {
    const prev = {
      lastSuccessfulRunAt: null,
      lastNonZeroJobs: 0,
      consecutiveEmptyRuns: 2,
      lastFailureReason: null,
      status: 'healthy',
      _lastObservedAt: new Date(NOW_MS - DAY_MS).toISOString(),
      _lastObservedJobs: 0,
      _lastObservedAssembledAt: new Date(NOW_MS - DAY_MS).toISOString(),
    };
    const { status, state, reason } = nextCrawlerState(
      prev,
      obs(new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(), 0),
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('broken');
    expect(state.consecutiveEmptyRuns).toBe(3);
    expect(reason).toMatch(/3 consecutive runs returned 0 jobs/);
  });

  it('does not flag explicitly empty-ok crawlers when a fresh run finds zero jobs', () => {
    const prev = {
      lastSuccessfulRunAt: '2026-05-10T00:00:00.000Z',
      lastNonZeroJobs: 1,
      consecutiveEmptyRuns: 4,
      lastFailureReason: '4 consecutive runs returned 0 jobs',
      status: 'broken',
      _lastObservedAt: new Date(NOW_MS - DAY_MS).toISOString(),
      _lastObservedJobs: 0,
      _lastObservedAssembledAt: new Date(NOW_MS - DAY_MS).toISOString(),
    };
    const { status, state, reason } = nextCrawlerState(
      prev,
      {
        slug: 'csvp-poschiavo',
        jobCount: 0,
        freshnessAt: new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(),
        freshnessSource: 'summary',
        generatedAt: new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(),
        assembledAt: new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(),
      },
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('healthy');
    expect(reason).toBeNull();
    expect(state.consecutiveEmptyRuns).toBe(0);
  });

  it('clears broken status for impresa-pizzarotti (Swiss-filtered, empty-ok) on a fresh zero-job run (#2979)', () => {
    // Reproduces the #2979 state: the dedicated Pizzarotti crawler is scoped to
    // Swiss-located vacancies only; the Italian builder currently lists only
    // Italy roles, so a healthy crawl legitimately returns 0. It must not stay
    // flagged broken once added to EMPTY_OK_CRAWLERS.
    const prev = {
      lastSuccessfulRunAt: '2026-06-23T22:54:52.257Z',
      lastNonZeroJobs: 1,
      consecutiveEmptyRuns: 5,
      lastFailureReason: '5 consecutive runs returned 0 jobs',
      status: 'broken',
      _lastObservedAt: new Date(NOW_MS - DAY_MS).toISOString(),
      _lastObservedJobs: 0,
      _lastObservedAssembledAt: new Date(NOW_MS - DAY_MS).toISOString(),
    };
    const { status, state, reason } = nextCrawlerState(
      prev,
      {
        slug: 'impresa-pizzarotti',
        jobCount: 0,
        freshnessAt: new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(),
        freshnessSource: 'summary',
        generatedAt: new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(),
        assembledAt: new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(),
      },
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('healthy');
    expect(reason).toBeNull();
    expect(state.consecutiveEmptyRuns).toBe(0);
  });

  it('clears broken status for a-group (InRecruiting tenant, company-wide empty-ok) on a fresh zero-job run (#3198)', () => {
    // Reproduces the #3198 state: A++ Group's InRecruiting portal currently
    // has 0 open positions company-wide (verified via both the rendered page
    // and the underlying AJAX listing endpoint), not a selector/parser break.
    // It must not stay flagged broken once added to EMPTY_OK_CRAWLERS.
    const prev = {
      lastSuccessfulRunAt: '2026-06-27T21:07:06.689Z',
      lastNonZeroJobs: 1,
      consecutiveEmptyRuns: 3,
      lastFailureReason: '3 consecutive runs returned 0 jobs',
      status: 'broken',
      _lastObservedAt: new Date(NOW_MS - DAY_MS).toISOString(),
      _lastObservedJobs: 0,
      _lastObservedAssembledAt: new Date(NOW_MS - DAY_MS).toISOString(),
    };
    const { status, state, reason } = nextCrawlerState(
      prev,
      {
        slug: 'a-group',
        jobCount: 0,
        freshnessAt: new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(),
        freshnessSource: 'summary',
        generatedAt: new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(),
        assembledAt: new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(),
      },
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('healthy');
    expect(reason).toBeNull();
    expect(state.consecutiveEmptyRuns).toBe(0);
  });

  it('keeps axa-svizzera broken on repeated zero-job runs: the #3564 "hiring lull" was the move to careers.axa.com', () => {
    // #3564 read the empty Prospective listing of jobs.axa.ch as a hiring lull
    // and put the crawler on the empty-ok list. The portal had moved: jobs.axa.ch
    // answers 301 to careers.axa.com, which listed 158 Swiss openings on
    // 2026-09-29 while the crawler kept 3 dead postings for three months. The
    // crawler reads the new portal now, so an empty run is a failure again.
    const prev = {
      lastSuccessfulRunAt: '2026-07-01T21:46:57.421Z',
      lastNonZeroJobs: 5,
      consecutiveEmptyRuns: 3,
      lastFailureReason: '3 consecutive runs returned 0 jobs',
      status: 'broken',
      _lastObservedAt: new Date(NOW_MS - DAY_MS).toISOString(),
      _lastObservedJobs: 0,
      _lastObservedAssembledAt: new Date(NOW_MS - DAY_MS).toISOString(),
    };
    const { status } = nextCrawlerState(
      prev,
      {
        slug: 'axa-svizzera',
        jobCount: 0,
        freshnessAt: new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(),
        freshnessSource: 'summary',
        generatedAt: new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(),
        assembledAt: new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(),
      },
      NOW_ISO,
      NOW_MS,
    );
    expect(status).not.toBe('healthy');
  });

  it('clears broken status for has-healthcare (Drupal micro-site, empty-ok) on a fresh zero-job run (#3565, #3819)', () => {
    // Reproduces the #3819 recurrence of #3565: the e-lavoro.ch/node/104
    // listing page (AITI Drupal micro-site) returns HTTP 200 with its own
    // legitimate empty-state markup — "Purtroppo non ci sono offerte di
    // lavoro, torna a trovarci!" — verified via a direct fetch with the
    // crawler's own selectors (job-title-row / w-100 p-3 /
    // main-list-job-percentage), which is unchanged and still correct; it
    // simply has nothing to match. #3565 was closed on this same evidence
    // but WITHOUT adding the crawler to EMPTY_OK_CRAWLERS, so the daily
    // monitor kept re-flagging it as broken every day until #3819 was
    // opened fresh 6 empty runs later. It must not stay flagged broken once
    // added to EMPTY_OK_CRAWLERS.
    const prev = {
      lastSuccessfulRunAt: '2026-07-01T22:28:50.370Z',
      lastNonZeroJobs: 4,
      consecutiveEmptyRuns: 6,
      lastFailureReason: '6 consecutive runs returned 0 jobs',
      status: 'broken',
      _lastObservedAt: new Date(NOW_MS - DAY_MS).toISOString(),
      _lastObservedJobs: 0,
      _lastObservedAssembledAt: new Date(NOW_MS - DAY_MS).toISOString(),
    };
    const { status, state, reason } = nextCrawlerState(
      prev,
      {
        slug: 'has-healthcare',
        jobCount: 0,
        freshnessAt: new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(),
        freshnessSource: 'summary',
        generatedAt: new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(),
        assembledAt: new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(),
      },
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('healthy');
    expect(reason).toBeNull();
    expect(state.consecutiveEmptyRuns).toBe(0);
  });

  it('clears broken status for clariant (SuccessFactors Jobs2Web, empty-ok regional filter) on a fresh zero-job run (#4104)', () => {
    // Reproduces the #4104 state: Clariant's Jobs2Web listing/detail markup
    // (data-row / jobTitle-link / colLocation / colDepartment) is unchanged
    // and the parser still correctly parses every row on the unfiltered
    // /search/ page; walking all 110 currently open postings across all 6
    // result pages found none Switzerland-located. Clariant genuinely has 0
    // open Swiss roles right now, not a selector break. It must not stay
    // flagged broken once added to EMPTY_OK_CRAWLERS.
    const prev = {
      lastSuccessfulRunAt: '2026-07-07T22:17:10.074Z',
      lastNonZeroJobs: 1,
      consecutiveEmptyRuns: 3,
      lastFailureReason: '3 consecutive runs returned 0 jobs',
      status: 'broken',
      _lastObservedAt: new Date(NOW_MS - DAY_MS).toISOString(),
      _lastObservedJobs: 0,
      _lastObservedAssembledAt: new Date(NOW_MS - DAY_MS).toISOString(),
    };
    const { status, state, reason } = nextCrawlerState(
      prev,
      {
        slug: 'clariant',
        jobCount: 0,
        freshnessAt: new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(),
        freshnessSource: 'summary',
        generatedAt: new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(),
        assembledAt: new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(),
      },
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('healthy');
    expect(reason).toBeNull();
    expect(state.consecutiveEmptyRuns).toBe(0);
  });

  // The whole `broken` cohort of the 2026-08-04 monitor snapshot, all five
  // verified live as "source healthy, zero qualifying openings" rather than
  // parser breaks (evidence per crawler in the EMPTY_OK_CRAWLERS comments in
  // scripts/lib/crawler-empty-ok-registry.mjs). Table-driven so the class is covered
  // in one place instead of five copy-pasted blocks.
  const emptyOkCohort: Array<{ slug: string; issue: string; why: string; priorNonZero: number; emptyStreak: number }> = [
    {
      slug: 'veeam',
      issue: '#5060',
      why: 'Greenhouse board veeamsoftware returns 235 live postings, none matching the parser SWISS_LOCATION_RE; careers.veeam.com itself reports 0 jobs for Switzerland',
      priorNonZero: 2,
      emptyStreak: 4,
    },
    {
      slug: 'rado',
      issue: '#5083',
      why: 'shared swatchgroup.com pool crawl is healthy (sibling eta-sa-swatch-group wrote 22 jobs same run); brand filter kept 0/7 because no posting carries a Rado legal entity',
      priorNonZero: 1,
      emptyStreak: 3,
    },
    {
      slug: 'swatch-group-assembly',
      issue: '#5013',
      why: 'same shared-pool brand filter kept 0/24 — no Swatch Group Assembly SA posting in the pool',
      priorNonZero: 14,
      emptyStreak: 7,
    },
    {
      slug: 'baronie',
      issue: '#5851',
      why: 'parser already repaired by #5860; careers page still yields all 4 /en/jobs/ anchors and every detail page parses end-to-end, but all 4 openings are BE/DE/UK so isSwissJob keeps 0/4',
      priorNonZero: 1,
      emptyStreak: 3,
    },
  ];

  for (const { slug, issue, why, priorNonZero, emptyStreak } of emptyOkCohort) {
    it(`clears broken status for ${slug} (empty-ok: ${why}) on a fresh zero-job run (${issue})`, () => {
      const prev = {
        // Relative to the simulated clock — never a calendar literal, so the
        // fixture cannot rot (AGENTS.md test-fixture rule).
        lastSuccessfulRunAt: new Date(NOW_MS - (emptyStreak + 1) * DAY_MS).toISOString(),
        lastNonZeroJobs: priorNonZero,
        consecutiveEmptyRuns: emptyStreak,
        lastFailureReason: `${emptyStreak} consecutive runs returned 0 jobs`,
        status: 'broken',
        _lastObservedAt: new Date(NOW_MS - DAY_MS).toISOString(),
        _lastObservedJobs: 0,
        _lastObservedAssembledAt: new Date(NOW_MS - DAY_MS).toISOString(),
      };
      const { status, state, reason } = nextCrawlerState(
        prev,
        {
          slug,
          jobCount: 0,
          freshnessAt: new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(),
          freshnessSource: 'summary',
          generatedAt: new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(),
          assembledAt: new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(),
        },
        NOW_ISO,
        NOW_MS,
      );
      expect(status).toBe('healthy');
      expect(reason).toBeNull();
      expect(state.consecutiveEmptyRuns).toBe(0);
    });
  }

  it('still flags an unlisted crawler broken on the same fresh zero-job observation (empty-ok is not a blanket mute)', () => {
    // Guard against the class of "fix" this PR must never become: the five
    // additions above must not have loosened the gate for everyone else.
    const prev = {
      lastSuccessfulRunAt: new Date(NOW_MS - 4 * DAY_MS).toISOString(),
      lastNonZeroJobs: 12,
      consecutiveEmptyRuns: 3,
      lastFailureReason: '3 consecutive runs returned 0 jobs',
      status: 'broken',
      _lastObservedAt: new Date(NOW_MS - DAY_MS).toISOString(),
      _lastObservedJobs: 0,
      _lastObservedAssembledAt: new Date(NOW_MS - DAY_MS).toISOString(),
    };
    const { status, state } = nextCrawlerState(
      prev,
      {
        slug: 'not-an-empty-ok-crawler',
        jobCount: 0,
        freshnessAt: new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(),
        freshnessSource: 'summary',
        generatedAt: new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(),
        assembledAt: new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(),
      },
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('broken');
    expect(state.consecutiveEmptyRuns).toBe(4);
  });

  it('does not double-count a re-observed stale summary as a second empty run (#6694)', () => {
    // giardino pattern: the crawl ran once, returned 0 jobs, then its
    // workflow stopped running for days. Each daily health-check tick kept
    // observing the SAME frozen summary generatedAt — that must not inflate
    // consecutiveEmptyRuns further; only a genuinely NEW freshnessAt counts.
    const frozenAt = new Date(NOW_MS - 3 * DAY_MS).toISOString();
    const prev = {
      lastSuccessfulRunAt: new Date(NOW_MS - 5 * DAY_MS).toISOString(),
      lastNonZeroJobs: 12,
      consecutiveEmptyRuns: 1,
      consecutiveEmptyOkRuns: 1,
      lastFailureReason: null,
      status: 'healthy',
      _lastObservedAt: new Date(NOW_MS - DAY_MS).toISOString(),
      _lastObservedJobs: 0,
      _lastObservedFreshnessAt: frozenAt,
      _lastObservedAssembledAt: frozenAt,
    };
    const { status, state, reason } = nextCrawlerState(
      prev,
      {
        slug: 'giardino',
        jobCount: 0,
        freshnessAt: frozenAt, // identical to the previous tick's observation
        freshnessSource: 'summary',
        generatedAt: frozenAt,
        assembledAt: frozenAt,
      },
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('healthy');
    expect(reason).toBeNull();
    expect(state.consecutiveEmptyRuns).toBe(1); // unchanged, not incremented to 2
    expect(state.consecutiveEmptyOkRuns).toBe(1);
  });

  it('ignores changed secondary timestamps when freshness, count and emptyOk still match (#6710)', () => {
    const frozenFreshness = new Date(NOW_MS - DAY_MS).toISOString();
    const prev = {
      lastNonZeroJobs: 12,
      consecutiveEmptyRuns: 1,
      consecutiveEmptyOkRuns: 1,
      status: 'healthy',
      _lastObservedJobs: 0,
      _lastObservedEmptyOk: false,
      _lastObservedFreshnessAt: frozenFreshness,
      _lastObservedGeneratedAt: new Date(NOW_MS - 3 * 60 * 60 * 1000).toISOString(),
      _lastObservedAssembledAt: new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(),
    };
    const { state } = nextCrawlerState(
      prev,
      {
        slug: 'same-observable-run',
        jobCount: 0,
        freshnessAt: frozenFreshness,
        freshnessSource: 'summary',
        generatedAt: new Date(NOW_MS - 60 * 60 * 1000).toISOString(),
        assembledAt: NOW_ISO,
      },
      NOW_ISO,
      NOW_MS,
    );

    expect(state.consecutiveEmptyRuns).toBe(1);
    expect(state.consecutiveEmptyOkRuns).toBe(1);
  });

  it('counts a changed job total as a new run even when freshnessAt is unchanged (#6710)', () => {
    const frozenAt = new Date(NOW_MS - DAY_MS).toISOString();
    const prev = {
      lastSuccessfulRunAt: new Date(NOW_MS - 2 * DAY_MS).toISOString(),
      lastNonZeroJobs: 12,
      consecutiveEmptyRuns: 1,
      consecutiveEmptyOkRuns: 1,
      status: 'healthy',
      _lastObservedJobs: 0,
      _lastObservedEmptyOk: false,
      _lastObservedFreshnessAt: frozenAt,
      _lastObservedGeneratedAt: frozenAt,
      _lastObservedAssembledAt: frozenAt,
    };
    const { state } = nextCrawlerState(
      prev,
      {
        slug: 'same-day-granularity',
        jobCount: 5,
        freshnessAt: frozenAt,
        freshnessSource: 'summary',
        generatedAt: frozenAt,
        assembledAt: frozenAt,
      },
      NOW_ISO,
      NOW_MS,
    );
    expect(state.consecutiveEmptyRuns).toBe(0);
    expect(state.consecutiveEmptyOkRuns).toBe(0);
  });

  it('counts a changed emptyOk classification as a new run at equal freshnessAt (#6710)', () => {
    const frozenAt = new Date(NOW_MS - DAY_MS).toISOString();
    const prev = {
      lastSuccessfulRunAt: new Date(NOW_MS - 2 * DAY_MS).toISOString(),
      lastNonZeroJobs: 12,
      consecutiveEmptyRuns: 1,
      consecutiveEmptyOkRuns: 1,
      status: 'healthy',
      _lastObservedJobs: 0,
      _lastObservedEmptyOk: false,
      _lastObservedFreshnessAt: frozenAt,
      _lastObservedGeneratedAt: frozenAt,
      _lastObservedAssembledAt: frozenAt,
    };
    const { state } = nextCrawlerState(
      prev,
      {
        slug: 'same-day-granularity',
        jobCount: 0,
        discovered: 3,
        written: 0,
        freshnessAt: frozenAt,
        freshnessSource: 'summary',
        generatedAt: frozenAt,
        assembledAt: frozenAt,
      },
      NOW_ISO,
      NOW_MS,
    );
    expect(state.consecutiveEmptyRuns).toBe(0);
    expect(state.consecutiveEmptyOkRuns).toBe(2);
    expect(state._lastObservedEmptyOk).toBe(true);
  });

  it('treats explicit null legacy freshness as unobserved, never as a repeat (#6710)', () => {
    const prev = {
      consecutiveEmptyRuns: 1,
      consecutiveEmptyOkRuns: 1,
      status: 'healthy',
      _lastObservedJobs: 0,
      _lastObservedFreshnessAt: null,
    };
    const { state } = nextCrawlerState(
      prev,
      {
        slug: 'legacy-null-state',
        jobCount: 0,
        freshnessAt: null,
        freshnessSource: 'none',
        assembledAt: null,
        generatedAt: null,
      },
      NOW_ISO,
      NOW_MS,
    );
    expect(state.consecutiveEmptyRuns).toBe(2);
    expect(state.consecutiveEmptyOkRuns).toBe(2);
  });

  it('still increments consecutiveEmptyRuns when a NEW empty run follows a prior empty run', () => {
    const prev = {
      lastSuccessfulRunAt: new Date(NOW_MS - 5 * DAY_MS).toISOString(),
      lastNonZeroJobs: 12,
      consecutiveEmptyRuns: 1,
      consecutiveEmptyOkRuns: 1,
      lastFailureReason: null,
      status: 'healthy',
      _lastObservedAt: new Date(NOW_MS - DAY_MS).toISOString(),
      _lastObservedJobs: 0,
      _lastObservedFreshnessAt: new Date(NOW_MS - 2 * DAY_MS).toISOString(),
    };
    const { state } = nextCrawlerState(
      prev,
      {
        slug: 'giardino',
        jobCount: 0,
        freshnessAt: new Date(NOW_MS - DAY_MS).toISOString(), // genuinely newer
        freshnessSource: 'summary',
        generatedAt: new Date(NOW_MS - DAY_MS).toISOString(),
        assembledAt: new Date(NOW_MS - DAY_MS).toISOString(),
      },
      NOW_ISO,
      NOW_MS,
    );
    expect(state.consecutiveEmptyRuns).toBe(2);
  });

  it('flags stale when slice assembledAt is older than 7 days (regardless of empty streak)', () => {
    // heineken-ch fixture: slice from 8d ago.
    const { status, state, reason } = nextCrawlerState(
      undefined,
      obs(new Date(NOW_MS - 8 * DAY_MS).toISOString(), 0),
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('stale');
    expect(reason).toMatch(/crawler not run in \d+ days/);
    expect(state.consecutiveEmptyRuns).toBe(1);
  });

  it('flags stale on very old slices (31d) too', () => {
    // posta-svizzera fixture.
    const { status } = nextCrawlerState(
      undefined,
      obs(new Date(NOW_MS - 31 * DAY_MS).toISOString(), 0),
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('stale');
  });

  it('resets consecutiveEmptyRuns to 0 when jobs return', () => {
    const prev = {
      lastSuccessfulRunAt: null,
      lastNonZeroJobs: 0,
      consecutiveEmptyRuns: 2,
      lastFailureReason: null,
      status: 'healthy',
      _lastObservedAt: new Date(NOW_MS - DAY_MS).toISOString(),
      _lastObservedJobs: 0,
      _lastObservedAssembledAt: new Date(NOW_MS - DAY_MS).toISOString(),
    };
    const { state } = nextCrawlerState(
      prev,
      obs(new Date(NOW_MS - 30 * 60 * 1000).toISOString(), 5),
      NOW_ISO,
      NOW_MS,
    );
    expect(state.consecutiveEmptyRuns).toBe(0);
    expect(state.lastNonZeroJobs).toBe(5);
  });

  it('exits the warming_up state once prior history exists, even if still empty', () => {
    // Once we have any prior state we trust the empty-streak gate to do
    // its job — warming_up is strictly a first-observation safety net.
    const prev = {
      lastSuccessfulRunAt: null,
      lastNonZeroJobs: 0,
      consecutiveEmptyRuns: 1,
      lastFailureReason: null,
      status: 'warming_up',
      _lastObservedAt: new Date(NOW_MS - DAY_MS).toISOString(),
      _lastObservedJobs: 0,
      _lastObservedAssembledAt: new Date(NOW_MS - DAY_MS).toISOString(),
    };
    const { status } = nextCrawlerState(
      prev,
      obs(new Date(NOW_MS - 2 * 60 * 60 * 1000).toISOString(), 0),
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('healthy');
  });

  it('treats missing freshnessAt as stale (slice age = Infinity)', () => {
    const { status } = nextCrawlerState(
      undefined,
      {
        slug: 'test',
        jobCount: 0,
        freshnessAt: null,
        freshnessSource: 'none',
        generatedAt: null,
        assembledAt: null,
      },
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('stale');
  });

  // --- Summary vs by-crawler timestamp logic (the fix this test file was
  // added to cover) ---

  it('uses summary generatedAt over a stale by-crawler assembledAt ("Keeping existing" run)', () => {
    // Real-world case: ail-lugano writes a fresh summary every day but the
    // by-crawler slice is frozen at the last non-zero run (>7d ago). Under
    // the old logic this was flagged stale; under the new logic the summary
    // proves the workflow ran today, so the crawler stays healthy.
    const { status, state } = nextCrawlerState(
      undefined,
      {
        slug: 'test',
        jobCount: 0,
        freshnessAt: new Date(NOW_MS - 3 * 60 * 60 * 1000).toISOString(),
        freshnessSource: 'summary',
        generatedAt: new Date(NOW_MS - 3 * 60 * 60 * 1000).toISOString(),
        assembledAt: new Date(NOW_MS - 11 * DAY_MS).toISOString(),
      },
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('warming_up');
    expect(state.lastFailureReason).toBeNull();
    expect(state._lastObservedFreshnessSource).toBe('summary');
  });

  it('flags stale when the summary itself has not been written in > 7d', () => {
    // The summary slice is the workflow heartbeat. If even that is stale
    // for more than 7 days, the workflow stopped running and the crawler
    // should be flagged.
    const { status, reason } = nextCrawlerState(
      undefined,
      {
        slug: 'test',
        jobCount: 0,
        freshnessAt: new Date(NOW_MS - 9 * DAY_MS).toISOString(),
        freshnessSource: 'summary',
        generatedAt: new Date(NOW_MS - 9 * DAY_MS).toISOString(),
        assembledAt: new Date(NOW_MS - 30 * DAY_MS).toISOString(),
      },
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('stale');
    expect(reason).toMatch(/source=summary/);
  });

  it('raises an advisory after 30+ consecutive empty-ok runs without flipping status away from healthy (#6496)', () => {
    // elettra-1938 pattern: EMPTY_OK_CRAWLERS pins consecutiveEmptyRuns at 0
    // forever, so `broken` never trips no matter how long the source has
    // been dead. The separate consecutiveEmptyOkRuns counter must still grow
    // and cross EMPTY_OK_ADVISORY_AFTER_RUNS (30) to surface a signal.
    let state = null;
    for (let i = 0; i < 30; i++) {
      const at = new Date(NOW_MS - (30 - i) * DAY_MS).toISOString();
      ({ state } = nextCrawlerState(
        state,
        {
          slug: 'csvp-poschiavo',
          jobCount: 0,
          freshnessAt: at,
          freshnessSource: 'summary',
          generatedAt: at,
          assembledAt: at,
        },
        at,
        Date.parse(at),
      ));
    }
    expect(state.status).toBe('healthy');
    expect(state.consecutiveEmptyRuns).toBe(0);
    expect(state.consecutiveEmptyOkRuns).toBe(30);
    expect(state.advisory).toBe(true);
    expect(state.advisoryReason).toMatch(/30 consecutive empty-ok runs/);
  });

  it('does not raise an advisory before crossing the threshold', () => {
    let state = null;
    for (let i = 0; i < 29; i++) {
      const at = new Date(NOW_MS - (29 - i) * DAY_MS).toISOString();
      ({ state } = nextCrawlerState(
        state,
        {
          slug: 'csvp-poschiavo',
          jobCount: 0,
          freshnessAt: at,
          freshnessSource: 'summary',
          generatedAt: at,
          assembledAt: at,
        },
        at,
        Date.parse(at),
      ));
    }
    expect(state.status).toBe('healthy');
    expect(state.consecutiveEmptyOkRuns).toBe(29);
    expect(state.advisory).toBe(false);
    expect(state.advisoryReason).toBeNull();
  });

  it('resets consecutiveEmptyOkRuns and clears the advisory once jobs return', () => {
    const prev = {
      lastSuccessfulRunAt: null,
      lastNonZeroJobs: 0,
      consecutiveEmptyRuns: 0,
      consecutiveEmptyOkRuns: 40,
      advisory: true,
      advisoryReason: '40 consecutive empty-ok runs (>= 30) — verify the source is still alive, not just "legitimately quiet"',
      lastFailureReason: null,
      status: 'healthy',
      _lastObservedAt: new Date(NOW_MS - DAY_MS).toISOString(),
      _lastObservedJobs: 0,
    };
    const { state } = nextCrawlerState(
      prev,
      obs(new Date(NOW_MS - 30 * 60 * 1000).toISOString(), 3, { assembledAt: new Date(NOW_MS - 30 * 60 * 1000).toISOString() }),
      NOW_ISO,
      NOW_MS,
    );
    expect(state.consecutiveEmptyOkRuns).toBe(0);
    expect(state.advisory).toBe(false);
    expect(state.advisoryReason).toBeNull();
  });

  it('falls back to by-crawler assembledAt when no summary exists yet', () => {
    // Brand-new crawler: summary slice not yet written, by-crawler slice
    // is fresh. Should be treated as a normal observation.
    const { status, state } = nextCrawlerState(
      undefined,
      {
        slug: 'test',
        jobCount: 7,
        freshnessAt: new Date(NOW_MS - 4 * 60 * 60 * 1000).toISOString(),
        freshnessSource: 'by-crawler',
        generatedAt: null,
        assembledAt: new Date(NOW_MS - 4 * 60 * 60 * 1000).toISOString(),
      },
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('healthy');
    expect(state._lastObservedFreshnessSource).toBe('by-crawler');
    expect(state.lastNonZeroJobs).toBe(7);
  });
});

describe('nextCrawlerState — discovered/written auto-classification (#5945)', () => {
  // Baronie-style shape: a summary slice MAY report `discovered` (pre-filter
  // count) and `written` (post-filter count). When discovered > 0 and the
  // run is empty, the crawler found candidates but its own Swiss/location
  // filter dropped all of them — that is "filtered", not "broken", and the
  // monitor should classify it as such without the slug being on the manual
  // EMPTY_OK_CRAWLERS allowlist.
  function obsWithCounts(jobCount: number, discovered: number | null, written: number | null) {
    return {
      slug: 'not-on-any-allowlist',
      jobCount,
      freshnessAt: NOW_ISO,
      freshnessSource: 'summary' as const,
      generatedAt: NOW_ISO,
      assembledAt: NOW_ISO,
      discovered,
      written,
    };
  }

  it('auto-classifies a fresh zero-job run as healthy when discovered > 0 (found, all filtered)', () => {
    const { status, reason, state } = nextCrawlerState(
      undefined,
      obsWithCounts(0, 12, 0),
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('healthy');
    expect(reason).toBeNull();
    expect(state._autoFilteredEmpty).toBe(true);
    expect(state._lastObservedDiscoveredCount).toBe(12);
    expect(state._lastObservedWrittenCount).toBe(0);
  });

  it('does not reset an existing empty streak — an already-broken slug stays broken-eligible without the discovered signal', () => {
    // Absence of the signal (undefined/null discovered) must behave exactly
    // as before this change: no auto-classification, empty-streak gate applies.
    const prev = {
      lastSuccessfulRunAt: null,
      lastNonZeroJobs: 0,
      consecutiveEmptyRuns: 2,
      lastFailureReason: null,
      status: 'healthy',
      _lastObservedAt: new Date(NOW_MS - DAY_MS).toISOString(),
      _lastObservedJobs: 0,
    };
    const { status, state } = nextCrawlerState(
      prev,
      obsWithCounts(0, null, null),
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('broken');
    expect(state._autoFilteredEmpty).toBe(false);
  });

  it('does NOT auto-classify as filtered when discovered is 0 too (source genuinely empty)', () => {
    const prev = {
      lastSuccessfulRunAt: null,
      lastNonZeroJobs: 0,
      consecutiveEmptyRuns: 2,
      lastFailureReason: null,
      status: 'healthy',
      _lastObservedAt: new Date(NOW_MS - DAY_MS).toISOString(),
      _lastObservedJobs: 0,
    };
    const { status, state } = nextCrawlerState(
      prev,
      obsWithCounts(0, 0, 0),
      NOW_ISO,
      NOW_MS,
    );
    // discovered === 0 too → no evidence of filtering, empty-streak gate
    // still applies exactly like the no-signal case.
    expect(status).toBe('broken');
    expect(state._autoFilteredEmpty).toBe(false);
  });

  it('does NOT auto-classify as filtered when the parser emitted jobs and the pipeline dropped them all (#7707)', () => {
    // `discovered > 0, written === 0` alone is ambiguous: the parser's own
    // geographic filter may have dropped everything (healthy), or a
    // post-parser stage of the pipeline (merge, expiry archival, validation,
    // slice filter) may have (broken). `parsed > 0` settles it — the jobs
    // survived the parser, so the emptying happened downstream.
    const prev = {
      lastSuccessfulRunAt: new Date(NOW_MS - 3 * DAY_MS).toISOString(),
      lastNonZeroJobs: 9,
      consecutiveEmptyRuns: 2,
      lastFailureReason: null,
      status: 'healthy',
      _lastObservedAt: new Date(NOW_MS - DAY_MS).toISOString(),
      _lastObservedJobs: 0,
    };
    const { status, reason, state } = nextCrawlerState(
      prev,
      { ...obsWithCounts(0, 12, 0), parsed: 9 },
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('broken');
    expect(state._autoFilteredEmpty).toBe(false);
    expect(state._pipelineDroppedAll).toBe(true);
    expect(state._lastObservedParsedCount).toBe(9);
    expect(state.consecutiveEmptyRuns).toBe(3);
    // Triage must point downstream of the parser, not at dead selectors.
    expect(reason).toContain('post-parser pipeline drop');
  });

  it('still auto-classifies as filtered when the parser itself emitted 0 (#7707)', () => {
    const { status, reason, state } = nextCrawlerState(
      undefined,
      { ...obsWithCounts(0, 12, 0), parsed: 0 },
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('healthy');
    expect(reason).toBeNull();
    expect(state._autoFilteredEmpty).toBe(true);
    expect(state._pipelineDroppedAll).toBe(false);
    expect(state._lastObservedParsedCount).toBe(0);
  });

  it('keeps the pre-#7707 behaviour when the run reports no parsed count', () => {
    const { status, state } = nextCrawlerState(
      undefined,
      obsWithCounts(0, 12, 0),
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('healthy');
    expect(state._autoFilteredEmpty).toBe(true);
    expect(state._pipelineDroppedAll).toBe(false);
    expect(state._lastObservedParsedCount).toBeNull();
  });

  it('does not mark autoFilteredEmpty when the run actually found and kept jobs', () => {
    const { state } = nextCrawlerState(
      undefined,
      obsWithCounts(5, 12, 5),
      NOW_ISO,
      NOW_MS,
    );
    expect(state._autoFilteredEmpty).toBe(false);
    expect(state._lastObservedDiscoveredCount).toBe(12);
    expect(state._lastObservedWrittenCount).toBe(5);
  });

  it('does not raise the long-run advisory while a filtered-empty run proves the source is alive (#12429)', () => {
    const previous = {
      lastSuccessfulRunAt: new Date(NOW_MS - 40 * DAY_MS).toISOString(),
      lastNonZeroJobs: 7,
      consecutiveEmptyRuns: 0,
      consecutiveEmptyOkRuns: 40,
      advisory: true,
      advisoryReason: '40 consecutive empty-ok runs (>= 30) — verify the source is still alive, not just "legitimately quiet"',
      lastFailureReason: null,
      status: 'healthy',
      _lastObservedAt: new Date(NOW_MS - DAY_MS).toISOString(),
      _lastObservedJobs: 0,
      _lastObservedFreshnessAt: new Date(NOW_MS - DAY_MS).toISOString(),
      _lastObservedEmptyOk: true,
    };
    const { status, state } = nextCrawlerState(
      previous,
      { ...obsWithCounts(0, 7, 0), parsed: 0 },
      NOW_ISO,
      NOW_MS,
    );

    expect(status).toBe('healthy');
    expect(state._autoFilteredEmpty).toBe(true);
    expect(state.consecutiveEmptyOkRuns).toBe(41);
    expect(state.advisory).toBe(false);
    expect(state.advisoryReason).toBeNull();
  });

  it('raises the liveness advisory immediately when filtered-empty proof disappears (#12429)', () => {
    const previous = {
      consecutiveEmptyRuns: 0,
      consecutiveEmptyOkRuns: 30,
      _lastObservedFreshnessAt: new Date(NOW_MS - DAY_MS).toISOString(),
      _lastObservedJobs: 0,
      _lastObservedEmptyOk: true,
      _autoFilteredEmpty: true,
    };
    const { state } = nextCrawlerState(
      previous,
      {
        slug: 'not-on-any-allowlist',
        jobCount: 0,
        freshnessAt: NOW_ISO,
        freshnessSource: 'summary',
        generatedAt: NOW_ISO,
        assembledAt: NOW_ISO,
      },
      NOW_ISO,
      NOW_MS,
    );

    expect(state.advisory).toBe(true);
    expect(state.advisoryReason).toMatch(/31 consecutive empty-ok runs/);
  });
});

describe('nextCrawlerState — authoritative empty-snapshot proof (#7324)', () => {
  // Complementary to #5945 above. Crawlers whose parser proves the empty
  // state at the source (`validateAuthoritativeSnapshot` matched the page's
  // explicit "no open positions" marker — ocst, artisa, cippatrasporti, …)
  // report `discovered: 0` legitimately, so the filtered-empty rule can never
  // fire for them. Before this signal existed they accrued a broken streak
  // that no parser fix could clear, and the only escape was an
  // EMPTY_OK_CRAWLERS entry that also masks the source once it really dies.
  function obsWithProof(jobCount: number, authoritativeEmpty: boolean | undefined) {
    return {
      slug: 'not-on-any-allowlist',
      jobCount,
      freshnessAt: NOW_ISO,
      freshnessSource: 'summary' as const,
      generatedAt: NOW_ISO,
      assembledAt: NOW_ISO,
      discovered: 0,
      written: 0,
      authoritativeEmpty,
    };
  }

  const brokenEligiblePrev = {
    lastSuccessfulRunAt: null,
    lastNonZeroJobs: 0,
    consecutiveEmptyRuns: 2,
    lastFailureReason: null,
    status: 'healthy',
    _lastObservedAt: new Date(NOW_MS - DAY_MS).toISOString(),
    _lastObservedJobs: 0,
    _lastObservedFreshnessAt: new Date(NOW_MS - DAY_MS).toISOString(),
  };

  it('clears a broken-eligible streak when the run proves the source is empty', () => {
    const { status, reason, state } = nextCrawlerState(
      brokenEligiblePrev,
      obsWithProof(0, true),
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('healthy');
    expect(reason).toBeNull();
    expect(state.consecutiveEmptyRuns).toBe(0);
    expect(state._lastObservedEmptyOk).toBe(true);
    expect(state._authoritativeEmptySnapshot).toBe(true);
  });

  it('uses Mendrisio per-run proof instead of the empty-ok registry', () => {
    const mendrisioSummaryObservation = {
      slug: 'citta-di-mendrisio',
      jobCount: 0,
      freshnessAt: NOW_ISO,
      freshnessSource: 'summary' as const,
      generatedAt: NOW_ISO,
      assembledAt: null,
      discovered: 0,
      written: 0,
    };

    const proven = nextCrawlerState(
      brokenEligiblePrev,
      { ...mendrisioSummaryObservation, authoritativeEmptySnapshot: true },
      NOW_ISO,
      NOW_MS,
    );
    expect(proven.status).toBe('healthy');
    expect(proven.state._authoritativeEmptySnapshot).toBe(true);

    const unproven = nextCrawlerState(
      brokenEligiblePrev,
      { ...mendrisioSummaryObservation, authoritativeEmptySnapshot: false },
      NOW_ISO,
      NOW_MS,
    );
    expect(unproven.status).toBe('broken');
    expect(unproven.state._authoritativeEmptySnapshot).toBe(false);
  });

  it('keeps the Locarno empty-source allowance only for a complete, source-proven zero', () => {
    const { status, reason, state } = nextCrawlerState(
      brokenEligiblePrev,
      {
        ...obsWithProof(0, true),
        slug: 'citta-di-locarno',
        earlyExit: false,
        exitCode: null,
      },
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('healthy');
    expect(reason).toBeNull();
    expect(state.consecutiveEmptyRuns).toBe(0);
    expect(state._lastObservedEmptyOk).toBe(true);
    expect(state._authoritativeEmptySnapshot).toBe(true);
  });

  it('still flags broken when the same zero run carries no proof', () => {
    const { status, state } = nextCrawlerState(
      brokenEligiblePrev,
      obsWithProof(0, undefined),
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('broken');
    expect(state._authoritativeEmptySnapshot).toBe(false);
  });

  it('does not raise the empty-ok advisory when the current run proves the source empty', () => {
    // A current authoritative proof is stronger than an EMPTY_OK_CRAWLERS
    // allowlist entry: it proves that the source was reached and explicitly
    // reported no openings. If that proof disappears, the ordinary broken
    // streak still catches the crawler.
    const { status, state } = nextCrawlerState(
      {
        ...brokenEligiblePrev,
        consecutiveEmptyRuns: 0,
        consecutiveEmptyOkRuns: 40,
      },
      obsWithProof(0, true),
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('healthy');
    expect(state.advisory).toBe(false);
    expect(state.consecutiveEmptyOkRuns).toBe(41);
  });

  it('does not mark the proof on a run that actually published jobs', () => {
    const { state } = nextCrawlerState(
      undefined,
      { ...obsWithProof(4, true), discovered: 4, written: 4 },
      NOW_ISO,
      NOW_MS,
    );
    expect(state._authoritativeEmptySnapshot).toBe(false);
    expect(state.lastNonZeroJobs).toBe(4);
  });
});

describe('nextCrawlerState — aborted runs are not "returned 0 jobs" (#7461 & al.)', () => {
  // Nine crawlers reported the identical "N consecutive runs returned 0 jobs"
  // on 2026-09-05. Measured against the live sources that same day, four of
  // them still carried open positions the run had actually seen —
  // spital-schwyz 19, kantonsspital-uri 26, cnp 26, pole-sante-pays-enhaut 4 —
  // and their crawler aborted on a fail-closed gate instead of publishing. The
  // slice the monitor read was written by the process-exit guard, whose
  // `total: 0` is a placeholder, not an observation of the source.
  //
  // The reported reason drives the issue body's triage ("patch the parser",
  // "retire the crawler"). Both are the wrong place to look for an aborted run,
  // and following them is what burned three autonomous attempts on #7319,
  // #7320 and #7321.
  function abortedObs(jobCount: number) {
    return {
      slug: 'not-on-any-allowlist',
      jobCount,
      freshnessAt: NOW_ISO,
      freshnessSource: 'summary' as const,
      generatedAt: NOW_ISO,
      assembledAt: NOW_ISO,
      discovered: null,
      written: 0,
      earlyExit: true,
      exitCode: 0,
      abortKind: 'no-jobs-parsed',
    };
  }

  const brokenEligiblePrev = {
    lastSuccessfulRunAt: null,
    lastNonZeroJobs: 19,
    consecutiveEmptyRuns: 2,
    lastFailureReason: null,
    status: 'healthy',
    _lastObservedAt: new Date(NOW_MS - DAY_MS).toISOString(),
    _lastObservedJobs: 0,
    _lastObservedFreshnessAt: new Date(NOW_MS - DAY_MS).toISOString(),
  };

  it('still flags an aborting crawler as broken — the marker never masks it', () => {
    const { status, state } = nextCrawlerState(
      brokenEligiblePrev,
      abortedObs(0),
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('broken');
    expect(state._abortedRun).toBe(true);
  });

  it('does not let the Locarno empty-source allowance bless an empty abort receipt', () => {
    const { status, state } = nextCrawlerState(
      brokenEligiblePrev,
      { ...abortedObs(0), slug: 'citta-di-locarno' },
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('broken');
    expect(state.consecutiveEmptyRuns).toBe(3);
    expect(state._lastObservedEmptyOk).toBe(false);
    expect(state._abortedRun).toBe(true);
  });

  it('prioritizes parser-positive evidence in a truncated allowlisted receipt', () => {
    const { status, reason, state } = nextCrawlerState(
      brokenEligiblePrev,
      { ...abortedObs(0), slug: 'citta-di-locarno', parsed: 5 },
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('broken');
    expect(state.consecutiveEmptyRuns).toBe(3);
    expect(state._lastObservedEmptyOk).toBe(false);
    expect(state._pipelineDroppedAll).toBe(true);
    expect(reason).toContain('post-parser pipeline drop or truncated receipt');
    expect(reason).toContain('the source was observed');
  });

  it('does not claim the source returned 0 jobs when the run never published', () => {
    const { reason } = nextCrawlerState(brokenEligiblePrev, abortedObs(0), NOW_ISO, NOW_MS);
    expect(reason).not.toMatch(/returned 0 jobs/);
    expect(reason).toMatch(/aborted before publishing/);
    expect(reason).toMatch(/abortKind=no-jobs-parsed/);
    expect(reason).toMatch(/exitCode=0/);
  });

  it('distinguishes a fail-closed no-jobs bail-out from a connection fetch failure (#7784)', () => {
    const noJobs = nextCrawlerState(brokenEligiblePrev, abortedObs(0), NOW_ISO, NOW_MS);
    expect(noJobs.reason).toContain('abortKind=no-jobs-parsed');
    expect(noJobs.reason).toMatch(/fail-closed no-jobs bail-out/);

    const connection = nextCrawlerState(
      undefined,
      { ...abortedObs(0), abortKind: 'connection-level-fetch' },
      NOW_ISO,
      NOW_MS,
    );
    expect(connection.status).toBe('warming_up');
    expect(connection.reason).toBeNull();
    expect(connection.state._lastObservedAbortKind).toBe('connection-level-fetch');
  });

  it('does not break a live crawler after one soft transport abort (#9022)', () => {
    const previousDay = new Date(NOW_MS - DAY_MS).toISOString();
    const connection = nextCrawlerState(
      {
        ...brokenEligiblePrev,
        lastSuccessfulRunAt: previousDay,
        lastNonZeroJobs: 44,
        consecutiveEmptyRuns: 0,
        status: 'healthy',
        _lastObservedJobs: 44,
        _lastObservedEmptyOk: false,
        _lastObservedFreshnessAt: previousDay,
      },
      {
        ...abortedObs(0),
        abortKind: 'connection-level-fetch',
        lastFetchOutcome: 'exhausted_retry',
      },
      NOW_ISO,
      NOW_MS,
    );

    expect(connection.status).toBe('healthy');
    expect(connection.reason).toBeNull();
    expect(connection.state.consecutiveEmptyRuns).toBe(1);
    expect(connection.state.lastNonZeroJobs).toBe(44);
    expect(connection.state._lastObservedAbortKind).toBe('retryable-http-response');
  });

  // The floor under that reclassification. Routing a proven transport failure
  // into the 3-empty-run streak is right for a blip and wrong forever: the
  // streak counter only advances on runs that observe the crawler, so a source
  // that has actually died can sit at `consecutiveEmptyRuns: 1` indefinitely
  // and the monitor goes green with nothing repaired. Reproduces nord-anglia:
  // `feed_endpoint_unavailable`, last success 2026-09-04, counter at 1.
  it('breaks a crawler whose transport failure outlived the stale-success floor', () => {
    const longDead = new Date(NOW_MS - 15 * DAY_MS).toISOString();
    const nordAnglia = nextCrawlerState(
      {
        ...brokenEligiblePrev,
        lastSuccessfulRunAt: longDead,
        lastNonZeroJobs: 7,
        consecutiveEmptyRuns: 1,
        status: 'broken',
        _lastObservedJobs: 0,
        _lastObservedEmptyOk: false,
        _lastObservedFreshnessAt: longDead,
      },
      {
        ...abortedObs(0),
        abortKind: 'connection-level-fetch',
        lastFetchOutcome: 'feed_endpoint_unavailable',
      },
      NOW_ISO,
      NOW_MS,
    );

    expect(nordAnglia.status).toBe('broken');
    expect(nordAnglia.reason).toBeTruthy();
  });

  // ...and the floor must not swallow the blip it was added next to: the same
  // failure five days in is still transient. Three of the four crawlers with a
  // proven transport failure sat exactly here when this was written.
  it('still treats a recent transport failure as transient, just under the floor', () => {
    const recent = new Date(NOW_MS - (TRANSPORT_ABORT_STALE_FLOOR_DAYS - 1) * DAY_MS).toISOString();
    const hornbach = nextCrawlerState(
      {
        ...brokenEligiblePrev,
        lastSuccessfulRunAt: recent,
        lastNonZeroJobs: 31,
        consecutiveEmptyRuns: 0,
        status: 'healthy',
        _lastObservedJobs: 31,
        _lastObservedEmptyOk: false,
        _lastObservedFreshnessAt: recent,
      },
      {
        ...abortedObs(0),
        abortKind: 'connection-level-fetch',
        lastFetchOutcome: 'exhausted_retry',
      },
      NOW_ISO,
      NOW_MS,
    );

    expect(hornbach.status).toBe('healthy');
    expect(hornbach.state.consecutiveEmptyRuns).toBe(1);
  });

  it('does not break hochgebirgsklinik-davos after one soft transport abort (#9021)', () => {
    const previousDay = new Date(NOW_MS - DAY_MS).toISOString();
    const connection = nextCrawlerState(
      {
        ...brokenEligiblePrev,
        lastSuccessfulRunAt: previousDay,
        lastNonZeroJobs: 19,
        consecutiveEmptyRuns: 0,
        status: 'healthy',
        _lastObservedJobs: 19,
        _lastObservedEmptyOk: false,
        _lastObservedFreshnessAt: previousDay,
      },
      {
        ...abortedObs(0),
        slug: 'hochgebirgsklinik-davos',
        abortKind: 'connection-level-fetch',
        lastFetchOutcome: 'exhausted_retry',
      },
      NOW_ISO,
      NOW_MS,
    );

    expect(connection.status).toBe('healthy');
    expect(connection.reason).toBeNull();
    expect(connection.state.consecutiveEmptyRuns).toBe(1);
    expect(connection.state.lastNonZeroJobs).toBe(19);
    expect(connection.state._lastObservedAbortKind).toBe('retryable-http-response');
  });

  it('flags a persistent soft transport failure after the normal empty streak', () => {
    const connection = nextCrawlerState(
      {
        ...brokenEligiblePrev,
        consecutiveEmptyRuns: 2,
        lastSuccessfulRunAt: new Date(NOW_MS - DAY_MS).toISOString(),
        _lastObservedFreshnessAt: new Date(NOW_MS - DAY_MS).toISOString(),
      },
      {
        ...abortedObs(0),
        abortKind: 'connection-level-fetch',
        lastFetchOutcome: 'connection_error',
      },
      NOW_ISO,
      NOW_MS,
    );

    expect(connection.status).toBe('broken');
    expect(connection.reason).toMatch(/abortKind=connection-level-fetch/);
    expect(connection.reason).toMatch(/transport/);
  });

  it.each([
    ['legacy receipt', 'connection-level-fetch'],
    ['new receipt', 'retryable-http-response'],
  ])('diagnoses an exhausted HTTP response for a %s after the ordinary empty streak', (_label, abortKind) => {
    const retryableResponse = nextCrawlerState(
      {
        ...brokenEligiblePrev,
        consecutiveEmptyRuns: 2,
        lastSuccessfulRunAt: new Date(NOW_MS - DAY_MS).toISOString(),
        _lastObservedFreshnessAt: new Date(NOW_MS - DAY_MS).toISOString(),
      },
      {
        ...abortedObs(0),
        abortKind,
        lastFetchOutcome: 'exhausted_retry',
      },
      NOW_ISO,
      NOW_MS,
    );

    expect(retryableResponse.status).toBe('broken');
    expect(retryableResponse.state.consecutiveEmptyRuns).toBe(3);
    expect(retryableResponse.state._lastObservedAbortKind).toBe('retryable-http-response');
    expect(retryableResponse.reason).toContain('abortKind=retryable-http-response');
    expect(retryableResponse.reason).toMatch(/source answered with retryable HTTP responses/);
    expect(retryableResponse.reason).not.toMatch(/could not reach the source/);
  });

  it('uses exhausted HTTP outcome when an early-exit summary omits abortKind', () => {
    const retryableResponse = nextCrawlerState(
      {
        ...brokenEligiblePrev,
        consecutiveEmptyRuns: 2,
        lastSuccessfulRunAt: new Date(NOW_MS - DAY_MS).toISOString(),
        _lastObservedFreshnessAt: new Date(NOW_MS - DAY_MS).toISOString(),
      },
      {
        ...abortedObs(0),
        abortKind: null,
        lastFetchOutcome: 'exhausted_retry',
      },
      NOW_ISO,
      NOW_MS,
    );

    expect(retryableResponse.status).toBe('broken');
    expect(retryableResponse.state.consecutiveEmptyRuns).toBe(3);
    expect(retryableResponse.state._lastObservedAbortKind).toBe('retryable-http-response');
    expect(retryableResponse.reason).toContain('abortKind=retryable-http-response');
    expect(retryableResponse.reason).toMatch(/source answered with retryable HTTP responses/);
  });

  it('never reports a missing exitCode as a clean bail-out', () => {
    // Review finding on #7585: a corpus-sourced observation used to arrive
    // without `exitCode`, and a `?? 0` fallback turned "unknown" into
    // "deliberate exit 0" — asserting a clean bail-out on a possible crash,
    // the same placeholder-as-evidence substitution this change exists to stop.
    const { reason } = nextCrawlerState(
      brokenEligiblePrev,
      { ...abortedObs(0), exitCode: undefined },
      NOW_ISO,
      NOW_MS,
    );
    expect(reason).toMatch(/exitCode=unknown/);
    expect(reason).not.toMatch(/exitCode=0/);
  });

  it('reports a crash exit code as itself, not as a bail-out', () => {
    const { reason } = nextCrawlerState(
      brokenEligiblePrev,
      { ...abortedObs(0), abortKind: 'crash', exitCode: 1 },
      NOW_ISO,
      NOW_MS,
    );
    expect(reason).toMatch(/exitCode=1/);
    expect(reason).toMatch(/crawler crashed before publishing/);
  });

  it('keeps saying "returned 0 jobs" for a zero the pipeline really published', () => {
    // Same streak, same counts — only the guard marker differs. A published
    // zero IS a statement about the source, so the parser/retire triage stays
    // correct and must not be reworded.
    const { status, reason, state } = nextCrawlerState(
      brokenEligiblePrev,
      { ...abortedObs(0), earlyExit: false, exitCode: null },
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('broken');
    expect(reason).toMatch(/returned 0 jobs/);
    expect(state._abortedRun).toBe(false);
  });

  it('leaves the #7324 proof authoritative for any slug, guard marker or not', () => {
    // Class check, not an ocst check: the source-proven empty state stays
    // healthy for an arbitrary slug, and the aborted-run branch must not have
    // introduced a path that re-breaks it.
    const { status, reason } = nextCrawlerState(
      brokenEligiblePrev,
      { ...abortedObs(0), earlyExit: false, exitCode: null, discovered: 0, authoritativeEmpty: true },
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('healthy');
    expect(reason).toBeNull();
  });
});

describe('nextCrawlerState — self-reported fetch outcome (#7897)', () => {
  // The three signals above (#5945 counts, #7324 proof, #7461 exit guard) all
  // have the monitor INFER a cause from what the slice happens to contain.
  // `lastFetchOutcome` is the run reporting the cause it observed at the
  // fetch/parse boundary — the only place where an anti-bot block, a dead
  // selector and a genuinely quiet source are distinguishable at all. Before
  // it, all three produced `total: 0`, and the monitor answered them with the
  // same three-day wait and the same causeless "N consecutive runs returned 0
  // jobs".
  function obsWithOutcome(jobCount: number, lastFetchOutcome: unknown) {
    return {
      slug: 'not-on-any-allowlist',
      jobCount,
      freshnessAt: NOW_ISO,
      freshnessSource: 'summary' as const,
      generatedAt: NOW_ISO,
      assembledAt: NOW_ISO,
      lastFetchOutcome,
    };
  }

  it('flags broken on the FIRST anti-bot run instead of waiting for the empty streak', () => {
    const { status, reason, state } = nextCrawlerState(
      undefined,
      obsWithOutcome(0, 'anti_bot_block'),
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('broken');
    // The whole point: the reason has to send triage to the fetch layer. The
    // streak gate would have said "returned 0 jobs", which reads as a parser
    // or source problem and is the wrong place to look.
    expect(reason).toContain('anti_bot_block');
    expect(reason).toMatch(/refused the fetch/);
    expect(state._lastObservedFetchOutcome).toBe('anti_bot_block');
    // Without the outcome this run would have been `warming_up` (first sight,
    // no history) — three more days before anything was said at all.
    expect(state.consecutiveEmptyRuns).toBe(1);
  });

  it('flags broken on the FIRST selector-miss run and names the parser, not the source', () => {
    const { status, reason, state } = nextCrawlerState(
      undefined,
      obsWithOutcome(0, 'selector_miss'),
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('broken');
    expect(reason).toContain('selector_miss');
    expect(reason).toMatch(/parser config/);
    expect(state._lastObservedFetchOutcome).toBe('selector_miss');
  });

  it.each([
    {
      label: 'runtime census',
      diagnostic: { failureStage: 'runtime_census', failureKind: 'runtime_error' },
      expectedReason: /runtime census error at runtime_census/,
    },
    {
      label: 'HTTP census failure',
      diagnostic: { failureStage: 'jobs_partition_fetch', failureKind: 'http_error', failureStatus: 503 },
      expectedReason: /HTTP listing response failure at jobs_partition_fetch \(status 503\)/,
    },
    {
      label: 'unknown census failure',
      diagnostic: { failureStage: 'unknown', failureKind: 'unknown' },
      expectedReason: /incomplete source census at unknown \(kind unknown\)/,
    },
  ])('uses the sanitized $label diagnosis instead of selector drift', ({ diagnostic, expectedReason }) => {
    const { status, reason, state } = nextCrawlerState(
      undefined,
      { ...obsWithOutcome(0, 'selector_miss'), failureDiagnostic: diagnostic },
      NOW_ISO,
      NOW_MS,
    );

    expect(status).toBe('broken');
    expect(reason).toContain('source_extraction_failed');
    expect(reason).toMatch(expectedReason);
    expect(reason).not.toMatch(/selector\/label drift/);
    expect(state._lastObservedFetchOutcome).toBe('source_extraction_failed');
  });

  it('keeps selector_miss only when the diagnostic identifies parser-output selector drift', () => {
    const { reason, state } = nextCrawlerState(
      undefined,
      {
        ...obsWithOutcome(0, 'selector_miss'),
        failureDiagnostic: { failureStage: 'parser_output', failureKind: 'selector_miss' },
      },
      NOW_ISO,
      NOW_MS,
    );

    expect(reason).toMatch(/parser config/);
    expect(state._lastObservedFetchOutcome).toBe('selector_miss');
  });

  it('reads sanitized census diagnostics from the corpus summary before naming a failure', () => {
    const observation = corpusObservationFromPayloads(
      'fixit-ch',
      { jobs: [] },
      {
        key: 'fixit-ch',
        generatedAt: NOW_ISO,
        total: 0,
        lastFetchOutcome: 'selector_miss',
        abortKind: 'source-extraction-failed',
        failureStage: 'jobs_partition_fetch',
        failureKind: 'http_error',
        failureStatus: 503,
        sourceErrorText: 'must not enter monitor diagnostics',
      },
    );

    expect(observation.failureDiagnostic).toEqual({
      failureStage: 'jobs_partition_fetch',
      failureKind: 'http_error',
      failureStatus: 503,
    });
    const { reason, state } = nextCrawlerState(undefined, observation, NOW_ISO, NOW_MS);
    expect(reason).toContain('HTTP listing response failure at jobs_partition_fetch (status 503)');
    expect(reason).not.toMatch(/selector\/label drift/);
    expect(state._lastObservedFetchOutcome).toBe('source_extraction_failed');
  });

  it.each([
    ['connection_error', /crawler egress\/transport/],
    ['exhausted_retry', /source response\/retry behavior/],
    ['robots_disallowed', /robots policy/],
    ['feed_endpoint_unavailable', /vendor endpoint/],
  ])('flags %s immediately with layer-specific triage', (outcome, expectedReason) => {
    const { status, reason, state } = nextCrawlerState(
      undefined,
      obsWithOutcome(0, outcome),
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('broken');
    expect(reason).toContain(`lastFetchOutcome=${outcome}`);
    expect(reason).toMatch(expectedReason);
    expect(state._lastObservedFetchOutcome).toBe(outcome);
  });

  it('keeps a robots-disallowed source broken even just after its last successful run', () => {
    const recentSuccess = new Date(NOW_MS - DAY_MS).toISOString();
    const { status, reason, state } = nextCrawlerState(
      {
        status: 'healthy',
        lastSuccessfulRunAt: recentSuccess,
        lastNonZeroJobs: 1,
        consecutiveEmptyRuns: 0,
        _lastObservedJobs: 1,
        _lastObservedFreshnessAt: recentSuccess,
      },
      {
        ...obsWithOutcome(0, 'robots_disallowed'),
        earlyExit: true,
        exitCode: 0,
        abortKind: 'robots-disallowed',
      },
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('broken');
    expect(reason).toMatch(/no request was made/);
    expect(state._lastObservedFetchOutcome).toBe('robots_disallowed');
  });

  it.each([
    ['anti_bot_block', /source refused the fetch/],
    ['selector_miss', /parser matched nothing it used to match/],
    ['connection_error', /never observed the source/],
    ['exhausted_retry', /retryable HTTP responses/],
    ['robots_disallowed', /robots policy/],
    ['feed_endpoint_unavailable', /vendor endpoint/],
  ])('prefers %s over a generic connection abort for immediate fetch failures', (outcome, expectedReason) => {
    const oldSuccess = new Date(NOW_MS - (TRANSPORT_ABORT_STALE_FLOOR_DAYS + 1) * DAY_MS).toISOString();
    const { status, reason } = nextCrawlerState(
      {
        lastSuccessfulRunAt: oldSuccess,
        lastNonZeroJobs: 0,
        consecutiveEmptyRuns: 1,
        lastFailureReason: null,
        status: 'healthy',
        _lastObservedJobs: 0,
        _lastObservedFreshnessAt: oldSuccess,
      },
      {
        ...obsWithOutcome(0, outcome),
        abortKind: 'connection-level-fetch',
        earlyExit: true,
        exitCode: 0,
      },
      NOW_ISO,
      NOW_MS,
    );

    expect(status).toBe('broken');
    expect(reason).toMatch(expectedReason);
    expect(reason).not.toMatch(/could not reach the source/);
  });

  it.each([
    ['anti_bot_block', /source refused the fetch/],
    ['selector_miss', /parser matched nothing it used to match/],
    ['connection_error', /never observed the source/],
    ['exhausted_retry', /retryable HTTP responses/],
    ['robots_disallowed', /robots policy/],
    ['feed_endpoint_unavailable', /vendor endpoint/],
  ])('uses %s in the post-streak issue reason despite a generic connection abort', (outcome, expectedReason) => {
    const { status, reason, state } = nextCrawlerState(
      {
        lastSuccessfulRunAt: null,
        lastNonZeroJobs: 0,
        consecutiveEmptyRuns: 2,
        lastFailureReason: null,
        status: 'healthy',
        _lastObservedJobs: 0,
        _lastObservedFreshnessAt: new Date(NOW_MS - DAY_MS).toISOString(),
      },
      {
        ...obsWithOutcome(0, outcome),
        abortKind: 'connection-level-fetch',
        earlyExit: true,
        exitCode: 0,
      },
      NOW_ISO,
      NOW_MS,
    );

    expect(status).toBe('broken');
    expect(state.consecutiveEmptyRuns).toBe(3);
    expect(reason).toMatch(expectedReason);
    expect(reason).not.toMatch(/could not reach the source/);
  });

  it('treats filtered_empty as healthy and clears a broken-eligible streak', () => {
    // Same claim as the #5945 `discovered > 0, written === 0` pair, made
    // directly by the run instead of inferred from two counts.
    const { status, reason, state } = nextCrawlerState(
      {
        lastSuccessfulRunAt: null,
        lastNonZeroJobs: 0,
        consecutiveEmptyRuns: 2,
        lastFailureReason: null,
        status: 'healthy',
        _lastObservedAt: new Date(NOW_MS - DAY_MS).toISOString(),
        _lastObservedJobs: 0,
        _lastObservedFreshnessAt: new Date(NOW_MS - DAY_MS).toISOString(),
      },
      obsWithOutcome(0, 'filtered_empty'),
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('healthy');
    expect(reason).toBeNull();
    expect(state.consecutiveEmptyRuns).toBe(0);
    expect(state._lastObservedEmptyOk).toBe(true);
  });

  it('leaves an `ok` run entirely to the existing gates', () => {
    // `ok` asserts the fetch and the parse worked — nothing about the count.
    // A zero-job `ok` run is still just an empty run: the streak gate owns it,
    // exactly as before.
    const { status, state } = nextCrawlerState(
      undefined,
      obsWithOutcome(0, 'ok'),
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('warming_up');
    expect(state._lastObservedFetchOutcome).toBe('ok');
  });

  it('a proven fetch failure overrides an EMPTY_OK_CRAWLERS entry instead of being masked by it', () => {
    // The allowlist means "a zero here is not evidence of breakage". This run
    // carries evidence of breakage, so the allowlist must not win — that is the
    // #6496 failure mode (a listed source that has actually died) with proof
    // sitting right there in the slice.
    const { status, state } = nextCrawlerState(
      undefined,
      { ...obsWithOutcome(0, 'selector_miss'), slug: 'bancastato' },
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('broken');
    expect(state._lastObservedEmptyOk).toBe(false);
    // The streak keeps growing while it stays broken, like an aborted run.
    expect(state.consecutiveEmptyRuns).toBe(1);
  });

  it('ignores an unrecognised outcome rather than acting on a producer typo', () => {
    const { status, state } = nextCrawlerState(
      undefined,
      obsWithOutcome(0, 'selector-miss'),
      NOW_ISO,
      NOW_MS,
    );
    expect(status).toBe('warming_up');
    expect(state._lastObservedFetchOutcome).toBeNull();
  });

  it('a slice WITHOUT the field behaves exactly as it did before #7897', () => {
    // The invariant that makes the field optional and a backfill of historical
    // slices unnecessary: no `lastFetchOutcome` ⇒ byte-identical verdict.
    const prev = {
      lastSuccessfulRunAt: null,
      lastNonZeroJobs: 0,
      consecutiveEmptyRuns: 2,
      lastFailureReason: null,
      status: 'healthy',
      _lastObservedAt: new Date(NOW_MS - DAY_MS).toISOString(),
      _lastObservedJobs: 0,
      _lastObservedFreshnessAt: new Date(NOW_MS - DAY_MS).toISOString(),
    };
    const withoutField = nextCrawlerState(prev, obs(NOW_ISO, 0), NOW_ISO, NOW_MS);
    const withUndefined = nextCrawlerState(
      prev,
      obsWithOutcome(0, undefined),
      NOW_ISO,
      NOW_MS,
    );
    expect(withoutField.status).toBe('broken');
    expect(withoutField.reason).toBe('3 consecutive runs returned 0 jobs');
    expect(withUndefined.status).toBe(withoutField.status);
    expect(withUndefined.reason).toBe(withoutField.reason);
    expect(withoutField.state._lastObservedFetchOutcome).toBeNull();
  });
});

describe('codice che ha prodotto l osservazione (`codeCommit`)', () => {
  // Le ondate lanciate dal fallback di contratto giravano su un commit del
  // sito arretrato (run corpus 37112857893) e il monitor riapriva issue gia'
  // corrette: senza il commit dell'osservazione «la fix non funziona» e «la
  // fix non ha ancora girato» sono indistinguibili.
  const COMMIT = '4b0f33de92ce81c41c849e195e5500afd4002cb1';
  const fresh = new Date(NOW_MS - DAY_MS).toISOString();

  it('conserva in `_lastObservedCodeCommit` il commit dichiarato dalla summary', () => {
    const { state } = nextCrawlerState(undefined, { ...obs(fresh, 4), codeCommit: COMMIT }, NOW_ISO, NOW_MS);
    expect(state._lastObservedCodeCommit).toBe(COMMIT);
  });

  it.each([
    ['assente (summary precedente al campo)', undefined],
    ['null', null],
    ['uno sha abbreviato', '4b0f33d'],
    ['un nome di ramo', 'main'],
  ])('lascia null quando il commit e\' %s, senza dedurlo', (_label, codeCommit) => {
    const { state } = nextCrawlerState(undefined, { ...obs(fresh, 4), codeCommit }, NOW_ISO, NOW_MS);
    expect(state._lastObservedCodeCommit).toBeNull();
  });

  it('non cambia stato ne\' motivo: il commit e\' solo tracciabilita\'', () => {
    const without = nextCrawlerState(undefined, obs(fresh, 0), NOW_ISO, NOW_MS);
    const withCommit = nextCrawlerState(undefined, { ...obs(fresh, 0), codeCommit: COMMIT }, NOW_ISO, NOW_MS);
    expect(withCommit.status).toBe(without.status);
    expect(withCommit.reason).toBe(without.reason);
  });

  it('legge il commit dalla summary ripubblicata dal corpus', () => {
    const summary = { key: 'acme', generatedAt: fresh, total: 2, codeCommit: COMMIT };
    expect(corpusObservationFromPayloads('acme', { jobs: [{}, {}] }, summary)).toMatchObject({ codeCommit: COMMIT });
    expect(corpusObservationFromPayloads('acme', { jobs: [{}, {}] }, { key: 'acme', generatedAt: fresh, total: 2 }))
      .toMatchObject({ codeCommit: null });
  });

  it('non attribuisce all osservazione vincente il commit di quella scartata', () => {
    const older = new Date(NOW_MS - 2 * DAY_MS).toISOString();
    const site = { ...obs(older, 3), codeCommit: COMMIT, exitCode: 0 };
    const corpus = { ...obs(fresh, 3, { freshnessSource: 'summary' }), codeCommit: null };
    const winner = selectNewestCrawlerObservation(site, corpus, NOW_MS);
    expect(winner.freshnessAt).toBe(fresh);
    expect(winner.codeCommit).toBeNull();
  });

  it('does not attach an older failure diagnostic to a newer explicit fetch outcome', () => {
    const older = new Date(NOW_MS - 2 * DAY_MS).toISOString();
    const site = {
      ...obs(older, 0),
      lastFetchOutcome: 'source_extraction_failed',
      failureDiagnostic: {
        failureStage: 'jobs_partition_fetch',
        failureKind: 'http_error',
        failureStatus: 503,
      },
    };
    const corpus = {
      ...obs(fresh, 0),
      lastFetchOutcome: 'selector_miss',
    };

    const winner = selectNewestCrawlerObservation(site, corpus, NOW_MS);
    const { reason } = nextCrawlerState(undefined, winner, NOW_ISO, NOW_MS);

    expect(winner.freshnessAt).toBe(fresh);
    expect(winner.lastFetchOutcome).toBe('selector_miss');
    expect(winner.failureDiagnostic).toBeUndefined();
    expect(reason).toContain('parser config');
    expect(reason).not.toContain('HTTP listing response failure');
  });

  it('scrive il commit osservato nella scheda della issue, e dichiara quando manca', () => {
    const issue = { slug: 'acme', status: 'broken', reason: 'run returned 0 jobs' };
    const withCommit = buildHealthScheda({ ...issue, codeCommit: COMMIT });
    expect(withCommit).toContain(COMMIT);
    expect(withCommit).toContain('git merge-base --is-ancestor');
    const without = buildHealthScheda(issue);
    expect(without).toContain("non dichiara `codeCommit`");
    expect(without).not.toMatch(/[0-9a-f]{40}/);
  });
});

describe('consecutive zero-job extraction failures', () => {
  const failure = {
    slug: 'fixture-crawler',
    freshnessAt: new Date(NOW_MS - 60_000).toISOString(),
    jobCount: 0,
    parsed: 0,
    earlyExit: true,
    abortKind: 'source-extraction-failed',
  };
  const evaluate = (previous: Parameters<typeof nextCrawlerState>[0], observation: object) =>
    nextCrawlerState(previous, { ...failure, ...observation }, NOW_ISO, NOW_MS);

  it('counts distinct runs, including an early exit with no reported abort kind', () => {
    const first = evaluate(undefined, {});
    expect(first.status).toBe('warming_up');
    const duplicate = evaluate(first.state, {});
    expect(duplicate.state.consecutiveExtractionFailures).toBe(1);
    expect(duplicate.status).not.toBe('broken');

    const next = evaluate(duplicate.state, { freshnessAt: NOW_ISO, abortKind: null });
    expect(next.status).toBe('broken');
    expect(next.reason).toContain('extraction-failed-consecutive');
  });

  it('uses a predecessor published between monitor ticks', () => {
    const next = evaluate(undefined, { previousSummaryExtractionFailed: true });
    expect(next.status).toBe('broken');
    expect(next.state.consecutiveExtractionFailures).toBe(2);
  });

  it('resets on a declared empty source and requires two more failures', () => {
    const first = evaluate(undefined, {});
    const empty = evaluate(first.state, {
      freshnessAt: NOW_ISO,
      earlyExit: false,
      abortKind: null,
      authoritativeEmpty: true,
    });
    expect(empty.status).toBe('healthy');
    expect(empty.state.consecutiveExtractionFailures).toBeUndefined();
    const next = evaluate(empty.state, { freshnessAt: new Date(NOW_MS + 1000).toISOString() });
    expect(next.state.consecutiveExtractionFailures).toBe(1);
    expect(next.status).not.toBe('broken');
  });
});
