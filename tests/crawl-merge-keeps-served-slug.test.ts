/**
 * A parser derives the slug of an ad its own way on every crawl. Once another
 * slug of that ad has been served, the crawl merge must not bring the parser's
 * one back (#23269): the next regeneration restored the served one and the
 * slice flipped between the two at every wave. Fixtures are synthetic.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mergePreserveLocaleData } from '../scripts/lib/dedicated-crawler-common.mjs';
import { jobDetailPathsFor } from '../scripts/lib/published-slug-stability.mjs';

const SERVED = 'schreiner-in-muster-personal-ag-herisau';
const PARSER = 'schreiner-in-herisau-appenzell-ausserrhoden-muster-ch';
const SERVED_OFFENSIVE = 'aiuto-omicidio-muster-personal-ag-herisau';

const posting = {
  id: 'muster-1',
  url: 'https://example.invalid/jobs/1',
  company: 'Muster Personal AG',
  location: 'Herisau',
  canton: 'AR',
  sourceLang: 'de',
  title: 'Schreiner/in',
};

type Job = Record<string, any>;

const stored = (slug = SERVED, extra: Job = {}): Job => ({
  ...posting,
  slug,
  titleByLocale: { de: posting.title },
  slugByLocale: { de: slug },
  ...extra,
});

const crawled = (extra: Job = {}): Job => {
  const job: Job = { ...posting, slug: PARSER, slugByLocale: { de: PARSER }, ...extra };
  job.titleByLocale = { de: job.title };
  return job;
};

const merge = (old: Job, fresh: Job = crawled()): Job => mergePreserveLocaleData([old], [fresh], {})[0];

let tmp = '';

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crawl-merge-served-'));
  const ledger = path.join(tmp, 'url-first-seen.json');
  const served = [
    ...jobDetailPathsFor('de', SERVED, posting),
    ...jobDetailPathsFor('it', SERVED, { ...posting, slug: SERVED }),
    ...jobDetailPathsFor('it', SERVED_OFFENSIVE, { ...posting, slug: SERVED_OFFENSIVE }),
  ];
  fs.writeFileSync(ledger, JSON.stringify(Object.fromEntries(served.map((p) => [p, '2026-12-01']))));
  vi.stubEnv('URL_FIRST_SEEN_PATH_OVERRIDE', ledger);
});

afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('crawl merge of an ad with a served slug', () => {
  it('keeps the served slug, in the locale slot and in the master slug', () => {
    const job = merge(stored());
    expect(job.slugByLocale.de).toBe(SERVED);
    expect(job.slug).toBe(SERVED);
    expect(job.previousSlugsByLocale?.de ?? []).toEqual([]);
  });

  it('keeps it on an ad that was missed by some crawls and came back', () => {
    const job = merge(stored(SERVED, { crawlerMissStreak: 2 }));
    expect(job.slugByLocale.de).toBe(SERVED);
    expect(job.slug).toBe(SERVED);
  });

  it('keeps it when the employer only rewords the title', () => {
    const job = merge(stored(), crawled({ title: 'Schreiner/in Möbelbau 80-100%' }));
    expect(job.slugByLocale.de).toBe(SERVED);
  });

  it.each([
    ['the ad moved to another town', { location: 'Genf', canton: 'GE' }],
    ['another vacancy reuses the same id', { title: 'Buchhalter Vollzeit' }],
  ])('takes the new slug and keeps the old one when %s', (_label, change) => {
    const job = merge(stored(), crawled(change));
    expect(job.slugByLocale.de).toBe(PARSER);
    expect(job.slug).toBe(PARSER);
    expect(job.previousSlugsByLocale.de).toContain(SERVED);
  });

  it('still replaces a served slug with an offensive term', () => {
    const job = merge(
      stored(SERVED_OFFENSIVE, { title: 'Maurerhilfe', titleByLocale: { de: 'Maurerhilfe' } }),
      crawled({ title: 'Maurerhilfe' }),
    );
    expect(job.slug).toBe(PARSER);
    expect(job.previousSlugsByLocale.it).toContain(SERVED_OFFENSIVE);
  });

  it('takes the parser slug when the stored one was never served', () => {
    const job = merge(stored('schreiner-in-muster-personal-ag-herisau-entwurf'));
    expect(job.slugByLocale.de).toBe(PARSER);
  });
});
