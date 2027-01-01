/**
 * Guidle nationwide events crawler (#3125): pure parsing/mapping logic only —
 * no live network calls here (see scripts/crawl-guidle-events.mjs header for
 * the live sitemap + JSON-LD + accordion research this is built from).
 */
import { describe, it, expect, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import {
  parseSitemapIndexXml,
  extractEventUrlsFromSitemapXml,
  extractEventJsonLdOccurrences,
  summarizeOccurrences,
  extractAddress,
  extractCategory,
  extractPrice,
  parsePriceText,
  extractGeoAndCanton,
  mapDetailPageToLocaleData,
  mapGuidleEvent,
  parseGuidleArgs,
  selectGuidleEntries,
  targetedGuidleResumeIndex,
  classifyUnmappedGuidleDetail,
  guidleDetailFailureAccounting,
  guidleEmptyRunOutcome,
  isUndatedGuidleListing,
  isGuidleStopStatus,
  planGuidleVisits,
  readGuidleKnownEvent,
  mergeKnownGuidleEvent,
  guidleRefreshCanPersist,
  persistGuidleRefreshBatch,
  collectGuidleRefreshBatch,
  planGuidleDiscoveries,
  swissPlaceOfNewGuidleEvent,
} from '../scripts/crawl-guidle-events.mjs';
import { eventTariffPrice, exactChfPrice } from '../scripts/lib/event-metadata.mjs';
import { applyDetailFailureReuse } from '../scripts/lib/detail-failure-reuse-policy.mjs';

describe('targeted Guidle catalog refresh', () => {
  it('validates codes without lowercasing case-sensitive Guidle identities', () => {
    expect(parseGuidleArgs(['--ids', 'guidle:AGwng3C,AHtMkZp,AGwng3C', '--dry-run', '--limit=2']))
      .toEqual({ ids: ['AGwng3C', 'AHtMkZp'], dryRun: true, limit: 2 });
    expect(parseGuidleArgs([])).toEqual({ ids: undefined, dryRun: false, limit: undefined });
    for (const args of [['--ids='], ['--ids=AGwng3C,'], ['--ids=../file'], ['--ids=AGwng3C', '--ids=AHtMkZp'], ['--ids']]) {
      expect(() => parseGuidleArgs(args)).toThrow();
    }
  });

  it('keeps normal catalog order and stabilizes targeted order and cursor identity', () => {
    const entries = [['AHtMkZp', '/b'], ['AGwng3C', '/a'], ['Aq91Knx', '/c']];
    expect(selectGuidleEntries(entries).entries).toBe(entries);
    const ids = ['AGwng3C', 'AHtMkZp'];
    const selected = selectGuidleEntries(entries, ids);
    expect(selected.entries.map(([code]) => code)).toEqual(ids);
    expect(selectGuidleEntries([...entries].reverse(), ids).selectionKey).toBe(selected.selectionKey);
    expect(selectGuidleEntries(entries.slice(1), ids).selectionKey).not.toBe(selected.selectionKey);
    expect(targetedGuidleResumeIndex({ selectionKey: selected.selectionKey, nextIndex: 1 }, selected.selectionKey)).toBe(1);
    for (const checkpoint of [null, { selectionKey: 'other', nextIndex: 1 }, { selectionKey: selected.selectionKey, nextIndex: -1 }, { selectionKey: selected.selectionKey, nextIndex: 1.5 }]) {
      expect(targetedGuidleResumeIndex(checkpoint, selected.selectionKey)).toBe(0);
    }
  });

  it('extracts only the explicit ticketing link and keeps it off the public event record', () => {
    const booking = 'https://infomaniak.events/fr-ch/concerts/example/events/123';
    const data = mapDetailPageToLocaleData(buildDetailHtml() + `<a id="ticketingUrl" href="${booking}">Tickets</a>`, 'de');
    expect(data.bookingUrl).toBe(booking);
    const mapped = mapGuidleEvent('AGwng3C', { de: data });
    expect(mapped.bookingUrl).toBe(booking);
    expect(mapped.event).not.toHaveProperty('bookingUrl');
    expect(mapDetailPageToLocaleData(buildDetailHtml() + '<a href="https://127.0.0.1/">Other link</a>', 'de').bookingUrl).toBeUndefined();
  });
});

describe('parseSitemapIndexXml', () => {
  it('extracts gzipped shard URLs', () => {
    const xml = `<?xml version="1.0"?><sitemapindex>
      <sitemap><loc>https://www.guidle.com/sitemap1.xml.gz</loc></sitemap>
      <sitemap><loc>https://www.guidle.com/sitemap2.xml.gz</loc></sitemap>
    </sitemapindex>`;
    expect(parseSitemapIndexXml(xml)).toEqual([
      'https://www.guidle.com/sitemap1.xml.gz',
      'https://www.guidle.com/sitemap2.xml.gz',
    ]);
  });

  it('returns [] for missing/empty input', () => {
    expect(parseSitemapIndexXml('')).toEqual([]);
    expect(parseSitemapIndexXml(undefined as unknown as string)).toEqual([]);
  });
});

describe('extractEventUrlsFromSitemapXml', () => {
  it('extracts code, path, locale and lastmod, preferring the newest supported locale', () => {
    const xml = `<?xml version="1.0"?><urlset>
      <url><loc>https://www.guidle.com/de/veranstaltungen/zug/stadtfuehrung_AZ3RYEB</loc><lastmod>2026-12-20T10:00:00Z</lastmod></url>
      <url><loc>https://www.guidle.com/it/eventi/zugo/visita-guidata_AZ3RYEB</loc><lastmod>2026-12-21T10:00:00Z</lastmod></url>
      <url><loc>https://www.guidle.com/de/veranstaltungen/zug/stadtfuehrung_AZ3RYEB/print</loc></url>
      <url><loc>https://www.guidle.com/de/veranstaltungen/alle</loc></url>
      <url><loc>https://www.guidle.com/fr/evenements/lucerne/concert_BX9KLMN</loc><lastmod>2026-12-19</lastmod></url>
    </urlset>`;
    const out = extractEventUrlsFromSitemapXml(xml);
    expect(out).toEqual([
      { code: 'AZ3RYEB', pathSuffix: '/eventi/zugo/visita-guidata_AZ3RYEB', locale: 'it', lastmod: '2026-12-21T10:00:00Z' },
      { code: 'BX9KLMN', pathSuffix: '/evenements/lucerne/concert_BX9KLMN', locale: 'fr', lastmod: '2026-12-19' },
    ]);
  });

  it('returns [] for missing/empty input', () => {
    expect(extractEventUrlsFromSitemapXml('')).toEqual([]);
    expect(extractEventUrlsFromSitemapXml(undefined as unknown as string)).toEqual([]);
  });
});

describe('Guidle known-event refresh', () => {
  const dayOffset = (offset: number) => {
    const value = new Date();
    value.setUTCHours(12, 0, 0, 0);
    value.setUTCDate(value.getUTCDate() + offset);
    return value.toISOString().slice(0, 10);
  };

  const makeCurrentEvent = (code: string, startDate: string) => ({
    id: `guidle:${code}`,
    title: `Titolo precedente ${code}`,
    titleByLocale: { it: `Titolo italiano ${code}`, de: `Alter Titel ${code}` },
    startDate,
    endDate: startDate,
    startTime: '18:00',
    venue: 'Sala inventata',
    address: { street: 'Via di prova', postalCode: '6900' },
    comune: 'Lugano',
    canton: 'TI',
    url: `https://www.guidle.com/it/eventi/prova/luogo_${code}`,
    sourceKey: 'guidle',
    sourceName: 'Guidle',
  });

  const makeLocaleData = (locale: string, startDate: string) => ({
    title: `Nuovo titolo della fonte ${locale}`,
    description: `Descrizione breve inventata ${locale}.`,
    longDescription: `Descrizione lunga inventata ${locale} con dettagli sufficienti per la prova.`,
    startDate,
    endDate: startDate,
    startTime: '18:00',
    recurring: false,
    venue: 'Sala inventata',
    address: { street: 'Via di prova', postalCode: '6900' },
    addressLocality: 'Lugano',
    imageSourceUrl: undefined,
    category: 'Event',
    price: { amount: 20, currency: 'CHF' },
    geo: undefined,
    canton: 'TI',
    url: `https://www.guidle.com/${locale}/eventi/prova/luogo`,
  });

  it('orders no-description future events first, skips unchanged lastmod and ignores unknown or past events', () => {
    const today = new Date().toISOString();
    const near = makeCurrentEvent('NEAR001', dayOffset(2));
    const far = makeCurrentEvent('FAR0001', dayOffset(12));
    const changed = makeCurrentEvent('CHANGED', dayOffset(6));
    const unchanged = makeCurrentEvent('SAME001', dayOffset(8));
    const past = makeCurrentEvent('PAST001', dayOffset(-3));
    const catalog = [
      { code: 'CHANGED', pathSuffix: '/events/changed_CHAN001', locale: 'en', lastmod: '2026-12-20' },
      { code: 'SAME001', pathSuffix: '/events/same_SAME001', locale: 'de', lastmod: '2026-12-19' },
      { code: 'FAR0001', pathSuffix: '/events/far_FAR0001', locale: 'fr', lastmod: '2026-12-18' },
      { code: 'NEAR001', pathSuffix: '/events/near_NEAR001', locale: 'it', lastmod: '2026-12-18' },
      { code: 'PAST001', pathSuffix: '/events/past_PAST001', locale: 'it', lastmod: '2026-12-17' },
      { code: 'NEW0001', pathSuffix: '/events/new_NEW0001', locale: 'de', lastmod: '2026-12-21' },
    ];
    const archive = {
      generatedAt: today,
      events: [
        { id: changed.id, descriptionRewriteValidated: true, description: 'Testo riscritto inventato e completo.' },
        { id: unchanged.id, descriptionRewriteValidated: true, description: 'Altro testo riscritto inventato.' },
      ],
    };
    const seen = { SAME001: '2026-12-19' };

    const plan = planGuidleVisits(catalog, [far, near, changed, unchanged, past], archive, seen);
    expect(plan.map((visit) => visit.code)).toEqual(['NEAR001', 'FAR0001', 'CHANGED']);
    expect(plan[2].locale).toBe('en');
    expect(plan.map((visit) => visit.needsDescription)).toEqual([true, true, false]);
  });

  it('reads once more, last and repeated first, the unchanged events whose page may hold missing schedule facts', () => {
    const daysAgo = (days: number) => `${dayOffset(-days)}T12:00:00.000Z`;
    const before = '2026-12-28T12:00:00.000Z'; // Before the parser learned the facts.
    const event = (code: string, days: number, extra = {}) => ({ ...makeCurrentEvent(code, dayOffset(days)), crawledAt: daysAgo(1), ...extra });
    const repeated = { recurring: true, endDate: dayOffset(40) };
    const known = [
      event('SINGLE1', 3, { crawledAt: before }),
      event('SERIES1', 9, { crawledAt: before, ...repeated }),
      event('HASFACT', 3, { crawledAt: before, endTime: '20:00' }),
      event('FRESH01', 3, { crawledAt: daysAgo(1), endTime: '20:00' }),
      event('AGEING1', 9, { ...repeated, crawledAt: daysAgo(8), occurrenceDates: [dayOffset(9), dayOffset(16)] }),
      event('ALLDAYS', 9, { ...repeated, crawledAt: daysAgo(8), occurrenceDates: [dayOffset(9), dayOffset(40)] }),
      event('ALWAYS1', 9, { ...repeated, crawledAt: before, everyDay: true }),
      event('RECENT1', 9, { ...repeated, crawledAt: daysAgo(2), occurrenceDates: [dayOffset(9), dayOffset(16)] }),
      event('CHANGED', 5, { crawledAt: before }),
    ];
    const codes = known.map((entry) => entry.id.split(':')[1]);
    const catalog = codes.map((code) => ({ code, pathSuffix: `/events/x_${code}`, locale: 'it', lastmod: '2026-12-20' }));
    const archive = {
      generatedAt: new Date().toISOString(),
      events: known.map(({ id }) => ({ id, descriptionRewriteValidated: true, description: 'Testo riscritto inventato e completo.' })),
    };
    const seen = Object.fromEntries(codes.map((code) => [code, code === 'CHANGED' ? '2026-12-01' : '2026-12-20']));
    const plan = planGuidleVisits(catalog, known, archive, seen);
    expect(plan.map((visit) => visit.code)).toEqual(['CHANGED', 'AGEING1', 'SERIES1', 'SINGLE1']);
  });

  it('reads again, before the other unchanged events, the prices of the earlier reader', async () => {
    const before = '2026-12-28T12:00:00.000Z';
    const old = { amount: 2, currency: 'CHF', isFree: false, priceSource: 'guidle', priceField: 'price-accordion' };
    const event = (code: string, price?: object) => ({
      ...makeCurrentEvent(code, dayOffset(6)), crawledAt: before, endTime: '20:00', price,
    });
    const known = [
      { ...event('REPEAT1'), endTime: undefined, recurring: true, endDate: dayOffset(40) },
      event('OLDTEXT', old),
      event('NEWTEXT', { ...old, amount: 42, priceField: 'price-accordion-tariff' }),
      event('UNKNOWN', { amount: null, currency: 'CHF', isFree: false }),
      event('BOOKING', { ...old, priceField: 'booking-page' }),
    ];
    const codes = known.map((entry) => entry.id.split(':')[1]);
    const catalogo = codes.map((code) => ({ code, pathSuffix: `/events/x_${code}`, locale: 'it', lastmod: '2026-12-20' }));
    const archivio = {
      generatedAt: new Date().toISOString(),
      events: known.map(({ id }) => ({ id, descriptionRewriteValidated: true, description: 'Testo riscritto inventato e completo.' })),
    };
    const visti = Object.fromEntries(codes.map((code) => [code, '2026-12-20']));
    expect(planGuidleVisits(catalogo, known, archivio, visti).map((visit) => visit.code)).toEqual(['OLDTEXT', 'REPEAT1']);

    // Whatever the page says now, the same old price is not asked for again.
    const reread = async (page: { status: number, price?: object }) => (await collectGuidleRefreshBatch({
      sitemapComplete: true, catalogo, nostri: [known[1]], archivio, visti,
      fetchLocale: async (_path: string, locale: string) => (page.status === 200
        ? { status: 200, undated: false, data: { ...makeLocaleData(locale, dayOffset(6)), price: page.price } }
        : { status: page.status, undated: false, data: null }),
      crawledAt: new Date().toISOString(),
    })).updatedEvents[0];
    const tariff = { ...old, amount: 42.75, priceField: 'price-accordion-tariff' };
    expect((await reread({ status: 200, price: tariff })).price).toEqual(tariff);
    expect((await reread({ status: 200 })).price).toBeUndefined();
    expect((await reread({ status: 404 })).price).toBeUndefined();
  });

  it('keeps the text fields of an unchanged event read for its schedule', async () => {
    const code = 'KEEPTXT';
    const date = dayOffset(6);
    const { description: _description, descriptionByLocale: _descriptionByLocale, ...bare } = makeCurrentEvent(code, date);
    const base = { ...bare, crawledAt: '2026-12-28T12:00:00.000Z' };
    const text = { description: 'Testo inventato già noto.', descriptionByLocale: { it: 'Testo inventato già noto.', de: 'Bekannter erfundener Text.' } };
    const hash = { sourceDescriptionHash: 'a'.repeat(64) };
    const visit = async (existing: Record<string, unknown>, lastmod: string) => (await collectGuidleRefreshBatch({
      sitemapComplete: true,
      catalogo: [{ code, pathSuffix: `/events/x_${code}`, locale: 'it', lastmod }],
      nostri: [existing],
      archivio: {
        generatedAt: new Date().toISOString(),
        events: [{ id: `guidle:${code}`, descriptionRewriteValidated: true, description: 'Testo riscritto inventato e completo.' }],
      },
      visti: { [code]: '2026-12-20' },
      fetchLocale: async (_pathSuffix: string, locale: string) => ({
        status: 200, undated: false, data: { ...makeLocaleData(locale, date), endTime: '20:30' },
      }),
      crawledAt: new Date().toISOString(),
    })).updatedEvents[0];
    for (const known of [hash, text, { ...text, ...hash }]) {
      const unchanged = await visit({ ...base, ...known }, '2026-12-20');
      expect(unchanged).toMatchObject({ endTime: '20:30', ...known });
      for (const field of ['description', 'descriptionByLocale', 'sourceDescriptionHash']) {
        expect(field in unchanged).toBe(field in known);
      }
    }
    // A page the source did change is read for its text too.
    const changed = await visit({ ...base, ...text, ...hash }, '2026-12-24');
    expect(changed).not.toHaveProperty('sourceDescriptionHash');
    expect(changed.description).not.toBe(text.description);
  });

  it('does not ask every day for a page that is gone', async () => {
    const code = 'GONE003';
    const existing = { ...makeCurrentEvent(code, dayOffset(6)), crawledAt: '2026-12-28T12:00:00.000Z' };
    const crawledAt = `${dayOffset(0)}T13:00:00.000Z`;
    const batch = await collectGuidleRefreshBatch({
      sitemapComplete: true,
      catalogo: [{ code, pathSuffix: `/events/x_${code}`, locale: 'it', lastmod: '2026-12-20' }],
      nostri: [existing],
      archivio: { generatedAt: crawledAt, events: [] },
      visti: { [code]: '2026-12-20' },
      fetchLocale: async () => ({ status: 404, undated: false, data: null }),
      crawledAt,
    });
    expect(batch.goneCount).toBe(1);
    expect(batch.updatedEvents).toEqual([{ ...existing, crawledAt }]);
  });

  it('takes the schedule facts of the page just read, and drops the ones it no longer gives', () => {
    const code = 'FACTS01';
    const date = dayOffset(5);
    const facts = { endTime: '20:30', ticketUrl: 'https://tickets.example/event/5', occurrenceDates: [date, dayOffset(7)] };
    const stale = { endTime: '19:00', ticketUrl: 'https://old.example/1', occurrenceDates: [dayOffset(-3)] };
    const existing = { ...makeCurrentEvent(code, date), ...stale };
    const mapped = mapGuidleEvent(code, { it: { ...makeLocaleData('it', date), ...facts } });
    expect(mapped?.event).toMatchObject(facts);
    expect(mergeKnownGuidleEvent(existing, mapped!, new Date().toISOString())).toMatchObject(facts);
    const without = mergeKnownGuidleEvent(existing, mapGuidleEvent(code, { it: makeLocaleData('it', date) })!, new Date().toISOString());
    expect([without.endTime, without.ticketUrl, without.occurrenceDates]).toEqual([undefined, undefined, undefined]);
  });

  it('reports an aggregate residual no-description queue after the candidate checkpoint advances', async () => {
    const code = 'NODESC1';
    const date = dayOffset(4);
    const batch = await collectGuidleRefreshBatch({
      sitemapComplete: true,
      catalogo: [{ code, pathSuffix: '/events/no-description_NODESC1', locale: 'it', lastmod: '2026-12-22' }],
      nostri: [makeCurrentEvent(code, date)],
      archivio: { generatedAt: new Date().toISOString(), events: [] },
      fetchLocale: async (_pathSuffix, locale) => ({
        status: 200,
        undated: false,
        data: makeLocaleData(locale, date),
      }),
      crawledAt: new Date().toISOString(),
    });
    expect(batch.noDescriptionPlanned).toBe(1);
    expect(batch.noDescriptionVisited).toBe(1);
    expect(batch.noDescriptionRemaining).toBe(0);
  });

  const newEntry = (code: string, overrides: Record<string, unknown> = {}) => ({
    code, pathSuffix: `/veranstaltungen/musik/lugano/neu_${code}`, locale: 'de', lastmod: '2026-12-22', ...overrides,
  });
  const discover = (options: Record<string, unknown>) => collectGuidleRefreshBatch({
    sitemapComplete: true,
    nostri: [],
    archivio: { generatedAt: new Date().toISOString(), events: [] },
    discoverNew: true,
    crawledAt: new Date().toISOString(),
    ...options,
  });

  it('queues only events, newest change first, and leaves films, museums, fixtures and other countries out', () => {
    const catalog = [
      newEntry('OLD0001', { lastmod: '2026-11-01' }),
      newEntry('NEW0001', { lastmod: '2026-12-28' }),
      newEntry('FILM001', { pathSuffix: '/kino-nach-film/lugano/film_FILM001' }),
      newEntry('MUSEUM1', { pathSuffix: '/museen/lugano/museum_MUSEUM1' }),
      newEntry('SPORT01', { pathSuffix: '/sportkalender/lugano/spiel_SPORT01' }),
      newEntry('ABROAD1', { pathSuffix: '/veranstaltungen/deutschland/hamburg/konzert_ABROAD1' }),
      newEntry('ABROAD2', { pathSuffix: '/events/berlin/berlin-friedrichshain/concert_ABROAD2' }),
      // The title may name any place, and a Swiss village may start like a foreign city.
      newEntry('WIEN001', { pathSuffix: '/veranstaltungen/musik/wienacht-tobel/ein-abend-in-wien_WIEN001', lastmod: '2026-12-27' }),
      newEntry('LANG001', { pathSuffix: '/evenements/musique/neuchatel/concert_LANG001', locale: 'cs', lastmod: '2026-12-26' }),
      newEntry('KNOWN01'),
      newEntry('READ001', { lastmod: '2026-12-20' }),
      newEntry('CHANGED', { lastmod: '2026-12-25' }),
    ];
    const queue = planGuidleDiscoveries(catalog, new Set(['KNOWN01']), { READ001: '2026-12-20', CHANGED: '2026-12-01' });
    expect(queue.map((entry) => entry.code)).toEqual(['NEW0001', 'WIEN001', 'LANG001', 'CHANGED', 'OLD0001']);
    expect(queue.find((entry) => entry.code === 'LANG001')?.locale).toBe('fr');
  });

  it('adds a new event from one page and never asks for it again until the source changes it', async () => {
    const calls: string[] = [];
    const options = {
      catalogo: extractEventUrlsFromSitemapXml(`<urlset>
        <url><loc>https://www.guidle.com/de/events/invented-event_NEW0001</loc><lastmod>2026-12-22</lastmod></url>
      </urlset>`),
      fetchLocale: async (pathSuffix: string, locale: string) => {
        calls.push(`${pathSuffix}:${locale}`);
        return { status: 200, undated: false, data: makeLocaleData(locale, dayOffset(4)) };
      },
    };
    const batch = await discover(options);
    const accepted: unknown[] = [];
    expect(calls).toEqual(['/events/invented-event_NEW0001:de']);
    expect(batch.discoveredCount).toBe(1);
    expect(batch.visited).toEqual({ NEW0001: '2026-12-22' });
    expect(persistGuidleRefreshBatch(batch, (value) => accepted.push(value.updatedEvents[0]))).toBe(true);
    expect(accepted[0]).toMatchObject({ id: 'guidle:NEW0001', comune: 'Lugano', canton: 'TI', titleByLocale: { de: 'Nuovo titolo della fonte de' } });

    const again = await discover({ ...options, visti: batch.visited });
    expect(calls).toHaveLength(1);
    expect(guidleRefreshCanPersist(again)).toBe(false);
  });

  it('gives known refreshes four visits per new event, then the whole queue', async () => {
    const knownCodes = ['KNOWN01', 'KNOWN02', 'KNOWN03', 'KNOWN04', 'KNOWN05'];
    const known = knownCodes.map((code, index) => makeCurrentEvent(code, dayOffset(index + 2)));
    const calls: string[] = [];
    const options = {
      catalogo: [
        newEntry('NEW0001', { lastmod: '2026-12-23' }),
        newEntry('NEW0002'),
        ...knownCodes.map((code) => ({ code, pathSuffix: `/events/known_${code}`, locale: 'it', lastmod: '2026-12-24' })),
      ],
      nostri: known,
      fetchLocale: async (pathSuffix: string, locale: string) => {
        const code = pathSuffix.split('_').at(-1) as string;
        calls.push(code);
        const date = known.find((event) => event.id === `guidle:${code}`)?.startDate || dayOffset(4);
        return { status: 200, undated: false, data: makeLocaleData(locale, date) };
      },
    };
    const batch = await discover(options);
    expect(calls).toEqual(['KNOWN01', 'KNOWN02', 'KNOWN03', 'KNOWN04', 'NEW0001', 'KNOWN05', 'NEW0002']);
    expect(batch.knownVisitedCount).toBe(5);
    expect(batch.discoveryVisitedCount).toBe(2);
    expect(batch.visited).toMatchObject(Object.fromEntries(knownCodes.map((code) => [code, '2026-12-24'])));

    const short = await discover({ ...options, maxVisits: 4 });
    expect(short.discoveryVisitedCount).toBe(0);
    expect(short.visited).not.toHaveProperty('NEW0001');
  });

  it('remembers an event abroad, over, gone or undated without adding it', async () => {
    const pages: Record<string, { status: number; undated?: boolean; data: unknown }> = {
      ABROAD1: { status: 200, data: { ...makeLocaleData('de', dayOffset(4)), canton: undefined, geo: { lat: 47.679, lng: 9.163 } } },
      NOPLACE: { status: 200, data: { ...makeLocaleData('de', dayOffset(4)), canton: undefined, geo: undefined } },
      ENDED01: { status: 200, data: makeLocaleData('de', dayOffset(-3)) },
      GONE001: { status: 404, data: null },
      UNDATED: { status: 200, undated: true, data: null },
      BYPOINT: { status: 200, data: { ...makeLocaleData('de', dayOffset(4)), canton: undefined, geo: { lat: 46.0037, lng: 8.9511 } } },
    };
    const batch = await discover({
      catalogo: Object.keys(pages).map((code) => newEntry(code)),
      fetchLocale: async (pathSuffix: string) => ({ undated: false, ...pages[pathSuffix.split('_').at(-1) as string] }),
    });
    expect(batch.updatedEvents.map((event) => [event.id, event.canton, event.comune])).toEqual([['guidle:BYPOINT', 'TI', 'Lugano']]);
    expect(batch).toMatchObject({ abroadCount: 2, endedCount: 1, goneCount: 1, undatedCount: 1, detailFailures: 0 });
    expect(Object.keys(batch.visited).sort()).toEqual(Object.keys(pages).sort());
    expect(guidleRefreshCanPersist(batch)).toBe(true);
  });

  it('reads the other languages before it believes that a new event is gone', async () => {
    const calls: string[] = [];
    const batch = await discover({
      catalogo: [newEntry('MOVED01'), newEntry('GONE001')],
      fetchLocale: async (pathSuffix: string, locale: string) => {
        const code = pathSuffix.split('_').at(-1) as string;
        calls.push(`${code}:${locale}`);
        return code === 'MOVED01' && locale === 'fr'
          ? { status: 200, undated: false, data: makeLocaleData(locale, dayOffset(4)) }
          : { status: 404, undated: false, data: null };
      },
    });
    expect(calls.sort()).toEqual(['GONE001', 'MOVED01'].flatMap((code) => ['de', 'en', 'fr', 'it'].map((locale) => `${code}:${locale}`)));
    expect(batch.updatedEvents.map((event) => event.id)).toEqual(['guidle:MOVED01']);
    expect(batch).toMatchObject({ discoveredCount: 1, goneCount: 1, detailFailures: 0 });
    expect(Object.keys(batch.visited).sort()).toEqual(['GONE001', 'MOVED01']);
  });

  it('reads again an unread event whose catalog entry has no date of change', async () => {
    let status = 404;
    const options = {
      catalogo: [newEntry('NODATE1', { lastmod: null })],
      fetchLocale: async (_pathSuffix: string, locale: string) => ({
        status, undated: false, data: status === 200 ? makeLocaleData(locale, dayOffset(4)) : null,
      }),
    };
    const first = await discover(options);
    expect(first).toMatchObject({ goneCount: 1, discoveredCount: 0 });
    expect(first.visited).toEqual({});

    status = 200;
    const second = await discover({ ...options, visti: first.visited });
    expect(second.updatedEvents.map((event) => event.id)).toEqual(['guidle:NODATE1']);
    expect(second.visited).toEqual({ NODATE1: null });
  });

  it('leaves a new event for the next run when time ends between its languages', async () => {
    let clock = Date.now();
    const now = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const batch = await discover({
        catalogo: [newEntry('SLOW001')],
        deadline: clock + 1000,
        fetchLocale: async () => {
          clock += 2000;
          return { status: 404, undated: false, data: null };
        },
      });
      expect(batch).toMatchObject({ timeBudgetReached: true, goneCount: 0, visited: {} });
    } finally {
      now.mockRestore();
    }
  });

  it('asks again a page that never answered, not one it could not read', async () => {
    const batch = await discover({
      catalogo: [newEntry('SILENT1'), newEntry('DRIFT01'), ...Array.from({ length: 18 }, (_, index) => newEntry(`GOOD0${String(index).padStart(2, '0')}`))],
      fetchLocale: async (pathSuffix: string, locale: string) => {
        if (pathSuffix.endsWith('SILENT1')) return { status: 0, undated: false, data: null };
        if (pathSuffix.endsWith('DRIFT01')) return { status: 200, undated: false, data: null };
        return { status: 200, undated: false, data: makeLocaleData(locale, dayOffset(4)) };
      },
    });
    expect(batch.detailFailureIds.sort()).toEqual(['guidle:DRIFT01', 'guidle:SILENT1']);
    expect(batch.unreadableCount).toBe(1);
    expect(batch.visited).toHaveProperty('DRIFT01');
    expect(batch.visited).not.toHaveProperty('SILENT1');
    expect(guidleRefreshCanPersist(batch)).toBe(true);
  });

  it('never rereads as new an event that only the archive still holds, and stops at the row cap', async () => {
    const fetchLocale = vi.fn(async (_pathSuffix: string, locale: string) => ({ status: 200, undated: false, data: makeLocaleData(locale, dayOffset(4)) }));
    const batch = await discover({
      catalogo: [newEntry('ARCHIVE'), newEntry('NEW0001'), newEntry('NEW0002'), newEntry('NEW0003')],
      archivio: { generatedAt: new Date().toISOString(), events: [makeCurrentEvent('ARCHIVE', dayOffset(-40))] },
      maxNewEvents: 2,
      fetchLocale,
    });
    expect(batch.updatedEvents.map((event) => event.id)).toEqual(['guidle:NEW0001', 'guidle:NEW0002']);
    expect(fetchLocale).toHaveBeenCalledTimes(2);
  });

  it('places a new event by the canton of the page, then by the city of its path', () => {
    const mapped = (venue: string, cantonHint?: string) => ({ event: { title: 'Serata inventata', venue }, cantonHint });
    expect(swissPlaceOfNewGuidleEvent(mapped('Halle', 'SG'), '/veranstaltungen/musik/wil-sg/abend_AAAAAAA')).toEqual({ canton: 'SG', comune: 'Wil (SG)' });
    expect(swissPlaceOfNewGuidleEvent(mapped('Halle', 'ZH'), '/veranstaltungen/musik/duebendorf/abend_AAAAAAA')).toEqual({ canton: 'ZH', comune: 'Dübendorf' });
    // A municipality of another canton in the text is not where the event is.
    expect(swissPlaceOfNewGuidleEvent(mapped('Zürich Saal', 'GR'), '/veranstaltungen/musik/laax-murschetg/abend_AAAAAAA')).toEqual({ canton: 'GR', comune: undefined });
    // Lindau in Bavaria shares its name with a municipality near Zurich.
    expect(swissPlaceOfNewGuidleEvent(mapped('Lindau (Bodensee)'), '/veranstaltungen/musik/lindau-bodensee/abend_AAAAAAA')).toBeNull();
  });

  it.each([403, 429])('stops discovery after HTTP %s without another locale request', async (status) => {
    const fetchLocale = vi.fn(async () => {
      const error = new Error(`Guidle refused the crawl (HTTP ${status})`);
      error.name = 'GuidleBlockedResponseError';
      throw error;
    });
    await expect(collectGuidleRefreshBatch({
      sitemapComplete: true,
      catalogo: [{ code: 'BLOCK01', pathSuffix: '/events/block_BLOCK01', locale: 'de', lastmod: '2026-12-22' }],
      nostri: [],
      archivio: { generatedAt: new Date().toISOString(), events: [] },
      discoverNew: true,
      fetchLocale,
      crawledAt: new Date().toISOString(),
    })).rejects.toThrow(`HTTP ${status}`);
    expect(fetchLocale).toHaveBeenCalledTimes(1);
  });

  it('reads one catalog-language page when known date and place match, preserving editorial fields', async () => {
    const code = 'KNOWN01';
    const date = dayOffset(5);
    const existing = makeCurrentEvent(code, date);
    const calls: string[] = [];
    const read = await readGuidleKnownEvent(
      { code, pathSuffix: '/events/known_KNOWN01', locale: 'de', lastmod: '2026-12-21' },
      existing,
      async (_pathSuffix, locale) => {
        calls.push(locale);
        return { status: 200, undated: false, data: makeLocaleData(locale, date) };
      },
    );

    expect(calls).toEqual(['de']);
    expect(read.fullLocaleRead).toBe(false);
    expect(read.localeFetches).toBe(1);
    const merged = mergeKnownGuidleEvent(existing, read.mapped!, '2026-12-28T12:00:00.000Z');
    expect(merged.title).toBe(existing.title);
    expect(merged.titleByLocale).toEqual(existing.titleByLocale);
    expect(merged.comune).toBe(existing.comune);
    expect(merged.url).toBe(existing.url);
    expect(merged.startTime).toBe('18:00');
    expect(merged.price).toEqual({ amount: 20, currency: 'CHF' });
  });

  it('reads all four main locales when the known date changed', async () => {
    const code = 'DATE001';
    const existing = makeCurrentEvent(code, dayOffset(5));
    const updatedDate = dayOffset(9);
    const calls: string[] = [];
    const read = await readGuidleKnownEvent(
      { code, pathSuffix: '/events/date_DATE001', locale: 'de', lastmod: '2026-12-22' },
      existing,
      async (_pathSuffix, locale) => {
        calls.push(locale);
        return { status: 200, undated: false, data: makeLocaleData(locale, updatedDate) };
      },
    );

    expect(read.fullLocaleRead).toBe(true);
    expect(calls).toHaveLength(4);
    expect(new Set(calls)).toEqual(new Set(['it', 'en', 'de', 'fr']));
    expect(read.mapped?.event.startDate).toBe(updatedDate);
  });

  it('reads one page when only the past days left the list of a repeated event', async () => {
    const code = 'SERIES2';
    const endDate = dayOffset(30);
    const existing = { ...makeCurrentEvent(code, dayOffset(-6)), endDate, recurring: true };
    const read = async (data: object) => {
      const calls: string[] = [];
      await readGuidleKnownEvent({ code, pathSuffix: `/events/x_${code}`, locale: 'it', lastmod: null }, existing, async (_pathSuffix, locale) => {
        calls.push(locale);
        return { status: 200, undated: false, data: { ...makeLocaleData(locale, dayOffset(1)), endDate, recurring: true, ...data } };
      });
      return calls.length;
    };
    expect(await read({})).toBe(1);
    expect(await read({ endDate: dayOffset(37) })).toBe(4);
    expect(await read({ startTime: '20:00' })).toBe(4);
  });

  it('does not persist a partial four-locale confirmation after the run budget expires', async () => {
    const existing = makeCurrentEvent('BUDGET1', dayOffset(5));
    const calls: string[] = [];
    const read = await readGuidleKnownEvent(
      { code: 'BUDGET1', pathSuffix: '/events/budget_BUDGET1', locale: 'de', lastmod: '2026-12-22' },
      existing,
      async (_pathSuffix, locale) => {
        calls.push(locale);
        return { status: 200, undated: false, data: makeLocaleData(locale, dayOffset(10)) };
      },
      { deadline: 0 },
    );
    expect(calls).toEqual(['de']);
    expect(read.budgetInterrupted).toBe(true);
    expect(read.detailAttempts).toBe(0);
  });

  it('does not call a writer for a missing sitemap or an event-detail failure rate above 15%', async () => {
    const fetchLocale = vi.fn();
    const missing = await collectGuidleRefreshBatch({
      sitemapComplete: false,
      catalogo: [],
      nostri: [],
      archivio: { generatedAt: new Date().toISOString(), events: [] },
      fetchLocale,
      crawledAt: new Date().toISOString(),
    });
    const writes: unknown[] = [];
    expect(fetchLocale).not.toHaveBeenCalled();
    expect(persistGuidleRefreshBatch(missing, (batch) => writes.push(batch))).toBe(false);
    expect(writes).toEqual([]);

    const tooManyFailures = {
      sitemapComplete: true,
      detailAttempts: 20,
      detailFailures: 4,
      updatedEvents: [{}],
      visitedChanged: true,
    };
    expect(persistGuidleRefreshBatch(tooManyFailures, (batch) => writes.push(batch))).toBe(false);
    expect(writes).toEqual([]);
  });

  it('allows exactly 15% failed event details and stops on 403 or 429', () => {
    const accepted = {
      sitemapComplete: true,
      detailAttempts: 20,
      detailFailures: 3,
      updatedEvents: [{}],
      visitedChanged: true,
    };
    const writes: unknown[] = [];
    expect(persistGuidleRefreshBatch(accepted, (batch) => writes.push(batch))).toBe(true);
    expect(writes).toHaveLength(1);
    expect(guidleRefreshCanPersist(accepted)).toBe(true);
    expect(isGuidleStopStatus(403)).toBe(true);
    expect(isGuidleStopStatus(429)).toBe(true);
    expect(isGuidleStopStatus(503)).toBe(false);
  });

  it.each([403, 429])('propagates HTTP %s so no refresh writer can run', async (status) => {
    const archive = { generatedAt: new Date().toISOString(), events: [] };
    const existing = makeCurrentEvent('BLOCK01', dayOffset(3));
    const writes: unknown[] = [];
    const fetchLocale = vi.fn(async () => {
      const error = new Error(`Guidle refused the crawl (HTTP ${status})`);
      error.name = 'GuidleBlockedResponseError';
      throw error;
    });
    await expect(collectGuidleRefreshBatch({
      sitemapComplete: true,
      catalogo: [{ code: 'BLOCK01', pathSuffix: '/events/block_BLOCK01', locale: 'it', lastmod: '2026-12-22' }],
      nostri: [existing],
      archivio: archive,
      fetchLocale,
      crawledAt: new Date().toISOString(),
    })).rejects.toThrow(`HTTP ${status}`);
    expect(fetchLocale).toHaveBeenCalledTimes(1);
    expect(writes).toEqual([]);
  });

  it('confirms a disappearance only after all four locales return 404 or 410', async () => {
    const existing = makeCurrentEvent('GONE001', dayOffset(3));
    const calls: string[] = [];
    const read = await readGuidleKnownEvent(
      { code: 'GONE001', pathSuffix: '/events/gone_GONE001', locale: 'it', lastmod: '2026-12-22' },
      existing,
      async (_pathSuffix, locale) => {
        calls.push(locale);
        return { status: locale === 'fr' ? 410 : 404, htmlOk: false, undated: false, data: null };
      },
    );
    expect(calls).toHaveLength(4);
    expect(read.detailFailures).toBe(0);
    expect(read.localeFetches).toBe(4);
  });

  it('keeps an incomplete disappearance confirmation as a detail failure', async () => {
    const existing = makeCurrentEvent('GONE002', dayOffset(3));
    const read = await readGuidleKnownEvent(
      { code: 'GONE002', pathSuffix: '/events/gone_GONE002', locale: 'it', lastmod: '2026-12-22' },
      existing,
      async (_pathSuffix, locale) => ({
        status: locale === 'it' ? 404 : 503,
        htmlOk: false,
        undated: false,
        data: null,
      }),
    );
    expect(read.detailFailures).toBe(1);
    expect(read.localeFetches).toBe(4);
  });
});

