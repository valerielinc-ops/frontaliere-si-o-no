/**
 * Sitemap membership of the low-yield families (SEO recovery F8).
 *
 * Sitemap only: the pages stay 200, index and linked, and a broken evidence
 * pull can never empty a sitemap.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

import {
  LOW_YIELD_SITEMAP_EVENT_ENDED_DAYS,
  LOW_YIELD_SITEMAP_FRESH_DAYS,
  lowYieldEventEndedMs,
  createLowYieldSitemapRule,
  lowYieldSitemapAlternates,
  lowYieldSitemapDecision,
  lowYieldSitemapEvidenceFrom,
  lowYieldSitemapLocales,
  lowYieldSitemapNowMs,
  type LowYieldSitemapEvidence,
} from '../build-plugins/shared/lowYieldSitemapPolicy';
import { buildGscDemandEvidence } from '../build-plugins/shared/trafficEvidenceFilter';
import { salaryHubLegacyPaths } from '../build-plugins/salaryHubPlugin';
import { legacyItalianCityFuelPaths, legacyItalianFuelPaths } from '../build-plugins/fuelDailyPagesPlugin';
import { writeLowYieldLeftOutReceipts } from '../build-plugins/shared/lowYieldLeftOutReceipt';
import { loadSitemapLeftOutReceipts } from '../scripts/lib/sitemap-family-coverage.mjs';
import { buildHistoricalSitemap, pathForEventDetail } from '../build-plugins/eventsSeoPagesPlugin';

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

describe('event end date as extra freshness (F8b, events archive only)', () => {
  const ev = evidence({ impressed: [], firstSeen: { [PATH]: daysAgo(400) } });
  const window = { changedAtMs: daysAgo(3), windowDays: LOW_YIELD_SITEMAP_EVENT_ENDED_DAYS };

  it('an event that ended less than 7 days ago stays listed even when the ledger date is old', () => {
    expect(lowYieldSitemapDecision([PATH], ev, window)).toEqual({ keep: true, reason: 'recent-change' });
  });

  it('an event that ended 8 days ago, with no impressions and an old ledger date, is left out', () => {
    expect(lowYieldSitemapDecision([PATH], ev, { ...window, changedAtMs: daysAgo(8) }).keep).toBe(false);
  });

  it('no window or an unreadable end date changes nothing; impressions still win; dormant evidence keeps', () => {
    expect(lowYieldSitemapDecision([PATH], ev).keep).toBe(false);
    expect(lowYieldSitemapDecision([PATH], ev, { changedAtMs: undefined, windowDays: 7 }).keep).toBe(false);
    expect(lowYieldSitemapDecision([PATH], evidence({ impressed: [PATH] }), { changedAtMs: daysAgo(30), windowDays: 7 }).reason).toBe('impressions');
    expect(lowYieldSitemapDecision([PATH], evidence({ active: false }), { changedAtMs: daysAgo(30), windowDays: 7 }).reason).toBe('dormant-evidence');
  });

  it('reads the end date, falling back to the start date, as the end of that UTC day', () => {
    expect(lowYieldEventEndedMs({ endDate: '2026-12-01', startDate: '2026-11-30' })).toBe(Date.parse('2026-12-01T23:59:59Z'));
    expect(lowYieldEventEndedMs({ startDate: '2026-11-30' })).toBe(Date.parse('2026-11-30T23:59:59Z'));
    expect(lowYieldEventEndedMs({ endDate: 'garbage' })).toBeUndefined();
    expect(lowYieldEventEndedMs(undefined)).toBeUndefined();
  });

  it('the rule counts it separately and keeps it in the listed total', () => {
    const rule = createLowYieldSitemapRule('eventi-storici', evidence({ firstSeen: { [PATH]: daysAgo(400), '/x/': daysAgo(400) } }));
    expect(rule.keeps([PATH], window)).toBe(true);
    expect(rule.keeps(['/x/'], { ...window, changedAtMs: daysAgo(20) })).toBe(false);
    expect(rule.counts['recent-change']).toBe(1);
    expect(rule.listed).toBe(1);
    expect(rule.leftOut).toBe(1);
  });
});

describe('impressions on a known legacy path keep the current URL listed', () => {
  // The acceptance case: the current path was first listed 31 days ago (not
  // fresh), and the only impression is on a legacy path of the same page.
  const old = (current: string) => evidence({ firstSeen: { [current]: daysAgo(31) } });
  const withLegacyImpression = (current: string, legacy: string) =>
    evidence({ impressed: [legacy], firstSeen: { [current]: daysAgo(31) } });

  it('salary hub: the flat .html alias the build emits for the page', () => {
    const current = '/calcola-stipendio/stipendio-netto-5000-chf/';
    const legacy = salaryHubLegacyPaths(current);
    expect(legacy).toEqual(['/calcola-stipendio/stipendio-netto-5000-chf.html']);
    expect(createLowYieldSitemapRule('salary-hub', old(current)).keeps([current, ...legacy])).toBe(false);
    const rule = createLowYieldSitemapRule('salary-hub', withLegacyImpression(current, legacy[0]));
    expect(rule.keeps([current, ...legacy])).toBe(true);
    expect(rule.counts.impressions).toBe(1);
    // an article path of another locale gets the same probe
    expect(salaryHubLegacyPaths('/en/cross-border-guide/x/')).toEqual(['/en/cross-border-guide/x.html']);
    expect(salaryHubLegacyPaths('/')).toEqual([]);
  });

  it('fuel italian cities: the retired section of the same locale and fuel', () => {
    const current = '/prezzi-benzina/italia/como/oggi/';
    const legacy = legacyItalianCityFuelPaths(current);
    expect(legacy).toEqual([
      '/prezzi-benzina-svizzera/italia/como/oggi/',
      '/prezzi-carburante-svizzera/italia/como/oggi/',
    ]);
    expect(createLowYieldSitemapRule('fuel-italian-cities', old(current)).keeps([current, ...legacy])).toBe(false);
    const rule = createLowYieldSitemapRule('fuel-italian-cities', withLegacyImpression(current, legacy[1]));
    expect(rule.keeps([current, ...legacy])).toBe(true);
    expect(rule.counts.impressions).toBe(1);
  });

  it('fuel italian cities: only a retired section of the same locale AND fuel is probed', () => {
    expect(legacyItalianCityFuelPaths('/prezzi-diesel/italia/como/oggi/')).toEqual([]);
    expect(legacyItalianCityFuelPaths('/fr/prix-gasoil-suisse/italie/como/aujourd-hui/'))
      .toEqual(['/fr/prix-diesel-suisse/italie/como/aujourd-hui/']);
    expect(legacyItalianCityFuelPaths('/de/benzinpreis-schweiz/italien/como/heute/'))
      .toEqual(['/de/benzinpreise-schweiz/italien/como/heute/']);
    expect(legacyItalianCityFuelPaths('/en/gasoline-price-switzerland/italy/como/today/'))
      .toEqual(['/en/fuel-prices-switzerland/italy/como/today/']);
    // a Swiss page is not an Italian-city page
    expect(legacyItalianCityFuelPaths('/prezzi-benzina/lugano/oggi/')).toEqual([]);
  });

  it('events archive: a slug-migration or previousRoutes URL with an impression keeps the page in the languages that have it', () => {
    const entry = { canton: 'TI', comune: 'Lugano', slug: 'concerto-nuovo', event: { startDate: '2026-01-01' } };
    const current = (l: 'it' | 'en' | 'de' | 'fr') => pathForEventDetail(l, 'Lugano', 'concerto-nuovo', 'TI');
    const oldIt = pathForEventDetail('it', 'Lugano', 'concerto-vecchio', 'TI');
    const firstSeen = Object.fromEntries((['it', 'en', 'de', 'fr'] as const).map((l) => [current(l), daysAgo(31)]));
    const mk = (impressed: string[]) => ({
      rule: createLowYieldSitemapRule('eventi-storici', {
        demand: { active: true, hasImpressions: (paths) => paths.some((p) => impressed.includes(p)) },
        firstSeenMs: (p) => firstSeen[p],
        nowMs: NOW,
      }),
      nowMs: NOW,
      legacyPaths: new Map<string, string[]>([[current('it'), [oldIt]]]),
    });
    // no impression anywhere: the page leaves the sitemap in every language
    expect(buildHistoricalSitemap([entry], 0, mk([]))).not.toContain('concerto-nuovo');
    // an impression on the OLD Italian URL keeps the Italian page (and only it: the other
    // languages have no known legacy URL, and the hreflang group shrinks to the kept one)
    const xml = buildHistoricalSitemap([entry], 0, mk([oldIt]));
    expect(xml).toContain(`<loc>https://frontaliereticino.ch${current('it')}</loc>`);
    expect(xml).not.toContain(`<loc>https://frontaliereticino.ch${current('en')}</loc>`);
    expect(xml).not.toContain('hreflang="en"');
  });

  it('events and profession-cantons write the left-out receipt for the coverage ratchet', () => {
    const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
    expect(read('build-plugins/eventsSeoPagesPlugin.ts')).toContain("writeLowYieldLeftOutReceipts({ distDir, family: 'events', leftOutPaths: lowYieldRule.leftOutPaths })");
    expect(read('build-plugins/professionCantonLandings.ts')).toContain("family: 'profession-cantons', leftOutPaths: lowYieldRule.leftOutPaths");
  });

  it('both writers pass the legacy paths to the rule', () => {
    const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
    expect(read('build-plugins/salaryHubPlugin.ts')).toContain('[pathFor(locale), ...salaryHubLegacyPaths(pathFor(locale))]');
    expect(read('build-plugins/fuelDailyPagesPlugin.ts')).toContain('lowYieldRule.keeps([p, ...legacyItalianFuelPaths(p)])');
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
    // only the Italian-cities and Italian-stations sitemaps get a rule (F8c)
    expect(src.match(/createLowYieldSitemapRule\(/g)).toHaveLength(2);
  });

  it('events and profession cantons use the rule (F8b) on the sitemap write only', () => {
    const events = read('build-plugins/eventsSeoPagesPlugin.ts');
    expect(events).toContain("createLowYieldSitemapRule(\n        'eventi-storici'");
    // the full, unfiltered list is still what the archive pages are built from
    expect(events).toContain('buildHistoricalSitemapShards(historicalSitemapEntries, historicalArchivePageCount, lowYieldHistorical)');
    const profession = read('build-plugins/professionCantonLandings.ts');
    expect(profession).toContain("'profession-cantons',\n    lowYieldSitemapEvidenceFrom");
    // the links plugin still receives every emitted page, not the sitemap subset
    expect(profession).toContain('resolveProfessionCantonsFlushed(res.emittedPaths)');
    expect(profession).toContain('buildSitemap(result.sitemapPaths, dateStamp)');
  });

  it('fuel italian stations: the rule filters the sitemap write only, the pages and the indexes use the unfiltered list (F8c)', () => {
    const fuel = read('build-plugins/fuelDailyPagesPlugin.ts');
    expect(fuel).toContain("createLowYieldSitemapRule('fuel-italian-stations', lowYieldFuelEvidence)");
    expect(fuel).toContain('writeSitemap(italianStationSitemapPaths, fuelItalianStationsSitemapFile, \'daily\', italianStationRule)');
    // the receipt for the coverage ratchet comes from the same rule instance
    expect(fuel).toContain("writeLowYieldLeftOutReceipts({ distDir, family: 'fuel-italian-stations', leftOutPaths: italianStationRule.leftOutPaths })");
    // every station page is still emitted as index and still in the browse indexes
    expect(fuel).toContain("assertFuelSitemapCanonical(path, html, 'italian-station');");
    expect(fuel).toContain('italianStationSitemapPaths.push(path);');
    expect(fuel).toMatch(/const emittedFuelPaths = new Set<string>\(\[[^\]]*\.\.\.italianStationSitemapPaths/);
    // the station manifest is built from the unfiltered list
    expect(fuel).toContain('buildItalianStationPagesManifest(italianStationSitemapPaths');
    // the availability bridges (price lost) never go through the rule
    expect(fuel).toMatch(/for \(const \[path, html\] of Object\.entries\(italianStationAvailabilityBridges\)\) \{\s*const outDir[^}]*bridgesWritten\+\+;/);
  });
});

describe('fuel italian stations (F8c)', () => {
  const STATION = '/prezzi-benzina/italia/como/stazioni/api-ip-via-del-dos-14-22100-como-co/';

  it('a low-yield station leaves the sitemap and the receipt of its language records it', () => {
    const rule = createLowYieldSitemapRule('fuel-italian-stations', evidence({ firstSeen: { [STATION]: daysAgo(90) } }));
    const kept = '/prezzi-diesel/italia/como/stazioni/tenuta/';
    const other = '/de/benzinpreis-schweiz/italien/como/stationen/x/';
    const ruleWithKept = createLowYieldSitemapRule('fuel-italian-stations', evidence({
      impressed: [kept],
      firstSeen: { [STATION]: daysAgo(90), [kept]: daysAgo(90), [other]: daysAgo(90) },
    }));
    expect(rule.keeps([STATION, ...legacyItalianFuelPaths(STATION)])).toBe(false);
    expect(ruleWithKept.keeps([STATION, ...legacyItalianFuelPaths(STATION)])).toBe(false);
    expect(ruleWithKept.keeps([kept, ...legacyItalianFuelPaths(kept)])).toBe(true);
    expect(ruleWithKept.keeps([other, ...legacyItalianFuelPaths(other)])).toBe(false);
    expect(ruleWithKept.leftOutPaths).toEqual([STATION, other]);

    const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'fuel-stations-receipt-'));
    try {
      expect(writeLowYieldLeftOutReceipts({ distDir: dist, family: 'fuel-italian-stations', leftOutPaths: ruleWithKept.leftOutPaths })).toBe(2);
      const files = fs.readdirSync(path.join(dist, 'assets')).sort();
      expect(files).toEqual(['it', 'en', 'de', 'fr'].sort().map((l) => `sitemap-left-out-fuel-italian-stations-${l}.json`));
      const loaded = loadSitemapLeftOutReceipts(path.join(dist, 'assets'));
      expect([...loaded.get('fuel-italian-stations')!.get('it')!]).toEqual([`https://frontaliereticino.ch${STATION}`]);
      expect([...loaded.get('fuel-italian-stations')!.get('de')!]).toEqual([`https://frontaliereticino.ch${other}`]);
      expect(loaded.get('fuel-italian-stations')!.get('en')!.size).toBe(0);
    } finally { fs.rmSync(dist, { recursive: true, force: true }); }
  });

  it('an impression on a retired-section station URL keeps the current URL listed', () => {
    const legacy = legacyItalianFuelPaths(STATION);
    expect(legacy).toEqual([
      '/prezzi-benzina-svizzera/italia/como/stazioni/api-ip-via-del-dos-14-22100-como-co/',
      '/prezzi-carburante-svizzera/italia/como/stazioni/api-ip-via-del-dos-14-22100-como-co/',
    ]);
    // the retired path is exactly the 4-segment shape the legacy resolver handles
    const old = (impressed: string[]) => evidence({ impressed, firstSeen: { [STATION]: daysAgo(90) } });
    expect(createLowYieldSitemapRule('fuel-italian-stations', old([])).keeps([STATION, ...legacy])).toBe(false);
    const rule = createLowYieldSitemapRule('fuel-italian-stations', old([legacy[1]]));
    expect(rule.keeps([STATION, ...legacy])).toBe(true);
    expect(rule.counts.impressions).toBe(1);
    expect(rule.leftOutPaths).toEqual([]);
    // an impression on the legacy path of ANOTHER station says nothing about this one
    const another = legacyItalianFuelPaths('/prezzi-benzina/italia/como/stazioni/altra/');
    expect(createLowYieldSitemapRule('fuel-italian-stations', old(another)).keeps([STATION, ...legacy])).toBe(false);
    // the other locales use their own retired section, and only that one
    expect(legacyItalianFuelPaths('/fr/prix-gasoil-suisse/italie/como/stations/x/'))
      .toEqual(['/fr/prix-diesel-suisse/italie/como/stations/x/']);
    expect(legacyItalianFuelPaths('/prezzi-diesel/italia/como/stazioni/x/')).toEqual([]);
  });

  it('a fresh station, dormant evidence and an unknown age all stay listed (a broken pull never empties the family)', () => {
    expect(createLowYieldSitemapRule('fuel-italian-stations', evidence({ firstSeen: { [STATION]: daysAgo(3) } })).keeps([STATION])).toBe(true);
    expect(createLowYieldSitemapRule('fuel-italian-stations', evidence({ active: false, firstSeen: { [STATION]: daysAgo(90) } })).keeps([STATION])).toBe(true);
    expect(createLowYieldSitemapRule('fuel-italian-stations', evidence({})).keeps([STATION])).toBe(true);
  });
});
