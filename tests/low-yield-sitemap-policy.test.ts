/**
 * Sitemap membership of the low-yield families (SEO recovery F8).
 *
 * Sitemap only: the pages stay 200, index and linked, and a broken evidence
 * pull can never empty a sitemap.
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

import {
  LOW_YIELD_SITEMAP_FRESH_DAYS,
  createLowYieldSitemapRule,
  lowYieldSitemapAlternates,
  lowYieldSitemapDecision,
  lowYieldSitemapEvidenceFrom,
  lowYieldSitemapLocales,
  lowYieldSitemapNowMs,
  type LowYieldSitemapEvidence,
} from '../build-plugins/shared/lowYieldSitemapPolicy';
import { buildGscDemandEvidence } from '../build-plugins/shared/trafficEvidenceFilter';

const NOW = Date.parse('2026-12-04T00:00:00Z');
const daysAgo = (n: number) => NOW - n * 86_400_000;

const PATH = '/calcola-stipendio/stipendio-netto-5000-chf/';

/** Evidence with impressions only on the given paths and a ledger of given ages. */
function evidence(opts: {
  impressed?: string[];
  active?: boolean;
  firstSeen?: Record<string, number | undefined>;
}): LowYieldSitemapEvidence {
  const impressed = opts.impressed ?? [];
  return {
    demand: {
      active: opts.active ?? true,
      hasImpressions: (paths) => paths.some((p) => impressed.includes(p)),
    },
    firstSeenMs: (p) => (opts.firstSeen ?? {})[p],
    nowMs: NOW,
  };
}

describe('lowYieldSitemapDecision', () => {
  it('keeps a URL with a Search Console impression, however old', () => {
    const d = lowYieldSitemapDecision([PATH], evidence({ impressed: [PATH], firstSeen: { [PATH]: daysAgo(400) } }));
    expect(d).toEqual({ keep: true, reason: 'impressions' });
  });

  it('keeps a URL whose known legacy path has an impression', () => {
    const legacy = '/old/legacy-path/';
    const d = lowYieldSitemapDecision([PATH, legacy], evidence({ impressed: [legacy], firstSeen: { [PATH]: daysAgo(400) } }));
    expect(d.keep).toBe(true);
  });

  it('keeps a fresh URL without impressions', () => {
    const d = lowYieldSitemapDecision([PATH], evidence({ firstSeen: { [PATH]: daysAgo(LOW_YIELD_SITEMAP_FRESH_DAYS - 1) } }));
    expect(d).toEqual({ keep: true, reason: 'fresh' });
  });

  it('leaves out an old URL without impressions', () => {
    const d = lowYieldSitemapDecision([PATH], evidence({ firstSeen: { [PATH]: daysAgo(LOW_YIELD_SITEMAP_FRESH_DAYS + 1) } }));
    expect(d).toEqual({ keep: false, reason: 'left-out' });
  });

  it('the 30-day boundary: exactly 30 days old is no longer fresh', () => {
    const d = lowYieldSitemapDecision([PATH], evidence({ firstSeen: { [PATH]: daysAgo(30) } }));
    expect(d.keep).toBe(false);
  });

  it('keeps EVERY URL when the evidence is dormant', () => {
    const d = lowYieldSitemapDecision([PATH], evidence({ active: false, firstSeen: { [PATH]: daysAgo(400) } }));
    expect(d).toEqual({ keep: true, reason: 'dormant-evidence' });
  });

  it('keeps a URL whose age is not proven (no ledger entry, or an unreadable date)', () => {
    expect(lowYieldSitemapDecision([PATH], evidence({})).reason).toBe('unknown-age');
    expect(lowYieldSitemapDecision([PATH], evidence({ firstSeen: { [PATH]: Number.NaN } })).reason).toBe('unknown-age');
  });

  it('reads the age from the primary path only, never from a legacy probe', () => {
    const legacy = '/old/legacy-path/';
    const d = lowYieldSitemapDecision([PATH, legacy], evidence({ firstSeen: { [PATH]: daysAgo(400), [legacy]: daysAgo(1) } }));
    expect(d.keep).toBe(false);
  });

  it('a gate that was released while the rule is alive fails safe to keep', () => {
    const real = buildGscDemandEvidence({
      windowDays: 90,
      gsc: { pages: Object.fromEntries(Array.from({ length: 10_001 }, (_, i) => [`/p${i}/`, 1])) },
    } as never);
    const ev = lowYieldSitemapEvidenceFrom(
      { gscDemand: () => real, firstSeenMs: () => daysAgo(400) },
      NOW,
    );
    expect(lowYieldSitemapDecision(['/p1/'], ev).reason).toBe('impressions');
    expect(lowYieldSitemapDecision(['/nobody/'], ev).keep).toBe(false);
    real.release();
    expect(lowYieldSitemapDecision(['/nobody/'], ev)).toEqual({ keep: true, reason: 'dormant-evidence' });
  });
});