describe('extractEventJsonLdOccurrences', () => {
  it('normalizes a single-object Event JSON-LD block into a one-item array', () => {
    const html = `<script type="application/ld+json">{"@type":"Event","name":"Test","startDate":"2026-07-04T19:00"}</script>`;
    const occ = extractEventJsonLdOccurrences(html);
    expect(occ).toHaveLength(1);
    expect(occ[0].name).toBe('Test');
  });

  it('flattens an array-of-occurrences Event JSON-LD block (recurring events)', () => {
    const html = `<script type="application/ld+json">[
      {"@type":"Event","name":"Weekly Tour","startDate":"2026-07-04T09:50"},
      {"@type":"Event","name":"Weekly Tour","startDate":"2026-07-11T09:50"}
    ]</script>`;
    const occ = extractEventJsonLdOccurrences(html);
    expect(occ).toHaveLength(2);
  });

  it('skips unrelated JSON-LD blocks (e.g. BreadcrumbList) and picks the Event block', () => {
    const html = `
      <script type="application/ld+json">{"@type":"BreadcrumbList","itemListElement":[]}</script>
      <script type="application/ld+json">{"@type":"Event","name":"Real Event","startDate":"2026-07-04T19:00"}</script>
    `;
    const occ = extractEventJsonLdOccurrences(html);
    expect(occ).toHaveLength(1);
    expect(occ[0].name).toBe('Real Event');
  });

  it('finds an Event subtype inside an @graph and accepts equivalent script attributes', () => {
    const html = `<script TYPE='application/ld+json'>${JSON.stringify({
      '@context': 'https://schema.org',
      '@graph': [
        { '@type': 'BreadcrumbList', itemListElement: [] },
        { '@type': ['Thing', 'MusicEvent'], name: 'Live Event', startDate: '2026-07-04T19:00' },
      ],
    })}</script>`;
    const occ = extractEventJsonLdOccurrences(html);
    expect(occ).toHaveLength(1);
    expect(occ[0]).toMatchObject({ '@type': ['Thing', 'MusicEvent'], name: 'Live Event' });
  });

  it('requires the actual type attribute and accepts unquoted JSON-LD MIME values', () => {
    const event = '{"@type":"Event","startDate":"2026-10-31"}';
    expect(extractEventJsonLdOccurrences(`<script data-type="application/ld+json">${event}</script>`)).toEqual([]);
    expect(extractEventJsonLdOccurrences(`<script type=application/ld+json>${event}</script>`)).toHaveLength(1);
  });

  it('accepts schema.org Event IRIs but rejects an external Event vocabulary', () => {
    expect(extractEventJsonLdOccurrences(
      '<script type="application/ld+json">{"@type":"https://schema.org/MusicEvent","startDate":"2026-10-31"}</script>',
    )).toHaveLength(1);
    expect(extractEventJsonLdOccurrences(
      '<script type="application/ld+json">{"@type":"https://example.test/FooEvent","startDate":"2026-10-31"}</script>',
    )).toEqual([]);
  });

  it('walks a deeply nested valid @graph without recursion overflow', () => {
    let json = '{"@type":"BreadcrumbList"}';
    for (let depth = 0; depth < 12_000; depth += 1) json = `{"@graph":${json}}`;
    expect(() => extractEventJsonLdOccurrences(`<script type=application/ld+json>${json}</script>`)).not.toThrow();
    expect(extractEventJsonLdOccurrences(`<script type=application/ld+json>${json}</script>`)).toEqual([]);
  });

  it('returns [] when there is no matching block or malformed JSON', () => {
    expect(extractEventJsonLdOccurrences('')).toEqual([]);
    expect(extractEventJsonLdOccurrences('<html></html>')).toEqual([]);
    expect(extractEventJsonLdOccurrences('<script type="application/ld+json">{not json</script>')).toEqual([]);
  });
});

