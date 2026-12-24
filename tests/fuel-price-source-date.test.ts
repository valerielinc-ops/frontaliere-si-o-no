/**
 * The date of a Swiss fuel price is the day it was reported to TCS, not the
 * day we read it.
 *
 * Measured on 2026-12-23: the pages printed the reading time on every price
 * («oggi», 23.12.2026) while in Mendrisio the newest one had been reported 78
 * hours earlier; 24 Ticino stations out of 110 had lost their page because
 * nobody had reported a price for about two weeks.
 * All dates are relative to the test clock.
 */
import { describe, expect, it } from 'vitest';
import {
  applySwissPriceDates,
  fetchSwissPriceDates,
  fetchSwissStations,
  selectSwissPriceDateStations,
} from '../scripts/generate-fuel-prices-dataset.mjs';
import { dedupStations } from '../scripts/lib/fuel-station-dedup.mjs';
import { evaluateFuelFreshness, unchangedPriceHours } from '../scripts/check-fuel-freshness.mjs';
import { formatFuelDay, fuelObservation, fuelPriceDate, isFuelPriceStale, swissIsoDay } from '../build-plugins/shared/fuelObservation';
import {
  collectSwissStationContexts,
  generateFuelDailyPages,
  generateFuelStationPages,
} from '../build-plugins/fuelDailyPagesPlugin';
import { buildFuelIndexPath, generateFuelIndexPages, titleFor } from '../build-plugins/fuelStationIndexPages';
import { buildFuelStationPath, buildFuelTodayPath } from '../build-plugins/fuelDailyData';

const ROOT_DIR = '/tmp/frontaliere-fuel-source-date-test';
const NOW = new Date();
const hoursAgo = (n: number) => new Date(NOW.getTime() - n * 3_600_000).toISOString();
const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const text = (html: string) => html
  .replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ')
  .replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
const titleOf = (html: string) => html.match(/<title>([^<]*)<\/title>/)![1].replace(/&#39;/g, "'");

const jsonResponse = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 503, json: async () => body }) as Response;
const seconds = (iso: string) => ({ _seconds: Math.floor(Date.parse(iso) / 1000) });

function station(id: string, street: string, town: string, price: number | null, extra: Record<string, unknown> = {}) {
  return {
    id, name: `Marca${id} ${town}`, brand: `Marca${id}`, address: `${street}, ${town}`,
    lat: 45.85, lng: 9.0, sp95PriceChf: price, dieselPriceChf: null, dieselSource: 'unknown' as const,
    updatedAt: null, dieselUpdatedAt: null, observedAt: hoursAgo(3), source: 'tcs-benzinpreis-cloud-function',
    ...extra,
  };
}

function datasetOf(stations: ReturnType<typeof station>[]) {
  return {
    generatedAt: hoursAgo(3),
    national: {
      country: 'CH', scope: 'national', observedAt: hoursAgo(3), stationCount: stations.length,
      source: { sourceId: 'tcs-benzinpreis-cloud-function', timestampKind: 'retrieved-snapshot', observedAt: hoursAgo(3) },
      stations,
    },
  } as unknown as Parameters<typeof generateFuelDailyPages>[0]['dataset'];
}

