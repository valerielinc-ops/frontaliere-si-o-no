/**
 * Per-language sitemap membership of expired jobs (SEO recovery F4).
 *
 * Sitemap only: the P1 indexability verdict (expiredJobIndexPolicy.ts) is the
 * unchanged building block, and the HTML of every language stays as it was.
 */

import { describe, it, expect } from 'vitest';

import { buildExpiredSitemapClusterEntries } from '../build-plugins/shared/localeAlternateBlock';
import { EXPIRED_JOB_INDEX_GRACE_DAYS } from '../build-plugins/shared/expiredJobIndexPolicy';
import { expiredJobSitemapLocales } from '../build-plugins/shared/expiredJobSitemapPolicy';

const NOW = Date.parse('2026-12-04T00:00:00Z');
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString();

type L = 'it' | 'en' | 'de' | 'fr';
const ALL: ReadonlySet<L> = new Set<L>(['it', 'en', 'de', 'fr']);

// Current path and legacy section path of each language, as the plugin builds them.
const PATHS: Record<L, string[]> = {
  it: ['/cerca-lavoro-ticino/x/', '/cerca-lavoro-ticino/x'],
  en: ['/en/find-jobs-ticino/x/', '/en/find-jobs-ticino/x'],
  de: ['/de/jobs-im-tessin/x/', '/de/jobs-in-ticino/x'],
  fr: ['/fr/emploi-tessin/x/', '/fr/emploi-ticino/x'],
};
const pathsFor = (locale: L) => PATHS[locale];

/** Search Console evidence that has impressions only on the given paths. */
const demandOn = (...impressed: string[]) => ({
  active: true,
  hasImpressions: (paths: readonly string[]) => paths.some((p) => impressed.includes(p)),
});
const noDemand = demandOn();
const sorted = (set: ReadonlySet<L>) => [...set].sort();

describe('expiredJobSitemapLocales', () => {
  it('lists every eligible language inside the grace window, with or without demand', () => {
    expect(EXPIRED_JOB_INDEX_GRACE_DAYS).toBe(30);
    expect(sorted(expiredJobSitemapLocales(
      { expiredAt: daysAgo(29) }, ALL, pathsFor, noDemand, NOW,
    ))).toEqual(['de', 'en', 'fr', 'it']);
  });

  it('keeps only the language with its own impression after the grace window', () => {
    const kept = expiredJobSitemapLocales(
      { expiredAt: daysAgo(31) }, ALL, pathsFor, demandOn('/cerca-lavoro-ticino/x/'), NOW,
    );
    expect(sorted(kept)).toEqual(['it']);
  });

  it('an impression on the IT page alone takes EN, DE and FR out', () => {
    const kept = expiredJobSitemapLocales(
      { expiredAt: daysAgo(90) }, new Set<L>(['en', 'de', 'fr']), pathsFor, demandOn('/cerca-lavoro-ticino/x/'), NOW,
    );
    expect(sorted(kept)).toEqual([]);
  });

  it('an impression on the LEGACY section path of DE keeps DE and nothing else', () => {
    const kept = expiredJobSitemapLocales(
      { expiredAt: daysAgo(90) }, ALL, pathsFor, demandOn('/de/jobs-in-ticino/x'), NOW,
    );
    expect(sorted(kept)).toEqual(['de']);
  });

  it('keeps several languages when each has its own impression', () => {
    const kept = expiredJobSitemapLocales(
      { expiredAt: daysAgo(90) }, ALL, pathsFor, demandOn('/en/find-jobs-ticino/x/', '/fr/emploi-tessin/x/'), NOW,
    );
    expect(sorted(kept)).toEqual(['en', 'fr']);
  });

  it('keeps every eligible language when the evidence is dormant', () => {
    const kept = expiredJobSitemapLocales(
      { expiredAt: daysAgo(400) }, ALL, pathsFor, { active: false, hasImpressions: () => false }, NOW,
    );
    expect(sorted(kept)).toEqual(['de', 'en', 'fr', 'it']);
  });

  it('keeps every eligible language when expiredAt is missing or unparsable (#5168)', () => {
    for (const expiredAt of [undefined, null, '', 'not-a-date']) {
      expect(sorted(expiredJobSitemapLocales({ expiredAt }, ALL, pathsFor, noDemand, NOW)))
        .toEqual(['de', 'en', 'fr', 'it']);
    }
  });

  it('never adds a language that was not eligible', () => {
    const kept = expiredJobSitemapLocales(
      { expiredAt: daysAgo(10) }, new Set<L>(['en']), pathsFor, noDemand, NOW,
    );
    expect(sorted(kept)).toEqual(['en']);
  });

  it('probes only the paths of the language it is deciding, and only when it must', () => {
    const asked: string[][] = [];
    const probe = {
      active: true,
      hasImpressions: (paths: readonly string[]) => { asked.push([...paths]); return false; },
    };
    expiredJobSitemapLocales({ expiredAt: daysAgo(90) }, new Set<L>(['en', 'de']), pathsFor, probe, NOW);
    expect(asked).toEqual([PATHS.en, PATHS.de]);

    let built = 0;
    expiredJobSitemapLocales(
      { expiredAt: daysAgo(3) }, ALL, (locale) => { built++; return PATHS[locale]; }, noDemand, NOW,
    );
    expect(built).toBe(0);
  });
});

describe('expired sitemap cluster entries with the per-language rule', () => {
  const paths = { it: '/cerca-lavoro-ticino/x/', en: '/en/find-jobs-ticino/x/', de: '/de/jobs-im-tessin/x/', fr: '/fr/emploi-tessin/x/' };
  const claim = { unclaimedLocales: new Set<L>(['it', 'en', 'de', 'fr']), hasUnclaimedCluster: true } as any;
  const hrefFor = (locale: L) => `https://example.test${paths[locale]}`;
  const build = (eligibleLocales: ReadonlySet<L>) => buildExpiredSitemapClusterEntries(paths, claim, {
    eligibleLocales,
    emitAlternates: true,
    hrefFor,
    locFor: hrefFor,
    lastmod: '<lastmod>2026-09-01</lastmod>',
  });

  it('emits one <url> per kept language and alternates only among the kept ones (reciprocal)', () => {
    const kept = expiredJobSitemapLocales(
      { expiredAt: daysAgo(90) }, ALL, pathsFor, demandOn('/en/find-jobs-ticino/x/', '/de/jobs-im-tessin/x/'), NOW,
    );
    const entries = build(kept);
    expect(entries).toHaveLength(2);
    const locs = entries.map((entry) => /<loc>([^<]+)<\/loc>/.exec(entry)![1]);
    expect(locs).toEqual([hrefFor('en'), hrefFor('de')]);
    for (const entry of entries) {
      const alternates = [...entry.matchAll(/hreflang="([^"]+)" href="([^"]+)"/g)].map((m) => m[2]);
      expect(alternates.sort()).toEqual([hrefFor('de'), hrefFor('en')].sort());
      expect(entry).not.toContain(hrefFor('fr'));
      expect(entry).not.toContain(hrefFor('it'));
      expect(entry).not.toContain('x-default');
    }
  });

  it('emits no entry at all when no language has demand outside the grace window', () => {
    const kept = expiredJobSitemapLocales({ expiredAt: daysAgo(90) }, ALL, pathsFor, noDemand, NOW);
    expect(build(kept)).toEqual([]);
  });
});