// Shape measured on 16 of the 80 Guidle detail pages of crawl run 37198131294
// (2026-10-04): the organizer text is pasted verbatim into the JSON-LD string,
// raw line breaks included, so the block is not valid JSON. Anonymized.
const RAW_NEWLINE_JSON_LD = [
  '{',
  '  "@context": "http://schema.org/",',
  '  "@type": "Event",',
  '  "name": "Konzert am See",',
  '  "description": "Türöffnung: 20:00 Uhr',
  'Konzertbeginn: 20:45 Uhr',
  '\tEintritt: CHF 25.00",',
  '  "startDate": "2026-11-06T20:45",',
  '  "location": {"name": "Saal", "address": {"addressLocality": "Musterdorf"}}',
  '}',
].join('\n');

describe('Guidle JSON-LD with raw control characters inside strings', () => {
  it('reads the Event occurrence instead of dropping the block as malformed', () => {
    const occ = extractEventJsonLdOccurrences(`<script type="application/ld+json">${RAW_NEWLINE_JSON_LD}</script>`);
    expect(occ).toHaveLength(1);
    expect(occ[0].name).toBe('Konzert am See');
    expect(occ[0].startDate).toBe('2026-11-06T20:45');
    expect(occ[0].description).toBe('Türöffnung: 20:00 Uhr\nKonzertbeginn: 20:45 Uhr\n\tEintritt: CHF 25.00');
  });

  it('maps the detail page instead of reporting it as parser drift', () => {
    const mapped = mapDetailPageToLocaleData(buildDetailHtml({ jsonLd: RAW_NEWLINE_JSON_LD }), 'de');
    expect(mapped?.title).toBe('Konzert am See');
    expect(mapped?.startDate).toBe('2026-11-06');
    expect(mapped?.startTime).toBe('20:45');
    expect(mapped?.description).toBe('Türöffnung: 20:00 Uhr Konzertbeginn: 20:45 Uhr Eintritt: CHF 25.00');
  });
});