describe('createLowYieldSitemapRule', () => {
  it('tallies decisions and prints the build-log line', () => {
    const ev = evidence({
      impressed: ['/a/'],
      firstSeen: { '/a/': daysAgo(90), '/b/': daysAgo(2), '/c/': daysAgo(90) },
    });
    const rule = createLowYieldSitemapRule('salary-hub', ev);
    expect(['/a/', '/b/', '/c/', '/d/'].map((p) => rule.keeps([p]))).toEqual([true, true, false, true]);
    expect(rule.listed).toBe(3);
    expect(rule.leftOut).toBe(1);
    expect(rule.summary()).toContain('Low-yield sitemap rule [salary-hub]: 3 <loc> listed, 1 <loc> left out');
  });

  it('derives "now" from the deploy-wide build date and survives a bad stamp', () => {
    expect(lowYieldSitemapNowMs('2026-12-04')).toBe(NOW);
    expect(lowYieldSitemapNowMs('garbage', 123)).toBe(123);
  });
});

describe('per-language groups', () => {
  type L = 'it' | 'en' | 'de' | 'fr';
  const LOCALES: readonly L[] = ['it', 'en', 'de', 'fr'];
  const pathOf = (l: L) => (l === 'it' ? '/x/' : `/${l}/x/`);
  const href = (l: L) => `https://example.test${pathOf(l)}`;

  it('keeps only the languages with their own impression and annotates them reciprocally', () => {
    const rule = createLowYieldSitemapRule('f', evidence({
      impressed: ['/x/', '/de/x/'],
      firstSeen: { '/x/': daysAgo(90), '/en/x/': daysAgo(90), '/de/x/': daysAgo(90), '/fr/x/': daysAgo(90) },
    }));
    const kept = lowYieldSitemapLocales(LOCALES, (l) => [pathOf(l)], rule);
    expect(kept).toEqual(['it', 'de']);
    const block = lowYieldSitemapAlternates(kept, href, { xDefaultLocale: 'it' });
    expect(block).toContain('hreflang="it"');
    expect(block).toContain('hreflang="de"');
    expect(block).not.toContain('hreflang="en"');
    expect(block).not.toContain('hreflang="fr"');
    expect(block).toContain('hreflang="x-default" href="https://example.test/x/"');
  });

  it('emits no x-default when the IT URL itself left the sitemap', () => {
    const block = lowYieldSitemapAlternates(['en', 'de'] as L[], href, { xDefaultLocale: 'it' });
    expect(block).not.toContain('x-default');
    expect(block).toContain('hreflang="en"');
    expect(block).toContain('hreflang="de"');
  });

  it('a group left with one language carries no annotation, and none left means no entry', () => {
    expect(lowYieldSitemapAlternates(['de'] as L[], href, { xDefaultLocale: 'it' })).toBe('');
    expect(lowYieldSitemapAlternates([] as L[], href, { xDefaultLocale: 'it' })).toBe('');
  });
});

describe('writers use the rule on the sitemap only', () => {
  const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

  it('salary hub: every sitemap entry goes through pushSitemapGroup, the pages are still written for every language', () => {
    const src = read('build-plugins/salaryHubPlugin.ts');
    expect(src).toContain("createLowYieldSitemapRule(\n        'salary-hub'");
    expect(src.match(/sitemapEntries\.push\(/g)).toHaveLength(1);
    // pages are written in the loops over ALL locales, regardless of the rule
    expect(src).toContain('collector.add(indexPath, html);');
    expect(src).toContain('generateArticleHtml(article, locale, scenarioData, distDir)');
    // a sitemap with no <url> is not emitted
    expect(src).toContain('has no URL left: not emitted');
  });

  it('fuel italian cities: the rule filters the sitemap write, never the path list used by the index pages', () => {
    const src = read('build-plugins/fuelDailyPagesPlugin.ts');
    expect(src).toContain("'fuel-italian-cities'");
    // emittedFuelPaths (index pages) is built from the unfiltered list
    expect(src).toMatch(/const emittedFuelPaths = new Set<string>\(\[[^\]]*\.\.\.italianCitySitemapPaths/);
    // only the Italian-cities sitemap gets a rule
    expect(src.match(/createLowYieldSitemapRule\(/g)).toHaveLength(1);
  });

  it('events, fuel italian stations and profession cantons are NOT touched (publisher family-coverage gate)', () => {
    expect(read('build-plugins/eventsSeoPagesPlugin.ts')).not.toContain('lowYieldSitemapPolicy');
    expect(read('build-plugins/professionCantonLandings.ts')).not.toContain('lowYieldSitemapPolicy');
    const fuel = read('build-plugins/fuelDailyPagesPlugin.ts');
    expect(fuel).not.toMatch(/writeSitemap\(\s*italianStationSitemapPaths[^;]*lowYield/);
  });
});
