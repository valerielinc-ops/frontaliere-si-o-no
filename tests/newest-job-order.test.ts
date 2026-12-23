import { describe, expect, it } from 'vitest';

import { sortNewestJobs } from '../build-plugins/shared/newestJobOrder';

const NOW = Date.now();
const daysAgo = (n: number): string => new Date(NOW - n * 86_400_000).toISOString();
const ids = (jobs: Array<{ id: string }>) => sortNewestJobs(jobs).map((job) => job.id);

describe('sortNewestJobs', () => {
  it('ranks by first appearance, whatever crawler ran last', () => {
    // One run stamps the same `crawledAt` on every row it carries, old and new.
    const jobs = [
      ...Array.from({ length: 30 }, (_, n) => ({ id: `old-${n}`, firstSeenAt: daysAgo(40 + n), crawledAt: daysAgo(0) })),
      { id: 'new', firstSeenAt: daysAgo(1), crawledAt: daysAgo(1) },
    ];
    expect(ids(jobs)[0]).toBe('new');
  });

  it('falls back to the posting date; a job with no known arrival is last, however recent its crawl', () => {
    expect(ids([
      { id: 'unknown-stale', crawledAt: daysAgo(5) },
      { id: 'unknown', crawledAt: daysAgo(0) },
      { id: 'posted', datePosted: daysAgo(2), crawledAt: daysAgo(9) },
      { id: 'seen', firstSeenAt: daysAgo(1), datePosted: daysAgo(20) },
    ])).toEqual(['seen', 'posted', 'unknown', 'unknown-stale']);
  });

  it('a date still to come does not make a job the newest', () => {
    expect(ids([
      { id: 'future', datePosted: daysAgo(-40), crawledAt: daysAgo(0) },
      { id: 'future-both', firstSeenAt: daysAgo(-2), datePosted: daysAgo(3) },
      { id: 'tie-future', firstSeenAt: daysAgo(4), datePosted: daysAgo(-1) },
      { id: 'tie', firstSeenAt: daysAgo(4), datePosted: daysAgo(5) },
      { id: 'seen', firstSeenAt: daysAgo(1) },
    ])).toEqual(['seen', 'future-both', 'tie', 'tie-future', 'future']);
  });

  it('inside one run: posting date, quality, then id, so the order is the same at every build', () => {
    const firstSeenAt = daysAgo(1);
    const jobs = [
      { id: 'c', firstSeenAt, datePosted: daysAgo(3), qualityScore: 1 },
      { id: 'b', firstSeenAt, datePosted: daysAgo(3), qualityScore: 5 },
      { id: 'a', firstSeenAt, datePosted: daysAgo(3), qualityScore: 1 },
      { id: 'd', firstSeenAt, datePosted: daysAgo(2) },
    ];
    expect(ids(jobs)).toEqual(['d', 'b', 'a', 'c']);
    expect(ids([...jobs].reverse())).toEqual(['d', 'b', 'a', 'c']);
  });
});