const DOM_ONLY_DETAIL_HTML = `<!doctype html><html><head>
  <meta property="og:image" content="https://www.guidle.com/imagekit/dom-only.jpg">
</head><body><main class="content"><section class="section-detailpage">
  <offer-details-app offer-id="1324734280"></offer-details-app>
  <header>
    <h2><span itemprop="eventType">Pop, Konzerte &amp; Musikveranstaltungen</span></h2>
    <h1><span itemprop="summary">Schlagerfestival St.Gallen</span></h1>
    <h3>St. Gallen</h3>
  </header>
  <p itemprop="description">Ein Abend mit Live-Musik.</p>
  <time class="bigdate" datetime="2027-04-03">Samstag 3. April 2027</time>
  <div class="accordion-wrap"><h3>Datum</h3><div class="accordion">
    <div class="schedule-row"><div class="date-label">03.04.2027 bis 04.04.2027</div><div class="time-label">19:00 - 01:00 Uhr</div></div>
  </div></div>
  <div class="accordion-wrap"><h3>Kategorie</h3><div class="accordion"><ul><li>Festival</li></ul></div></div>
</section></main></body></html>`;

describe('Guidle server-rendered detail fallback', () => {
  it('maps the native semantic date when a real detail page omits JSON-LD', () => {
    expect(extractEventJsonLdOccurrences(DOM_ONLY_DETAIL_HTML)).toEqual([]);
    expect(mapDetailPageToLocaleData(DOM_ONLY_DETAIL_HTML, 'de')).toMatchObject({
      title: 'Schlagerfestival St.Gallen',
      description: 'Ein Abend mit Live-Musik.',
      startDate: '2027-04-03',
      startTime: '19:00',
      endDate: '2027-04-03',
      recurring: false,
      addressLocality: 'St. Gallen',
      imageSourceUrl: 'https://www.guidle.com/imagekit/dom-only.jpg',
      category: 'Festival',
    });

    const semanticDateWithoutPresentationClass = DOM_ONLY_DETAIL_HTML.replace(
      'class="bigdate" datetime="2027-04-03"',
      'datetime="2026-11-06"',
    );
    expect(mapDetailPageToLocaleData(semanticDateWithoutPresentationClass, 'de')).toMatchObject({
      startDate: '2026-11-06',
    });

    const invalidDate = DOM_ONLY_DETAIL_HTML.replace('datetime="2027-04-03"', 'datetime="2026-02-30"');
    expect(mapDetailPageToLocaleData(invalidDate, 'de')).toBeNull();
  });

  it('maps an absolute native date range when Guidle omits semantic date markup', () => {
    const textualDate = DOM_ONLY_DETAIL_HTML
      .replace('<time class="bigdate" datetime="2027-04-03">Samstag 3. April 2027</time>', '')
      .replace(
        '<div class="schedule-row"><div class="date-label">03.04.2027 bis 04.04.2027</div><div class="time-label">19:00 - 01:00 Uhr</div></div>',
        '</div><br>Sonntag, 10. Juli 17:00 Uhr – Freitag, 15. Juli 2022 12:00 Uhr<div>',
      );
    expect(mapDetailPageToLocaleData(textualDate, 'de')).toMatchObject({
      startDate: '2022-07-10',
      endDate: '2022-07-15',
    });

    const sharedMonthRange = textualDate.replace(
      'Sonntag, 10. Juli 17:00 Uhr – Freitag, 15. Juli 2022 12:00 Uhr',
      '18.–20. November 2026',
    );
    expect(mapDetailPageToLocaleData(sharedMonthRange, 'de')).toMatchObject({
      startDate: '2026-11-18',
      endDate: '2026-11-20',
    });
  });

  it('distinguishes a genuinely undated detail from an unparsed absolute date', () => {
    const undated = DOM_ONLY_DETAIL_HTML
      .replace('<time class="bigdate" datetime="2027-04-03">Samstag 3. April 2027</time>', '')
      .replace('<div class="schedule-row"><div class="date-label">03.04.2027 bis 04.04.2027</div><div class="time-label">19:00 - 01:00 Uhr</div></div>', '')
      .replace('</div></div>\n  <div class="accordion-wrap"><h3>Kategorie</h3>', '</div><br>Mittwoch: 14.00 bis 16.00 Uhr</div>\n  <div class="accordion-wrap"><h3>Kategorie</h3>');
    expect(isUndatedGuidleListing(undated, '/kurse/duebendorf/internationale-taenze_AbaBwNG')).toBe(true);

    const brokenSemanticDate = undated.replace('Mittwoch: 14.00 bis 16.00 Uhr', '<div class="date-label">03.04.2027</div>');
    expect(isUndatedGuidleListing(brokenSemanticDate, '/veranstaltungen/st-gallen/event_AyBvpP9')).toBe(false);

    const missingNativeDateDeclaration = undated.replace(/<div class="accordion-wrap"><h3>Datum<\/h3>[\s\S]*?<div class="accordion-wrap"><h3>Kategorie<\/h3>/, '<div class="accordion-wrap"><h3>Kategorie</h3>');
    expect(isUndatedGuidleListing(missingNativeDateDeclaration, '/eventi/foo_X')).toBe(false);
    expect(isUndatedGuidleListing('<main><h1>Generic page</h1></main>', '/veranstaltungen/example_A123456')).toBe(false);
  });
});

