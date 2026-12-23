/**
 * Tests for fuel-daily SEO pages (F6).
 *
 * Covers:
 *  - Slug tables + path builders for all 4 locales × 2 fuels × (regional + 5 zones)
 *  - Route enumeration (FUEL_DAILY_ROUTES contains 48 unique paths)
 *  - Page generation: ≥250 words per page, JSON-LD present & parseable,
 *    canonical self-referent, FAQ block, trend table
 *  - Archive generation only for past months
 *  - isFuelDailyPath / isFuelMonthArchivePath router helpers
 */

import { describe, expect, it } from 'vitest';
import {
  FUEL_DAILY_LOCALES,
  FUEL_DAILY_ROUTES,
  FUEL_SITEMAP_FILES,
  FUEL_SECTION_SLUG,
  FUEL_TYPES,
  FUEL_ZONES,
  buildFuelArchivePath,
  buildFuelStationPath,
  buildFuelTodayPath,
  buildStationSlug,
  isFuelDailyPath,
  isFuelMonthArchivePath,
  isFuelSitemapFile,
  listFuelTodayPaths,
} from '../build-plugins/fuelDailyData';
import {
  generateFuelArchivePages,
  generateFuelDailyPages,
} from '../build-plugins/fuelDailyPagesPlugin';
import { buildFuelIndexPath } from '../build-plugins/fuelStationIndexPages';
import { htmlHasIndexableRobots } from '../build-plugins/shared/incrementalHtmlReuse.mjs';
import { hasSelfCanonical } from '../build-plugins/shared/sitemapCanonicalContract';
import { createAuditor as createTextHtmlRatioAuditor } from '../scripts/audit-text-html-ratio.mjs';
import { countHtmlBodyWords, MIN_INDEXABLE_WORDS } from '../build-plugins/constants';
import { htmlAttr, htmlTagWithAttrs } from './utils/htmlAttr';
import { extractFuelBreadcrumbTargets } from './utils/fuelBreadcrumbs';
import { AD_SLOTS } from '../services/adsenseSlots';

// Minimal dataset sufficient for the renderer (nearby Swiss stations in each
// target zone + enough copy seeds to clear the 250-word gate).
// Diesel fixtures: all stations carry a real `dieselPriceChf` (TCS Firestore
// feed exposes per-station DIESEL) — this exercises the primary code path.
// `c9` intentionally omits diesel to verify it is excluded from daily diesel aggregates.
const DATASET = {
  generatedAt: '2026-04-20T06:00:00.000Z',
  municipalities: [
    {
      municipality: 'Test',
      province: 'CO',
      swiss: {
        nearbyStations: [
          { id: 'c1', name: 'Piccadilly Chiasso', brand: 'PICCADILLY', address: 'Via San Gottardo 12, 6830 Chiasso', sp95PriceChf: 1.78, dieselPriceChf: 1.95, dieselSource: 'api' as const },
          { id: 'c2', name: 'Pemoil Chiasso', brand: 'PEMOIL', address: 'Corso San Gottardo 100, 6830 Chiasso', sp95PriceChf: 1.81, dieselPriceChf: 1.99, dieselSource: 'api' as const },
          { id: 'c3', name: 'Station Allo Svincolo', brand: 'UNDEFINED', address: 'Via Francesco Borromini 6, 6850 Mendrisio', sp95PriceChf: 1.80, dieselPriceChf: 1.97, dieselSource: 'api' as const },
          { id: 'c4', name: 'SOCAR Mendrisio', brand: 'PICCADILLY', address: 'Via Franco Zorzi 4, 6850 Mendrisio', sp95PriceChf: 1.82, dieselPriceChf: 2.01, dieselSource: 'api' as const },
          { id: 'c5', name: 'Migrol Lugano', brand: 'MIGROL', address: 'Via Pioda 2, 6900 Lugano', sp95PriceChf: 1.84, dieselPriceChf: 2.03, dieselSource: 'api' as const },
          { id: 'c6', name: 'Coop Lugano', brand: 'COOP', address: 'Via Zurigo 15, 6900 Lugano', sp95PriceChf: 1.86, dieselPriceChf: 2.06, dieselSource: 'api' as const },
          { id: 'c7', name: 'AVIA Bellinzona', brand: 'AVIA', address: 'Viale Portone 3, 6500 Bellinzona', sp95PriceChf: 1.83, dieselPriceChf: 2.02, dieselSource: 'api' as const },
          { id: 'c8', name: 'Shell Bellinzona', brand: 'SHELL', address: 'Via San Gottardo 20, 6500 Bellinzona', sp95PriceChf: 1.85, dieselPriceChf: 2.04, dieselSource: 'api' as const },
          // c9: no dieselPriceChf — excluded from the daily diesel aggregate
          { id: 'c9', name: 'Tamoil Locarno', brand: 'TAMOIL', address: 'Viale Balli 4, 6600 Locarno', sp95PriceChf: 1.87 },
          { id: 'c10', name: 'BP Locarno', brand: 'BP', address: 'Via San Gottardo 80, 6600 Locarno', sp95PriceChf: 1.89, dieselPriceChf: 2.08, dieselSource: 'api' as const },
        ],
      },
    },
  ],
};

/** The same stations, each price with the day it was reported to TCS. */
const REPORTED_DATASET = {
  ...DATASET,
  municipalities: DATASET.municipalities.map((municipality) => ({
    ...municipality,
    swiss: {
      ...municipality.swiss,
      nearbyStations: municipality.swiss.nearbyStations.map((station) => ({
        ...station, updatedAt: DATASET.generatedAt, dieselUpdatedAt: DATASET.generatedAt,
      })),
    },
  })),
};

describe('fuelDailyData — slug tables', () => {
  it('exposes exactly 4 locales and 2 fuel types', () => {
    expect(FUEL_DAILY_LOCALES).toEqual(['it', 'en', 'de', 'fr']);
    expect(FUEL_TYPES).toEqual(['diesel', 'benzina']);
  });

  it('exposes exactly 5 zones', () => {
    expect(FUEL_ZONES).toEqual(['chiasso', 'mendrisio', 'lugano', 'bellinzona', 'locarno']);
  });

  it('recognises current fuel sitemaps and legacy numbered shards', () => {
    expect(FUEL_SITEMAP_FILES).toEqual([
      'sitemap-fuel-daily.xml',
      'sitemap-fuel-stations.xml',
      'sitemap-fuel-italian-cities.xml',
      'sitemap-fuel-italian-stations.xml',
      'sitemap-fuel-indexes.xml',
    ]);
    for (const filename of FUEL_SITEMAP_FILES) {
      expect(isFuelSitemapFile(filename)).toBe(true);
    }
    expect(isFuelSitemapFile('sitemap-fuel-stations-1.xml')).toBe(true);
    expect(isFuelSitemapFile('sitemap-fuel-stations-old.xml')).toBe(false);
    expect(isFuelSitemapFile('sitemap-jobs-1.xml')).toBe(false);
  });

  it('uses expected section slugs per locale × fuel', () => {
    expect(FUEL_SECTION_SLUG.it.diesel).toBe('prezzi-diesel');
    expect(FUEL_SECTION_SLUG.it.benzina).toBe('prezzi-benzina');
    expect(FUEL_SECTION_SLUG.en.diesel).toBe('diesel-price-switzerland');
    expect(FUEL_SECTION_SLUG.en.benzina).toBe('gasoline-price-switzerland');
    expect(FUEL_SECTION_SLUG.de.diesel).toBe('dieselpreis-schweiz');
    expect(FUEL_SECTION_SLUG.de.benzina).toBe('benzinpreis-schweiz');
    expect(FUEL_SECTION_SLUG.fr.diesel).toBe('prix-gasoil-suisse');
    expect(FUEL_SECTION_SLUG.fr.benzina).toBe('prix-essence-suisse');
  });
});

