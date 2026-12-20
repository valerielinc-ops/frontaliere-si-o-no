import { describe, expect, it } from 'vitest';
import {
  abortKindForFetchOutcome,
  CRAWLER_FETCH_FAILURE_OUTCOMES,
  CRAWLER_FETCH_OUTCOMES,
  runMayCountMisses,
} from '../scripts/lib/crawler-fetch-outcome.mjs';
import { CRAWLER_GRACE_PERIOD_MAX_MISSES } from '../scripts/lib/crawler-grace-policy.mjs';

describe('runMayCountMisses', () => {
  it('maps a robots-disallowed source outcome to its deterministic fetch-boundary abort', () => {
    expect(abortKindForFetchOutcome('robots_disallowed')).toBe('robots-disallowed');
  });

  it('counts a successful crawl that listed jobs', () => {
    expect(runMayCountMisses({ observedCount: 12 })).toBe(true);
    expect(runMayCountMisses({ observedCount: 1, fetchOutcome: 'ok', fetchFailureCount: 0 })).toBe(true);
    expect(runMayCountMisses({ observedCount: 1, fetchOutcome: null, fetchFailureCount: null })).toBe(true);
  });

  it('never counts an empty result (transport failure, timeout, block, empty parse)', () => {
    expect(runMayCountMisses({ observedCount: 0 })).toBe(false);
    expect(runMayCountMisses({ observedCount: 0, fetchOutcome: 'ok' })).toBe(false);
    expect(runMayCountMisses({})).toBe(false);
    expect(runMayCountMisses({ observedCount: Number.NaN })).toBe(false);
    expect(runMayCountMisses({ observedCount: -3 })).toBe(false);
  });

  it('counts a complete source-proven zero under the existing miss grace', () => {
    expect(runMayCountMisses({ observedCount: 0, sourceProvenEmptySnapshot: true })).toBe(true);
    expect(runMayCountMisses({
      observedCount: 0,
      sourceProvenEmptySnapshot: true,
      fetchOutcome: 'exhausted_retry',
    })).toBe(false);
    expect(runMayCountMisses({ observedCount: 1, sourceProvenEmptySnapshot: true })).toBe(true);
  });

  it.each([...CRAWLER_FETCH_FAILURE_OUTCOMES])('never counts a run that reports %s', (fetchOutcome) => {
    expect(runMayCountMisses({ observedCount: 40, fetchOutcome })).toBe(false);
  });

  it('allows every non-failure outcome of the vocabulary and none of the failures', () => {
    for (const outcome of CRAWLER_FETCH_OUTCOMES) {
      expect(runMayCountMisses({ observedCount: 5, fetchOutcome: outcome }))
        .toBe(!CRAWLER_FETCH_FAILURE_OUTCOMES.has(outcome));
    }
  });

  it('never counts a run with failed requests, and fails closed on an unknown outcome', () => {
    expect(runMayCountMisses({ observedCount: 5, fetchFailureCount: 1 })).toBe(false);
    expect(runMayCountMisses({ observedCount: 5, fetchFailureCount: 'many' })).toBe(false);
    expect(runMayCountMisses({ observedCount: 5, fetchOutcome: 'selector-miss' })).toBe(false);
  });
});

describe('grace policy under one wave a day (owner decision 2026-12-05)', () => {
  it('retires a vanished job at the second successful crawl that does not list it', () => {
    expect(CRAWLER_GRACE_PERIOD_MAX_MISSES).toBe(1);
  });
});