// Shape measured on the film catalog entries (`kino-nach-film/ohne-ortsangabe/…`)
// sampled 2026-10-04: no JSON-LD at all, and the microdata block declares an
// EMPTY startDate. The source publishes no schedule, so there is nothing to
// parse. Anonymized.
const UNDATED_LISTING_HTML = `<!doctype html><html><head><title>Film - Schweiz (ohne Ortsangabe) - Guidle</title></head><body>
  <div itemscope itemtype="http://schema.org/Event">
    <span itemprop="eventType">Kinofilm</span>
    <meta itemprop="startDate" content="" />
    <span itemprop="location">Schweiz (ohne Ortsangabe)</span>
  </div></body></html>`;
const UNDATED_FILM_CATALOG_PATH = '/kino-nach-film/ohne-ortsangabe/film_A123456';

describe('isUndatedGuidleListing', () => {
  it('recognizes a page that declares an empty startDate and carries no Event JSON-LD', () => {
    expect(isUndatedGuidleListing(UNDATED_LISTING_HTML, UNDATED_FILM_CATALOG_PATH)).toBe(true);
  });

  it.each([
    '/kino-nach-film/ohne-ortsangabe/film_A123456',
    '/cinema-by-movie/ohne-ortsangabe/film_A123456',
    '/cinema-by-movie/sans-indication-de-lieu/film_A123456',
    '/kino-nach-film/senza-posizione/film_A123456',
  ])('recognizes every verified segment of the film catalog (%s)', (pathSuffix) => {
    expect(isUndatedGuidleListing(UNDATED_LISTING_HTML, pathSuffix)).toBe(true);
  });

  it('does not excuse other film or location-less sections that were not verified', () => {
    expect(isUndatedGuidleListing(UNDATED_LISTING_HTML, '/kino/filmarchiv/film_A123456')).toBe(false);
    expect(isUndatedGuidleListing(UNDATED_LISTING_HTML, '/veranstaltungen/ohne-ortsangabe/event_A123456')).toBe(false);
  });

  it('requires the positive film-catalog discriminator before excusing malformed markup', () => {
    const brokenNonCatalogEvent = '<script type="application/ld+json">{malformed Event</script>'
      + '<meta itemprop="startDate" content="">';
    expect(isUndatedGuidleListing(brokenNonCatalogEvent, '/veranstaltungen/zug/event_A123456')).toBe(false);
    expect(isUndatedGuidleListing(UNDATED_LISTING_HTML)).toBe(false);
  });

  it('does not excuse a page whose startDate is filled: that is drift', () => {
    expect(isUndatedGuidleListing(
      UNDATED_LISTING_HTML.replace('content=""', 'content="2026-11-06T20:45"'),
      UNDATED_FILM_CATALOG_PATH,
    )).toBe(false);
  });

  it('does not excuse a page without any startDate declaration: that is drift', () => {
    expect(isUndatedGuidleListing('<html><body><span itemprop="eventType">Festival</span></body></html>')).toBe(false);
    expect(isUndatedGuidleListing('')).toBe(false);
  });

  it('does not excuse a page that has a readable Event JSON-LD block', () => {
    expect(isUndatedGuidleListing(buildDetailHtml(), UNDATED_FILM_CATALOG_PATH)).toBe(false);
  });
});

describe('classifyUnmappedGuidleDetail', () => {
  it('calls an event gone only when every locale answered 404 or 410', () => {
    expect(classifyUnmappedGuidleDetail([410, 410, 410, 410])).toBe('gone');
    expect(classifyUnmappedGuidleDetail([404, 410, 404, 404])).toBe('gone');
  });

  it('treats HTML that did not parse as drift', () => {
    expect(classifyUnmappedGuidleDetail([200, 410, 410, 410])).toBe('drift');
    expect(classifyUnmappedGuidleDetail([200, 200, 200, 200])).toBe('drift');
  });

  it('calls a detail undated only when every locale that answered declared no schedule', () => {
    expect(classifyUnmappedGuidleDetail([200, 200, 200, 200], [true, true, true, true])).toBe('undated');
    expect(classifyUnmappedGuidleDetail([200, 410, 200, 410], [true, false, true, false])).toBe('undated');
    expect(classifyUnmappedGuidleDetail([200, 200, 200, 200], [true, false, true, true])).toBe('drift');
  });

  it('lets any transient or non-definitive locale failure override undated', () => {
    expect(classifyUnmappedGuidleDetail([200, 503], [true, false])).toBe('unreachable');
    expect(classifyUnmappedGuidleDetail([200, 429], [true, false])).toBe('unreachable');
    expect(classifyUnmappedGuidleDetail([200, 0], [true, false])).toBe('unreachable');
  });

  it('keeps a missing answer (network, WAF, 5xx, rate limit) as an unreachable failure, not a disappearance', () => {
    expect(classifyUnmappedGuidleDetail([0, 0, 0, 0])).toBe('unreachable');
    expect(classifyUnmappedGuidleDetail([410, 410, 0, 410])).toBe('unreachable');
    expect(classifyUnmappedGuidleDetail([403, 403, 403, 403])).toBe('unreachable');
    expect(classifyUnmappedGuidleDetail([503, 410, 410, 410])).toBe('unreachable');
    expect(classifyUnmappedGuidleDetail([429, 429, 429, 429])).toBe('unreachable');
    expect(classifyUnmappedGuidleDetail([])).toBe('unreachable');
  });
});

describe('guidleEmptyRunOutcome', () => {
  it('treats all 2xx empty-body detail responses as parser drift, not transient', () => {
    const responses = [200, 200, 200, 200].map(status => ({ status, text: '' }));
    const successfulDetailFetches = responses.filter(({ status }) => status >= 200 && status < 300).length;
    expect(guidleEmptyRunOutcome({ mappedCount: 0, goneCount: 0, undatedCount: 0, successfulDetailFetches }))
      .toBe('drift');
    expect(guidleEmptyRunOutcome({ mappedCount: 0, goneCount: 0, undatedCount: 0, successfulDetailFetches: 0 }))
      .toBe('transient');
  });
});

describe('guidleDetailFailureAccounting', () => {
  const outcomes = (counts: Record<string, number>) => Object.entries(counts).flatMap(([kind, n]) =>
    Array.from({ length: n }, (_, i) => ({ id: `guidle:${kind}${i}`, kind })));
  const policy = (acc: ReturnType<typeof guidleDetailFailureAccounting>) => applyDetailFailureReuse({
    freshRows: [],
    failedIdentities: acc.detailFailureIds,
    attemptedCount: acc.detailAttemptCount,
    previousRows: [],
    identityOf: (event: { id?: string }) => event?.id,
  });

  it('keeps a confirmed disappearance out of the parse-failure ratio, numerator and denominator', () => {
    const run = outcomes({ mapped: 77, drift: 1, gone: 2 });
    const acc = guidleDetailFailureAccounting(run);
    const gone = run.filter(o => o.kind === 'gone').map(o => o.id);
    const drift = run.filter(o => o.kind === 'drift').map(o => o.id);
    expect(acc.goneIds).toEqual(gone);
    expect(acc.detailFailureIds).toEqual(drift);
    expect(acc.detailAttemptCount).toBe(run.length - gone.length);
    expect(policy(acc).canPublish).toBe(true);
  });

  it('keeps undated source listings out of the ratio without reporting them as disappeared', () => {
    const run = outcomes({ mapped: 20, undated: 35, drift: 1, gone: 4 });
    const acc = guidleDetailFailureAccounting(run);
    const undated = run.filter(o => o.kind === 'undated').map(o => o.id);
    expect(acc.undatedIds).toEqual(undated);
    expect(acc.goneIds.some(id => undated.includes(id))).toBe(false);
    expect(acc.detailFailureIds).toEqual(run.filter(o => o.kind === 'drift').map(o => o.id));
    expect(acc.detailAttemptCount).toBe(run.length - undated.length - acc.goneIds.length);
    expect(policy(acc).canPublish).toBe(true);
  });

  it('still fails closed on real parser drift above the threshold', () => {
    const acc = guidleDetailFailureAccounting(outcomes({ mapped: 61, drift: 17, gone: 2 }));
    expect(policy(acc).withinGrace).toBe(false);
    expect(policy(acc).canPublish).toBe(false);
  });

  it('still fails closed when the source is unreachable instead of calling it gone', () => {
    const run = outcomes({ unreachable: 80 });
    const acc = guidleDetailFailureAccounting(run);
    expect(acc.goneIds).toEqual([]);
    expect(acc.detailFailureIds).toEqual(run.map(o => o.id));
    expect(policy(acc).canPublish).toBe(false);
  });

  it('a gone event does not dilute the ratio: the denominator shrinks with it', () => {
    // 12 drift over 70 parseable details is 17%: over the threshold even if
    // 10 confirmed disappearances would have brought it to 15% of 80.
    const acc = guidleDetailFailureAccounting(outcomes({ mapped: 58, drift: 12, gone: 10 }));
    expect(policy(acc).canPublish).toBe(false);
  });
});

