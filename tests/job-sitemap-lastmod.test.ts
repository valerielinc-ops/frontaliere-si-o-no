import { describe, expect, it } from 'vitest';
import { jobSitemapLastmodDay as datasetLastmodDay, JOBPOSTING_FALLBACK_RESTORED_AT } from '../scripts/lib/job-sitemap-lastmod.mjs';
import {
  jobSitemapLastmodDay,
  jobSitemapLastmodSource,
  renderJobSitemapLastmod,
} from '../build-plugins/shared/jobSitemapLastmod';

const daysAgoIso = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const day = (iso: string) => iso.slice(0, 10);
const today = () => new Date().toISOString().slice(0, 10);

describe('job sitemap <lastmod>', () => {
  it('uses the most recent of reported publication date and first observation', () => {
    const firstSeenAt = daysAgoIso(24);
    const reposted = daysAgoIso(3);
    expect(jobSitemapLastmodDay({ postingDateSource: 'reported', datePosted: reposted, postedDate: reposted, firstSeenAt }))
      .toBe(day(reposted));
    const olderPosting = daysAgoIso(30);
    expect(jobSitemapLastmodDay({ postingDateSource: 'reported', datePosted: olderPosting, firstSeenAt }))
      .toBe(day(firstSeenAt));
  });

  it('falls back to firstSeenAt when the publication date has no provenance', () => {
    const firstSeenAt = daysAgoIso(9);
    // An unprovenanced datePosted may be a crawler-manufactured stand-in.
    expect(jobSitemapLastmodDay({ postingDateSource: 'unknown', datePosted: daysAgoIso(1), firstSeenAt }))
      .toBe(day(firstSeenAt));
  });

  it('never derives the value from the crawl heartbeat, the assembler stamp or the build clock', () => {
    const job = { postingDateSource: 'unknown', crawledAt: daysAgoIso(0), scrapedAt: daysAgoIso(0), updatedAt: daysAgoIso(0) };
    expect(jobSitemapLastmodSource(job as never)).toBeNull();
    expect(renderJobSitemapLastmod(job as never)).toBe('');
    expect(renderJobSitemapLastmod(null)).toBe('');
  });

  it('rejects future and malformed dates instead of clamping them to today', () => {
    expect(jobSitemapLastmodDay({ postingDateSource: 'reported', datePosted: daysAgoIso(-3) })).toBeUndefined();
    expect(jobSitemapLastmodDay({ postingDateSource: 'reported', datePosted: '30/05/26', firstSeenAt: 'not-a-date' })).toBeUndefined();
    const firstSeenAt = daysAgoIso(5);
    const out = jobSitemapLastmodDay({ postingDateSource: 'reported', datePosted: daysAgoIso(-3), firstSeenAt });
    expect(out).toBe(day(firstSeenAt));
    expect(out).not.toBe(today());
  });

  it('renders a W3C date element', () => {
    const firstSeenAt = daysAgoIso(4);
    expect(renderJobSitemapLastmod({ firstSeenAt })).toBe(`<lastmod>${day(firstSeenAt)}</lastmod>`);
  });

  describe('JobPosting restoration (#11394 withheld it, #15012 restored it on 2026-10-25)', () => {
    const restoredDay = JOBPOSTING_FALLBACK_RESTORED_AT.slice(0, 10);
    const beforeRestore = '2026-09-12T08:00:00Z';
    const afterRestore = '2026-11-02T08:00:00Z';
    const now = new Date('2026-12-05T00:00:00Z');

    it('raises an undated job first seen before the restoration to the restoration day', () => {
      expect(restoredDay).toBe('2026-10-25');
      expect(jobSitemapLastmodDay({ postingDateSource: 'unknown', firstSeenAt: beforeRestore }, now)).toBe('2026-10-25');
      expect(jobSitemapLastmodDay({ firstSeenAt: beforeRestore }, now)).toBe('2026-10-25');
    });

    it('keeps the first-seen day for an undated job first seen after the restoration', () => {
      expect(jobSitemapLastmodDay({ postingDateSource: 'unknown', firstSeenAt: afterRestore }, now)).toBe('2026-11-02');
    });

    it('leaves a job with a reported date untouched', () => {
      expect(jobSitemapLastmodDay({ postingDateSource: 'reported', datePosted: '2026-09-20', firstSeenAt: beforeRestore }, now))
        .toBe('2026-09-20');
    });

    it('uses an observation before the restoration only as proof of pre-existence', () => {
      expect(jobSitemapLastmodDay({ postingDateSource: 'unknown', crawledAt: '2026-10-01T00:00:00Z' }, new Date('2026-12-04T00:00:00Z'))).toBe('2026-10-25');
      expect(jobSitemapLastmodDay({ postingDateSource: 'unknown', scrapedAt: '2026-10-01T00:00:00Z' }, now)).toBe('2026-10-25');
    });

    it('does not treat an observation after the restoration as proof or as a value', () => {
      expect(jobSitemapLastmodDay({ postingDateSource: 'unknown', crawledAt: '2026-11-10T00:00:00Z' }, now)).toBeUndefined();
    });

    it('does not invent a lastmod for a job without any date', () => {
      expect(jobSitemapLastmodDay({ postingDateSource: 'unknown' }, now)).toBeUndefined();
      expect(jobSitemapLastmodDay({ postingDateSource: 'unknown', firstSeenAt: 'garbage' }, now)).toBeUndefined();
    });

    it('does not apply before the restoration instant has passed', () => {
      expect(jobSitemapLastmodDay({ postingDateSource: 'unknown', firstSeenAt: '2026-09-12T08:00:00Z' }, new Date('2026-10-10T00:00:00Z')))
        .toBe('2026-09-12');
    });

    it('gives the sitemap and the Indexing API dataset the same day', () => {
      for (const job of [
        { postingDateSource: 'unknown', firstSeenAt: beforeRestore },
        { postingDateSource: 'unknown', firstSeenAt: afterRestore },
        { postingDateSource: 'reported', datePosted: '2026-09-20', firstSeenAt: beforeRestore },
        { postingDateSource: 'unknown' },
      ]) {
        expect(datasetLastmodDay(job, now)).toBe(jobSitemapLastmodDay(job, now));
      }
    });
  });
});