describe('generator: day each TCS price was reported', () => {
  const detail = (price: number, iso: string, isDeleted = false) => ({
    fuelCollection: { SP95: { displayPrice: price, isDeleted, fiability: { lastPriceUpdate: seconds(iso) } } },
  });

  it('reads the date per station and ignores deleted, future and undated prices', async () => {
    const answers: Record<string, unknown> = {
      a: detail(1.75, hoursAgo(80)),
      b: detail(1.8, hoursAgo(5), true),
      c: detail(1.8, new Date(NOW.getTime() + 48 * 3_600_000).toISOString()),
      d: { fuelCollection: { SP95: { displayPrice: 1.8, fiability: {} } } },
    };
    const byId = await fetchSwissPriceDates(['a', 'b', 'c', 'd'], {
      pauseMs: 0,
      fetchImpl: (async (_url: string, init: RequestInit) => jsonResponse(answers[JSON.parse(String(init.body)).id])) as typeof fetch,
    });
    expect(byId.get('a')?.sp95?.priceChf).toBe(1.75);
    expect(Math.abs(Date.parse(byId.get('a')!.sp95!.updatedAt) - Date.parse(hoursAgo(80)))).toBeLessThan(1000);
    for (const id of ['b', 'c', 'd']) expect(byId.get(id)?.sp95).toBeNull();
  });

  it('stops asking after repeated failures instead of hammering the source', async () => {
    let calls = 0;
    const byId = await fetchSwissPriceDates(Array.from({ length: 50 }, (_, i) => String(i)), {
      pauseMs: 0,
      fetchImpl: (async () => { calls += 1; return jsonResponse(null, false); }) as typeof fetch,
    });
    expect(calls).toBe(5);
    expect(byId.size).toBe(0);
  });

  it('ties the date to the price, and reuses it only while the price is the same', () => {
    const [live, reused, changed] = applySwissPriceDates([
      station('live', 'Via Uno 1', '6830 Chiasso', 1.75),
      station('reused', 'Via Due 2', '6830 Chiasso', 1.8),
      station('changed', 'Via Tre 3', '6830 Chiasso', 1.9),
    ], {
      details: new Map([['live', { sp95: { priceChf: 1.75, updatedAt: hoursAgo(30) }, diesel: null }]]),
      previousStations: [
        { id: 'reused', sp95PriceChf: 1.8, updatedAt: hoursAgo(90) },
        { id: 'changed', sp95PriceChf: 1.85, updatedAt: hoursAgo(90) },
      ],
    });
    expect(live.updatedAt).toBe(hoursAgo(30));
    expect(reused.updatedAt).toBe(hoursAgo(90));
    expect(changed.updatedAt).toBeNull();
  });

  it('keeps a station whose price is outdated, without a usable price', async () => {
    const row = (id: string, fiability: string) => ({
      id, displayName: `Stazione ${id}`, brand: 'Marca', formattedAddress: 'Via Uno 1, 6830 Chiasso',
      latitude: 45.84, longitude: 9.03, price: 1.7, fiability,
    });
    const stations = await fetchSwissStations({
      retries: 1,
      fetchImpl: (async (_url: string, init: RequestInit) => jsonResponse(
        String(init.body).includes('SP95') ? [row('ok', 'CONFIDENT'), row('old', 'OUTDATED_LAST_PRICE_UPDATE')] : [],
      )) as typeof fetch,
    });
    const old = stations.find((s: { id: string }) => s.id === 'old');
    expect(old).toMatchObject({ sp95PriceChf: null, lastKnownPrices: { sp95: { priceChf: 1.7, updatedAt: null } } });
    expect(old.priceStatus.sp95).toBe('unavailable');
    expect(stations.find((s: { id: string }) => s.id === 'ok').sp95PriceChf).toBe(1.7);
  });

  it('asks for the date of Ticino and border stations only', () => {
    const rows = [
      { ...station('ti', 'Via Uno 1', '6500 Bellinzona', 1.8), lat: 46.19, lng: 9.02 },
      { ...station('zh', 'Zürichstrasse 1', '8000 Zürich', 1.8), lat: 47.38, lng: 8.54 },
      { ...station('border', 'Rue Un 1', '1200 Genève', 1.8), lat: 45.82, lng: 9.05 },
    ];
    expect(selectSwissPriceDateStations(rows, {
      municipalities: [{ lat: 45.81, lng: 9.08 }],
      resolveStationCanton: (s: { id: string }) => (s.id === 'ti' ? 'TI' : 'ZH'),
    })).toEqual(['ti', 'border']);
  });

  it('never dates a price with the date of its duplicate at another price', () => {
    const base = { name: 'Marca Chiasso', address: 'Via Uno 1, 6830 Chiasso', brand: 'Marca', lat: 45.84, lng: 9.03 };
    const { unique } = dedupStations([
      { ...base, id: '1', sp95PriceChf: 1.8, dieselPriceChf: 1.9, updatedAt: hoursAgo(1), dieselUpdatedAt: null },
      { ...base, id: '2', sp95PriceChf: 1.8, dieselPriceChf: 2.1, updatedAt: hoursAgo(9), dieselUpdatedAt: hoursAgo(9) },
    ], { logger: () => {} });
    expect(unique).toHaveLength(1);
    const kept = unique[0] as { dieselPriceChf: number; dieselUpdatedAt: string | null };
    expect(kept.dieselUpdatedAt).toBe(kept.dieselPriceChf === 2.1 ? hoursAgo(9) : null);
  });
});