describe('summarizeOccurrences', () => {
  it('returns null for an empty list', () => {
    expect(summarizeOccurrences([])).toBeNull();
  });

  it('derives startDate/startTime from a single occurrence, recurring:false', () => {
    const info = summarizeOccurrences([{ startDate: '2026-07-04T19:30', endDate: '2026-07-04T22:00' }]);
    expect(info).toEqual({ startDate: '2026-07-04', startTime: '19:30', endDate: '2026-07-04', recurring: false });
  });

  it('spans earliest→latest and flags recurring:true for multiple occurrences', () => {
    const info = summarizeOccurrences([
      { startDate: '2026-07-11T09:50' },
      { startDate: '2026-07-04T09:50' },
      { startDate: '2026-07-18T09:50' },
    ]);
    expect(info?.startDate).toBe('2026-07-04');
    expect(info?.endDate).toBe('2026-07-18');
    expect(info?.recurring).toBe(true);
  });
});

describe('extractAddress', () => {
  it('reads street + postalCode from a PostalAddress', () => {
    expect(extractAddress({ streetAddress: 'Piazza Grande 1', postalCode: '6600' })).toEqual({
      street: 'Piazza Grande 1',
      postalCode: '6600',
    });
  });

  it('normalizes encoded address fields before publishing them', () => {
    expect(extractAddress({ streetAddress: 'Hauptstrasse &amp; 1', postalCode: '6600' })).toEqual({
      street: 'Hauptstrasse & 1',
      postalCode: '6600',
    });
  });

  it('returns undefined when absent/empty', () => {
    expect(extractAddress(undefined)).toBeUndefined();
    expect(extractAddress({})).toBeUndefined();
  });
});

describe('parsePriceText', () => {
  it('takes the cheapest numeric amount found', () => {
    expect(parsePriceText('CHF 10.00 pro Person, Kinder CHF 5.00')).toEqual({ amount: 5, currency: 'CHF', isFree: false });
    expect(parsePriceText('CHF10')).toEqual({ amount: 10, currency: 'CHF', isFree: false });
    expect(parsePriceText('10CHF')).toEqual({ amount: 10, currency: 'CHF', isFree: false });
    expect(parsePriceText('CHF 20 (EUR 22)')).toEqual({ amount: 20, currency: 'CHF', isFree: false });
    expect(parsePriceText('20 euro')).toEqual({ amount: 20, currency: 'EUR', isFree: false });
    expect(parsePriceText('CHF 20, 20:00')).toEqual({ amount: 20, currency: 'CHF', isFree: false });
    expect(parsePriceText('Free for children under 12, adults CHF 20')).toEqual({ amount: 20, currency: 'CHF', isFree: false });
    expect(parsePriceText('Bambini gratuiti, adulti CHF 20')).toEqual({ amount: 20, currency: 'CHF', isFree: false });
    expect(parsePriceText('Admission for 2 adults CHF 20')).toEqual({ amount: 20, currency: 'CHF', isFree: false });
    expect(parsePriceText('Admission: 20')).toEqual({ amount: 20, currency: 'CHF', isFree: false });
    expect(parsePriceText('Admission: 2 adults CHF 20')).toEqual({ amount: 20, currency: 'CHF', isFree: false });
    expect(parsePriceText('Ingresso: 20')).toEqual({ amount: 20, currency: 'CHF', isFree: false });
    expect(parsePriceText('children under 12 are free, adults CHF 20')).toEqual({ amount: 20, currency: 'CHF', isFree: false });
    expect(parsePriceText('Parcheggio gratis, ingresso CHF 20')).toEqual({ amount: 20, currency: 'CHF', isFree: false });
    expect(parsePriceText('Bambini gratis, ingresso su richiesta')).toEqual({ amount: null, currency: 'CHF', isFree: false });
    expect(parsePriceText('20 €')).toEqual({ amount: 20, currency: 'EUR', isFree: false });
    expect(parsePriceText('20 Fr.')).toEqual({ amount: 20, currency: 'CHF', isFree: false });
    expect(parsePriceText('CHF 1000.00')).toEqual({ amount: 1000, currency: 'CHF', isFree: false });
    expect(parsePriceText('CHF 100000')).toEqual({ amount: 100000, currency: 'CHF', isFree: false });
    expect(parsePriceText('10–20 CHF')).toEqual({ amount: 10, currency: 'CHF', isFree: false });
    expect(parsePriceText('Admission free, parking CHF 5')).toEqual({ amount: 0, currency: 'CHF', isFree: true });
    expect(parsePriceText('Parking free. Admission CHF 20')).toEqual({ amount: 20, currency: 'CHF', isFree: false });
    expect(parsePriceText('Price 20, call +41 91 123 45 67')).toEqual({ amount: 20, currency: 'CHF', isFree: false });
    expect(parsePriceText('Prezzi: 20')).toEqual({ amount: 20, currency: 'CHF', isFree: false });
    expect(parsePriceText('Tariffe: 20')).toEqual({ amount: 20, currency: 'CHF', isFree: false });
    expect(parsePriceText('Entry free, adults CHF 20')).toEqual({ amount: 20, currency: 'CHF', isFree: false });
    expect(parsePriceText('Price: 41 91 123 45 67').amount).toBeNull();
    expect(parsePriceText('ticketEUR20').amount).toBeNull();
    expect(parsePriceText('2024CHF').amount).toBeNull();
    expect(parsePriceText('Price: call +41 91 123 45 67 CHF')).toEqual({ amount: null, currency: 'CHF', isFree: false });
    expect(parsePriceText('Parking: CHF 5, Admission free')).toEqual({ amount: 0, currency: 'CHF', isFree: true });
    expect(parsePriceText('10.– CHF')).toEqual({ amount: 10, currency: 'CHF', isFree: false });
    expect(parsePriceText('Admission free, call +41 91 123 45 67')).toEqual({ amount: 0, currency: 'CHF', isFree: true });
    expect(parsePriceText('Gratuit pour tous')).toEqual({ amount: 0, currency: 'CHF', isFree: true });
    expect(parsePriceText('Gratis per tutti')).toEqual({ amount: 0, currency: 'CHF', isFree: true });
    expect(parsePriceText('Free for all')).toEqual({ amount: 0, currency: 'CHF', isFree: true });
    expect(parsePriceText('Price: 10 CHF/person')).toEqual({ amount: 10, currency: 'CHF', isFree: false });
    expect(parsePriceText('Freier Eintritt')).toEqual({ amount: 0, currency: 'CHF', isFree: true });
    expect(parsePriceText('entrées gratuites')).toEqual({ amount: 0, currency: 'CHF', isFree: true });
    expect(parsePriceText('Access free')).toEqual({ amount: 0, currency: 'CHF', isFree: true });
    expect(parsePriceText('Accesso gratuito')).toEqual({ amount: 0, currency: 'CHF', isFree: true });
    expect(parsePriceText('accès gratuit')).toEqual({ amount: 0, currency: 'CHF', isFree: true });
    expect(parsePriceText('Gratuits pour tous')).toEqual({ amount: 0, currency: 'CHF', isFree: true });
    expect(parsePriceText('Gratuites pour tous')).toEqual({ amount: 0, currency: 'CHF', isFree: true });
    expect(parsePriceText('Accès gratuits')).toEqual({ amount: 0, currency: 'CHF', isFree: true });
  });

  it('recognizes free-language keywords when there is no number', () => {
    expect(parsePriceText('Eintritt frei')).toEqual({ amount: 0, currency: 'CHF', isFree: true });
    expect(parsePriceText('Ingresso libero')).toEqual({ amount: 0, currency: 'CHF', isFree: true });
  });

  it('falls back to amount:null when unparseable', () => {
    expect(parsePriceText('Su richiesta')).toEqual({ amount: null, currency: 'CHF', isFree: false });
  });

  it('returns undefined for empty input', () => {
    expect(parsePriceText('')).toBeUndefined();
    expect(parsePriceText(undefined)).toBeUndefined();
  });

  it.each([
    'gratis', 'gratuito', 'gratuit', 'gratuite', 'kostenlos', 'Eintritt frei', 'free entry',
    'free admission', 'ingresso libero', 'ingresso gratuito', 'entrée libre', 'entrée gratuite',
  ])('records localized free-access evidence: %s', (label) => {
    const parsed = parsePriceText(label);
    expect(parsed).toMatchObject({ amount: 0, currency: 'CHF', isFree: true });
    expect(parsed.evidence).toBe('label-free');
  });

  it('accepts explicit zero tariffs and ignores dates, phones and identifiers', () => {
    expect(parsePriceText('CHF 0')).toMatchObject({ amount: 0, isFree: true });
    expect(parsePriceText('0.–')).toMatchObject({ amount: 0, isFree: true });
    expect(parsePriceText("CHF 1'000")).toMatchObject({ amount: 1000, isFree: false });
    expect(parsePriceText('CHF 1.234,50')).toMatchObject({ amount: 1234.5, isFree: false });
    expect(parsePriceText('20')).toMatchObject({ amount: 20, isFree: false });
    expect(parsePriceText('CHF10')).toMatchObject({ amount: 10, currency: 'CHF', isFree: false });
    expect(parsePriceText('10CHF')).toMatchObject({ amount: 10, currency: 'CHF', isFree: false });
    expect(parsePriceText('CHF 20 (EUR 22)')).toMatchObject({ amount: 20, currency: 'CHF', isFree: false });
    expect(parsePriceText('Ingresso 20 franchi, Bambini gratis')).toMatchObject({ amount: 20, isFree: false });
    expect(parsePriceText('children are free, adults 20')).toMatchObject({ amount: 20, isFree: false });
    expect(parsePriceText('Kids 0–5 free, adults CHF 20')).toMatchObject({ amount: 20, isFree: false });
    expect(parsePriceText('Bambini gratuiti, adulti CHF 20')).toMatchObject({ amount: 20, isFree: false });
    expect(parsePriceText('2026-07-04')).toMatchObject({ amount: null, isFree: false });
    expect(parsePriceText('+41 91 555 12 34')).toMatchObject({ amount: null, isFree: false });
    expect(parsePriceText('ID 123456')).toMatchObject({ amount: null, isFree: false });
  });
});

// Provenance stamps (owner decision 2026-10-04): the accordion is tariff text,
// the JSON-LD Offer is Guidle's structured field.
const PRICE_ACCORDION = { priceSource: 'guidle', priceField: 'price-accordion-tariff' };
const OFFER_PRICE = { priceSource: 'guidle', priceField: 'offers.price' };

function buildDetailHtml({
  locale = 'de',
  categoryLabel = 'Kategorie',
  categoryValue = 'Konzert',
  priceLabel = 'Preis',
  priceValue = 'CHF 20.00 pro Person',
  geoPosition = '47.1661118;8.5151648',
  geoRegion = 'CH-ZG',
  jsonLd = '{"@type":"Event","name":"Zytturm Konzert","description":"Ein tolles Konzert.","startDate":"2026-07-04T19:00","location":{"name":"Zytturm","address":{"streetAddress":"Kolinplatz 1","postalCode":"6300","addressLocality":"Zug"}},"image":"https://www.guidle.com/imagekit/abc.jpg"}',
} = {}) {
  return `<!doctype html><html lang="${locale}"><head>
    <meta name="geo.position" content="${geoPosition}" />
    <meta name="geo.region" content="${geoRegion}" />
    <script type="application/ld+json">${jsonLd}</script>
  </head><body>
    <div class="accordion-wrap"><h3>${categoryLabel}</h3><div class="accordion"><ul><li>${categoryValue}</li></ul></div></div>
    <div class="accordion-wrap"><h3>${priceLabel}</h3><div class="accordion">${priceValue}</div></div>
  </body></html>`;
}