describe('fuelDailyData — path builders', () => {
  it('builds IT regional path', () => {
    expect(buildFuelTodayPath('it', 'diesel')).toBe('/prezzi-diesel/oggi/');
    expect(buildFuelTodayPath('it', 'benzina')).toBe('/prezzi-benzina/oggi/');
  });

  it('builds IT zone paths', () => {
    expect(buildFuelTodayPath('it', 'diesel', 'chiasso')).toBe('/prezzi-diesel/chiasso/oggi/');
    expect(buildFuelTodayPath('it', 'diesel', 'mendrisio')).toBe('/prezzi-diesel/mendrisio/oggi/');
  });

  it('builds EN / DE / FR regional paths', () => {
    expect(buildFuelTodayPath('en', 'diesel')).toBe('/en/diesel-price-switzerland/today/');
    expect(buildFuelTodayPath('de', 'diesel')).toBe('/de/dieselpreis-schweiz/heute/');
    expect(buildFuelTodayPath('fr', 'diesel')).toBe('/fr/prix-gasoil-suisse/aujourd-hui/');
  });

  it('builds EN / DE / FR zone paths', () => {
    expect(buildFuelTodayPath('en', 'benzina', 'lugano')).toBe('/en/gasoline-price-switzerland/lugano/today/');
    expect(buildFuelTodayPath('de', 'benzina', 'bellinzona')).toBe('/de/benzinpreis-schweiz/bellinzona/heute/');
    expect(buildFuelTodayPath('fr', 'benzina', 'locarno')).toBe('/fr/prix-essence-suisse/locarno/aujourd-hui/');
  });

  it('builds IT archive paths for a past month', () => {
    expect(buildFuelArchivePath('it', 'diesel', 'chiasso', '2026-03')).toBe('/prezzi-diesel/chiasso/2026-03/');
  });
});

describe('fuelDailyData — route enumeration', () => {
  it('generates exactly 48 "today" paths (4 locales × 2 fuels × (1 regional + 5 zones))', () => {
    const paths = listFuelTodayPaths();
    expect(paths).toHaveLength(48);
    const unique = new Set(paths.map((p) => p.path));
    expect(unique.size).toBe(48);
    for (const p of paths) expect(p.path.endsWith('/')).toBe(true);
  });

  it('FUEL_DAILY_ROUTES mirrors listFuelTodayPaths()', () => {
    expect(FUEL_DAILY_ROUTES).toHaveLength(48);
  });

  it('isFuelDailyPath recognises every canonical path', () => {
    for (const path of FUEL_DAILY_ROUTES) {
      expect(isFuelDailyPath(path)).toBe(true);
    }
  });

  it('isFuelDailyPath tolerates missing trailing slash', () => {
    expect(isFuelDailyPath('/prezzi-diesel/oggi')).toBe(true);
  });

  it('isFuelDailyPath rejects unrelated paths', () => {
    expect(isFuelDailyPath('/')).toBe(false);
    expect(isFuelDailyPath('/cerca-lavoro-ticino/lugano/')).toBe(false);
    expect(isFuelDailyPath('/comparatori/cambio-valuta/')).toBe(false);
  });

  it('isFuelMonthArchivePath recognises YYYY-MM archive URLs', () => {
    expect(isFuelMonthArchivePath('/prezzi-diesel/chiasso/2026-03/')).toBe(true);
    expect(isFuelMonthArchivePath('/en/diesel-price-switzerland/lugano/2026-01/')).toBe(true);
    expect(isFuelMonthArchivePath('/prezzi-diesel/chiasso/oggi/')).toBe(false);
    expect(isFuelMonthArchivePath('/prezzi-diesel/2026-03/')).toBe(false); // missing zone
  });
});

