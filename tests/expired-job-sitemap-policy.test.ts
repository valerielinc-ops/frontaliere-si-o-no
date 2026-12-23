/**
 * Per-language sitemap membership of expired jobs (SEO recovery F4).
 *
 * Sitemap only: the P1 indexability verdict (expiredJobIndexPolicy.ts) is the
 * unchanged building block, and the HTML of every language stays as it was.
 */

import { describe, it, expect } from 'vitest';

import { buildExpiredSitemapClusterEntries } from '../build-plugins/shared/localeAlternateBlock';
import {
  EXPIRED_JOB_INDEX_GRACE_DAYS,
  isExpiredJobDemandIndexable,
} from '../build-plugins/shared/expiredJobIndexPolicy';
import {
  createRegisteredAddressLookup,
  EXPIRED_JOB_SITEMAP_GRACE_DAYS,
  expiredJobAddresses,
  expiredJobSitemapLocales,
} from '../build-plugins/shared/expiredJobSitemapPolicy';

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
const ALL_PATHS = () => (['it', 'en', 'de', 'fr'] as L[]).flatMap((locale) => PATHS[locale]);

/** Search Console evidence that has impressions only on the given paths. */
const demandOn = (...impressed: string[]) => ({
  active: true,
  hasImpressions: (paths: readonly string[]) => paths.some((p) => impressed.includes(p)),
});
const noDemand = demandOn();
const sorted = (set: ReadonlySet<L>) => [...set].sort();

describe('expiredJobSitemapLocales', () => {
  it('lists every eligible language inside the 7-day sitemap window, with or without demand', () => {
    expect(EXPIRED_JOB_SITEMAP_GRACE_DAYS).toBe(7);
    expect(sorted(expiredJobSitemapLocales(
      { expiredAt: daysAgo(6) }, ALL, pathsFor, noDemand, NOW,
    ))).toEqual(['de', 'en', 'fr', 'it']);
  });

  it('the window is 7 days, not the 30 days of P1: day 8 to 29 needs own demand', () => {
    expect(EXPIRED_JOB_INDEX_GRACE_DAYS).toBe(30);
    for (const age of [8, 15, 29]) {
      expect(sorted(expiredJobSitemapLocales({ expiredAt: daysAgo(age) }, ALL, pathsFor, noDemand, NOW)))
        .toEqual([]);
    }
    expect(sorted(expiredJobSitemapLocales({ expiredAt: daysAgo(15) }, ALL, pathsFor, demandOn('/en/find-jobs-ticino/x/'), NOW)))
      .toEqual(['en']);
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
      { expiredAt: daysAgo(3) }, new Set<L>(['en']), pathsFor, noDemand, NOW,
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

describe('one address per language inside the window', () => {
  // The registry publishes every slug of a job in all four languages.
  const record = {
    slug: 'impiegato-ufficio-acme-lugano',
    slugByLocale: {
      it: 'impiegato-ufficio-acme-lugano', en: 'office-clerk-acme-lugano', de: 'buerokraft-acme-lugano', fr: 'employe-bureau-acme-lugano',
    },
  };
  const OLD = 'office-worker-acme-lugano';
  const row = (slug: string): Record<L, string> => ({
    it: `/cerca-lavoro-ticino/${slug}/`, en: `/en/find-jobs-ticino/${slug}/`, de: `/de/jobs-im-tessin/${slug}/`, fr: `/fr/trouver-emploi-tessin/${slug}/`,
  });
  const slugs = [...Object.values(record.slugByLocale), OLD];
  const newRegistry = (): Record<string, Record<L, string>> => Object.fromEntries(slugs.map((slug) => [slug, row(slug)]));
  const listed = (demand: ReturnType<typeof demandOn>, expiredAt: string) => slugs.flatMap((slug) => {
    const paths = row(slug);
    const { former } = expiredJobAddresses<L>(record, paths, createRegisteredAddressLookup(newRegistry()).has);
    return sorted(expiredJobSitemapLocales({ expiredAt, formerLocales: former }, ALL, (l) => [paths[l]], demand, NOW))
      .map((l) => paths[l]);
  });

  it('a job closed yesterday lists its current address in each language, not 20 of them', () => {
    expect(listed(noDemand, daysAgo(1)).sort()).toEqual([
      row(record.slugByLocale.it).it, row(record.slugByLocale.en).en,
      row(record.slugByLocale.de).de, row(record.slugByLocale.fr).fr,
    ].sort());
  });

  it('a former slug that still has its own impression stays', () => {
    expect(listed(demandOn(row(OLD).de), daysAgo(1))).toContain(row(OLD).de);
    expect(listed(demandOn(row(OLD).de), daysAgo(1))).not.toContain(row(OLD).fr);
  });

  it('dormant evidence or an unknown expiry keep every address, as before', () => {
    expect(listed({ active: false, hasImpressions: () => false }, daysAgo(1))).toHaveLength(20);
    expect(listed(noDemand, '')).toHaveLength(20);
  });

  it('a former slug is ordinary while the current one has no published address', () => {
    const registry = { [OLD]: row(OLD) };
    const addresses = expiredJobAddresses<L>(record, row(OLD), createRegisteredAddressLookup(registry).has);
    expect(addresses.own.size).toBe(0);
    expect(addresses.former.size).toBe(0);
    expect(expiredJobAddresses<L>(undefined, row(OLD), () => true).former.size).toBe(0);
  });

  it('the verdict does not change when the sweep has already deleted the current row', () => {
    const registry = newRegistry();
    const addresses = createRegisteredAddressLookup(registry);
    for (const slug of Object.values(record.slugByLocale)) {
      addresses.remember(record, slug);
      delete registry[slug];
    }
    expect(sorted(expiredJobAddresses<L>(record, row(OLD), addresses.has).former)).toEqual(['de', 'en', 'fr', 'it']);
  });
});

describe('a listed <loc> is always an index page (sitemap window 7 < P1 window 30)', () => {
  it('every language kept in the sitemap belongs to a job that P1 keeps indexable', () => {
    expect(EXPIRED_JOB_SITEMAP_GRACE_DAYS).toBeLessThan(EXPIRED_JOB_INDEX_GRACE_DAYS);
    const clusterPaths = ALL_PATHS();
    const demands = [
      noDemand,
      demandOn(...PATHS.it),
      demandOn(...PATHS.en),
      demandOn(...PATHS.de),
      demandOn(...PATHS.fr),
      demandOn(...PATHS.en, ...PATHS.fr),
      { active: false, hasImpressions: () => false },
    ];
    for (const age of [0, 1, 6, 7, 8, 29, 30, 31, 90, 400]) {
      for (const demand of demands) {
        for (const expiredAt of [daysAgo(age), undefined, 'not-a-date']) {
          const kept = expiredJobSitemapLocales({ expiredAt }, ALL, pathsFor, demand, NOW);
          if (kept.size === 0) continue;
          // P1 verdict for the whole job: any URL of any language counts.
          expect(isExpiredJobDemandIndexable({ expiredAt, paths: clusterPaths }, demand, NOW)).toBe(true);
        }
      }
    }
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