describe('extractCategory / extractPrice / extractGeoAndCanton (DOM accordion + meta scraping)', () => {
  it('reads category and price from locale-labelled accordion blocks', () => {
    const doc = new JSDOM(buildDetailHtml()).window.document;
    expect(extractCategory(doc, 'de')).toBe('Konzert');
    expect(extractPrice(doc, 'de')).toEqual({ amount: 20, currency: 'CHF', isFree: false, ...PRICE_ACCORDION });
  });

  it('matches the it/en/fr accordion label translations', () => {
    const it = new JSDOM(buildDetailHtml({ locale: 'it', categoryLabel: 'Categoria', categoryValue: 'Concerto', priceLabel: 'Prezzo' })).window.document;
    expect(extractCategory(it, 'it')).toBe('Concerto');
    expect(extractPrice(it, 'it')).toEqual({ amount: 20, currency: 'CHF', isFree: false, ...PRICE_ACCORDION });

    const fr = new JSDOM(buildDetailHtml({ locale: 'fr', categoryLabel: 'Catégorie', priceLabel: 'Prix' })).window.document;
    expect(extractCategory(fr, 'fr')).toBe('Konzert');

    const en = new JSDOM(buildDetailHtml({ locale: 'en', categoryLabel: 'Category', priceLabel: 'Price' })).window.document;
    expect(extractCategory(en, 'en')).toBe('Konzert');
  });

  it('returns undefined when the expected accordion label is missing', () => {
    const doc = new JSDOM(buildDetailHtml({ categoryLabel: 'Something Else' })).window.document;
    expect(extractCategory(doc, 'de')).toBeUndefined();
  });

  it('reads geo + canton from meta tags', () => {
    const doc = new JSDOM(buildDetailHtml()).window.document;
    expect(extractGeoAndCanton(doc)).toEqual({ geo: { lat: 47.1661118, lng: 8.5151648 }, canton: 'ZG' });
  });

  it('returns undefined geo/canton when meta tags are absent', () => {
    const doc = new JSDOM('<html><head></head><body></body></html>').window.document;
    expect(extractGeoAndCanton(doc)).toEqual({ geo: undefined, canton: undefined });
  });
});

describe('a price text that is one CHF price', () => {
  it.each([
    ['CHF 20.00', 20],
    ['Eintritt: CHF 15.–', 15],
    ['<p><b>Entrata</b> 12.50 CHF</p>', 12.5],
    ['Prix&nbsp;: CHF&nbsp;1’250.-', 1250],
    ['Eintrittspreis CHF 8', 8],
  ])('reads %s', (text, amount) => {
    expect(exactChfPrice(text)).toBe(amount);
  });

  it.each([
    ['two numbers', 'CHF 20 / 15'],
    ['two lines', '<p>CHF 1</p><p>50</p>'],
    ['a range', 'CHF 20–30'],
    ['a minimum, de', 'ab CHF 20'],
    ['a minimum, it', 'da CHF 20'],
    ['a minimum, fr', 'dès CHF 20'],
    ['an age group', 'Kinder CHF 5'],
    ['a discount', 'CHF 20, ridotto su richiesta'],
    ['a price per head', 'CHF 20.00 pro Person'],
    ['a course fee', 'Kurs CHF 180'],
    ['no currency', 'Eintritt 20'],
    ['a currency that is not written as CHF', 'Eintritt Fr. 20.-'],
    ['another currency', 'EUR 20'],
    ['free admission', 'Eintritt frei'],
    ['zero', 'CHF 0.00'],
    ['an ambiguous thousand', 'CHF 1.250'],
  ])('leaves out %s', (_label, text) => {
    expect(exactChfPrice(text)).toBeUndefined();
  });

  it('stamps its own field, and only while every language says the same', () => {
    const exact = { amount: 20, currency: 'CHF', isFree: false, priceSource: 'guidle', priceField: 'price-accordion-exact' };
    const priceOf = (value: string) => extractPrice(new JSDOM(buildDetailHtml({ priceValue: value })).window.document, 'de');
    expect(priceOf('<p>Eintritt: CHF 20.–</p>')).toEqual(exact);
    expect(priceOf('<p>CHF 20.– / CHF 15.–</p>')).toEqual({ ...exact, amount: 15, priceField: 'price-accordion-tariff' });
    const startDate = new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10);
    const locale = (price?: object) => ({ url: 'https://www.guidle.com/it/eventi/serata_AAAAAAA', title: 'Serata delle lanterne', startDate, endDate: startDate, price });
    const mapped = (it: object | undefined, de: object | undefined) => mapGuidleEvent('AAAAAAA', { it: locale(it), de: locale(de) })?.event.price;
    expect(mapped(exact, exact)).toEqual(exact);
    expect(mapped(exact, undefined)).toEqual(exact);
    const tariff = { ...exact, priceField: 'price-accordion-tariff' };
    expect(mapped(exact, { ...tariff, amount: 15 })).toEqual({ ...tariff, amount: 15 });
    expect(mapped(exact, { ...exact, amount: 25 })).toEqual(tariff);
    const free = { ...tariff, amount: 0, isFree: true };
    expect(mapped(free, free)).toEqual(free);
    expect(mapped(free, { ...tariff, amount: 25 })).toEqual({ ...tariff, amount: 25 });
    expect(mapped(tariff, { ...tariff, currency: 'EUR' })).toEqual({ amount: null, currency: 'CHF', isFree: false });
    const offer = { ...exact, amount: 25, ...OFFER_PRICE };
    expect(mapped(exact, offer)).toEqual(offer);
  });
});

// Real tariff boxes of guidle.com (2027-01-01), without names.
describe('the lowest price of a tariff box', () => {
  const read = (markup: string) => {
    const price = eventTariffPrice(markup, 'guidle', 'price-accordion');
    if (price?.amount == null) return 'unknown';
    return price.isFree ? 'free' : `${price.priceField.endsWith('-exact') ? '' : 'from '}${price.currency} ${price.amount}`;
  };

  it.each([
    ['the number of a category is not a price', '<p>1. Kat: 113,75 CHF<br>2. Kat: 98,75 CHF<br>3. Kat: 42,75 CHF</p>', 'from CHF 42.75'],
    ['one line per item', '<ul><li>Sitzplatz: 74,80 CHF</li><li>Stehplatz: 54,20 CHF</li></ul>', 'from CHF 54.2'],
    ['a list without spaces', 'CHF 30/20/10', 'from CHF 10'],
    ['a list to the cent', '<p>CHF 12.00 / 10.00 / 6.00</p>', 'from CHF 6'],
    ['hours after a slash', 'CHF 15/3h', 'from CHF 15'],
    ['a child rate of zero', '<p>Erwachsene CHF 30.00</p><p>Student CHF 25.00</p><p>Kultur GA CHF 0.00</p>', 'from CHF 25'],
    ['children free', '<p>CHF 18.00 / 15.00</p><p>Bis 18 Jahre: Eintritt frei</p>', 'from CHF 15'],
    ['a supplement', 'CHF 16.00/19.00 (Erwachsene plus CHF 5.00)', 'from CHF 16'],
    ['a discount', 'CHF 40, mit Ausweis CHF 5 Rabatt', 'from CHF 40'],
    ['parking', 'Eintritt CHF 20, Parkplatz: CHF 5', 'from CHF 20'],
    ['euro', '28.00€ - 46.00€', 'from EUR 28'],
    ['one price', '<p>Eintritt: CHF 15.–</p>', 'CHF 15'],
    ['free', '<p>Eintritt frei</p>', 'free'],
    ['free, with a collection', 'Ingresso libero, offerta libera', 'free'],
  ])('%s', (_label, markup, expected) => {
    expect(read(markup)).toBe(expected);
  });

  it.each([
    ['a range that starts at zero', '<p>de CHF 0.- à CHF 30.-</p>'],
    ['a range that starts at zero, with one currency', 'CHF 0 bis 20'],
    ['a free minimum', '<p>minimum price: Free</p><p>maximum price: CHF 40</p>'],
    ['a lower amount without its currency', '<p>CHF 30.00, 40.00, 50.00 | erm. 20.00</p>'],
    ['free admission, and a meal to pay', '<p>Eintritt frei</p><p>Essen CHF 25</p>'],
    ['a suggested contribution', '<p>Empfohlene Kollekte: CHF 15.-</p>'],
    ['a suggested tariff', '<p>Tarif suggéré: CHF 40</p>'],
    ['on request', '<p>auf Anfrage</p>'],
  ])('gives no amount for %s', (_label, markup) => {
    expect(read(markup)).toBe('unknown');
  });
});

describe('schedule facts of a Guidle page', () => {
  const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const occurrence = (days: number, start: string, end?: string) => ({
    '@type': 'Event', name: 'Serata delle lanterne', startDate: `${day(days)}T${start}`, ...(end ? { endDate: `${day(days)}T${end}` } : {}),
  });
  const read = (occurrences: object[], extra = '') => mapDetailPageToLocaleData(
    buildDetailHtml({ jsonLd: JSON.stringify(occurrences) }).replace('</body>', `${extra}</body>`), 'it', 'https://www.guidle.com/it/eventi/serata_AAAAAAA',
  );

  it('lists the days of a repeated event and the end hour they share', () => {
    expect(read([occurrence(9, '20:00', '22:00'), occurrence(2, '20:00', '22:00')])).toMatchObject({
      startDate: day(2), endDate: day(9), startTime: '20:00', endTime: '22:00', recurring: true, occurrenceDates: [day(2), day(9)],
    });
    const unknownEnd = read([occurrence(2, '00:00', '00:00'), occurrence(9, '00:00', '00:00')]);
    expect(unknownEnd).toMatchObject({ occurrenceDates: [day(2), day(9)] });
    expect(unknownEnd).not.toHaveProperty('endTime');
    expect(read([occurrence(2, '20:00')])).not.toHaveProperty('occurrenceDates');
  });

  it('writes "every day" instead of the list when the page gives each day up to the last', () => {
    const days = Array.from({ length: 12 }, (_, index) => occurrence(index, '14:00', '17:00'));
    const daily = read(days);
    expect(daily).toMatchObject({ startDate: day(0), endDate: day(11), endTime: '17:00', everyDay: true });
    expect(daily).not.toHaveProperty('occurrenceDates');
    const closedOnce = read(days.filter((_, index) => index !== 4));
    expect(closedOnce).not.toHaveProperty('everyDay');
    expect(closedOnce?.occurrenceDates).toHaveLength(10);
  });

  it('takes the ticket link the page declares', () => {
    const link = (href: string) => read([occurrence(2, '20:00')], `<a id="ticketingUrl" href="${href}">Compra i biglietti</a>`);
    expect(link('https://tickets.example/event/5')).toMatchObject({ ticketUrl: 'https://tickets.example/event/5' });
    expect(link('https://tickets.example/')).not.toHaveProperty('ticketUrl');
  });

  it('reads the end hour next to the start on a page without JSON-LD', () => {
    const page = (label: string) => mapDetailPageToLocaleData(DOM_ONLY_DETAIL_HTML.replace('19:00 - 01:00 Uhr', label), 'de');
    expect(page('08:00 - 12:00')).toMatchObject({ startTime: '08:00', endTime: '12:00' });
    expect(page('08:00')).not.toHaveProperty('endTime');
    expect(page('19:00 - 01:00 Uhr')).toMatchObject({ startTime: '19:00', endDate: '2027-04-03' });
    expect(page('19:00 - 01:00 Uhr')).not.toHaveProperty('endTime');
  });
});