describe('date printed next to a price', () => {
  it('prefers the reported day, falls back to the reading, and never lends petrol its date to diesel', () => {
    const both = { updatedAt: hoursAgo(70), observedAt: hoursAgo(3) };
    expect(fuelPriceDate(both, 'benzina')).toEqual({ iso: hoursAgo(70), kind: 'reported' });
    expect(fuelPriceDate(both, 'diesel')).toEqual({ iso: hoursAgo(3), kind: 'collected' });
    expect(fuelPriceDate({}, 'benzina')).toBeNull();
  });

  it('files a price reported just after midnight under the Swiss day, not the UTC one', () => {
    expect(swissIsoDay('2026-07-14T22:20:00.000Z')).toBe('2026-07-15');
    expect(swissIsoDay('2026-01-14T22:20:00.000Z')).toBe('2026-01-14');
  });

  it('separates the reading from the newest price of the page', () => {
    const observation = fuelObservation([
      { sp95PriceChf: 1.7, updatedAt: hoursAgo(300), observedAt: hoursAgo(3) },
      { sp95PriceChf: 1.8, updatedAt: hoursAgo(78), observedAt: hoursAgo(3) },
    ], 'benzina');
    expect(observation.collectedAt).toBe(hoursAgo(3));
    expect(observation.priceAt).toBe(hoursAgo(78));
    expect(observation.reported).toMatchObject({ count: 2, freshCount: 0, oldestAt: hoursAgo(300) });
    expect(isFuelPriceStale(observation.priceAt, NOW)).toBe(true);
  });
});

