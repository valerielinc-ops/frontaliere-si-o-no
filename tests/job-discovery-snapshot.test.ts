// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { jobDiscoverySnapshot } from '../scripts/lib/job-discovery-snapshot.mjs';
import { inspectPublishedJob } from '../scripts/lib/indexing-jobs-dataset.mjs';

const now = new Date();
const age = (days: number) => new Date(now.getTime() - days * 86400000).toISOString();
const url = 'https://frontaliereticino.ch/cerca-lavoro-ticino/infermiera-a-lugano/';
const ld = (owner: string, deadline: string) => `<script type="application/ld+json">${JSON.stringify({
  '@type': 'JobPosting', url: owner, validThrough: deadline,
})}</script>`;
const seed = '<script>window.__JOB_SEED__={"id":"employer-job","company":"Employer","canton":"TI"};</script>';

describe('active job discovery and notification evidence', () => {
  it('keeps the current active seed, rejects archived and other-job schema and treats transport errors as unknown', () => {
    const inspect = (html: string, status = 200) => inspectPublishedJob({ url, html, status }, now);
    expect(inspect(ld(url, age(-2)) + seed)).toMatchObject({ verdict: 'ok', seed: { canton: 'TI' } });
    expect(inspect(ld(url, age(2)) + '<script>window.__EXPIRED_JOB_DATA__={};</script>')).toEqual({ verdict: 'not-job' });
    expect(inspect(ld(url, age(-2)))).toEqual({ verdict: 'not-job' });
    expect(inspect(ld(url + 'other/', age(-2)) + seed)).toEqual({ verdict: 'not-job' });
    expect(inspect(ld(url, age(-2)) + ld(url + 'other/', age(-2)) + seed)).toEqual({ verdict: 'not-job' });
    expect(inspect(ld(url, age(2)) + seed)).toEqual({ verdict: 'not-job' });
    expect(inspect('', 503)).toEqual({ verdict: 'transient' });
  });
  it('separates sampled URLs, attempts, usable GSC verdicts, first-week and historical rows', () => {
    const active = { sample: 'top', employer: 'Employer', canton: 'TI', locale: 'it',
      pageState: 'ok', inspectionError: null, indexVerdict: 'PASS', catalogFirstSeenAt: age(1) };
    const snapshot = jobDiscoverySnapshot(10, [
      active,
      { ...active, indexVerdict: 'NEUTRAL', catalogFirstSeenAt: age(9) },
      { ...active, indexVerdict: 'VERDICT_UNSPECIFIED' },
      { ...active, sample: 'sitemap', locale: 'fr', catalogFirstSeenAt: null },
      { ...active, pageState: 'not-job' },
      { ...active, inspectionError: 'quota', indexVerdict: null },
    ], now.toISOString());
    expect(snapshot).toMatchObject({ selected: 10, attempted: 6, inspected: 5, skipped: 4,
      indexedActive: 2, activeWithKnownVerdict: 3, activeUnknown: 2 });
    expect(snapshot.groups).toEqual([
      { sample: 'top', employer: 'Employer', canton: 'TI', locale: 'it', active: 4, indexed: 1,
        knownVerdicts: 2, unknownVerdicts: 2, firstWeekKnownVerdicts: 1, firstWeekIndexed: 1 },
      { sample: 'sitemap', employer: 'Employer', canton: 'TI', locale: 'fr', active: 1, indexed: 1,
        knownVerdicts: 1, unknownVerdicts: 0, firstWeekKnownVerdicts: 0, firstWeekIndexed: 0 },
    ]);
  });
});
