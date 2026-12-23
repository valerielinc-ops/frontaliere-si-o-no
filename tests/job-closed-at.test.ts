import { describe, expect, it } from 'vitest';

import { buildExpiredEntry, jobClosedAt } from '../scripts/lib/expired-jobs-archive.mjs';

const NOW = Date.now();
const daysAgo = (n: number): string => new Date(NOW - n * 86_400_000).toISOString();
const dayOf = (iso: string): string => iso.slice(0, 10);

describe('jobClosedAt', () => {
  it('is the deadline the employer declared when the archiving run comes later', () => {
    const job = { validThrough: daysAgo(5), validThroughSource: 'source', crawledAt: daysAgo(8), firstSeenAt: daysAgo(40) };
    expect(jobClosedAt(job, NOW)).toBe(daysAgo(5));
  });

  it('is the end of the day for a deadline without a time', () => {
    const job = { validThrough: dayOf(daysAgo(5)), validThroughSource: 'source', crawledAt: daysAgo(8) };
    expect(jobClosedAt(job, NOW)).toBe(`${dayOf(daysAgo(5))}T23:59:59.999Z`);
  });

  it('is the miss that started the retirement', () => {
    expect(jobClosedAt({ crawlerMissAt: daysAgo(1), crawledAt: daysAgo(2) }, NOW)).toBe(daysAgo(1));
  });

  it('is never before the last time the crawl vouched for the posting', () => {
    const job = { validThrough: daysAgo(5), validThroughSource: 'source', crawledAt: daysAgo(2), firstSeenAt: daysAgo(40) };
    expect(jobClosedAt(job, NOW)).toBe(daysAgo(2));
    expect(jobClosedAt({ ...job, crawledAt: undefined, firstSeenAt: daysAgo(3) }, NOW)).toBe(daysAgo(3));
  });

  it('ignores a window we estimated and unusable dates', () => {
    const now = new Date(NOW).toISOString();
    expect(jobClosedAt({ validThrough: daysAgo(5), validThroughSource: 'last-observed-window', crawledAt: daysAgo(8) }, NOW)).toBe(now);
    expect(jobClosedAt({ validThrough: 'n/a', validThroughSource: 'source', crawlerMissAt: null }, NOW)).toBe(now);
    expect(jobClosedAt({}, NOW)).toBe(now);
  });

  it('is never in the future', () => {
    const job = { validThrough: daysAgo(-10), validThroughSource: 'source', crawledAt: daysAgo(-1) };
    expect(jobClosedAt(job, NOW)).toBe(new Date(NOW).toISOString());
  });

  it('dates the archive entry', () => {
    const entry = buildExpiredEntry({
      slug: 'esempio', url: 'https://ats.example/job/1', validThrough: daysAgo(6), validThroughSource: 'source', crawledAt: daysAgo(9),
    });
    expect(entry.expiredAt).toBe(daysAgo(6));
  });
});