describe('zone pages', () => {
  const pageFor = (dates: string[], locale: (typeof LOCALES)[number] = 'it') => generateFuelDailyPages({
    rootDir: ROOT_DIR,
    dataset: datasetOf(dates.map((updatedAt, i) =>
      station(String(i), `Via Prova ${i}`, '6850 Mendrisio', 1.7 + i / 100, { updatedAt }))),
    history: [],
    today: NOW,
  })[buildFuelTodayPath(locale, 'benzina', 'mendrisio')]!;

  it.each(LOCALES)('does not call today a price reported 78 hours ago, even if read today (%s)', (locale) => {
    const html = pageFor([hoursAgo(200), hoursAgo(78)], locale);
    const h1 = text(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)![1]);
    expect(`${titleOf(html)} ${h1}`).not.toMatch(/\b(oggi|today|heute|aujourd'hui)\b/);
    expect(titleOf(html)).toContain(formatFuelDay(hoursAgo(78)));
    expect(html).toMatch(/role="?note/);
  });

  // The data published before TCS dates were read, or a run whose detail calls
  // all failed: the prices are there, their day is not.
  it.each(LOCALES)('keeps the prices but never says today when TCS dates none of them (%s)', (locale) => {
    const dataset = datasetOf([1.7, 1.71, 1.72].map((price, i) =>
      station(String(i), `Via Prova ${i}`, '6850 Mendrisio', price, { updatedAt: null })));
    const pages = generateFuelDailyPages({ rootDir: ROOT_DIR, dataset, history: [], today: NOW });
    for (const zone of ['mendrisio', undefined] as const) {
      const html = pages[buildFuelTodayPath(locale, 'benzina', zone)]!;
      const h1 = text(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)![1]);
      const lead = text(html.match(/<header[\s\S]*?<\/header>/)![0]);
      expect(`${titleOf(html)} ${h1} ${lead}`).not.toMatch(/\b(oggi|odierno|today|heute|heutigen|aujourd'hui|jour des prix)\b/i);
      expect(titleOf(html)).toMatch(/1[.,]710/);
      expect(titleOf(html).length).toBeLessThanOrEqual(66);
      expect(titleOf(html)).not.toMatch(/\(\d/); // a bare date would be read as the day of the price
      expect(lead).toContain({
        it: 'Il giorno di questi prezzi non è noto', en: 'The day of these prices is not known',
        de: 'Der Tag dieser Preise ist nicht bekannt', fr: 'Le jour de ces prix n’est pas connu',
      }[locale]);
      const description = html.match(/<meta\s+name=["']?description["']?\s+content="([^"]*)"/)![1];
      expect(description).toContain({
        it: 'Prezzi TCS letti da noi: ', en: 'TCS prices, read by us: ',
        de: 'TCS-Preise, von uns abgerufen: ', fr: 'Prix TCS lus par nous : ',
      }[locale]);
      expect(description.length).toBeLessThanOrEqual(160);
      expect(titleOf(html)).toMatch(/letto il |read |abgerufen |lu le |CHF\/l( \||$)/);
      expect(html).not.toMatch(/noindex/);
      for (const price of [1.7, 1.71, 1.72]) expect(text(html)).toMatch(new RegExp(price.toFixed(3).replace('.', '[.,]')));
    }
  });

  it.each(LOCALES)('labels as a reading the day of an undated station price (%s)', (locale) => {
    const pageOf = (updatedAt: string | null) => {
      const dataset = datasetOf([station('0', 'Via Prova 0', '6850 Mendrisio', 1.7, { updatedAt })]);
      const contexts = collectSwissStationContexts(dataset);
      const html = generateFuelStationPages({ dataset, today: NOW, contexts })[
        buildFuelStationPath(locale, 'benzina', contexts[0].zone, contexts[0].slug)];
      return { title: titleOf(html), lead: text(html.match(/<header class="?s-S1RSUf[\s\S]*?<\/header>/)![0]) };
    };
    const undated = pageOf(null);
    expect(undated.title).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(undated.lead).toContain(`${{ it: 'Prezzo letto il', en: 'Price read on', de: 'Preis abgerufen am', fr: 'Prix lu le' }[locale]} ${swissIsoDay(hoursAgo(3))}`);
    const reported = pageOf(hoursAgo(20));
    expect(reported.lead).toContain(swissIsoDay(hoursAgo(20)));
    expect(reported.lead).not.toMatch(/letto il|read on|abgerufen am|lu le/);
    if (locale === 'it') expect(reported.title).toContain(swissIsoDay(hoursAgo(20)));
  });

  it('says today when at least one price was reported in the last 48 hours, with that day', () => {
    const html = pageFor([hoursAgo(200), hoursAgo(20)]);
    expect(titleOf(html)).toContain('oggi');
    expect(titleOf(html)).toContain(formatFuelDay(hoursAgo(20)));
    expect(text(html)).toContain(`1 su 2 nelle 48 ore prima della nostra lettura`);
  });

  it('compares with yesterday the same stations, not two different samples', () => {
    const dataset = datasetOf([
      station('0', 'Via Prova 0', '6850 Mendrisio', 1.7, { updatedAt: hoursAgo(70) }),
      station('1', 'Via Prova 1', '6850 Mendrisio', 1.8, { updatedAt: hoursAgo(75) }),
    ]);
    const contexts = collectSwissStationContexts(dataset);
    const history = [{
      date: new Date(Date.parse(hoursAgo(3)) - 86_400_000).toISOString().slice(0, 10),
      // The snapshot average comes from other stations: it must not matter.
      zones: { mendrisio: { benzina: 1.6, diesel: null } },
      regional: { benzina: 1.6, diesel: null },
      stations: Object.fromEntries(contexts.map((c) => [c.slug, { benzina: c.prices.benzina }])),
    }] as unknown as Parameters<typeof generateFuelDailyPages>[0]['history'];
    const page = text(generateFuelDailyPages({ rootDir: ROOT_DIR, dataset, history, today: NOW, contexts })[buildFuelTodayPath('it', 'benzina', 'mendrisio')]!);
    expect(page).toContain('stabile vs');
    expect(page).not.toMatch(/\+0,1\d\d CHF/);
  });

  it('gives no comparison when the snapshot of that day has no prices of single stations', () => {
    const dataset = datasetOf([0, 1].map((i) =>
      station(String(i), `Via Prova ${i}`, '6850 Mendrisio', 1.7 + i / 10, { updatedAt: hoursAgo(5) })));
    const history = [{
      date: new Date(Date.parse(hoursAgo(3)) - 86_400_000).toISOString().slice(0, 10),
      zones: { mendrisio: { benzina: 1.6, diesel: null } }, regional: { benzina: 1.6, diesel: null }, stations: {},
    }] as unknown as Parameters<typeof generateFuelDailyPages>[0]['history'];
    const page = text(generateFuelDailyPages({
      rootDir: ROOT_DIR, dataset, history, today: NOW, contexts: collectSwissStationContexts(dataset),
    })[buildFuelTodayPath('it', 'benzina', 'mendrisio')]!);
    expect(page).toContain('servono i prezzi delle stesse stazioni nei due giorni');
    expect(page).not.toMatch(/\+0,1\d\d CHF/);
  });

  it('prints next to every station the day of its own price', () => {
    const page = text(pageFor([hoursAgo(200), hoursAgo(20)]));
    for (const iso of [hoursAgo(200), hoursAgo(20)]) expect(page).toContain(`prezzo segnalato il ${formatFuelDay(iso)}`);
  });
});

describe('station nobody has reported lately', () => {
  const dataset = datasetOf([
    station('1', 'Via Uno 1', '6850 Mendrisio', 1.8, { updatedAt: hoursAgo(10) }),
    station('2', 'Via Due 2', '6850 Mendrisio', null, {
      lastKnownPrices: { sp95: { priceChf: 1.55, updatedAt: hoursAgo(20 * 24) } },
    }),
    station('3', 'Via Tre 3', '6850 Mendrisio', null),
  ]);
  const contexts = collectSwissStationContexts(dataset);
  const outdated = contexts.find((context) => context.station.id === '2')!;
  const pages = generateFuelStationPages({ dataset, today: NOW, contexts });

  it('keeps its page; a station that never had a price still has none', () => {
    expect(contexts.map((context) => context.station.id)).toEqual(['1', '2']);
  });

  it.each(LOCALES)('answers with the last known price and its day, indexable (%s)', (locale) => {
    const html = pages[buildFuelStationPath(locale, 'benzina', outdated.zone, outdated.slug)];
    expect(html).not.toMatch(/noindex/);
    expect(html).toContain('GasStation');
    const page = text(html);
    expect(page).toMatch(/1[.,]550/);
    expect(page).toContain(formatFuelDay(hoursAgo(20 * 24)));
    expect(page).not.toMatch(/\b2\/2\b|\b0\/1\b/);
  });

  it('stays out of the zone average and ranking, and is linked from the zone page', () => {
    const href = buildFuelStationPath('it', 'benzina', outdated.zone, outdated.slug);
    const zonePage = generateFuelDailyPages({
      rootDir: ROOT_DIR, dataset, history: [], today: NOW, contexts, emittedStationPaths: new Set(Object.keys(pages)),
    })[buildFuelTodayPath('it', 'benzina', outdated.zone)]!;
    expect(titleOf(zonePage)).toContain('1,800');
    expect(zonePage).toContain(`href="${href}"`);
    expect(text(zonePage)).toContain('Stazioni senza un prezzo recente');
    const priced = pages[buildFuelStationPath('it', 'benzina', contexts[0].zone, contexts[0].slug)];
    expect(text(priced)).toContain('1/1');
  });
});

describe('national index wording', () => {
  const JARGON = /snapshot|provider|OSM\b|inventoryCompleteness|not-verified|Cloud Function|contratto URL|URL contract|URL-Vertrag|contrat URL|dedupli/i;
  const snapshot = (openInventory: boolean) => ({
    scope: 'national' as const,
    provider: 'TCS Benzinpreis',
    coverageType: openInventory ? 'registry-plus-price-snapshot' : 'provider-snapshot',
    inventoryCompleteness: 'not-verified',
    anchorFuel: 'SP95',
    observedAt: hoursAgo(3),
    source: openInventory ? { inventoryProvider: 'OpenStreetMap', inventoryObservedAt: hoursAgo(50) } : {},
    stations: [
      { zone: null, slug: null, canton: 'ZH', name: 'Uno', brand: 'Uno', address: 'Zürichstrasse 1, 8000 Zürich', benzinaPriceChf: 1.7, updatedAt: hoursAgo(60), observedAt: hoursAgo(3) },
      { zone: null, slug: null, canton: 'ZH', name: 'Due', brand: 'Due', address: 'Zürichstrasse 2, 8000 Zürich', benzinaPriceChf: null, observedAt: hoursAgo(3), lastKnown: { benzina: { priceChf: 1.6, updatedAt: hoursAgo(20 * 24) } } },
    ],
  });

  it.each(LOCALES)('reads as an answer, not as the description of a dataset (%s)', (locale) => {
    for (const openInventory of [true, false]) {
      const html = generateFuelIndexPages({
        today: NOW, swissStations: [], italianStations: [], swissNationalSnapshot: snapshot(openInventory),
      })[buildFuelIndexPath(locale, 'benzina', 'swissStations')]!;
      expect(text(html)).not.toMatch(JARGON);
      expect(html.match(/<meta name="?description"? content="([^"]*)"/)![1]).not.toMatch(JARGON);
      const titles = titleFor('swissStations', locale, 'benzina', 'national', openInventory);
      expect(titles.title.length).toBeLessThanOrEqual(60);
      expect(titles.description.length).toBeLessThanOrEqual(150);
      expect(titles.h1).not.toBe(titles.title);
    }
  });

  it('dates each price in the list, the outdated ones included', () => {
    const page = text(generateFuelIndexPages({
      today: NOW, swissStations: [], italianStations: [], swissNationalSnapshot: snapshot(true),
    })[buildFuelIndexPath('it', 'benzina', 'swissStations')]!);
    expect(page).toContain(`Prezzo 1.70 CHF/l · segnalato il ${formatFuelDay(hoursAgo(60))}`);
    expect(page).toContain(`Ultimo prezzo noto 1.60 CHF/l · segnalato il ${formatFuelDay(hoursAgo(20 * 24))}`);

    // Outside Ticino we do not ask for the date: the page says what it knows.
    const undated = snapshot(true);
    undated.stations[1].lastKnown = { benzina: { priceChf: 1.6, updatedAt: null as unknown as string } };
    const german = text(generateFuelIndexPages({
      today: NOW, swissStations: [], italianStations: [], swissNationalSnapshot: undated,
    })[buildFuelIndexPath('de', 'benzina', 'swissStations')]!);
    expect(german).toContain('Letzter bekannter Preis 1.60 CHF/l · vor mehr als zwei Wochen gemeldet');
    expect(german).toContain('2 Schweizer Benzin-Tankstellen auf dieser Seite');
  });
});

describe('freshness gate: a source that repeats itself is not fresh', () => {
  const day = (n: number) => hoursAgo(24 * n).slice(0, 10);
  const snapshotOf = (n: number, shift = 0) => ({
    date: day(n),
    stations: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`s${i}`, { benzina: 1.7 + i / 100 + (i === 0 ? shift : 0) }])),
  });
  const fuel = (updatedAt: string | null) => ({
    generatedAt: hoursAgo(1),
    sources: { switzerland: { latestObservedUpdate: hoursAgo(1) }, italy: { priceSnapshotDate: day(0) } },
    national: { stations: [{ updatedAt }] },
  });

  it('fails when every price has been identical for 48 hours, although read an hour ago', () => {
    const history = [snapshotOf(3, 0.01), snapshotOf(2), snapshotOf(1), snapshotOf(0)];
    expect(unchangedPriceHours(history)).toBe(48);
    const verdict = evaluateFuelFreshness({ fuel: fuel(hoursAgo(5)), history, now: NOW });
    expect(verdict.checks.filter((c) => c.stale).map((c) => c.key)).toEqual(['tcsUnchanged']);
  });

  it('passes when a single price moved, and with too few prices to compare', () => {
    expect(unchangedPriceHours([snapshotOf(2), snapshotOf(1), snapshotOf(0, 0.01)])).toBe(0);
    expect(unchangedPriceHours([
      { date: day(1), stations: { a: { benzina: 1.7 } } }, { date: day(0), stations: { a: { benzina: 1.7 } } },
    ])).toBeNull();
  });

  it('fails when the newest price reported to TCS is older than 48 hours', () => {
    expect(evaluateFuelFreshness({ fuel: fuel(hoursAgo(60)), now: NOW }).checks.filter((c) => c.stale).map((c) => c.key)).toEqual(['tcsReported']);
    expect(evaluateFuelFreshness({ fuel: fuel(hoursAgo(10)), now: NOW }).ok).toBe(true);
  });

  it('fails when no price has a day of its own, although read an hour ago', () => {
    const { ok, checks } = evaluateFuelFreshness({ fuel: fuel(null), now: NOW });
    expect(ok).toBe(false);
    expect(checks.filter((c) => c.stale)).toEqual([expect.objectContaining({ key: 'tcsReported', age: null })]);
  });
});
