/**
 * A previous slug that sits only in the flat `previousSlugs` array is served
 * under all four locales (getPreviousSlugsForLocale). Any locale bucket entry
 * ends that fallback. The writer safety net re-added a flat-only route the
 * payload had trimmed into the Italian bucket alone, so its en/de/fr URLs
 * stopped being served.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { trackSlugHistoryDrift } from '../scripts/assemble-jobs-dataset.mjs';
import { localeRouteKeys } from '../scripts/lib/expired-jobs-archive.mjs';
import { clear } from '../scripts/lib/slug-history-journal.mjs';
import { LOCALES as WRITER_LOCALES } from '../scripts/lib/dedicated-crawler-common.mjs';
import { DEFAULT_JOB_LOCALES } from '../scripts/lib/job-locale-core.mjs';

const FLAT = 'old-unattributed-route-example';
const LOCALES = DEFAULT_JOB_LOCALES;

const posting = (extra: Record<string, unknown> = {}) => ({
  id: 'example-1',
  url: 'https://jobs.example.test/vacancies/1',
  slug: 'ruolo-attuale',
  slugByLocale: { it: 'ruolo-attuale', en: 'current-role', de: 'aktuelle-rolle', fr: 'poste-actuel' },
  ...extra,
});

const servedIn = (job: unknown, slug: string) => {
  const keys = localeRouteKeys(job as never);
  return LOCALES.filter((locale) => keys.has(`${locale}:${slug}`));
};

describe('trackSlugHistoryDrift keeps an unattributed route on every locale', () => {
  beforeEach(() => clear());

  it('detects and restores with one locale list', () => {
    expect(WRITER_LOCALES).toBe(DEFAULT_JOB_LOCALES);
  });

  it('restores a trimmed flat-only route without narrowing it to the Italian bucket', () => {
    const prior = [posting({ previousSlugs: [FLAT] })];
    const active: any[] = [posting()];
    expect(servedIn(prior[0], FLAT)).toEqual(LOCALES);

    const result = trackSlugHistoryDrift(prior, active);

    expect(result.mergedSlugs).toBe(1);
    expect(servedIn(active[0], FLAT)).toEqual(LOCALES);
  });

  it('undoes a payload that attributed the flat-only route to one locale', () => {
    const prior = [posting({ previousSlugs: [FLAT] })];
    const active: any[] = [posting({ previousSlugs: [FLAT], previousSlugsByLocale: { it: [FLAT] } })];

    trackSlugHistoryDrift(prior, active);

    expect(servedIn(active[0], FLAT)).toEqual(LOCALES);
  });

  it('leaves a payload alone when its buckets already serve the route everywhere', () => {
    const prior = [posting({ previousSlugs: [FLAT] })];
    const buckets = Object.fromEntries(LOCALES.map((locale) => [locale, [FLAT]]));
    const active: any[] = [posting({ previousSlugs: [FLAT], previousSlugsByLocale: structuredClone(buckets) })];

    trackSlugHistoryDrift(prior, active);

    expect(active[0].previousSlugsByLocale).toEqual(buckets);
  });

  it('does not widen a route the prior slice served under one locale', () => {
    const prior = [posting({ previousSlugs: [FLAT], previousSlugsByLocale: { de: [FLAT] } })];
    const active: any[] = [posting({ previousSlugs: [FLAT], previousSlugsByLocale: { de: [FLAT] } })];

    trackSlugHistoryDrift(prior, active);

    expect(servedIn(active[0], FLAT)).toEqual(['de']);
  });
});