describe('mapDetailPageToLocaleData', () => {
  it('maps a full detail page into a flat locale-data record', () => {
    const mapped = mapDetailPageToLocaleData(buildDetailHtml(), 'de');
    expect(mapped).toEqual({
      title: 'Zytturm Konzert',
      description: 'Ein tolles Konzert.',
      startDate: '2026-07-04',
      startTime: '19:00',
      endDate: '2026-07-04',
      recurring: false,
      venue: 'Zytturm',
      address: { street: 'Kolinplatz 1', postalCode: '6300' },
      addressLocality: 'Zug',
      imageSourceUrl: 'https://www.guidle.com/imagekit/abc.jpg',
      category: 'Konzert',
      price: { amount: 20, currency: 'CHF', isFree: false, ...PRICE_ACCORDION },
      geo: { lat: 47.1661118, lng: 8.5151648 },
      canton: 'ZG',
    });
  });

  it.each([
    ['Ein Abend mit Humor.', undefined],
    ['Ein Abend mit Pfr. Rossi.', undefined],
    ['Interpreti: Sala Calendula.', undefined],
    ['Interpreti: Mario Bianchi.', { name: 'Mario Bianchi', credited: true }],
  ])('requires an explicit performer attribution apart from the venue (%s)', (description, performer) => {
    const mapped = mapDetailPageToLocaleData(buildDetailHtml({
      jsonLd: JSON.stringify({
        '@type': 'Event',
        name: 'Serata delle lanterne',
        description,
        startDate: '2027-01-14T19:00:00+01:00',
        location: { name: 'Sala Calendula' },
      }),
    }), 'it');
    expect(mapped).not.toBeNull();
    expect(mapped?.performer).toEqual(performer);
  });

  it('keeps named organizer/performer entities and image arrays from source JSON-LD', () => {
    const mapped = mapDetailPageToLocaleData(
      buildDetailHtml({
        jsonLd: JSON.stringify({
          '@type': 'Event',
          name: 'Evento con metadati',
          description: 'Un evento di prova con metadati dalla fonte.',
          startDate: '2026-07-04T19:00',
          location: { name: 'Zytturm', address: { addressLocality: 'Zug' } },
          image: [{ url: '/imagekit/evento.jpg' }],
          organizer: { '@type': 'Organization', name: 'Guidle Veranstalter', url: '/organizer' },
          performer: [{ '@type': 'Person', name: 'Artista Guidle' }],
        }),
      }),
      'de',
    );
    expect(mapped?.imageSourceUrl).toBe('https://www.guidle.com/imagekit/evento.jpg');
    expect(mapped?.organizer).toEqual({
      '@type': 'Organization',
      name: 'Guidle Veranstalter',
      url: 'https://www.guidle.com/organizer',
    });
    expect(mapped?.performer).toEqual([{ '@type': 'Person', name: 'Artista Guidle' }]);
  });

  it('fills title performers and preserves source Offer metadata', () => {
    const mapped = mapDetailPageToLocaleData(
      buildDetailHtml({
        priceValue: 'CHF 15.00',
        jsonLd: JSON.stringify({
          '@type': 'Event',
          name: 'Musik und Tanz mit „Ghörsch“',
          description: 'Ein Konzertabend mit einem benannten Act.',
          startDate: '2026-07-04T19:00',
          location: { name: 'Zytturm', address: { addressLocality: 'Zug' } },
          offers: {
            price: '15',
            priceCurrency: 'CHF',
            availability: 'https://schema.org/InStock',
            validFrom: '2026-06-01T09:00:00+02:00',
            url: '/tickets/ghoersch',
          },
        }),
      }),
      'de',
      'https://www.guidle.com/de/veranstaltungen/zug/musik-und-tanz_GHOERSCH',
    );
    expect(mapped?.performer).toEqual({ name: 'Ghörsch' });
    expect(mapped?.price).toEqual({
      amount: 15,
      currency: 'CHF',
      isFree: false,
      availability: 'https://schema.org/InStock',
      validFrom: '2026-06-01T09:00:00+02:00',
      url: 'https://www.guidle.com/tickets/ghoersch',
      ...OFFER_PRICE,
    });
  });

  it('uses a source category for a named title performer without treating the event title as a performer', () => {
    const named = mapDetailPageToLocaleData(
      buildDetailHtml({
        categoryValue: 'Altri musica',
        jsonLd: JSON.stringify({
          '@type': 'Event',
          name: 'Hugo Lioret',
          description: 'Ein Musikabend.',
          startDate: '2026-07-04T19:00',
          location: { name: 'Zytturm', address: { addressLocality: 'Zug' } },
        }),
      }),
      'de',
    );
    expect(named?.performer).toEqual({ name: 'Hugo Lioret' });

    const generic = mapDetailPageToLocaleData(buildDetailHtml(), 'de');
    expect(generic?.performer).toBeUndefined();
  });

  it('fills source people from the full itemprop description when JSON-LD is abbreviated', () => {
    const html = buildDetailHtml({
      jsonLd: JSON.stringify({
        '@type': 'Event',
        name: 'Autechre',
        description: 'Chaotisch, roh, faszinierend.',
        startDate: '2026-09-25T20:00',
        location: { name: 'Rote Fabrik', address: { addressLocality: 'Zurigo' } },
      }),
    }).replace('</body>', '<p itemprop="description">Präsentiert von Noise Reduction &amp; Musikbüro Rote Fabrik<br>Mitwirkende und Zusatzinformationen:<br>Autechre</p></body>');
    const mapped = mapDetailPageToLocaleData(html, 'de', 'https://www.guidle.com/de/veranstaltungen/zug/autechre_AU123');
    expect(mapped?.organizer).toEqual({
      '@type': 'Organization',
      name: 'Noise Reduction & Musikbüro Rote Fabrik',
    });
    expect(mapped?.performer).toEqual({ name: 'Autechre', credited: true });
  });

  it('returns null when the page has no usable Event JSON-LD', () => {
    expect(mapDetailPageToLocaleData('<html></html>', 'de')).toBeNull();
    expect(mapDetailPageToLocaleData('', 'de')).toBeNull();
  });

  it('returns null when the JSON-LD event has no name', () => {
    const html = buildDetailHtml({ jsonLd: '{"@type":"Event","startDate":"2026-07-04T19:00"}' });
    expect(mapDetailPageToLocaleData(html, 'de')).toBeNull();
  });
});

describe('mapGuidleEvent', () => {
  const deData = {
    title: 'Zytturm Konzert',
    description: 'Ein tolles Konzert.',
    startDate: '2026-07-04',
    startTime: '19:00',
    endDate: '2026-07-04',
    recurring: false,
    venue: 'Zytturm',
    address: { street: 'Kolinplatz 1', postalCode: '6300' },
    addressLocality: 'Zug',
    imageSourceUrl: 'https://www.guidle.com/imagekit/abc.jpg',
    category: 'Konzert',
    price: { amount: 20, currency: 'CHF', isFree: false },
    geo: { lat: 47.1661118, lng: 8.5151648 },
    canton: 'ZG',
    url: 'https://www.guidle.com/de/veranstaltungen/zug/stadtfuehrung_AZ3RYEB',
  };
  const itData = { ...deData, title: 'Concerto Zytturm', description: 'Un bel concerto.', url: 'https://www.guidle.com/it/eventi/zugo/stadtfuehrung_AZ3RYEB' };

  it('returns null when every locale is unusable (event fully gone)', () => {
    expect(mapGuidleEvent('AZ3RYEB', { it: null, en: null, de: null, fr: null })).toBeNull();
  });

  it('maps a single-locale result to a SiteEvent-shaped record', () => {
    const mapped = mapGuidleEvent('AZ3RYEB', { it: null, en: null, de: deData, fr: null });
    expect(mapped).not.toBeNull();
    const { event, imageSourceUrl, addressLocality, cantonHint } = mapped as never as {
      event: Record<string, unknown>;
      imageSourceUrl: string;
      addressLocality: string;
      cantonHint: string;
    };
    expect(event.id).toBe('guidle:AZ3RYEB');
    expect(event.title).toBe('Zytturm Konzert');
    expect(event.titleByLocale).toEqual({ de: 'Zytturm Konzert' });
    expect(event.descriptionByLocale).toEqual({ de: 'Ein tolles Konzert.' });
    expect(event.startDate).toBe('2026-07-04');
    expect(event.category).toBe('Konzert');
    expect(event.venue).toBe('Zytturm');
    expect(event.sourceKey).toBe('guidle');
    expect(event.sourceName).toBe('Guidle');
    expect(event.url).toBe('https://www.guidle.com/de/veranstaltungen/zug/stadtfuehrung_AZ3RYEB');
    expect(event.canton).toBe('');
    expect(event.organizer).toBeUndefined();
    expect(event.performer).toBeUndefined();
    expect(imageSourceUrl).toBe('https://www.guidle.com/imagekit/abc.jpg');
    expect(addressLocality).toBe('Zug');
    expect(cantonHint).toBe('ZG');
  });

  it('prefers it as canonical/primary (it→en→de→fr order) and merges titleByLocale/descriptionByLocale', () => {
    const mapped = mapGuidleEvent('AZ3RYEB', { it: itData, en: null, de: deData, fr: null });
    const event = mapped?.event as never as Record<string, unknown>;
    expect(event.title).toBe('Concerto Zytturm');
    expect(event.titleByLocale).toEqual({ it: 'Concerto Zytturm', de: 'Zytturm Konzert' });
    expect(event.descriptionByLocale).toEqual({ it: 'Un bel concerto.', de: 'Ein tolles Konzert.' });
    expect(event.url).toBe('https://www.guidle.com/it/eventi/zugo/stadtfuehrung_AZ3RYEB');
  });

  it('fills optional source metadata from a later locale when the primary omits it', () => {
    const mapped = mapGuidleEvent(
      'AZ3RYEB',
      {
        it: { ...itData, imageSourceUrl: undefined },
        en: {
          ...deData,
          imageSourceUrl: 'https://www.guidle.com/imagekit/en-abc.jpg',
          organizer: { '@type': 'Organization', name: 'Guidle Veranstalter' },
          performer: { '@type': 'Person', name: 'Artista Guidle' },
        },
        de: null,
        fr: null,
      },
    );
    const event = mapped?.event as never as Record<string, unknown>;
    expect((mapped as never as { imageSourceUrl: string }).imageSourceUrl).toBe(
      'https://www.guidle.com/imagekit/en-abc.jpg',
    );
    expect(event.organizer).toEqual({
      '@type': 'Organization',
      name: 'Guidle Veranstalter',
    });
    expect(event.performer).toEqual({ '@type': 'Person', name: 'Artista Guidle' });
  });

  it('defaults category to "Event" when no accordion category was found', () => {
    const mapped = mapGuidleEvent('AZ3RYEB', { it: null, en: null, de: { ...deData, category: undefined }, fr: null });
    const event = mapped?.event as never as Record<string, unknown>;
    expect(event.category).toBe('Event');
  });
});

describe('Guidle long source text mapping', () => {
  it('carries the detail description beside the event for the private rewrite path', () => {
    const longDescription = 'An invented event description explains the guided activity and the indoor setting.';
    const startDate = new Date(Date.now() + 3600_000).toISOString();
    const jsonLd = {
      '@context': 'https://schema.org',
      '@type': 'Event',
      name: 'Invented indoor workshop',
      description: 'A short invented summary.',
      startDate,
      location: {
        '@type': 'Place',
        name: 'Example Hall',
        address: { '@type': 'PostalAddress', addressLocality: 'Locarno', addressRegion: 'CH-TI' },
      },
    };
    const html = `<html><head><script type="application/ld+json">${JSON.stringify(jsonLd)}</script></head><body><div itemprop="description">${longDescription}</div></body></html>`;
    const localeData = mapDetailPageToLocaleData(html, 'it', 'https://example.test/event/ef1/');
    const mapped = mapGuidleEvent('ef1-invented-workshop', {
      it: { ...localeData, url: 'https://example.test/event/ef1/' },
    });

    expect(localeData.longDescription).toBe(longDescription);
    expect(mapped?.longDescription.descriptionByLocale.it).toBe(longDescription);
    expect(mapped?.event).not.toHaveProperty('longDescription');
  });
});