describe('fuel-daily page generation — content quality', () => {
  const today = new Date('2026-04-20T06:00:00.000Z');
  const pages = generateFuelDailyPages({
    rootDir: '/tmp/frontaliere-fuel-daily-test',
    dataset: DATASET,
    history: [],
    today,
  });
  const reportedPages = generateFuelDailyPages({
    rootDir: '/tmp/frontaliere-fuel-daily-reported-test',
    dataset: REPORTED_DATASET,
    history: [],
    today,
  });

  it('generates exactly 48 pages', () => {
    expect(Object.keys(pages)).toHaveLength(48);
  });

  it('every page has ≥250 words of visible content (F6 target)', () => {
    for (const [path, html] of Object.entries(pages)) {
      const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const words = text.split(' ').filter((w) => w.length > 0).length;
      expect(words, `page ${path} has only ${words} words`).toBeGreaterThanOrEqual(250);
    }
  });

  it('places the drive-by unit after the station answer and before the trend history', () => {
    const html = pages['/prezzi-benzina/oggi/'];
    const attrPosition = (name: string, value: string) => [
      html.indexOf(`${name}="${value}"`),
      html.indexOf(`${name}=${value}`),
    ].find((position) => position >= 0) ?? -1;
    const stations = attrPosition('id', 'stations');
    const driveby = attrPosition('data-ad-slot', AD_SLOTS.FT_DRIVEBY_ATF_DISPLAY.slot);
    const trend7 = attrPosition('id', 'trend7');

    expect(stations).toBeGreaterThanOrEqual(0);
    expect(driveby).toBeGreaterThan(stations);
    expect(trend7).toBeGreaterThan(driveby);
  });

  it('renders every monitored station and inserts shared in-feed ads every three cards', () => {
    const fullStationDataset = {
      generatedAt: today.toISOString(),
      municipalities: [{
        municipality: 'Test',
        province: 'TI',
        swiss: {
          nearbyStations: Array.from({ length: 7 }, (_, index) => ({
            id: `lugano-full-${index + 1}`,
            name: `Lugano monitored station ${index + 1}`,
            brand: 'TEST',
            address: `Via della Stazione ${index + 1}, 6900 Lugano`,
            sp95PriceChf: 1.8 + index * 0.01,
            dieselPriceChf: 2 + index * 0.01,
            dieselSource: 'api' as const,
          })),
        },
      }],
    };
    const html = generateFuelDailyPages({
      rootDir: '/tmp/frontaliere-fuel-all-stations-test',
      dataset: fullStationDataset,
      history: [],
      today,
    })['/prezzi-benzina/lugano/oggi/'];
    const infeedSlot = AD_SLOTS.JOBLIST_INFEED_DESKTOP.slot;
    const infeedAdPattern = new RegExp(`data-ad-slot=(?:"${infeedSlot}"|${infeedSlot})(?=\\s|>)`, 'g');
    const infeedAds = [...html.matchAll(infeedAdPattern)];

    expect(html).toContain('7 stazioni monitorate a Lugano');
    for (let index = 1; index <= 7; index += 1) {
      expect(html).toContain(`Lugano monitored station ${index}`);
    }
    expect(infeedAds).toHaveLength(2);

    const thirdStation = html.indexOf('Lugano monitored station 3');
    const firstInfeedAd = infeedAds[0]?.index ?? -1;
    const fourthStation = html.indexOf('Lugano monitored station 4');
    const sixthStation = html.indexOf('Lugano monitored station 6');
    const secondInfeedAd = infeedAds[1]?.index ?? -1;
    const seventhStation = html.indexOf('Lugano monitored station 7');

    expect(thirdStation).toBeLessThan(firstInfeedAd);
    expect(firstInfeedAd).toBeLessThan(fourthStation);
    expect(sixthStation).toBeLessThan(secondInfeedAd);
    expect(secondInfeedAd).toBeLessThan(seventhStation);
    expect(infeedAds.some(({ index }) => (index ?? -1) > seventhStation)).toBe(false);
  });

  it('labels the provider acquisition time without presenting the build time as price data', () => {
    const expectedObservation = 'Dati acquisiti: 20.04.2026';
    const localizedPages = [
      pages['/prezzi-benzina/lugano/oggi/'],
      pages['/en/gasoline-price-switzerland/lugano/today/'],
      pages['/de/benzinpreis-schweiz/lugano/heute/'],
      pages['/fr/prix-essence-suisse/lugano/aujourd-hui/'],
    ];

    expect(localizedPages[0]).toContain(expectedObservation);
    for (const html of localizedPages) {
      expect(html).not.toContain('Generazione pagina:');
      expect(html).not.toContain('Page generated:');
      expect(html).not.toContain('Seite erstellt:');
      expect(html).not.toContain('Page générée :');
    }
  });

  it('renders the shared same-currency calculator on regional petrol and diesel pages with known sample prices', () => {
    const petrol = pages['/prezzi-benzina/oggi/'];
    const diesel = pages['/prezzi-diesel/oggi/'];

    expect(petrol).toContain('data-fuel-trip-calculator');
    expect(petrol).toContain('data-currency=CHF');
    expect(petrol).toContain('TCS · media campione');
    expect(petrol).toContain('value=1.78');
    expect(diesel).toMatch(/data-fuel=(?:"diesel"|'diesel'|diesel)(?=\s|>)/);
    expect(diesel).toContain('data-currency=CHF');
    expect(diesel).toMatch(/data-fuel-trip-field=(?:"additionalRoundTripKm"|'additionalRoundTripKm'|additionalRoundTripKm)(?=\s|>)/);

    const undatedDatasetPage = generateFuelDailyPages({ rootDir: '/tmp/frontaliere-fuel-daily-undated-test', dataset: DATASET, today, history: [] })['/prezzi-benzina/oggi/'];
    expect(undatedDatasetPage).toContain('Data del prezzo iniziale: data non disponibile');

    const datedDataset = {
      ...DATASET,
      municipalities: DATASET.municipalities.map((municipality) => ({
        ...municipality,
        swiss: { ...municipality.swiss, nearbyStations: municipality.swiss.nearbyStations.map((station) => station.id === 'c1' ? { ...station, updatedAt: '2026-04-18T06:00:00.000Z', dieselUpdatedAt: '2026-04-19T06:00:00.000Z' } : station) },
      })),
    };
    const datedPages = generateFuelDailyPages({ rootDir: '/tmp/frontaliere-fuel-daily-dated-test', dataset: datedDataset, today, history: [] });
    expect(datedPages['/prezzi-benzina/oggi/']).toContain('Data del prezzo iniziale: 18.04.2026');
    expect(datedPages['/prezzi-diesel/oggi/']).toContain('Data del prezzo iniziale: 19.04.2026');
  });

  it('renders zone calculators from each zone sample with explicit CHF and known or unavailable dates', () => {
    const expectedBenzina = {
      chiasso: [1.795, 1.78],
      mendrisio: [1.81, 1.8],
      lugano: [1.85, 1.84],
      bellinzona: [1.84, 1.83],
      locarno: [1.88, 1.87],
    } as const;
    const readInitialValue = (html: string, field: string): number => {
      const fieldPattern = `data-fuel-trip-field=(?:"${field}"|'${field}'|${field})(?=\\s|>)`;
      const tag = html.match(new RegExp(`<input\\b(?=[^>]*${fieldPattern})[^>]*>`))?.[0];
      expect(tag, `missing ${field} input`).toBeTruthy();
      const value = tag?.match(/\bvalue=(?:"([^"]*)"|'([^']*)'|([^\s>]+))/);
      const parsed = Number(value?.[1] ?? value?.[2] ?? value?.[3]);
      expect(Number.isFinite(parsed), `${field} should have a finite price`).toBe(true);
      return parsed;
    };

    for (const zone of FUEL_ZONES) {
      const html = pages[buildFuelTodayPath('it', 'benzina', zone)];
      expect(html).toContain('data-fuel-trip-calculator');
      expect(html).toContain('data-currency=CHF');
      expect(readInitialValue(html, 'referencePrice')).toBeCloseTo(expectedBenzina[zone][0]);
      expect(readInitialValue(html, 'alternativePrice')).toBeCloseTo(expectedBenzina[zone][1]);
      expect(html).toContain('Data del prezzo iniziale: data non disponibile');
    }
  });

  it('keeps history-rich daily pages above the production text/HTML floor', async () => {
    const history = Array.from({ length: 180 }, (_, index) => {
      const date = new Date(today.getTime() - (179 - index) * 86_400_000);
      const zones = Object.fromEntries(FUEL_ZONES.map((zone, zoneIndex) => [
        zone,
        {
          benzina: 1.75 + zoneIndex * 0.01 + index * 0.0005,
          diesel: 1.9 + zoneIndex * 0.01 + index * 0.0005,
        },
      ]));
      return { date: date.toISOString().slice(0, 10), zones };
    });
    const historyPages = generateFuelDailyPages({
      rootDir: process.cwd(),
      dataset: DATASET,
      history,
      today,
    });
    const audit = createTextHtmlRatioAuditor({
      threshold: 10,
      featureFilter: 'fuel-daily',
      failOnOffenders: true,
    });

    for (const [path, html] of Object.entries(historyPages)) {
      audit.collect(`${process.cwd()}/dist${path}index.html`, html);
      expect(html, `${path} duplicated its chart series as a decorative area path`).not.toContain('class="s-cpa"');
    }

    const result = await audit.report();
    expect(result.extra.scannedByFeature['fuel-daily']).toBe(48);
    expect(result.offendersTotal, result.humanSummary).toBe(0);
    expect(result.passed, result.humanSummary).toBe(true);
  });

  it('every page sets self-referencing canonical', () => {
    for (const [path, html] of Object.entries(pages)) {
      expect(hasSelfCanonical(html, `https://frontaliereticino.ch${path}`), `${path} has no valid head canonical`).toBe(true);
      expect(html).toMatch(htmlTagWithAttrs('link', {
        rel: 'canonical',
        href: `https://frontaliereticino.ch${path}`,
      }));
    }
  });

  it('daily station anchors use only the post-gate emitted leaf inventory', () => {
    const kept = DATASET.municipalities[0].swiss!.nearbyStations![0];
    const filtered = DATASET.municipalities[0].swiss!.nearbyStations![1];
    const keptPath = buildFuelStationPath(
      'it',
      'benzina',
      'chiasso',
      buildStationSlug({ brand: kept.brand, name: kept.name, address: kept.address }),
    );
    const filteredPath = buildFuelStationPath(
      'it',
      'benzina',
      'chiasso',
      buildStationSlug({ brand: filtered.brand, name: filtered.name, address: filtered.address }),
    );
    const gatedPages = generateFuelDailyPages({
      rootDir: '/tmp/frontaliere-fuel-daily-emitted-inventory-test',
      dataset: DATASET,
      history: [],
      today,
      emittedStationPaths: new Set([keptPath]),
    });
    const html = gatedPages['/prezzi-benzina/oggi/'];
    expect(html).toContain(`href="${keptPath}"`);
    expect(html).not.toContain(`href="${filteredPath}"`);
  });

  it('every page has hreflang alternates for all 4 locales', () => {
    for (const html of Object.values(pages)) {
      expect(html).toMatch(htmlAttr('hreflang', 'it'));
      expect(html).toMatch(htmlAttr('hreflang', 'en'));
      expect(html).toMatch(htmlAttr('hreflang', 'de'));
      expect(html).toMatch(htmlAttr('hreflang', 'fr'));
    }
  });

  it('every page has parseable BreadcrumbList + FAQPage JSON-LD', () => {
    for (const [path, html] of Object.entries(pages)) {
      const ldBlocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
      expect(ldBlocks.length, `page ${path} has no JSON-LD blocks`).toBeGreaterThanOrEqual(2);
      const types = ldBlocks.map((m) => {
        const parsed = JSON.parse(m[1]);
        return parsed['@type'];
      });
      expect(types).toContain('BreadcrumbList');
      expect(types).toContain('WebPage');
      expect(types).toContain('FAQPage');
    }
  });

  it('breadcrumb targets use emitted fuel routes', () => {
    for (const [path, html] of Object.entries(pages)) {
      const targets = extractFuelBreadcrumbTargets(html);
      expect(targets.jsonLd, `page ${path} has no JSON-LD breadcrumbs`).not.toHaveLength(0);
      expect(targets.visible, `page ${path} has no visible breadcrumbs`).not.toHaveLength(0);
      for (const target of [...targets.jsonLd, ...targets.visible]) {
        if (/^\/(?:(?:en|de|fr)\/)?$/.test(target)) continue;
        expect(isFuelDailyPath(target), `${path} breadcrumb target ${target}`).toBe(true);
      }
    }
  });

  it('every page with a price emits Product JSON-LD with CHF', () => {
    for (const [path, html] of Object.entries(pages)) {
      if (!html.includes('"@type":"Product"')) continue;
      const match = html.match(/<script type="application\/ld\+json">({[^<]*"@type":"Product"[^<]*})<\/script>/);
      if (!match) continue;
      const parsed = JSON.parse(match[1]);
      expect(parsed.offers.priceCurrency, `page ${path}`).toBe('CHF');
      expect(typeof parsed.offers.price).toBe('string');
    }
  });

  it('fuel Product JSON-LD includes merchant listing support fields', () => {
    for (const [path, html] of Object.entries(pages)) {
      if (!html.includes('"@type":"Product"')) continue;
      const match = html.match(/<script type="application\/ld\+json">({[^<]*"@type":"Product"[^<]*})<\/script>/);
      if (!match) continue;
      const parsed = JSON.parse(match[1]);
      expect(Array.isArray(parsed.image) ? parsed.image.length : 0, `page ${path}`).toBeGreaterThan(0);
      expect(typeof parsed.description, `page ${path}`).toBe('string');
      expect(parsed.description.length, `page ${path}`).toBeGreaterThan(20);
      expect(parsed.brand?.name, `page ${path}`).toBeTruthy();
      expect(parsed.offers.hasMerchantReturnPolicy?.returnPolicyCategory, `page ${path}`).toBe(
        'https://schema.org/MerchantReturnNotPermitted',
      );
      expect(parsed.offers.shippingDetails?.shippingDestination?.addressCountry, `page ${path}`).toBe('CH');
      expect(parsed.offers.shippingDetails?.shippingRate?.currency, `page ${path}`).toBe('CHF');
    }
  });

  it('fuel Product JSON-LD omits self-serving aggregateRating and review (Google structured-data policy Dec 2024)', () => {
    for (const [path, html] of Object.entries(pages)) {
      if (!html.includes('"@type":"Product"')) continue;
      const match = html.match(/<script type="application\/ld\+json">({[^<]*"@type":"Product"[^<]*})<\/script>/);
      if (!match) continue;
      const parsed = JSON.parse(match[1]);
      expect(parsed.aggregateRating, `page ${path}`).toBeUndefined();
      expect(parsed.review, `page ${path}`).toBeUndefined();
      expect(html, `page ${path}`).toMatch(/Valutazione editoriale|Editorial assessment|Redaktionelle Bewertung|Évaluation éditoriale/);
    }
  });

  it('includes localized H1 and no dark: color classes', () => {
    const itRegional = pages['/prezzi-diesel/oggi/'];
    // People reach the regional pages asking for the price in SWITZERLAND today:
    // the word was lost from the title on 2 October 2026 and from the H1 on
    // 13 October, and the pages dropped out of those searches both times.
    const regional: Array<[string, RegExp, RegExp]> = [
      ['/prezzi-diesel/oggi/', /<title>Prezzo diesel in Svizzera oggi: Ticino [\d,]+ CHF\/l \(\d{2}\.\d{2}\.\d{4}\)<\/title>/, /<h1[^>]*>Prezzo diesel in Svizzera oggi — Ticino/],
      ['/prezzi-benzina/oggi/', /<title>Prezzo benzina in Svizzera oggi: Ticino [\d,]+ CHF\/l \(\d{2}\.\d{2}\.\d{4}\)<\/title>/, /<h1[^>]*>Prezzo benzina in Svizzera oggi — Ticino/],
      ['/en/diesel-price-switzerland/today/', /<title>Diesel price Switzerland today: Ticino [\d.]+ CHF\/l \(\d{2}\.\d{2}\.\d{4}\)<\/title>/, /<h1[^>]*>Diesel price in Switzerland today — Ticino/],
      ['/de/dieselpreis-schweiz/heute/', /<title>Dieselpreis Schweiz heute: Tessin [\d.]+ CHF\/l \(\d{2}\.\d{2}\.\d{4}\)<\/title>/, /<h1[^>]*>Dieselpreis Schweiz heute — Tessin/],
      ['/fr/prix-gasoil-suisse/aujourd-hui/', /<title>Prix gasoil Suisse aujourd(?:'|&#39;|&#x27;)hui : Tessin [\d,]+ CHF\/l \(\d{2}\.\d{2}\.\d{4}\)<\/title>/, /<h1[^>]*>Prix du gasoil en Suisse aujourd(?:'|&#39;|&#x27;)hui — Tessin/],
    ];
    for (const [path, title, h1] of regional) {
      expect(reportedPages[path], path).toMatch(title);
      expect(reportedPages[path], path).toMatch(h1);
    }
    expect(reportedPages['/prezzi-benzina/oggi/']).toContain('"name":"Prezzo benzina in Svizzera oggi — Ticino"');
    for (const [path, html] of [...Object.entries(pages), ...Object.entries(reportedPages)]) {
      const title = html.match(/<title>([^<]*)<\/title>/)![1].replace(/&#(?:39|x27);/g, "'");
      expect(title.length, `${path}: ${title}`).toBeLessThanOrEqual(66);
      expect(title, path).not.toMatch(/^(?:diesel|benzin)preis/);
    }
    for (const [path, html] of Object.entries(pages)) {
      if (path === '/prezzi-benzina/oggi/') continue;
      expect(html, `unexpected regional benzina title on ${path}`).not.toMatch(
        /<title>Prezzi benzina oggi in Ticino ·/i,
      );
    }
    for (const html of Object.values(pages)) {
      expect(html).not.toMatch(/\sdark:[a-z-]+/);
    }
  });

  it('uses fuel-specific H1/H2/H3 language on the Italian benzina zone page', () => {
    const bellinzona = reportedPages['/prezzi-benzina/bellinzona/oggi/'];
    expect(bellinzona).toMatch(/<h1[^>]*>.*Prezzo benzina oggi a Bellinzona: stazioni di servizio/);
    expect(bellinzona).toContain('Valutazione editoriale del prezzo della benzina a Bellinzona');
    expect(bellinzona).toContain('2 stazioni monitorate a Bellinzona');
    expect(bellinzona).toContain('Andamento storico del prezzo della benzina a Bellinzona');
    expect(bellinzona).toContain('Domande frequenti sul prezzo della benzina a Bellinzona');
    expect(bellinzona).toContain('Fonte e metodo del confronto sul prezzo della benzina');
    expect(bellinzona).toContain('Esempio di calcolo del pieno di benzina');
    expect(bellinzona).toContain('Altre zone: prezzi benzina e diesel');
  });

  it('labels its fill-up calculation as an example and uses the displayed price', () => {
    const italian = pages['/prezzi-benzina/chiasso/oggi/'];
    expect(italian).toContain('Ipotizzando un rifornimento di 50 litri');
    expect(italian).toContain('89.75 CHF');
    expect(italian).not.toContain('4 × 50 ×');
    expect(italian).not.toContain('circa 200 litri');

    const english = pages['/en/gasoline-price-switzerland/chiasso/today/'];
    expect(english).toContain('Assuming a 50-litre fill');
    expect(english).toContain('CHF 89.75');
    expect(english).not.toContain('4 × 50 ×');
    expect(english).not.toContain('about 200 litres');
  });

  it('uses linked ARIA tabs for the benzina and diesel history charts', () => {
    const ranges = ['1M', '3M', '6M', '1Y', '5Y'];
    for (const path of ['/prezzi-benzina/oggi/', '/prezzi-diesel/oggi/']) {
      const html = pages[path];
      const tablist = html.match(/<div\b[^>]*class=(?:"s-fhc-r"|s-fhc-r)[^>]*role=(?:"tablist"|tablist)[^>]*>([\s\S]*?)<\/div>/);
      expect(tablist, `missing fuel history tablist on ${path}`).toBeTruthy();
      const tabMarkup = tablist?.[1] ?? '';
      const tabs = [...tabMarkup.matchAll(/<button\b([^>]*)>/g)].map((match) => match[1]);
      expect(tabs, `tab count on ${path}`).toHaveLength(ranges.length);

      const attr = (markup: string, name: string): string => {
        const match = markup.match(new RegExp(`${name}=(?:"([^"]*)"|([^\\s>]+))`));
        return match?.[1] ?? match?.[2] ?? '';
      };

      const selectedRanges: string[] = [];
      for (const [index, attrs] of tabs.entries()) {
        const range = attr(attrs, 'data-range-btn');
        expect(range, `${path} tab ${index} range`).toBe(ranges[index]);
        expect(attr(attrs, 'role'), `${path} tab ${range} role`).toBe('tab');
        const tabId = attr(attrs, 'id');
        const panelId = attr(attrs, 'aria-controls');
        expect(tabId, `${path} tab ${range} id`).toBeTruthy();
        expect(panelId, `${path} tab ${range} panel relation`).toBeTruthy();
        expect(attrs, `${path} tab ${range} must not use aria-pressed`).not.toMatch(
          /\baria-pressed=/,
        );
        if (attr(attrs, 'aria-selected') === 'true') selectedRanges.push(range);

        const panel = html.match(new RegExp(`<div data-range-content=(?:"${range}"|${range})([^>]*)>`));
        expect(panel, `${path} panel for ${range}`).toBeTruthy();
        const panelAttrs = panel?.[1] ?? '';
        expect(attr(panelAttrs, 'id'), `${path} panel ${range} id`).toBe(panelId);
        expect(attr(panelAttrs, 'role'), `${path} panel ${range} role`).toBe('tabpanel');
        expect(attr(panelAttrs, 'aria-labelledby'), `${path} panel ${range} relation`).toBe(tabId);
        expect(attr(panelAttrs, 'tabindex'), `${path} panel ${range} keyboard target`).toBe('0');
      }
      expect(selectedRanges, `selected tab on ${path}`).toEqual(['6M']);
    }
  });

  it('locale coverage — exactly 4 locales × 2 fuels × 6 combos', () => {
    const byLocale: Record<string, number> = { it: 0, en: 0, de: 0, fr: 0 };
    for (const path of Object.keys(pages)) {
      if (path.startsWith('/en/')) byLocale.en++;
      else if (path.startsWith('/de/')) byLocale.de++;
      else if (path.startsWith('/fr/')) byLocale.fr++;
      else byLocale.it++;
    }
    for (const loc of ['it', 'en', 'de', 'fr']) {
      expect(byLocale[loc]).toBe(12); // 2 fuels × (1 regional + 5 zones)
    }
  });
});

describe('fuel-daily page generation — diesel data sourcing (F6 real diesel)', () => {
  const today = new Date('2026-04-20T06:00:00.000Z');

  it('links only to fuel-specific detail contexts and keeps collision suffixes', () => {
    const sharedIdentity = {
      name: 'ECSA Chiasso',
      brand: 'ECSA',
      address: 'Via Chiasso 1, 6830 Chiasso',
      sp95PriceChf: 1.8,
    };
    const collisionA = {
      id: 'shell-a',
      name: 'Shell Chiasso A',
      brand: 'SHELL',
      address: 'Autostrada A2, 6830 Chiasso',
      sp95PriceChf: 1.81,
      dieselPriceChf: 2.01,
      dieselSource: 'api' as const,
    };
    const collisionB = {
      ...collisionA,
      id: 'shell-b',
      name: 'Shell Chiasso B',
      dieselPriceChf: 2.02,
    };
    const pages = generateFuelDailyPages({
      rootDir: '/tmp/frontaliere-fuel-link-contexts-test',
      dataset: {
        municipalities: [{
          swiss: {
            nearbyStations: [
              { id: 'ecsa-inventory', ...sharedIdentity },
              {
                id: 'ecsa-diesel',
                ...sharedIdentity,
                dieselPriceChf: 2.2,
                dieselSource: 'api' as const,
              },
              collisionA,
              collisionB,
            ],
          },
        }],
      },
      history: [],
      today,
    });
    const html = pages['/prezzi-diesel/chiasso/oggi/'];
    const ecsaPath = buildFuelStationPath('it', 'diesel', 'chiasso', buildStationSlug(sharedIdentity));
    const shellBaseSlug = buildStationSlug(collisionA);

    // The first ECSA identity wins detail-page deduplication and has no
    // diesel price, so the later diesel row must not create a bridge link.
    expect(html).not.toContain(`href="${ecsaPath}"`);
    // Two real detail contexts share a base slug; the second card must use the
    // collision-safe `-2` context slug rather than linking both cards to one page.
    expect(html).toContain(`href="${buildFuelStationPath('it', 'diesel', 'chiasso', shellBaseSlug)}"`);
    expect(html).toContain(`href="${buildFuelStationPath('it', 'diesel', 'chiasso', `${shellBaseSlug}-2`)}"`);
  });

  it('uses real per-station dieselPriceChf when available (not SP95+offset)', () => {
    // Isolated dataset: single Chiasso station with a non-derivable diesel
    // price. If the plugin derived diesel from SP95+0.08 we'd get 2.000 — the
    // real value is 2.123, which the rendered price must reflect.
    const isolated = {
      generatedAt: '2026-04-20T06:00:00.000Z',
      municipalities: [
        {
          municipality: 'Test',
          province: 'CO',
          swiss: {
            nearbyStations: [
              { id: 'real-1', name: 'Real Diesel Station', brand: 'TEST', address: 'Via Test 1, 6830 Chiasso', sp95PriceChf: 1.92, dieselPriceChf: 2.123, dieselSource: 'api' as const },
            ],
          },
        },
      ],
    };
    const pages = generateFuelDailyPages({ rootDir: '/tmp/frontaliere-fuel-diesel-test', dataset: isolated, history: [], today });
    const chiassoDiesel = pages['/prezzi-diesel/chiasso/oggi/'];
    // Real diesel average = 2.123. SP95+offset would be 2.000.
    expect(chiassoDiesel).toContain('2,123');
    expect(chiassoDiesel).not.toContain('2,000 CHF');
  });

  it('does not publish an inferred current diesel price when dieselPriceChf is missing', () => {
    const isolated = {
      generatedAt: '2026-04-20T06:00:00.000Z',
      municipalities: [
        {
          municipality: 'Test',
          province: 'CO',
          swiss: {
            nearbyStations: [
              { id: 'fallback-1', name: 'Legacy Station', brand: 'TEST', address: 'Via Test 1, 6600 Locarno', sp95PriceChf: 1.90 },
            ],
          },
        },
      ],
    };
    const pages = generateFuelDailyPages({ rootDir: '/tmp/frontaliere-fuel-diesel-fallback', dataset: isolated, history: [], today });
    const locarnoDiesel = pages['/prezzi-diesel/locarno/oggi/'];
    // No source diesel price: the page must not advertise the old 1.90 + 0.08 estimate.
    expect(locarnoDiesel).not.toContain('1,980');
  });

  it('benzina price is unaffected by dieselPriceChf absence', () => {
    const isolated = {
      generatedAt: '2026-04-20T06:00:00.000Z',
      municipalities: [
        {
          municipality: 'Test',
          province: 'CO',
          swiss: {
            nearbyStations: [
              { id: 'b1', name: 'Benzina Only', brand: 'TEST', address: 'Via Test 1, 6830 Chiasso', sp95PriceChf: 1.777 },
            ],
          },
        },
      ],
    };
    const pages = generateFuelDailyPages({ rootDir: '/tmp/frontaliere-fuel-benzina-test', dataset: isolated, history: [], today });
    const chiassoBenzina = pages['/prezzi-benzina/chiasso/oggi/'];
    expect(chiassoBenzina).toContain('1,777');
  });
});

describe('fuel-daily page generation — unchanged-delta UX', () => {
  const today = new Date('2026-04-20T06:00:00.000Z');
  // Single Chiasso benzina station at 1.800; yesterday's snapshot carries the
  // same 1.800 → delta is exactly 0. The page must render an explicit
  // "unchanged" word, NOT "0,000 CHF" (which reads as missing data).
  const isolated = {
    generatedAt: '2026-04-20T06:00:00.000Z',
    municipalities: [
      {
        municipality: 'Test',
        province: 'CO',
        swiss: {
          nearbyStations: [
            { id: 'u1', name: 'Stable Station', brand: 'TEST', address: 'Via Test 1, 6830 Chiasso', sp95PriceChf: 1.8 },
          ],
        },
      },
    ],
  };
  const history = [
    { date: '2026-04-19', zones: { chiasso: { benzina: 1.8 } }, regional: {}, stations: { 'test-via-test': { benzina: 1.8 } } },
  ];

  it('IT: zero delta reads grammatically across tile, tagline and paragraph', () => {
    // @ts-expect-error partial HistorySnapshot shape (single zone) acceptable for this test
    const pages = generateFuelDailyPages({ rootDir: '/tmp/frontaliere-fuel-unchanged-it', dataset: isolated, history, today });
    const html = pages['/prezzi-benzina/chiasso/oggi/'];
    // Both the compact tagline and the full sentence distinguish zero from missing data.
    expect(html).toContain('stabile vs ieri');
    expect(html).toContain('Il delta rispetto a ieri è stabile');
    // no misleading "0,000 CHF" and no broken "è di stabile" grammar
    expect(html).not.toContain('0,000 CHF rispetto a ieri');
    expect(html).not.toContain('è di stabile');
  });

  it('EN: zero delta reads grammatically across tagline and paragraph', () => {
    // @ts-expect-error partial HistorySnapshot shape (single zone) acceptable for this test
    const pages = generateFuelDailyPages({ rootDir: '/tmp/frontaliere-fuel-unchanged-en', dataset: isolated, history, today });
    const html = pages['/en/gasoline-price-switzerland/chiasso/today/'];
    expect(html).toContain('unchanged vs yesterday');
    expect(html).toContain('The day-over-day delta is unchanged');
    expect(html).not.toContain('0.000 CHF compared to yesterday');
  });

  it('DE: zero delta uses "ist unverändert", never the broken "beträgt unverändert"', () => {
    // @ts-expect-error partial HistorySnapshot shape (single zone) acceptable for this test
    const pages = generateFuelDailyPages({ rootDir: '/tmp/frontaliere-fuel-unchanged-de', dataset: isolated, history, today });
    const html = pages['/de/benzinpreis-schweiz/chiasso/heute/'];
    expect(html).toContain('Die Tagesveränderung ist unverändert');
    expect(html).toContain('unverändert vs gestern');
    expect(html).not.toContain('beträgt unverändert');
  });

  it('FR: zero delta uses "est stable", never the broken "est de stable"', () => {
    // @ts-expect-error partial HistorySnapshot shape (single zone) acceptable for this test
    const pages = generateFuelDailyPages({ rootDir: '/tmp/frontaliere-fuel-unchanged-fr', dataset: isolated, history, today });
    const html = pages['/fr/prix-essence-suisse/chiasso/aujourd-hui/'];
    expect(html).toContain('La variation par rapport à hier est stable');
    expect(html).toContain('stable vs hier');
    expect(html).not.toContain('est de stable');
  });
});


describe('fuel-daily page generation — observation date', () => {
  // The renderer's clock is explicit; advancing a build cannot refresh this sample.
  const observedAt = new Date('2026-04-20T06:00:00.000Z');
  const day = 24 * 60 * 60 * 1000;
  const buildAt = new Date(observedAt.getTime() + 3 * day);
  const snapshotDate = new Date(observedAt.getTime() - day).toISOString().slice(0, 10);
  const dataset = {
    generatedAt: buildAt.toISOString(),
    municipalities: [{
      swiss: { nearbyStations: [{
        id: 'dated', name: 'Dated Station', brand: 'TEST', address: 'Via Test 1, 6830 Chiasso',
        sp95PriceChf: 1.8, observedAt: observedAt.toISOString(),
      }] },
    }],
  };
  const history = [{
    date: snapshotDate,
    zones: { chiasso: { benzina: 1.8 }, mendrisio: undefined, lugano: undefined, bellinzona: undefined, locarno: undefined },
    regional: { benzina: 1.8 },
  }];
  const pages = generateFuelDailyPages({ rootDir: '/tmp/frontaliere-fuel-dated', dataset, history, today: buildAt });

  it('keeps the acquisition date in metadata, charts and daily comparisons after a rebuild', () => {
    for (const [locale, path] of [
      ['it', '/prezzi-benzina/chiasso/oggi/'],
      ['en', '/en/gasoline-price-switzerland/chiasso/today/'],
      ['de', '/de/benzinpreis-schweiz/chiasso/heute/'],
      ['fr', '/fr/prix-essence-suisse/chiasso/aujourd-hui/'],
    ]) {
      const html = pages[path];
      const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
        .map((match) => JSON.parse(match[1])).find((entry) => entry['@type'] === 'WebPage');
      expect(ld?.dateModified, locale).toBe(observedAt.toISOString());
      expect(html.match(/<title>([^<]+)<\/title>/)?.[1], locale).toContain('20.04.2026');
      expect(html.match(/<h1[^>]*>([^<]+)<\/h1>/)?.[1], locale).not.toMatch(/oggi|today|heute|aujourd/);
      expect(html, locale).toContain('vs 19.04.2026');
      expect(html, locale).not.toMatch(/stabile vs ieri|unchanged vs yesterday|unverändert vs gestern|stable vs hier/);
      expect(html, locale).not.toContain('Pagina generata');
      expect(html, locale).not.toContain('Page generated');
      expect(html, locale).not.toContain('Seite erstellt');
      expect(html, locale).not.toContain('Page générée');
      // History must not fabricate a point for the later build date.
      const emittedDates = [...html.matchAll(/<td\b[^>]*>(\d{4}-\d{2}-\d{2})<\/td>/g)].map((match) => match[1]);
      expect(emittedDates, locale).toContain(observedAt.toISOString().slice(0, 10));
      expect(emittedDates, locale).not.toContain(buildAt.toISOString().slice(0, 10));
    }
    expect(pages['/prezzi-benzina/chiasso/oggi/']).toContain('Dato non recente');
  });

  it('keeps the refuelling advice dated or explicitly non-current in every locale', () => {
    const expectedDatedAdvice = {
      it: 'confronta il prezzo rilevato il 20.04.2026',
      en: 'compare the price observed on 20.04.2026',
      de: 'den am 20.04.2026 erhobenen Preis',
      fr: 'comparez le prix relevé le 20.04.2026',
    } as const;
    const stalePaths = {
      it: '/prezzi-benzina/chiasso/oggi/',
      en: '/en/gasoline-price-switzerland/chiasso/today/',
      de: '/de/benzinpreis-schweiz/chiasso/heute/',
      fr: '/fr/prix-essence-suisse/chiasso/aujourd-hui/',
    } as const;
    const currentClaims = /oggi|today|heute|prix du jour/i;

    for (const locale of Object.keys(stalePaths) as Array<keyof typeof stalePaths>) {
      const html = pages[stalePaths[locale]];
      const descriptionMeta = html.match(/<meta\b(?=[^>]*\bname=(?:["']description["']|description)(?:\s|>))[^>]*>/i)?.[0];
      expect(html, locale).toContain(expectedDatedAdvice[locale]);
      expect(html.match(/<title>([^<]+)<\/title>/)?.[1], locale).not.toMatch(currentClaims);
      expect(descriptionMeta, locale).toBeDefined();
      expect(descriptionMeta, locale).not.toMatch(currentClaims);
    }

    const missingDateDataset = {
      ...dataset,
      generatedAt: undefined,
      municipalities: [{
        swiss: { nearbyStations: [{
          id: 'undated', name: 'Undated Station', brand: 'TEST', address: 'Via Test 1, 6830 Chiasso', sp95PriceChf: 1.8,
        }] },
      }],
    };
    const missingDatePages = generateFuelDailyPages({
      rootDir: '/tmp/frontaliere-fuel-missing-date',
      dataset: missingDateDataset,
      history: [],
      today: observedAt,
    });
    const expectedUndatedAdvice = {
      it: "confronta l'ultima rilevazione disponibile",
      en: 'compare the latest available observation',
      de: 'die letzte verfügbare Erhebung',
      fr: 'comparez le prix du dernier relevé disponible',
    } as const;

    for (const locale of Object.keys(stalePaths) as Array<keyof typeof stalePaths>) {
      const html = missingDatePages[stalePaths[locale]];
      const descriptionMeta = html.match(/<meta\b(?=[^>]*\bname=(?:["']description["']|description)(?:\s|>))[^>]*>/i)?.[0];
      expect(html, locale).toContain(expectedUndatedAdvice[locale]);
      expect(html.match(/<title>([^<]+)<\/title>/)?.[1], locale).not.toMatch(currentClaims);
      expect(descriptionMeta, locale).toBeDefined();
      expect(descriptionMeta, locale).not.toMatch(currentClaims);
    }
  });

  it('does not turn an absent snapshot into an unchanged price', () => {
    const withoutHistory = generateFuelDailyPages({ rootDir: '/tmp/frontaliere-fuel-no-snapshot', dataset, history: [], today: observedAt });
    const html = withoutHistory['/prezzi-benzina/chiasso/oggi/'];
    expect(html).toContain('servono i prezzi delle stesse stazioni nei due giorni');
    expect(html).not.toContain('Il delta rispetto a ieri è stabile');
    expect(html).not.toContain('stabile vs ieri');
  });
});

describe('regional fuel pages — Swiss comparison', () => {
  const now = new Date();
  const observedAt = new Date(now.getTime() - 3 * 86400000).toISOString();
  const source = 'tcs-benzinpreis-cloud-function';
  const station = {
    id: 'ticino', name: 'Test Lugano', address: 'Via Test 1, 6900 Lugano', source, observedAt,
    priceStatus: { sp95: 'available', diesel: 'available' },
    sp95PriceChf: 1.80, dieselPriceChf: 2.10, dieselSource: 'api' as const,
  };
  const swiss = {
    scope: 'national', country: 'CH',
    observedAt, source: { sourceId: source, timestampKind: 'retrieved-snapshot', observedAt },
    stations: [
      station,
      { ...station, id: 'bern', address: 'Test 1, 3000 Bern', sp95PriceChf: 2.00, dieselPriceChf: 2.30 },
      { ...station, id: 'estimated', address: 'Test 2, 3000 Bern', sp95PriceChf: null, dieselPriceChf: 3.00, dieselSource: 'derived' as const },
      { ...station, id: 'older', observedAt: new Date(now.getTime() - 5 * 86400000).toISOString(), sp95PriceChf: 3, dieselPriceChf: 3 },
      { ...station, id: 'missing', priceStatus: { sp95: 'unavailable', diesel: 'unavailable' } },
      { ...station, id: 'inventory', source: 'openstreetmap-amenity-fuel' },
    ],
  };
  const pages = (national?: typeof swiss) => generateFuelDailyPages({
    rootDir: '/tmp/frontaliere-fuel-comparison-test', dataset: { ...DATASET, national }, today: now,
  });

  it('presents the dated national sample separately from the regional prices in all locales', () => {
    const html = pages(swiss);
    const date = new Intl.DateTimeFormat('de-CH', { timeZone: 'Europe/Zurich', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(observedAt));
    for (const locale of FUEL_DAILY_LOCALES) {
      for (const fuel of FUEL_TYPES) {
        const page = html[buildFuelTodayPath(locale, fuel)];
        const comparison = page.match(/<section aria-labelledby=fuelSwissComparison\b[\s\S]*?<\/section>/)?.[0];
        expect(comparison).toBeTruthy();
        expect(comparison).toContain(date);
        expect(comparison).toMatch(fuel === 'diesel' ? /2[.,]200 CHF\/l/ : /1[.,]900 CHF\/l/);
        expect(comparison).toContain(buildFuelIndexPath(locale, fuel, 'swissStations'));
        expect(page.indexOf('fuelSwissComparison')).toBeLessThan(page.indexOf('id=stations'));
        expect(html[buildFuelTodayPath(locale, fuel, 'lugano')]).not.toContain('fuelSwissComparison');
      }
    }
    expect(html[buildFuelTodayPath('it', 'diesel')]).toContain('Prezzo del gasolio (diesel) in Svizzera');
  });

  it('withholds national price claims for legacy, foreign, unknown and undated source coverage', () => {
    for (const national of [undefined, { ...swiss, country: 'IT' }, { ...swiss, scope: 'border' },
      { ...swiss, source: { ...swiss.source, observedAt: 'unknown' } }, { ...swiss, stations: [] }]) {
      expect(pages(national)[buildFuelTodayPath('it', 'diesel')]).not.toContain('fuelSwissComparison');
    }
  });
});

describe('fuel-daily page generation — dated EUR equivalent', () => {
  const today = new Date('2026-04-20T06:00:00.000Z');
  const ecbSourceUrl = 'https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html';
  const dataset = {
    ...DATASET,
    sources: {
      exchangeRate: {
        provider: 'ECB',
        sourceUrl: ecbSourceUrl,
        rateDate: '2026-04-17',
        chfPerEur: 0.95,
        eurPerChf: 1 / 0.95,
      },
    },
  };
  const pages = generateFuelDailyPages({ rootDir: '/tmp/frontaliere-fuel-eur-test', dataset, history: [], today });

  it('shows the CHF-to-EUR equivalent with the dated ECB source on existing URLs in every locale', () => {
    for (const [locale, path, rate] of [
      ['it', '/prezzi-benzina/oggi/', '0,9500'],
      ['en', '/en/gasoline-price-switzerland/today/', '0.9500'],
      ['de', '/de/benzinpreis-schweiz/heute/', '0.9500'],
      ['fr', '/fr/prix-essence-suisse/aujourd-hui/', '0,9500'],
    ]) {
      const html = pages[path];
      expect(html, locale).toMatch(htmlAttr('id', 'fuelEuroEquivalent'));
      expect(html, locale).toMatch(htmlAttr('id', 'fuelEuroContext'));
      expect(html, locale).toContain('17.04.2026');
      expect(html, locale).toContain(ecbSourceUrl);
      expect(html, locale).toContain(rate);
      const descriptionTag = (html.match(/<meta\b[^>]*>/gi) ?? [])
        .find(tag => /\sname=(?:"description"|'description'|description)(?=[\s>])/i.test(tag));
      expect(descriptionTag, locale).toBeDefined();
      const descriptionContent = descriptionTag?.match(/\scontent=(?:"([^"]*)"|'([^']*)'|([^\s>]+))(?=[\s>])/i);
      expect(descriptionContent?.slice(1).find(value => value !== undefined), locale).toMatch(/EUR\/l/i);
    }

    // The regional SP95 fixture averages CHF 1.835/l; at 1 EUR = CHF 0.95,
    // the reciprocal conversion rounds to EUR 1.932/l.
    expect(pages['/prezzi-benzina/oggi/']).toContain('≈ 1,932 EUR/l');
  });

  it('hides the conversion when the ECB observation date is invalid', () => {
    const invalidDataset = {
      ...dataset,
      sources: { exchangeRate: { ...dataset.sources.exchangeRate, rateDate: '2026-02-30' } },
    };
    const invalidPages = generateFuelDailyPages({ rootDir: '/tmp/frontaliere-fuel-eur-invalid-date-test', dataset: invalidDataset, history: [], today });
    const html = invalidPages['/prezzi-benzina/oggi/'];

    expect(html).not.toMatch(htmlAttr('id', 'fuelEuroEquivalent'));
    expect(html).not.toMatch(htmlAttr('id', 'fuelEuroContext'));
  });

  it('keeps the existing CHF-only output when exchange-rate metadata is absent', () => {
    const withoutRatePages = generateFuelDailyPages({
      rootDir: '/tmp/frontaliere-fuel-eur-no-rate-test',
      dataset: DATASET,
      history: [],
      today,
    });
    const html = withoutRatePages['/prezzi-diesel/oggi/'];

    expect(html).not.toMatch(htmlAttr('id', 'fuelEuroEquivalent'));
    expect(html).not.toMatch(htmlAttr('id', 'fuelEuroContext'));
  });
});

describe('fuel-daily archive generation', () => {
  it('links every emitted archive month from its matching daily page', () => {
    const today = new Date('2026-10-14T06:00:00.000Z');
    const months = ['2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09'];
    const archivePaths = FUEL_DAILY_LOCALES.flatMap((locale) =>
      FUEL_TYPES.flatMap((fuel) =>
        FUEL_ZONES.flatMap((zone) => months.map((month) => buildFuelArchivePath(locale, fuel, zone, month))),
      ),
    );
    const pages = generateFuelDailyPages({
      rootDir: '/tmp/frontaliere-fuel-archive-navigation-test',
      dataset: DATASET,
      history: [],
      archivePaths,
      today,
    });

    for (const locale of FUEL_DAILY_LOCALES) {
      for (const fuel of FUEL_TYPES) {
        const regionalPage = pages[buildFuelTodayPath(locale, fuel)]!;
        for (const zone of FUEL_ZONES) {
          const dailyPage = pages[buildFuelTodayPath(locale, fuel, zone)]!;
          for (const month of months) {
            const archivePath = buildFuelArchivePath(locale, fuel, zone, month);
            expect(dailyPage, `${locale}/${fuel}/${zone} should link ${month}`).toContain(`href="${archivePath}"`);
            expect(regionalPage, `${locale}/${fuel} should link ${zone}/${month}`).toContain(`href="${archivePath}"`);
          }
        }
      }
    }
  });

  it('generates archives only for past months', () => {
    const today = new Date('2026-04-20T06:00:00.000Z');
    const history = [
      { date: '2026-03-01', zones: {}, regional: {} },
      { date: '2026-03-15', zones: {}, regional: {} },
      { date: '2026-04-01', zones: {}, regional: {} }, // current month — skipped
    ];
    // @ts-expect-error partial HistorySnapshot shape acceptable for this test
    const archives = generateFuelArchivePages({ history, today });
    for (const path of Object.keys(archives)) {
      expect(path.includes('2026-04')).toBe(false);
    }
    expect(Object.keys(archives).length).toBeGreaterThan(0);
  });

  it('archive breadcrumb targets use emitted fuel routes', () => {
    const archiveSnapshot = {
      date: '2026-03-15',
      zones: Object.fromEntries(FUEL_ZONES.map((zone) => [zone, { benzina: 1.8, diesel: 1.9 }])),
      regional: { benzina: 1.8, diesel: 1.9 },
    } as Parameters<typeof generateFuelArchivePages>[0]['history'][number];
    const archives = generateFuelArchivePages({
      history: [archiveSnapshot],
      today: new Date('2026-04-20T06:00:00.000Z'),
    });

    for (const [path, html] of Object.entries(archives)) {
      const targets = extractFuelBreadcrumbTargets(html);
      expect(targets.jsonLd, `page ${path} has no JSON-LD breadcrumbs`).not.toHaveLength(0);
      for (const target of targets.jsonLd) {
        if (/^\/(?:(?:en|de|fr)\/)?$/.test(target)) continue;
        expect(isFuelDailyPath(target), `${path} breadcrumb target ${target}`).toBe(true);
      }
    }
  });

  it('returns empty object when history is empty', () => {
    const archives = generateFuelArchivePages({ history: [], today: new Date('2026-04-20') });
    expect(archives).toEqual({});
  });

  it('links durable indexable archives even when their snapshots are outside daily history', () => {
    const today = new Date('2026-10-20T06:00:00.000Z');
    const archiveSnapshot = {
      date: '2026-03-15',
      diesel: { source: 'api' as const },
      zones: Object.fromEntries(FUEL_ZONES.map((zone) => [zone, { benzina: 1.8, diesel: 1.9 }])),
      regional: { benzina: 1.8, diesel: 1.9 },
    } as Parameters<typeof generateFuelArchivePages>[0]['history'][number];
    const archives = generateFuelArchivePages({ history: [archiveSnapshot], today });
    const archivePaths = Object.entries(archives)
      .filter(([, html]) => htmlHasIndexableRobots(html) && countHtmlBodyWords(html) >= MIN_INDEXABLE_WORDS)
      .map(([path]) => path);
    const dailyPages = generateFuelDailyPages({
      rootDir: '/tmp/frontaliere-durable-fuel-archives',
      dataset: DATASET,
      history: [],
      archivePaths,
      today,
    });

    let linkedArchives = 0;
    for (const locale of FUEL_DAILY_LOCALES) {
      for (const fuel of FUEL_TYPES) {
        for (const zone of FUEL_ZONES) {
          const archivePath = buildFuelArchivePath(locale, fuel, zone, '2026-03');
          if (!archivePaths.includes(archivePath)) continue;
          const dailyPath = buildFuelTodayPath(locale, fuel, zone);
          expect(dailyPages[dailyPath], `${dailyPath} should link ${archivePath}`).toContain(`href="${archivePath}"`);
          linkedArchives++;
        }
      }
    }
    expect(linkedArchives).toBe(archivePaths.length);
  });
});


describe('fuel observation civil day and UTC history', () => {
  it('shows the Swiss collection day while retaining the original UTC series keys', () => {
    const observedAt = new Date('2026-09-30T22:30:00.000Z');
    const today = new Date(observedAt.getTime() + 9.5 * 60 * 60 * 1000);
    const history = [{ date: '2026-09-29', zones: { chiasso: { benzina: 1.8 }, mendrisio: undefined, lugano: undefined, bellinzona: undefined, locarno: undefined }, regional: { benzina: 1.8 } }];
    const dataset = { municipalities: [{ swiss: { nearbyStations: [{ name: 'Night sample', brand: 'TEST', address: 'Via Test 1, 6830 Chiasso', sp95PriceChf: 1.8, updatedAt: observedAt.toISOString() }] } }] };
    const html = generateFuelDailyPages({ rootDir: '/tmp/fuel-civil-day-test', dataset, history, today })['/prezzi-benzina/chiasso/oggi/'];
    expect(html.match(/<title>([^<]+)<\/title>/)?.[1]).toContain('(01.10.2026)');
    expect(html.match(/<h1[^>]*>([^<]+)<\/h1>/)?.[1]).toContain('oggi a Chiasso');
    expect(html).toContain('vs 29.09.2026');
    expect(html).not.toContain('stabile vs ieri');
    expect(html).toContain(`"dateModified":"${observedAt.toISOString()}"`);
    const dates = [...html.matchAll(/<td\b[^>]*>(\d{4}-\d{2}-\d{2})<\/td>/g)].map((match) => match[1]);
    expect(dates).toContain(observedAt.toISOString().slice(0, 10));
    expect(dates).not.toContain(today.toISOString().slice(0, 10));
  });
});

describe('regional fuel pages answer "price in Switzerland today"', () => {
  const source = 'tcs-benzinpreis-cloud-function';
  const pagesAt = (hours: number, ticino = true) => {
    const observedAt = new Date('2026-12-22T14:31:00.000Z');
    const national = {
      country: 'CH', scope: 'national', observedAt: observedAt.toISOString(),
      source: { sourceId: source, timestampKind: 'retrieved-snapshot', observedAt: observedAt.toISOString() },
      stations: (ticino ? [1.6, 1.7] : [1.6]).map((price, index) => ({
        id: `ch-${index}`, name: `CH ${index}`, canton: index ? 'TI' : 'ZH',
        address: index ? 'Via Pioda 2, 6900 Lugano' : 'Bahnhofstrasse 1, 8001 Zürich', source, observedAt: observedAt.toISOString(),
        sp95PriceChf: price, dieselPriceChf: price + 0.3, priceStatus: { sp95: 'available', diesel: 'available' },
        // TCS dates are read for Ticino only.
        ...(index ? { updatedAt: observedAt.toISOString(), dieselUpdatedAt: observedAt.toISOString() } : {}),
      })),
    };
    return generateFuelDailyPages({
      rootDir: '/tmp/frontaliere-fuel-switzerland-today',
      dataset: { ...DATASET, generatedAt: observedAt.toISOString(), national } as never,
      history: [],
      today: new Date(observedAt.getTime() + hours * 3_600_000),
    });
  };
  const head = (html: string) => ({
    title: html.match(/<title>([^<]*)<\/title>/)![1],
    h1: html.match(/<h1[^>]*>([^<]*)<\/h1>/)![1],
    description: html.match(/<meta\s+name=["']?description["']?\s+content="([^"]*)"/)![1],
  });

  it('keeps the question and the dated price on a sample taken yesterday', () => {
    const { title, h1, description } = head(pagesAt(20)['/prezzi-benzina/oggi/']);
    expect(title).toBe('Prezzo benzina in Svizzera oggi: Ticino 1,700 CHF/l (22.12.2026)');
    expect(h1).toBe('Prezzo benzina in Svizzera oggi — Ticino');
    expect(description).toMatch(/^Prezzo benzina in Svizzera oggi: media 1,650 CHF\/l; in Ticino 1,700 CHF\/l/);
    expect(description.length).toBeLessThanOrEqual(160);
  });

  it('never prints an empty price when no Ticino station has one', () => {
    const { title, description } = head(pagesAt(20, false)['/prezzi-benzina/oggi/']);
    expect(title).toMatch(/^Prezzo benzina in Svizzera: 1,600 CHF\/l \(letto il 22\.12\.2026\)/);
    expect(description).toMatch(/^Prezzo benzina in Svizzera: media 1,600 CHF\/l\. Prezzi TCS letti da noi: 22.12.2026/);
  });

  it('drops "today" once the sample is older than 48 hours', () => {
    for (const path of ['/prezzi-benzina/oggi/', '/en/gasoline-price-switzerland/today/', '/de/benzinpreis-schweiz/heute/', '/fr/prix-essence-suisse/aujourd-hui/']) {
      const { title, h1, description } = head(pagesAt(60)[path]);
      for (const text of [title, h1, description]) expect(text, path).not.toMatch(/oggi|today|heute|aujourd/i);
      expect(title, path).toMatch(/Svizzera|Switzerland|Schweiz|Suisse/);
      expect(title, path).toContain('(22.12.2026)');
    }
  });
});
