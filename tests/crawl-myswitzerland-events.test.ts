/**
 * MySwitzerland nationwide events crawler (#3125): pure parsing/mapping logic
 * only — no live network calls here (see scripts/crawl-myswitzerland-events.mjs
 * header for the live Algolia + detail-page research this is built from).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import {
  parseCompactUtc,
  zurichParts,
  extractDateInfo,
  humanizeCategory,
  extractPrice,
  extractIndexedEventPrice,
  recoverExistingKnownPrices,
  recoverExistingIndexedPrices,
  recoverExistingBookingPrices,
  applyKnownPriceBackfills,
  mergePriceBackfillRecords,
  extractDetailTableValue,
  extractAddress,
  extractDetailAddress,
  extractEventJsonLd,
  mergeDetailEventMetadata,
  detailEnrichmentReady,
  detailPageHours,
  mapEventRecord,
  keepDetailFields,
  selectMySwitzerlandIndexFallbackRecords,
  buildMySwitzerlandIndexFallbackEvents,
  retainGeoResolvedIndexFallbackEvents,
  capMySwitzerlandIndexFallbackEvents,
  parseMySwitzerlandArgs,
  selectMySwitzerlandRecords,
  targetedMySwitzerlandResumeIndex,
} from '../scripts/crawl-myswitzerland-events.mjs';
import { EVENTS_JSON_CEILING_BYTES, growingEventsBlobBytes, newRowsFittingEventsJson } from '../scripts/lib/event-data-json.mjs';
import {
  extractDetailContactName,
  extractEventPeopleFromText,
  extractEventPeopleFromTitle,
  extractEventOfferMetadata,
  eventOfferPriceAmount,
  firstEventImageUrl,
  firstEventImageUrlFromHtml,
  mergeEventOfferMetadata,
  parseEventPriceText,
} from '../scripts/lib/event-metadata.mjs';
import { reverseGeocodeCacheKey } from '../scripts/lib/events-utils.mjs';

// Provenance stamps (owner decision 2026-10-04): only the JSON-LD fields are
// structured; every other price is recorded with its field but not reliable.
const OFFER_PRICE = { priceSource: 'myswitzerland', priceField: 'offers.price' };
const FREE_FLAG = { priceSource: 'myswitzerland', priceField: 'isAccessibleForFree' };
const DETAIL_TABLE = { priceSource: 'myswitzerland', priceField: 'detail-table-tariff' };
const INDEX_CONTENT = { priceSource: 'myswitzerland', priceField: 'index-content' };
const BOOKING_PAGE = { priceSource: 'myswitzerland', priceField: 'booking-page' };

describe('parseCompactUtc', () => {
  it('parses Algolia compact UTC timestamps', () => {
    const d = parseCompactUtc('20260704T173000Z');
    expect(d?.toISOString()).toBe('2026-07-04T17:30:00.000Z');
  });

  it('returns null for malformed or missing input', () => {
    expect(parseCompactUtc('')).toBeNull();
    expect(parseCompactUtc(undefined)).toBeNull();
    expect(parseCompactUtc('2026-07-04')).toBeNull();
  });
});

describe('targeted MySwitzerland refresh', () => {
  const first = 'a'.repeat(32);
  const second = 'b'.repeat(32);
  const other = 'c'.repeat(32);
  const records = [
    { objectID: other, perLocaleHits: {} },
    { objectID: second, perLocaleHits: { de: { title: 'Second event' } } },
    { objectID: first, perLocaleHits: { it: { title: 'First event' } } },
  ];

  it('leaves the normal catalog order and arguments unchanged', () => {
    expect(parseMySwitzerlandArgs([])).toEqual({ dryRun: false, limit: undefined, ids: undefined });
    expect(selectMySwitzerlandRecords(records, undefined)).toEqual({ records, selectionKey: null });
  });

  it('accepts raw or namespaced IDs, normalizes case and removes duplicates', () => {
    expect(parseMySwitzerlandArgs(['--ids', ` ${second.toUpperCase()},myswitzerland:${first},${second} `, '--dry-run']).ids)
      .toEqual([first, second]);
    expect(parseMySwitzerlandArgs([`--ids=${first}`, '--limit=1']).limit).toBe(1);
  });

  it.each(['', 'guidle:AGwng3C', 'not-an-object-id', `${first},`, '--limit=5'])
    ('rejects invalid or empty targeting instead of falling back to the whole catalog: %s', value => {
      expect(() => parseMySwitzerlandArgs(['--ids', value])).toThrow('--ids requires');
    });

  it('rejects missing or duplicated targeting arguments', () => {
    expect(() => parseMySwitzerlandArgs(['--ids'])).toThrow('--ids requires');
    expect(() => parseMySwitzerlandArgs([`--ids=${first}`, '--ids', second])).toThrow('only once');
  });

  it('selects only requested records in stable order, retaining their locale metadata', () => {
    const result = selectMySwitzerlandRecords(records, [first, second]);
    expect(result.records).toEqual([records[2], records[1]]);
    expect(records.map(record => record.objectID)).toEqual([other, second, first]);
    expect(selectMySwitzerlandRecords([...records].reverse(), [first, second]).selectionKey).toBe(result.selectionKey);
    expect(selectMySwitzerlandRecords(records, [first]).selectionKey).not.toBe(result.selectionKey);
  });

  it('resets a cursor if requested records disappear or reappear in the catalog', () => {
    const full = selectMySwitzerlandRecords(records, [first, second]);
    const missing = selectMySwitzerlandRecords(records.filter(record => record.objectID !== first), [first, second]);
    expect(missing.selectionKey).not.toBe(full.selectionKey);
    expect(targetedMySwitzerlandResumeIndex({ selectionKey: full.selectionKey, nextIndex: 1 }, missing.selectionKey)).toBe(0);
  });

  it('resumes only a valid cursor for the same selection', () => {
    const { selectionKey } = selectMySwitzerlandRecords(records, [first, second]);
    expect(targetedMySwitzerlandResumeIndex({ selectionKey, nextIndex: 1 }, selectionKey)).toBe(1);
    for (const checkpoint of [null, {}, { selectionKey, nextIndex: -1 }, { selectionKey, nextIndex: 1.5 }]) {
      expect(targetedMySwitzerlandResumeIndex(checkpoint, selectionKey)).toBe(0);
    }
  });
});

describe('zurichParts', () => {
  it('converts a UTC instant to Europe/Zurich local date+time (summer, UTC+2)', () => {
    const parts = zurichParts(new Date('2026-07-04T17:30:00.000Z'));
    expect(parts).toEqual({ date: '2026-07-04', time: '19:30' });
  });

  it('converts a UTC instant to Europe/Zurich local date+time (winter, UTC+1)', () => {
    const parts = zurichParts(new Date('2026-01-10T09:00:00.000Z'));
    expect(parts).toEqual({ date: '2026-01-10', time: '10:00' });
  });
});

describe('extractDateInfo', () => {
  it('derives start/end date+time from applicableDates.rules', () => {
    const hit = {
      applicableDates: {
        rules: [{ conditions: { from: '20260704T170000Z', to: '20260704T200000Z' } }],
      },
    };
    const info = extractDateInfo(hit);
    expect(info).toEqual({ startDate: '2026-07-04', startTime: '19:00', endTime: '22:00', endDate: '2026-07-04', recurring: false });
  });

  const compact = (value: Date) => value.toISOString().replace(/[-:]|\.\d{3}/gu, '');
  const soon = (days: number, hour: number, minute = 0) => {
    const value = new Date(Date.now() + days * 86_400_000);
    value.setUTCHours(hour, minute, 0, 0);
    return value;
  };
  const windowRule = (from: Date, to: Date, extra: object[] = []) => ({
    conditions: { and: [{ type: 'currentdatebetween', from: compact(from), to: compact(to) }, ...extra] },
  });
  const infoOf = (rules: object[], extra = {}) => extractDateInfo({ applicableDates: { rules }, ...extra });

  it('reads the hours of a nested window that opens and closes on the same day', () => {
    const from = soon(5, 17, 30);
    const to = soon(5, 20);
    expect(infoOf([windowRule(from, to)])).toEqual({
      startDate: zurichParts(from).date,
      endDate: zurichParts(to).date,
      startTime: zurichParts(from).time,
      endTime: zurichParts(to).time,
      recurring: false,
    });
  });

  it.each([
    ['midnight UTC to the last minute UTC', soon(5, 0), soon(5, 23, 59)],
    ['a window longer than its own day', soon(5, 17), soon(6, 20)],
  ])('reads no hour from %s', (_label, from, to) => {
    const info = infoOf([windowRule(from, to)]);
    expect(info).not.toHaveProperty('startTime');
    expect(info).not.toHaveProperty('endTime');
  });

  it('lists the days of a repeated event only when every rule states one', () => {
    const day = (days: number, extra?: object[]) => windowRule(soon(days, 17), soon(days, 19), extra);
    const dates = [4, 11, 18].map((days) => zurichParts(soon(days, 17)).date);
    const stated = infoOf([day(18), day(4), day(11)]);
    expect(stated).toMatchObject({ startDate: dates[0], endDate: dates[2], recurring: true, occurrenceDates: dates });
    expect(stated).not.toHaveProperty('startTime');
    const daily = infoOf([day(6), day(4), day(5)]);
    expect(daily).toMatchObject({ recurring: true, everyDay: true });
    expect(daily).not.toHaveProperty('occurrenceDates');

    const uncertain = [
      infoOf([day(4), windowRule(soon(11, 8), soon(18, 16))]),
      infoOf([day(4), day(11, [{ type: 'dayofweek', value: 2 }])]),
      infoOf([day(4), day(11, [{ not: { type: 'currentdatebetween' } }])]),
      // Generated opening days prove nothing by themselves.
      infoOf([windowRule(soon(4, 8), soon(18, 16))], { executionDates: [4, 11, 18].map((days) => soon(days, 0).getTime() / 1000) }),
    ];
    for (const info of uncertain) {
      expect(info?.recurring).toBe(true);
      expect(info).not.toHaveProperty('occurrenceDates');
      expect(info).not.toHaveProperty('everyDay');
    }
  });

  it('flags recurring:true for multiple rules and spans first→last', () => {
    const hit = {
      applicableDates: {
        rules: [
          { conditions: { from: '20260704T170000Z', to: '20260704T200000Z' } },
          { conditions: { from: '20260711T170000Z', to: '20260711T200000Z' } },
        ],
      },
    };
    const info = extractDateInfo(hit);
    expect(info?.startDate).toBe('2026-07-04');
    expect(info?.endDate).toBe('2026-07-11');
    expect(info?.startTime).toBeUndefined();
    expect(info?.recurring).toBe(true);
  });

  it('uses a nested currentdatebetween range instead of generated daily execution dates', () => {
    const hit = {
      applicableDates: {
        rules: [{
          conditions: {
            and: [
              { or: [{ type: 'dayofweek', value: 2 }, { type: 'dayofweek', value: 3 }] },
              { type: 'currentdatebetween', from: '20220313T090000Z', to: '20291231T160000Z' },
            ],
          },
        }],
      },
      executionDates: [1790812800, 1790899200, 1790985600],
    };
    expect(extractDateInfo(hit)).toEqual({
      startDate: '2022-03-13',
      endDate: '2029-12-31',
      recurring: true,
    });
  });

  it('does not infer recurrence from a bounded single occurrence', () => {
    const hit = {
      applicableDates: {
        rules: [{ conditions: { currentdatebetween: { type: 'currentdatebetween', from: '20260704T170000Z', to: '20260705T200000Z' } } }],
      },
    };
    expect(extractDateInfo(hit)).toEqual({
      startDate: '2026-07-04',
      endDate: '2026-07-05',
      recurring: false,
    });
  });

  it.each([
    { from: '20220313T090000Z' },
    { to: '20291231T160000Z' },
  ])('does not invent an event range when currentdatebetween has only one bound (%o)', (bounds) => {
    const hit = {
      applicableDates: {
        rules: [{ conditions: { and: [{ type: 'currentdatebetween', ...bounds }] } }],
      },
    };
    expect(extractDateInfo(hit)).toBeNull();
  });

  it('falls back to executionDates (unix seconds) when there are no rules', () => {
    const hit = { executionDates: [1783260600] }; // 2026-07-04T05:30:00Z-ish
    const info = extractDateInfo(hit);
    expect(info?.startDate).toBeTruthy();
    expect(info?.recurring).toBe(false);
  });

  it('does not infer a start time from midnight timestamps in a recurring execution list', () => {
    const info = extractDateInfo({ executionDates: [1790812800, 1790899200, 1790985600] });
    expect(info?.recurring).toBe(true);
    expect(info?.startTime).toBeUndefined();
  });

  it('returns null when no usable date exists at all', () => {
    expect(extractDateInfo({})).toBeNull();
    expect(extractDateInfo({ applicableDates: { rules: [] }, executionDates: [] })).toBeNull();
  });
});

describe('humanizeCategory', () => {
  it('strips the trailing "Event" and inserts spaces between words', () => {
    expect(humanizeCategory('MusicEvent')).toBe('Music');
    expect(humanizeCategory('Festival')).toBe('Festival');
    expect(humanizeCategory('SportsActivityLocation')).toBe('Sports Activity Location');
  });

  it('returns undefined for missing/blank type', () => {
    expect(humanizeCategory(undefined)).toBeUndefined();
    expect(humanizeCategory('')).toBeUndefined();
  });
});

describe('extractIndexedEventPrice', () => {
  it.each([
    'Una fiera di quattro secoli.Gratuito\n',
    'A public exhibition. Free entrance\n',
    'Admission: free',
    'Entry:free',
    'Entrance : free.',
    'Schedules: 2:30-6pm,Prices : Free entrance\n',
    'Eine Ausstellung. Eintritt frei.',
    'Eintritt kostenlos',
    'Eintritt: gratis',
    'Ingresso libero.',
    'Entrata libera',
    'Une exposition. Entrée libre\n',
  ])('recovers a terminal admission tariff from indexed content: %s', (content) => {
    expect(extractIndexedEventPrice(content)).toEqual({ amount: 0, currency: 'CHF', isFree: true, ...INDEX_CONTENT });
  });

  it.each([
    ['Self-service at the side dish buffetPrice: CHF 59.00Optional add-ons: pool CHF 5.00, sauna CHF 20.00', 59, 'CHF'],
    ['Kosten & Leistungen• Preis: CHF 55.– pro Person• Inbegriffen: Fondue und Dessert.', 55, 'CHF'],
    ['A movie event!"Single admission price: CHF 10.- for adults and children.', 10, 'CHF'],
    ['Admission: EUR 12,50', 12.5, 'EUR'],
    ['Ingresso: 20 CHF', 20, 'CHF'],
    ['Price: CHF 20.', 20, 'CHF'],
    ['Prix: 12,50 €', 12.5, 'EUR'],
    ['Price: CHF 10 for adults and children.', 10, 'CHF'],
    ['Preis: CHF 10 für Erwachsene und Kinder.', 10, 'CHF'],
    ['Prix: CHF 10 pour les adultes et les enfants.', 10, 'CHF'],
    ['Prezzo: CHF 10 per adulti e bambini.', 10, 'CHF'],
    ['Price: CHF 10, adults and children.', 10, 'CHF'],
    ['Price: CHF 59 per person.', 59, 'CHF'],
    ['Prezzo: CHF 59 per persona.', 59, 'CHF'],
    ['Prix: CHF 59 par personne.', 59, 'CHF'],
    ['Price: CHF 59 for everyone.', 59, 'CHF'],
  ])('recovers an explicit indexed monetary tariff without ancillary amounts: %s', (content, amount, currency) => {
    expect(extractIndexedEventPrice(content)).toEqual({ amount, currency, isFree: false, ...INDEX_CONTENT });
  });

  it.each([
    'buffetPrice: CHF 40',
    'Una festa in piazza. buffetPrice: CHF 40',
    'Una festa in piazza con buffet. Buffet price: CHF 40',
    'Il parcheggio è gratuito.',
    'Parking, free',
    'Drinks, gratis',
    'Ingresso gratuito per bambini sotto i 12 anni.',
    'Free drinks with your CHF 25 ticket.',
    'Children under 12 have free entrance.',
    "Children's prices: Free entrance.",
    'Free entrance. Adult tickets CHF 20.',
    'Un evento nato nel 1980 per bambini da 12 anni.',
    'Prices: CHF 10.00 (members), CHF 15.00 (general public)',
    'Price: admission fee + CHF 7.–',
    'Price: CHF 10 + admission fee',
    'Price: CHF 10 for children under 12',
    'Price: CHF 59.00 for adults',
    'Price: CHF 59 adults only',
    'Preis: CHF 59 für Erwachsene',
    'Prix: CHF 59 pour adultes',
    'Prezzo: CHF 59 per adulti',
    'Price: CHF 59 for the adults',
    'Preis: CHF 59 für die Erwachsenen',
    'Prix: CHF 59 pour les adultes',
    'Prezzo: CHF 59 per gli adulti',
    'Price: CHF 59.00, adults',
    'Preis: CHF 59; Erwachsene',
    'Prix: CHF 59 — adultes',
    'Prezzo: CHF 59: adulti',
    'Price: CHF 59 "for adults"',
    'Price: CHF 59 [adults]',
    'Price: CHF 59.00 for families',
    'Price: CHF 59 for a family',
    'Preis: CHF 59 für Familien',
    'Prix: CHF 59 pour les familles',
    'Prezzo: CHF 59 per le famiglie',
    'Price: CHF 59, families',
    'Preis: CHF 59, Familien',
    'Prix: CHF 59, familles',
    'Prezzo: CHF 59, famiglie',
    'Price: CHF 59 for groups of at least 10',
    'Price: CHF 59 for everyone + admission fee',
    'Price: CHF 10 for adults and children + admission fee',
    'Price: CHF 10 for adults and children CHF 5',
    'Price: CHF 10 deposit; total price is available on request.',
    'Price: CHF 5 supplement to the admission ticket.',
    'Parking price: CHF 5.00. Entry tickets are available on request.',
    'parkingPrice: CHF 5',
    'parkingPreis: CHF 5',
    'parkingPrix: CHF 5',
    'parkingPrezzo: CHF 5',
    'membershipPrice: CHF 25',
    'Win a watch worth CHF 2290.',
    'Price: CHF 1\'234.50',
    'Price: CHF 10.000',
    'Price: CHF 20. Price: CHF 30.',
  ])('keeps ambiguous or qualified admission unknown: %s', (content) => {
    expect(extractIndexedEventPrice(content)).toBeUndefined();
  });
});

describe('recoverExistingIndexedPrices', () => {
  it('fills unknown prices across the existing slice and preserves booking and route metadata', () => {
    const existing = {
      id: 'myswitzerland:priced', title: 'An existing event', imageUrl: '/images/event.webp',
      previousRoutes: [{ canton: 'ticino', comune: 'Lugano', slug: 'previous-event' }],
      price: { url: 'https://tickets.example.org/booking/' },
    };
    const records = [{ objectID: 'priced', perLocaleHits: { en: { content: 'Admission: CHF 25.' } } }];
    expect(recoverExistingIndexedPrices([existing], records)).toEqual([{
      ...existing, price: { url: 'https://tickets.example.org/booking/', amount: 25, currency: 'CHF', isFree: false, ...INDEX_CONTENT },
    }]);
    expect(existing.price).toEqual({ url: 'https://tickets.example.org/booking/' });
  });

  it('retains known prices, leaves absent or ambiguous sources unchanged, and never adds unseen events', () => {
    const existing = [
      { id: 'myswitzerland:known', price: { amount: 30, currency: 'CHF', isFree: false } },
      { id: 'myswitzerland:ambiguous' },
      { id: 'myswitzerland:absent' },
    ];
    const records = [
      { objectID: 'known', perLocaleHits: { it: { content: 'Ingresso libero.' } } },
      { objectID: 'ambiguous', perLocaleHits: { it: { content: 'Prezzo su richiesta' } } },
      { objectID: 'unseen', perLocaleHits: { en: { content: 'Price: CHF 10.' } } },
    ];
    expect(recoverExistingIndexedPrices(existing, records)).toEqual([]);
  });

  it('can use another locale when the preferred index has no admission tariff', () => {
    expect(recoverExistingIndexedPrices([{ id: 'myswitzerland:free' }], [{
      objectID: 'free', perLocaleHits: { it: { content: 'Prezzo su richiesta' }, en: { content: 'Free entrance.' } },
    }])).toEqual([{ id: 'myswitzerland:free', price: { amount: 0, currency: 'CHF', isFree: true, ...INDEX_CONTENT } }]);
  });
});

describe('recoverExistingKnownPrices', () => {
  it('retains selected price metadata without adding unseen events', () => {
    const known = {
      id: 'myswitzerland:known', title: 'An existing event',
      price: { amount: 30, currency: 'CHF', isFree: false, url: 'https://eventfrog.ch/example' },
    };
    const unselected = { id: 'myswitzerland:other', price: { amount: 10, currency: 'CHF', isFree: false } };
    const records = [{ objectID: 'known', perLocaleHits: {} }];
    expect(recoverExistingKnownPrices([known, unselected], records)).toEqual([known]);
    expect(recoverExistingKnownPrices([{ id: 'myswitzerland:metadata', price: { url: 'https://eventfrog.ch/example' } }], [
      { objectID: 'metadata', perLocaleHits: {} },
    ])).toEqual([{ id: 'myswitzerland:metadata', price: { url: 'https://eventfrog.ch/example' } }]);
    expect(recoverExistingKnownPrices([{ id: 'myswitzerland:unknown' }], [
      { objectID: 'unknown', perLocaleHits: {} },
    ])).toEqual([]);
  });
});

describe('recoverExistingBookingPrices', () => {
  const record = (objectID = 'booking', from = '20260704T170000Z') => ({
    objectID, perLocaleHits: { it: { applicableDates: { rules: [{ conditions: { from } }] } } },
  });
  const existing = () => ({
    id: 'myswitzerland:booking', startDate: '2026-07-04', venue: 'Example hall',
    imageUrl: '/images/event.webp', previousRoutes: [{ canton: 'SO', comune: 'Example', slug: 'old-route' }],
    price: { url: 'https://www.ticketino.com/de/event/123', validFrom: '2026-01-01' },
  });

  it('recovers a retained source booking price without changing other metadata or the original event', async () => {
    const event = existing();
    const fetchFn = vi.fn().mockResolvedValue({ amount: 10, currency: 'CHF', isFree: false });
    expect(await recoverExistingBookingPrices([event], [record()], { fetchFn })).toEqual([{
      ...event, price: { ...event.price, amount: 10, currency: 'CHF', isFree: false, ...BOOKING_PAGE },
    }]);
    expect(fetchFn).toHaveBeenCalledWith(event, event.price.url);
    expect(event.price).not.toHaveProperty('amount');
  });

  it('passes a caller-verified venue matcher to the booking fetcher when requested', async () => {
    const event = existing();
    const fetchFn = vi.fn().mockResolvedValue({ amount: 10, currency: 'CHF', isFree: false });
    const venueMatcher = vi.fn().mockReturnValue(true);
    await recoverExistingBookingPrices([event], [record()], { fetchFn, venueMatcher });
    expect(fetchFn).toHaveBeenCalledWith(event, event.price.url, { venueMatcher });
  });

  it('preserves known prices and skips unselected IDs, changed dates and unsupported hosts before fetching', async () => {
    const fetchFn = vi.fn(); const event = existing();
    expect(await recoverExistingBookingPrices([{ ...event, price: { ...event.price, amount: 17, currency: 'CHF', isFree: false } }], [record()], { fetchFn })).toEqual([]);
    expect(await recoverExistingBookingPrices([event], [record('other')], { fetchFn })).toEqual([]);
    expect(await recoverExistingBookingPrices([event], [record('booking', '20260705T170000Z')], { fetchFn })).toEqual([]);
    expect(await recoverExistingBookingPrices([{ ...event, price: { url: 'https://127.0.0.1/' } }], [record()], { fetchFn })).toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('bounds enrichment and keeps unknown on a missing price or network error', async () => {
    const event = existing(); const fetchFn = vi.fn().mockResolvedValue(undefined);
    expect(await recoverExistingBookingPrices([event], [record()], { deadline: 0, fetchFn })).toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(await recoverExistingBookingPrices([event], [record()], { fetchFn })).toEqual([]);
    expect(await recoverExistingBookingPrices([event], [record()], { fetchFn: vi.fn().mockRejectedValue(new Error('offline')) })).toEqual([]);
  });
});

describe('applyKnownPriceBackfills', () => {
  it('retains a recovered booking price when the fresh detail is unpriced', () => {
    const fresh = { id: 'myswitzerland:booking', title: 'fresh', startDate: '2026-11-07', venue: 'Chessu / Coupole', price: { url: 'https://www.petzi.ch/events/1/' } };
    const backfill = { id: fresh.id, startDate: fresh.startDate, venue: fresh.venue, price: { amount: 29.9, currency: 'CHF', isFree: false, url: fresh.price.url } };
    expect(applyKnownPriceBackfills([fresh], [backfill])).toEqual([{ ...fresh, price: { ...backfill.price } }]);
  });

  it('retains a price when the fresh source broadens a specific venue to its town', () => {
    const fresh = { id: 'myswitzerland:booking', startDate: '2027-01-13', venue: 'Baden', comune: 'Baden', price: { url: 'https://eventfrog.ch/labrats2' } };
    const backfill = { id: fresh.id, startDate: fresh.startDate, venue: 'Kurtheater Baden', price: { amount: 20, currency: 'CHF', isFree: false, url: fresh.price.url } };
    expect(applyKnownPriceBackfills([fresh], [backfill])[0].price.amount).toBe(20);
  });

  it('rejects a broad venue match without locality evidence', () => {
    const fresh = { id: 'myswitzerland:booking', startDate: '2027-01-13', venue: 'Hall', price: { url: 'https://eventfrog.ch/labrats2' } };
    const backfill = { id: fresh.id, startDate: fresh.startDate, venue: 'Hall New', price: { amount: 20, currency: 'CHF', isFree: false } };
    expect(applyKnownPriceBackfills([fresh], [backfill])).toEqual([fresh]);
  });

  it('rejects a broad venue match when the event localities conflict', () => {
    const fresh = { id: 'myswitzerland:booking', startDate: '2027-01-13', venue: 'Baden', comune: 'Baden', price: { url: 'https://eventfrog.ch/labrats2' } };
    const backfill = { id: fresh.id, startDate: fresh.startDate, venue: 'Kurtheater Baden', comune: 'Winterthur', price: { amount: 20, currency: 'CHF', isFree: false } };
    expect(applyKnownPriceBackfills([fresh], [backfill])).toEqual([fresh]);
  });

  it('rejects a town match when the specific venue belongs to another town', () => {
    const fresh = { id: 'myswitzerland:booking', startDate: '2027-01-13', venue: 'Baden', comune: 'Baden', price: { url: 'https://eventfrog.ch/labrats2' } };
    const backfill = { id: fresh.id, startDate: fresh.startDate, venue: 'Kurtheater Zürich', comune: 'Baden', price: { amount: 20, currency: 'CHF', isFree: false } };
    expect(applyKnownPriceBackfills([fresh], [backfill])).toEqual([fresh]);
  });

  it('does not replace a newly known fresh price', () => {
    const fresh = { id: 'myswitzerland:booking', startDate: '2026-11-07', venue: 'Chessu / Coupole', price: { amount: 25, currency: 'CHF', isFree: false } };
    const backfill = { id: fresh.id, startDate: fresh.startDate, venue: fresh.venue, price: { amount: 29.9, currency: 'CHF', isFree: false } };
    expect(applyKnownPriceBackfills([fresh], [backfill])).toEqual([fresh]);
  });

  it('rejects a backfill when the fresh event changed date or venue', () => {
    const fresh = { id: 'myswitzerland:booking', startDate: '2026-07-05', venue: 'New Hall', price: { url: 'https://www.petzi.ch/events/1/' } };
    const backfill = { id: fresh.id, startDate: '2026-07-04', venue: 'Old Hall', price: { amount: 29.9, currency: 'CHF', isFree: false } };
    expect(applyKnownPriceBackfills([fresh], [backfill])).toEqual([fresh]);
  });

  it('keeps a recovered record when the detail traversal did not visit it', () => {
    const backfill = { id: 'myswitzerland:unvisited', startDate: '2026-11-07', venue: 'Chessu / Coupole', price: { amount: 29.9, currency: 'CHF', isFree: false } };
    expect(mergePriceBackfillRecords([], [backfill])).toEqual([backfill]);
  });

  it('keeps verified fields authoritative over invalid fresh price metadata', () => {
    const fresh = { id: 'myswitzerland:booking', startDate: '2026-11-07', venue: 'Chessu / Coupole', price: { amount: null, currency: 'CHF', availability: 'https://schema.org/InStock' } };
    const backfill = { id: fresh.id, startDate: fresh.startDate, venue: fresh.venue, price: { amount: 20, currency: 'CHF', isFree: false } };
    expect(mergePriceBackfillRecords([fresh], [backfill])[0].price).toEqual({ amount: 20, currency: 'CHF', isFree: false, availability: 'https://schema.org/InStock' });
  });

  it('retains a source booking URL when a refresh still has no amount', () => {
    const fresh = { id: 'myswitzerland:booking', startDate: '2026-11-07', venue: 'Chessu / Coupole' };
    const backfill = { id: fresh.id, startDate: fresh.startDate, venue: fresh.venue, price: { url: 'https://www.petzi.ch/events/1/' } };
    expect(mergePriceBackfillRecords([fresh], [backfill])).toEqual([{ ...fresh, price: { url: backfill.price.url } }]);
  });
});

describe('extractPrice', () => {
  it('takes a published ticket amount instead of a category number in a real tariff table', () => {
    const tariff = 'EHC-K Lounge: 158,90 CHF Kategorie 1: 81,80 CHF Kategorie 2: 63,60 CHF Kategorie 3: 40,80 CHF Kategorie 4 Family: 40,80 CHF Kids: 5,30 CHF Stehplatz Gast: 31,50 CHF Stehplatz Heim: 31,50 CHF';
    expect(extractPrice({}, `<table><tr><th>Prezzo</th><td>${tariff}</td></tr></table>`))
      .toEqual({ amount: 5.3, currency: 'CHF', isFree: false, ...DETAIL_TABLE });
  });

  it.each([
    ['CHF 40.– pour les 8 séances de la saison', 40, 'CHF'],
    ['Fr. 25.–, catégorie 1, salle 2', 25, 'CHF'],
    ['1\'000.50 CHF pour 3 personnes', 1000.5, 'CHF'],
    ['CHF 1’000.– pour 3 personnes', 1000, 'CHF'],
    ['CHF 1 000.50 pour 3 personnes', 1000.5, 'CHF'],
    ['1\u202f000 CHF pour 3 personnes', 1000, 'CHF'],
    ['Tarif : Adulte : CHF ¤13.00, Enfants : CHF ¤11.00', 11, 'CHF'],
    ['Team of 2 people : CHF ¤140.00, Team of 3 people : CHF ¤160.00', 140, 'CHF'],
    ['Einzeleintritt 30.- Schüler und Studenten 15.- Jahresabonnement, 4 Konzerte 80.-', 15, 'CHF'],
    ['CHF 30.- Erwachsene 30.- Kinder 15.-', 15, 'CHF'],
    ['5–10 CHF', 5, 'CHF'],
    ['10-5 CHF', 5, 'CHF'],
    ['CHF 10–5', 5, 'CHF'],
    ['12,50–20 EUR', 12.5, 'EUR'],
    ['Prezzo: 20 franchi, categoria 1', 20, 'CHF'],
    ['EUR 12,50 pour 2 personnes', 12.5, 'EUR'],
    ['EUR 15.–', 15, 'EUR'],
    ['25.–', 25, 'CHF'],
    ['25 pro Person', 25, 'CHF'],
  ])('parses monetary tariffs without including unrelated quantities: %s', (tariff, amount, currency) => {
    expect(parseEventPriceText(tariff)).toEqual({ amount, currency, isFree: false });
  });

  it.each([
    'Kategorie 1', '8 séances', 'CHF 1,000', 'CHF -25', 'CHF 25 / EUR 20', 'Children free, adults 20',
    'EUR 20 / 15.–', 'Children 15.– / adults EUR 20',
    'Free for children, adults 20', 'Free admission for children, adults 20', 'Admission: free for children',
    'Gratuit pour les enfants, adultes 20', 'Gratis per bambini, adulti 20', 'Eintritt frei für Kinder, Erwachsene 20',
  ])
    ('keeps absent or ambiguous monetary amounts unknown: %s', (tariff) => {
      expect(parseEventPriceText(tariff)).toEqual({ amount: null, currency: 'CHF', isFree: false });
    });

  it.each([
    'gratuito, valido fino al 31.12.2026',
    'Free entrance until 31.12.2026',
    'Eintritt frei bis 31.12.2026',
    'Entrée libre, valable jusqu’au 31.12.2026',
    'Gratis 8 séances',
  ])('keeps an explicit free tariff despite ancillary dates or quantities: %s', (tariff) => {
    expect(parseEventPriceText(tariff)).toEqual({ amount: 0, currency: 'CHF', isFree: true });
  });

  it('returns no price when a tariff cannot be interpreted', () => {
    expect(extractPrice({}, '<table><tr><th>Price</th><td>su richiesta</td></tr></table>')).toBeUndefined();
  });

  it('does not interpret the minimum participant age as an admission price', () => {
    const html = '<table><tr><th>Preis</th><td>Erwachsene und Kinder kostenlos. Geeignet für Kinder ab 12 Jahren</td></tr></table>';
    expect(extractPrice({}, html)).toEqual({ amount: 0, currency: 'CHF', isFree: true, ...DETAIL_TABLE });
  });

  it('keeps the ticket price while excluding a minimum participant age', () => {
    const html = '<table><tr><th>Preis</th><td>CHF 25. Geeignet für Kinder ab 12 Jahren</td></tr></table>';
    expect(extractPrice({}, html)).toEqual({ amount: 25, currency: 'CHF', isFree: false, ...DETAIL_TABLE });
  });

  it('preserves source ticket metadata when the admission price lives in the detail table', () => {
    const html = '<table><tr><th>Preis</th><td>Erwachsene und Kinder kostenlos. Geeignet für Kinder ab 12 Jahren</td></tr></table>';
    expect(extractPrice({ offers: {
      '@type': 'Offer', availability: 'InStock', validFrom: '2026-06-01T09:00:00+02:00', url: '/booking/tour',
    } }, html, 'https://www.myswitzerland.com/de-ch/erlebnisse/veranstaltungen/tour/')).toEqual({
      amount: 0, currency: 'CHF', isFree: true,
      availability: 'https://schema.org/InStock', validFrom: '2026-06-01T09:00:00+02:00',
      url: 'https://www.myswitzerland.com/booking/tour', ...DETAIL_TABLE,
    });
  });

  it('selects an unpriced offer with a usable booking URL instead of an empty first offer', () => {
    expect(extractEventOfferMetadata([
      { price: '', name: 'A' },
      { price: '', url: 'javascript:alert(1)' },
      { price: '', url: '/book', availability: 'InStock' },
    ], 'https://www.myswitzerland.com/event')).toEqual({
      url: 'https://www.myswitzerland.com/book', availability: 'https://schema.org/InStock',
    });
    expect(extractPrice({ offers: [{ price: '', name: 'A' }, { price: '', url: '/book' }] },
      '<table><tr><th>Price</th><td>CHF 25</td></tr></table>', 'https://www.myswitzerland.com/event'))
      .toMatchObject({ amount: 25, url: 'https://www.myswitzerland.com/book' });
  });

  it('returns undefined when there is no offers/isAccessibleForFree info', () => {
    expect(extractPrice({})).toBeUndefined();
    expect(extractPrice(undefined)).toBeUndefined();
  });

  it('reads a single offers object', () => {
    expect(extractPrice({ offers: { price: '25', priceCurrency: 'CHF' } })).toEqual({
      amount: 25,
      currency: 'CHF',
      isFree: false,
      ...OFFER_PRICE,
    });
  });

  it('preserves source-published Offer metadata beside the parsed price', () => {
    expect(extractPrice({
      offers: {
        price: '25',
        priceCurrency: 'CHF',
        availability: 'https://schema.org/InStock',
        validFrom: '2026-06-01T09:00:00+02:00',
        url: '/tickets/kunst-zu-mittag',
      },
    }, undefined, 'https://www.myswitzerland.com/it-ch/experiences/events/kunst-zu-mittag-2/')).toEqual({
      amount: 25,
      currency: 'CHF',
      isFree: false,
      availability: 'https://schema.org/InStock',
      validFrom: '2026-06-01T09:00:00+02:00',
      url: 'https://www.myswitzerland.com/tickets/kunst-zu-mittag',
      ...OFFER_PRICE,
    });
  });

  it('normalizes bare schema.org availability tokens', () => {
    expect(extractPrice({
      offers: {
        price: '20',
        priceCurrency: 'CHF',
        availability: 'InStock',
      },
    }, undefined, 'https://www.myswitzerland.com/it-ch/experiences/events/kunst-zu-mittag-2/')).toMatchObject({
      availability: 'https://schema.org/InStock',
    });
  });

  it('ignores blank Offer prices when selecting source metadata', () => {
    expect(eventOfferPriceAmount('')).toBeNaN();
    expect(extractEventOfferMetadata([
      { price: '', url: 'empty' },
      { price: '10', url: 'good' },
    ], 'https://source.example/event')).toEqual({ url: 'https://source.example/good' });
  });

  it('ignores blank Offer prices when selecting the normalized event price', () => {
    expect(extractPrice({
      offers: [
        { price: '', url: 'empty' },
        { price: '10', url: 'good' },
      ],
    }, undefined, 'https://source.example/event')).toMatchObject({
      amount: 10,
      url: 'https://source.example/good',
    });
  });

  it('takes the cheapest of multiple offers', () => {
    expect(
      extractPrice({
        offers: [
          { price: '40', priceCurrency: 'CHF' },
          { price: '15', priceCurrency: 'CHF' },
        ],
      }),
    ).toEqual({ amount: 15, currency: 'CHF', isFree: false, ...OFFER_PRICE });
  });

  it('flags isAccessibleForFree as a free event', () => {
    expect(extractPrice({ isAccessibleForFree: true })).toEqual({ amount: 0, currency: 'CHF', isFree: true, ...FREE_FLAG });
  });

  it('gives isAccessibleForFree priority over positive offers', () => {
    expect(extractPrice({
      isAccessibleForFree: true,
      offers: [{ price: '25', priceCurrency: 'CHF' }, { price: '0', priceCurrency: 'CHF' }],
    })).toEqual({ amount: 0, currency: 'CHF', isFree: true, ...FREE_FLAG });
  });

  it('does not carry paid Offer metadata into a free event without a zero-priced Offer', () => {
    expect(extractPrice({
      isAccessibleForFree: true,
      offers: [{
        price: '20',
        priceCurrency: 'CHF',
        availability: 'InStock',
        validFrom: '2026-06-01T09:00:00+02:00',
        url: '/tickets/paid',
      }],
    }, undefined, 'https://www.myswitzerland.com/event')).toEqual({
      amount: 0,
      currency: 'CHF',
      isFree: true,
      ...FREE_FLAG,
    });
  });

  it('falls back to the localized detail table when JSON-LD omits offers', () => {
    const html = '<table><tr><th scope="row">Prezzo</th><td><div class="richtext">Gratuito</div></td></tr></table>';
    expect(extractDetailTableValue(html, ['Prezzo', 'Preis'])).toBe('Gratuito');
    expect(extractPrice({}, html)).toEqual({ amount: 0, currency: 'CHF', isFree: true, ...DETAIL_TABLE });
  });

  it('reads definition-list metadata and a structured Località address', () => {
    const html = '<dl><dt>Località</dt><dd>Hotel Pestalozzi; Via Indipendenza 9; 6900 Lugano; Switzerland</dd><dt>Prezzo</dt><dd>Gratuito</dd></dl>';
    expect(extractDetailTableValue(html, ['Prezzo'])).toBe('Gratuito');
    expect(extractDetailAddress(html)).toEqual({ street: 'Via Indipendenza 9', postalCode: '6900', locality: 'Lugano' });
  });
});

describe('extractAddress', () => {
  it('reads street + postalCode from location.address', () => {
    expect(
      extractAddress({ location: { address: { streetAddress: 'Piazza Grande 1', postalCode: '6600' } } }),
    ).toEqual({ street: 'Piazza Grande 1', postalCode: '6600' });
  });

  it('decodes entity-wrapped fields and drops replacement-character bytes', () => {
    expect(
      extractAddress({
        location: {
          address: {
            streetAddress: 'Grotzenb�el',
            postalCode: '8784',
            addressLocality: 'Braunwald',
            addressRegion: 'GL',
          },
        },
      }),
    ).toEqual({ street: undefined, postalCode: '8784', locality: 'Braunwald', region: 'GL' });
  });

  it('returns undefined when address is absent or empty', () => {
    expect(extractAddress({})).toBeUndefined();
    expect(extractAddress({ location: {} })).toBeUndefined();
    expect(extractAddress({ location: { address: {} } })).toBeUndefined();
  });

  it('reads the one-line address of a Swiss event page', () => {
    const line = (address: string) => extractAddress({ location: { address } });
    expect(line('Sala delle Lanterne, Via Inventata 8, 8570 Valfinta, Switzerland, CH'))
      .toMatchObject({ street: 'Via Inventata 8', postalCode: '8570', locality: 'Valfinta' });
    expect(line('Sala delle Lanterne, 8570 Valfinta, Switzerland, CH')?.street).toBeUndefined();
    expect(line('Halle 3, Beispielweg 4, 9490 Musterstadt, Liechtenstein, LI')).toBeUndefined();
    expect(line('Sala delle Lanterne, Switzerland, CH')).toBeUndefined();
  });
});

describe('extractEventJsonLd', () => {
  it('picks the Event(-subtype) JSON-LD block and skips unrelated ones', () => {
    const html = `
      <script type="application/ld+json">{"@type":"BreadcrumbList","itemListElement":[]}</script>
      <script type="application/ld+json">{"@type":"MusicEvent","name":"Test","startDate":"2026-07-04T19:00:00+02:00"}</script>
    `;
    const ld = extractEventJsonLd(html);
    expect(ld?.['@type']).toBe('MusicEvent');
    expect(ld?.name).toBe('Test');
  });

  it('reads an Event block whose strings carry raw line breaks (invalid JSON pasted by the publisher)', () => {
    const html = '<script type="application/ld+json">{"@type":"Event","name":"Test","description":"Zeile 1\nZeile 2","startDate":"2026-07-04T19:00:00+02:00"}</script>';
    expect(html).toContain('Zeile 1\nZeile 2');
    expect(extractEventJsonLd(html)?.description).toBe('Zeile 1\nZeile 2');
  });

  it('returns null when there is no matching block or malformed JSON', () => {
    expect(extractEventJsonLd('')).toBeNull();
    expect(extractEventJsonLd('<html></html>')).toBeNull();
    expect(extractEventJsonLd('<script type="application/ld+json">{not json</script>')).toBeNull();
  });

  it('finds an Event node inside an @graph or array JSON-LD block', () => {
    const html = `
      <script type='application/ld+json'>${JSON.stringify({
        '@context': 'https://schema.org',
        '@graph': [
          { '@type': 'BreadcrumbList', itemListElement: [] },
          { '@type': ['Thing', 'MusicEvent'], name: 'Test', startDate: '2026-07-04T19:00:00+02:00' },
        ],
      })}</script>
    `;
    expect(extractEventJsonLd(html)).toMatchObject({ '@type': ['Thing', 'MusicEvent'], name: 'Test' });
  });

  it('uses the real type attribute and rejects an external Event vocabulary', () => {
    const event = '{"@type":"Event","startDate":"2026-10-31"}';
    expect(extractEventJsonLd(`<script data-type="application/ld+json">${event}</script>`)).toBeNull();
    expect(extractEventJsonLd(`<script type=application/ld+json>${event}</script>`)).toEqual({
      '@type': 'Event', startDate: '2026-10-31',
    });
    expect(extractEventJsonLd(
      '<script type="application/ld+json">{"@type":"https://example.test/FooEvent","startDate":"2026-10-31"}</script>',
    )).toBeNull();
  });

  it('walks a deeply nested valid @graph without recursion overflow', () => {
    let json = '{"@type":"BreadcrumbList"}';
    for (let depth = 0; depth < 12_000; depth += 1) json = `{"@graph":${json}}`;
    expect(() => extractEventJsonLd(`<script type=application/ld+json>${json}</script>`)).not.toThrow();
    expect(extractEventJsonLd(`<script type=application/ld+json>${json}</script>`)).toBeNull();
  });
});

describe('mergeDetailEventMetadata', () => {
  it('fills missing optional fields from a later locale without replacing primary metadata', () => {
    const merged = mergeDetailEventMetadata(
      {
        '@type': 'MusicEvent',
        name: 'Evento locale principale',
        organizer: { '@type': 'Organization', name: 'Organizzatore principale' },
      },
      {
        '@type': 'MusicEvent',
        name: 'Evento locale alternativo',
        image: '/-/media/events/alternate.jpg',
        organizer: { '@type': 'Organization', name: 'Organizzatore alternativo' },
        performer: { '@type': 'Person', name: 'Artista alternativo', url: '/artist' },
      },
      'https://www.myswitzerland.com/it-ch/eventi/principale',
      'https://www.myswitzerland.com/en-ch/events/alternate',
    );
    expect(merged?.name).toBe('Evento locale principale');
    expect(merged?.organizer).toEqual({ '@type': 'Organization', name: 'Organizzatore principale' });
    expect(merged?.performer).toEqual({
      '@type': 'Person',
      name: 'Artista alternativo',
      url: 'https://www.myswitzerland.com/artist',
    });
    expect(merged?.image).toBe('https://www.myswitzerland.com/-/media/events/alternate.jpg');
  });

  it('uses a later locale organizer URL when the primary locale only has a name', () => {
    const merged = mergeDetailEventMetadata(
      {
        '@type': 'MusicEvent',
        organizer: { '@type': 'Organization', name: 'Organizzatore principale' },
      },
      {
        '@type': 'MusicEvent',
        organizer: { '@type': 'Organization', name: 'Organizzatore principale', url: '/organizer' },
      },
      'https://www.myswitzerland.com/it-ch/eventi/principale',
      'https://www.myswitzerland.com/en-ch/events/principale',
    );
    expect(merged?.organizer).toEqual({
      '@type': 'Organization',
      name: 'Organizzatore principale',
      url: 'https://www.myswitzerland.com/organizer',
    });
  });

  it('does not promote a localized event page URL to the organizer URL', () => {
    const primaryUrl = 'https://www.myswitzerland.com/it/eventi/example-event/';
    const candidateUrl = 'https://www.myswitzerland.com/en/events/example-event/';
    const merged = mergeDetailEventMetadata(
      {
        '@type': 'MusicEvent',
        organizer: { '@type': 'Organization', name: 'Organizzatore principale' },
      },
      {
        '@type': 'MusicEvent',
        organizer: {
          '@type': 'Organization',
          name: 'Organizzatore principale',
          url: candidateUrl,
        },
      },
      primaryUrl,
      candidateUrl,
    );

    expect(merged?.organizer).toEqual({ '@type': 'Organization', name: 'Organizzatore principale' });
  });

  it('filters the candidate event URL when the first locale had no JSON-LD', () => {
    const primaryUrl = 'https://www.myswitzerland.com/it/eventi/example-event/';
    const candidateUrl = 'https://www.myswitzerland.com/en/events/example-event/';
    const merged = mergeDetailEventMetadata(
      null,
      {
        '@type': 'MusicEvent',
        organizer: {
          '@type': 'Organization',
          name: 'Organizzatore principale',
          url: candidateUrl,
        },
      },
      primaryUrl,
      candidateUrl,
    );

    expect(merged?.organizer).toEqual({ '@type': 'Organization', name: 'Organizzatore principale' });
  });

  it('merges a later organizer URL into a matching primary entry without dropping siblings', () => {
    const merged = mergeDetailEventMetadata(
      {
        '@type': 'MusicEvent',
        organizer: [
          { '@type': 'Organization', name: 'Organizzatore A' },
          { '@type': 'Organization', name: 'Organizzatore B' },
        ],
      },
      {
        '@type': 'MusicEvent',
        organizer: [{ '@type': 'Organization', name: 'Organizzatore A', url: '/organizer-a' }],
      },
      'https://www.myswitzerland.com/it-ch/eventi/principale',
      'https://www.myswitzerland.com/en-ch/events/principale',
    );
    expect(merged?.organizer).toEqual([
      { '@type': 'Organization', name: 'Organizzatore A', url: 'https://www.myswitzerland.com/organizer-a' },
      { '@type': 'Organization', name: 'Organizzatore B' },
    ]);
  });

  it('fills missing Offer fields from a later localized JSON-LD variant', () => {
    const merged = mergeDetailEventMetadata(
      { '@type': 'Event', offers: { price: '25', priceCurrency: 'CHF' } },
      {
        '@type': 'Event',
        offers: {
          price: '25',
          priceCurrency: 'CHF',
          availability: 'https://schema.org/InStock',
          validFrom: '2026-06-01T09:00:00+02:00',
          url: '/tickets/kunst-zu-mittag',
        },
      },
      'https://www.myswitzerland.com/it-ch/experiences/events/kunst-zu-mittag-2/',
      'https://www.myswitzerland.com/en-ch/experiences/events/kunst-zu-mittag-2/',
    );
    expect(merged?.offers).toEqual({
      price: '25',
      priceCurrency: 'CHF',
      availability: 'https://schema.org/InStock',
      validFrom: '2026-06-01T09:00:00+02:00',
      url: 'https://www.myswitzerland.com/tickets/kunst-zu-mittag',
    });
  });

  it('normalizes a candidate Offer against its own locale URL when primary offers are absent', () => {
    expect(mergeEventOfferMetadata(
      undefined,
      { price: '10', url: 'tickets' },
      'https://source.example/it/event',
      'https://source.example/de/event',
    )).toEqual({ price: '10', url: 'https://source.example/de/tickets' });
  });

  it('does not merge optional metadata across different Offer price tiers', () => {
    expect(mergeEventOfferMetadata(
      [{ price: '10' }],
      [{ price: '20', url: 'ticket-20' }],
      'https://a.example/event',
      'https://b.example/event',
    )).toEqual([{ price: '10' }]);
  });
});

describe('detailEnrichmentReady', () => {
  const perLocaleHits = { it: { image: 'https://cdn.myswitzerland.com/images/event.jpg' } };
  const sourcePeople = {
    organizer: { '@type': 'Organization', name: 'Promotore', url: 'https://example.com/promotore' },
    performer: { name: 'Artista' },
  };
  const complete = {
    detailAddress: { postalCode: '6900', locality: 'Lugano' },
    detailPrice: { amount: 25, currency: 'CHF', isFree: false },
  };

  it('keeps fetching when address or price is still missing', () => {
    expect(detailEnrichmentReady({ ...complete, detailAddress: undefined }, perLocaleHits, sourcePeople)).toBe(false);
    expect(detailEnrichmentReady({ ...complete, detailPrice: undefined }, perLocaleHits, sourcePeople)).toBe(false);
  });

  it('stops only when attribution, image, address, and price are resolved', () => {
    expect(detailEnrichmentReady(complete, perLocaleHits, sourcePeople)).toBe(true);
  });

  it('accepts explicit people extracted from the detail HTML', () => {
    expect(detailEnrichmentReady({
      ...complete,
      detailPeople: {
        organizer: { '@type': 'Organization', name: 'Promotore dalla pagina', url: 'https://example.com/promotore' },
        performer: { name: 'Artista dalla pagina' },
      },
    }, perLocaleHits)).toBe(true);
  });

  it('treats a named contact as resolved when the verified detail URL can backfill it', () => {
    expect(detailEnrichmentReady({
      ...complete,
      detailUrl: 'https://www.myswitzerland.com/it-ch/eventi/promotore',
      detailContactName: 'Promotore dalla pagina',
      detailPeople: { performer: { name: 'Artista dalla pagina' } },
    }, perLocaleHits)).toBe(true);
  });

  it('keeps fetching when no organizer evidence exists in the current locale', () => {
    expect(detailEnrichmentReady({
      ...complete,
      detailUrl: 'https://www.myswitzerland.com/it-ch/eventi/senza-organizer',
      detailPeople: { performer: { name: 'Artista dalla pagina' } },
    }, perLocaleHits)).toBe(false);
  });
});

describe('mapEventRecord', () => {
  const hitIt = {
    objectID: 'abc123',
    title: 'Festival della Musica',
    leadText: 'Un grande festival di musica dal vivo.',
    url: '/eventi/festival-della-musica',
    place: 'Lugano',
    image: 'https://cdn.myswitzerland.com/images/abc.jpg',
    _geoloc: { lat: 46.005, lng: 8.951 },
    applicableDates: { rules: [{ conditions: { from: '20260704T170000Z', to: '20260704T200000Z' } }] },
  };
  const hitEn = { ...hitIt, title: 'Music Festival', leadText: 'A great live music festival.' };

  it('returns null when there is no primary-locale hit', () => {
    expect(mapEventRecord('abc123', {})).toBeNull();
  });

  it('returns null when the primary hit has no usable date', () => {
    expect(mapEventRecord('abc123', { it: { ...hitIt, applicableDates: undefined } })).toBeNull();
  });

  it('returns null when there is no title in any locale', () => {
    expect(mapEventRecord('abc123', { it: { ...hitIt, title: '' } })).toBeNull();
  });

  it.each([
    ['Ein Abend mit Humor.', undefined],
    ['Ein Abend mit Pfr. Rossi.', undefined],
    ['Interpreti: Sala Calendula.', undefined],
    ['Interpreti: Mario Bianchi.', { name: 'Mario Bianchi', credited: true }],
  ])('requires an explicit performer attribution in indexed and detail copy (%s)', (copy, performer) => {
    const hit = { ...hitIt, title: 'Serata delle lanterne', place: 'Sala Calendula', leadText: undefined };
    const indexed = mapEventRecord('performer-fixture', { it: { ...hit, content: copy } });
    const detail = mapEventRecord('performer-fixture', { it: hit }, { detailHtml: `<p>${copy}</p>` });
    expect(indexed?.event).toBeDefined();
    expect(detail?.event).toBeDefined();
    expect(indexed?.event.performer).toEqual(performer);
    expect(detail?.event.performer).toEqual(performer);
  });

  it('maps a single-locale hit to a SiteEvent-shaped record with index-only fields', () => {
    const mapped = mapEventRecord('abc123', { it: hitIt });
    expect(mapped).not.toBeNull();
    const { event, imageSourceUrl, place } = mapped as never as {
      event: Record<string, unknown>;
      imageSourceUrl: string;
      place: string;
    };
    expect(event.id).toBe('myswitzerland:abc123');
    expect(event.title).toBe('Festival della Musica');
    expect(event.titleByLocale).toEqual({ it: 'Festival della Musica' });
    expect(event.description).toBe('Un grande festival di musica dal vivo.');
    expect(event.startDate).toBe('2026-07-04');
    expect(event.startTime).toBe('19:00');
    expect(event.endDate).toBe('2026-07-04');
    expect(event.category).toBe('Event'); // no detail-page enrichment supplied
    expect(event.venue).toBe('Lugano'); // falls back to the index `place`
    expect(event.canton).toBe('');
    expect(event.geo).toEqual({ lat: 46.005, lng: 8.951 });
    expect(event.recurring).toBe(false);
    expect(event.price).toBeUndefined();
    expect(event.address).toBeUndefined();
    expect(event.organizer).toBeUndefined();
    expect(event.performer).toBeUndefined();
    expect(imageSourceUrl).toBe('https://cdn.myswitzerland.com/images/abc.jpg');
    expect(place).toBe('Lugano');
    expect(event.url).toBe('https://www.myswitzerland.com/it-ch/eventi/festival-della-musica');
  });

  it('uses a source category to identify a named performer and rejects generic concert titles', () => {
    const named = mapEventRecord('named-artist', {
      it: { ...hitIt, title: 'Hugo Lioret', category: 'Altri musica' },
    })?.event as never as Record<string, unknown>;
    expect(named.performer).toEqual({ name: 'Hugo Lioret' });

    const generic = mapEventRecord('generic-concert', {
      it: { ...hitIt, title: 'Zytturm Konzert', category: 'Konzert' },
    })?.event as never as Record<string, unknown>;
    expect(generic.performer).toBeUndefined();

    const structuredCategory = mapEventRecord('structured-music', {
      it: { ...hitIt, title: 'Hugo Lioret' },
    }, {
      detailLd: { '@type': 'MusicEvent' },
    })?.event as never as Record<string, unknown>;
    expect(structuredCategory.performer).toEqual({ name: 'Hugo Lioret' });
  });

  it('keeps a safe Algolia locality when detail JSON-LD contains corrupt venue bytes', () => {
    const mapped = mapEventRecord(
      'glarona-corrupt',
      {
        it: {
          ...hitIt,
          title: 'Alpine Gouache',
          place: 'Braunwald',
        },
      },
      {
        detailLd: {
          location: {
            name: 'Bergrestaurant Ch�mistube',
            address: { streetAddress: 'Grotzenb�el', postalCode: '8784', addressLocality: 'Braunwald', addressRegion: 'GL' },
          },
        },
      },
    );
    const event = mapped?.event as never as Record<string, any>;
    expect(event.venue).toBe('Braunwald');
    expect(event.address).toMatchObject({ street: undefined, postalCode: '8784', locality: 'Braunwald', region: 'GL' });
  });

  it('merges it+en hits into titleByLocale/descriptionByLocale, prefers it as canonical title', () => {
    const mapped = mapEventRecord('abc123', { it: hitIt, en: hitEn });
    const event = mapped?.event as never as Record<string, unknown>;
    expect(event.title).toBe('Festival della Musica');
    expect(event.titleByLocale).toEqual({ it: 'Festival della Musica', en: 'Music Festival' });
    expect(event.descriptionByLocale).toEqual({
      it: 'Un grande festival di musica dal vivo.',
      en: 'A great live music festival.',
    });
  });

  it('recovers an indexed admission tariff when the detail page is unavailable', () => {
    const indexedHit = { ...hitIt, content: 'Una fiera di quattro secoli.Gratuito\n' };
    expect(mapEventRecord('abc123', { it: indexedHit })?.event.price).toEqual({
      amount: 0, currency: 'CHF', isFree: true, ...INDEX_CONTENT,
    });
    expect(mapEventRecord('abc123', { it: indexedHit }, {
      detailLd: { offers: { price: '25', priceCurrency: 'CHF' } },
    })?.event.price).toEqual({ amount: 25, currency: 'CHF', isFree: false, ...OFFER_PRICE });
  });

  it('uses indexed admission when the detail tariff is unknown and keeps booking metadata', () => {
    const indexedHit = { ...hitIt, content: 'Una fiera di quattro secoli.Gratuito\n' };
    expect(mapEventRecord('abc123', { it: indexedHit }, {
      detailHtml: '<table><tr><th>Price</th><td>su richiesta</td></tr></table>',
      detailLd: { offers: { url: '/booking/', availability: 'InStock' } },
    })?.event.price).toEqual({
      amount: 0, currency: 'CHF', isFree: true,
      url: 'https://www.myswitzerland.com/booking/', availability: 'https://schema.org/InStock',
      ...INDEX_CONTENT,
    });
  });

  it('keeps booking metadata when the index supplies a monetary tariff', () => {
    const indexedHit = { ...hitIt, content: 'Self-service buffetPrice: CHF 59.00Optional add-ons: pool CHF 5.00' };
    expect(mapEventRecord('abc123', { it: indexedHit }, {
      detailLd: { offers: { url: '/booking/' } },
    })?.event.price).toEqual({
      amount: 59, currency: 'CHF', isFree: false, url: 'https://www.myswitzerland.com/booking/', ...INDEX_CONTENT,
    });
    expect(mapEventRecord('abc123', { it: indexedHit }, {
      detailLd: { offers: { price: '65', priceCurrency: 'CHF' } },
    })?.event.price).toEqual({ amount: 65, currency: 'CHF', isFree: false, ...OFFER_PRICE });
  });

  it('keeps a booking link without inventing an amount when both price sources are unknown', () => {
    expect(mapEventRecord('abc123', { it: hitIt }, {
      detailLd: { offers: { url: '/booking/' } },
    })?.event.price).toEqual({ url: 'https://www.myswitzerland.com/booking/' });
  });

  it('enriches category/price/address/venue from detail-page JSON-LD when available', () => {
    const detailLd = {
      '@type': 'MusicEvent',
      location: {
        name: 'LAC Lugano Arte e Cultura',
        address: { streetAddress: 'Piazza Bernardino Luini 6', postalCode: '6900' },
      },
      offers: { price: '25', priceCurrency: 'CHF' },
    };
    const mapped = mapEventRecord('abc123', { it: hitIt }, { detailLd, detailUrl: 'https://www.myswitzerland.com/it-ch/eventi/festival-della-musica' });
    const event = mapped?.event as never as Record<string, unknown>;
    expect(event.category).toBe('Music');
    expect(event.venue).toBe('LAC Lugano Arte e Cultura');
    expect(event.address).toEqual({ street: 'Piazza Bernardino Luini 6', postalCode: '6900' });
    expect(event.price).toEqual({ amount: 25, currency: 'CHF', isFree: false, ...OFFER_PRICE });
    expect(event.url).toBe('https://www.myswitzerland.com/it-ch/eventi/festival-della-musica');
  });

  it('keeps secondary-locale structured Offer metadata atomic with its price', () => {
    const secondaryPrice = {
      amount: 35,
      currency: 'CHF',
      isFree: false,
      priceSource: 'myswitzerland',
      priceField: 'offers.price',
      url: 'https://secondary.example/tickets',
    };
    const mapped = mapEventRecord('mixed-offer123', { it: hitIt }, {
      detailUrl: 'https://primary.example/event',
      detailLd: {
        offers: {
          url: 'https://primary.example/tickets',
          availability: 'https://schema.org/SoldOut',
          validFrom: '2026-01-01T00:00:00Z',
        },
      },
      detailPrice: secondaryPrice,
    });
    expect(mapped?.event.price).toEqual(secondaryPrice);
  });

  it('keeps source organizer/performer and falls back to detail-page image/price metadata', () => {
    const mapped = mapEventRecord(
      'metadata123',
      { it: { ...hitIt, image: undefined } },
      {
        detailUrl: 'https://www.myswitzerland.com/it-ch/eventi/metadata',
        detailLd: {
          '@type': 'MusicEvent',
          image: [{ url: '/-/media/events/metadata.jpg' }],
          organizer: { '@type': 'Organization', name: 'Organizzatore ufficiale', url: '/organizer' },
          performer: [{ '@type': 'Person', name: 'Artista principale' }],
          location: { name: 'Teatro', address: { addressLocality: 'Lugano' } },
        },
        detailHtml: '<table><tr><th>Prezzo</th><td>Gratuito</td></tr></table>',
      },
    );
    const event = mapped?.event as never as Record<string, unknown>;
    expect(event.organizer).toEqual({
      '@type': 'Organization',
      name: 'Organizzatore ufficiale',
      url: 'https://www.myswitzerland.com/organizer',
    });
    expect(event.performer).toEqual([{ '@type': 'Person', name: 'Artista principale' }]);
    expect(event.price).toEqual({ amount: 0, currency: 'CHF', isFree: true, ...DETAIL_TABLE });
    expect((mapped as never as { imageSourceUrl: string }).imageSourceUrl).toBe(
      'https://www.myswitzerland.com/-/media/events/metadata.jpg',
    );
  });

  it('fills optional metadata from indexed source copy and HTML fallbacks', () => {
    const mapped = mapEventRecord(
      'source-text123',
      {
        it: {
          ...hitIt,
          image: undefined,
          content: 'Präsentiert von Noise Reduction & Musikbüro Rote FabrikMitwirkende und Zusatzinformationen:Autechre',
        },
      },
      {
        detailUrl: 'https://www.myswitzerland.com/it-ch/eventi/autechre',
        detailHtml: '<meta property="og:image" content="/-/media/events/autechre.jpg">',
      },
    );
    const event = mapped?.event as never as Record<string, unknown>;
    expect(event.organizer).toEqual({
      '@type': 'Organization',
      name: 'Noise Reduction & Musikbüro Rote Fabrik',
    });
    expect(event.performer).toEqual({ name: 'Autechre', credited: true });
    expect((mapped as never as { imageSourceUrl: string }).imageSourceUrl).toBe(
      'https://www.myswitzerland.com/-/media/events/autechre.jpg',
    );
  });

  it('uses explicit quoted performer cues in the indexed title', () => {
    const mapped = mapEventRecord(
      'title-performer123',
      { it: { ...hitIt, title: 'Musik und Tanz mit „Ghörsch“', content: undefined, leadText: undefined } },
    );
    const event = mapped?.event as never as Record<string, unknown>;
    expect(event.performer).toEqual({ name: 'Ghörsch' });
  });

  it('fills people from explicit attribution in fetched detail HTML', () => {
    const mapped = mapEventRecord(
      'detail-html123',
      { it: { ...hitIt, content: undefined, leadText: undefined } },
      {
        detailUrl: 'https://www.myswitzerland.com/it-ch/eventi/autechre',
        detailHtml: '<div itemprop="description">Präsentiert von Noise Reduction &amp; Musikbüro Rote Fabrik<br>Mitwirkende und Zusatzinformationen:<br>Autechre</div>',
      },
    );
    const event = mapped?.event as never as Record<string, unknown>;
    expect(event.organizer).toEqual({
      '@type': 'Organization',
      name: 'Noise Reduction & Musikbüro Rote Fabrik',
    });
    expect(event.performer).toEqual({ name: 'Autechre', credited: true });
  });

  it('rejects venue name that matches performer.name and falls back to addressLocality', () => {
    const detailLd = {
      '@type': 'MusicEvent',
      location: {
        name: 'Khaled Madi',
        address: { streetAddress: 'Hauptstrasse 1', postalCode: '8840', addressLocality: 'Einsiedeln' },
      },
      performer: { name: 'Khaled Madi' },
    };
    const mapped = mapEventRecord('xyz999', { it: { ...hitIt, place: 'Schwyz' } }, { detailLd });
    const event = mapped?.event as never as Record<string, unknown>;
    // performer name must not leak as venue
    expect(event.venue).not.toBe('Khaled Madi');
    // addressLocality is the preferred fallback when performer collision is detected
    expect(event.venue).toBe('Einsiedeln');
  });

  it('rejects venue name that matches organizer name and falls back to index place when no addressLocality', () => {
    const detailLd = {
      '@type': 'Event',
      location: { name: 'Acme Events GmbH' },
      organizer: [{ '@type': 'Organization', name: 'Acme Events GmbH' }],
    };
    const mapped = mapEventRecord('xyz998', { it: { ...hitIt, place: 'Berna' } }, { detailLd });
    const event = mapped?.event as never as Record<string, unknown>;
    expect(event.venue).not.toBe('Acme Events GmbH');
    expect(event.venue).toBe('Berna'); // falls back to Algolia index place
  });

  it('keeps a legitimate venue name that happens to share a substring with an organizer', () => {
    const detailLd = {
      '@type': 'Event',
      location: { name: 'Kongresshaus Zürich' },
      organizer: { name: 'Zürich Events AG' },
    };
    const mapped = mapEventRecord('xyz997', { it: hitIt }, { detailLd });
    const event = mapped?.event as never as Record<string, unknown>;
    // Substring match alone must NOT discard the venue — only exact match counts
    expect(event.venue).toBe('Kongresshaus Zürich');
  });
});

describe('source optional metadata fallbacks', () => {
  it('extracts explicit organizer and performer labels from MySwitzerland copy', () => {
    expect(
      extractEventPeopleFromText(
        'Präsentiert von Noise Reduction & Musikbüro Rote FabrikMitwirkende und Zusatzinformationen:Autechre',
      ),
    ).toEqual({
      organizer: { '@type': 'Organization', name: 'Noise Reduction & Musikbüro Rote Fabrik' },
      performer: { name: 'Autechre', credited: true },
    });
    expect(extractEventPeopleFromText('Gestaltet wird der Abend von Zita Gander und Silvia Müller.')).toEqual({
      performer: [{ name: 'Zita Gander', credited: true }, { name: 'Silvia Müller', credited: true }],
    });
    expect(extractEventPeopleFromText('Auf den Spuren von Marc Chagall. Mit Kerstin Bitar. Treffpunkt ...')).toEqual({
      performer: { name: 'Kerstin Bitar' },
    });
    expect(extractEventPeopleFromText('Musik und Tanz mit „Ghörsch“')).toEqual({
      performer: { name: 'Ghörsch' },
    });
    expect(extractEventPeopleFromTitle('Gesprächsgruppe für Menschen mit Demenz')).toEqual({});
    expect(extractEventPeopleFromTitle('Konzert mit Thorsten Ahlrichs')).toEqual({
      performer: { name: 'Thorsten Ahlrichs' },
    });
  });

  it('extracts source-named performers from descriptions and performance titles', () => {
    expect(extractEventPeopleFromText('Luca e Isa adattano la loro risposta a ciò che fanno i bambini.')).toEqual({
      performer: [{ name: 'Luca' }, { name: 'Isa' }],
    });
    expect(extractEventPeopleFromText('Il trio jazz riunisce Moncef Genoud, Tim Verdesca e François Christe.')).toEqual({
      performer: [{ name: 'Moncef Genoud' }, { name: 'Tim Verdesca' }, { name: 'François Christe' }],
    });
    expect(
      extractEventPeopleFromText(
        'Le jazz réunit la chanteuse Elina Duni, le guitariste Rob Luft, le flicorniste Matthieu Michel et le Vision String Quartet.',
      ),
    ).toEqual({
      performer: [
        { name: 'Elina Duni' },
        { name: 'Rob Luft' },
        { name: 'Matthieu Michel' },
        { '@type': 'PerformingGroup', name: 'Vision String Quartet' },
      ],
    });
    expect(extractEventPeopleFromText("L'appuntamento presenta Pascal Gamboni nell'ambito della canzone d'autore.")).toEqual({
      performer: { name: 'Pascal Gamboni' },
    });

    expect(extractEventPeopleFromTitle('Barbara Hutzenlaub – Sprechstunde', { category: 'Cabaret' })).toEqual({
      performer: { name: 'Barbara Hutzenlaub' },
    });
    expect(extractEventPeopleFromTitle('Hugo Lioret', { category: 'Altri musica' })).toEqual({
      performer: { name: 'Hugo Lioret' },
    });
    expect(extractEventPeopleFromTitle('Open Air', { category: 'Music' })).toEqual({});
    expect(extractEventPeopleFromTitle('Open Air – Summer Sounds', { category: 'Music' })).toEqual({});
    expect(extractEventPeopleFromTitle('Open Air', { category: 'MusicEvent' })).toEqual({});
    expect(extractEventPeopleFromTitle('Hugo Lioret', { category: 'Music' })).toEqual({});
    expect(extractEventPeopleFromTitle('Hugo Lioret', { category: 'MusicEvent' })).toEqual({
      performer: { name: 'Hugo Lioret' },
    });
    expect(extractEventPeopleFromTitle('Steiner & Madlaina', { category: 'Pop generalmente' })).toEqual({
      performer: [{ name: 'Steiner' }, { name: 'Madlaina' }],
    });
    expect(extractEventPeopleFromTitle('La traviata', { category: 'Opera' })).toEqual({});
    expect(extractEventPeopleFromTitle('Hugo Lioret')).toEqual({});
    expect(extractEventPeopleFromTitle('Zytturm Konzert', { category: 'Konzert' })).toEqual({});
  });

  it('reads event-scoped OpenGraph/itemprop images and named contact blocks', () => {
    const html = `
      <div data-template='<meta property="og:image" content="/fake.jpg">'></div>
      <script>const fake = '<meta property="og:image" content="/fake-script.jpg">';</script>
      <meta property="og:image" content="/-/media/events/autechre.jpg">
      <h2>Contatto</h2><div>Fabriktheater Rote Fabrik<br>Seestrasse 395<br>8038 Zürich</div>
    `;
    expect(firstEventImageUrlFromHtml(html, 'https://www.myswitzerland.com/en-ch/events/autechre')).toBe(
      'https://www.myswitzerland.com/-/media/events/autechre.jpg',
    );
    expect(extractDetailContactName(html)).toBe('Fabriktheater Rote Fabrik');
  });

  it('accepts event-scoped image object aliases emitted by source indexes', () => {
    expect(firstEventImageUrl({ src: '/-/media/events/autechre.jpg' }, 'https://www.myswitzerland.com/en-ch/events/autechre')).toBe(
      'https://www.myswitzerland.com/-/media/events/autechre.jpg',
    );
  });
});

describe('MySwitzerland long source text mapping', () => {
  it('keeps the short lead and exposes combined long source only beside the event', () => {
    const lead = 'A guided workshop takes place in the library.';
    const content = `${lead} Participants make a small paper model during the session.`;
    const executionTime = Math.floor(Date.now() / 1000) + 3600;
    const mapped = mapEventRecord('ef1-invented-workshop', {
      it: {
        title: 'Invented workshop',
        leadText: lead,
        content,
        executionDates: [executionTime],
        url: '/it/events/ef1-invented-workshop',
      },
    });

    expect(mapped?.event.description).toBe(lead);
    expect(mapped?.longDescription.descriptionByLocale.it).toBe(content);
    expect(mapped?.event).not.toHaveProperty('longDescription');
  });
});

describe('hours of a MySwitzerland event', () => {
  const single = { startDate: '2027-02-19', endDate: '2027-02-19', recurring: false };

  it('takes them from the page when it is about the same day', () => {
    expect(detailPageHours({ startDate: '2027-02-19T19:00', endDate: '2027-02-19T20:30' }, single)).toEqual({ startTime: '19:00', endTime: '20:30' });
    expect(detailPageHours({ startDate: '2027-02-19T19:00', endDate: '2027-02-19T00:00' }, single)).toEqual({ startTime: '19:00' });
    expect(detailPageHours({ startDate: '2027-02-20T19:00' }, single)).toEqual({});
    expect(detailPageHours({ startDate: '2027-02-19T00:00' }, single)).toEqual({});
    expect(detailPageHours({ startDate: '2027-02-19T19:00' }, { ...single, recurring: true })).toEqual({});
    expect(detailPageHours(undefined, single)).toEqual({});
  });

  it('keeps the published ones when a later index row of the same day has none', () => {
    const previous = { id: 'myswitzerland:a', sourceKey: 'myswitzerland', ...single, startTime: '19:00', endTime: '20:30', ticketUrl: 'https://tickets.example/a' };
    const row = { id: previous.id, sourceKey: 'myswitzerland', title: 'Serata', ...single };
    expect(keepDetailFields(previous, row)).toMatchObject({ startTime: '19:00', endTime: '20:30', ticketUrl: previous.ticketUrl });
    expect(keepDetailFields(previous, { ...row, startTime: '18:00' })).toMatchObject({ startTime: '18:00' });
    expect(keepDetailFields(previous, { ...row, startTime: '18:00' })).not.toHaveProperty('endTime');
    for (const changed of [{ startDate: '2027-02-20', endDate: '2027-02-20' }, { endDate: '2027-02-25' }, { recurring: true }]) {
      expect(keepDetailFields(previous, { ...row, ...changed })).not.toHaveProperty('startTime');
    }
    // Midnight UTC rendered in Zurich was never an hour of the source.
    expect(keepDetailFields({ ...previous, startTime: '01:00' }, row)).not.toHaveProperty('startTime');
  });
});

describe('MySwitzerland index-only fallback', () => {
  const record = (objectID: string, title: string, startDate: string, endDate = startDate) => {
    const timestamp = (date: string) => `${date.replaceAll('-', '')}T120000Z`;
    return {
      objectID,
      perLocaleHits: {
        it: {
          title,
          url: `/it-ch/events/${objectID}`,
          place: 'Lugano',
          applicableDates: {
            rules: [{ conditions: { from: timestamp(startDate), to: timestamp(endDate) } }],
          },
        },
      },
    };
  };

  it('orders by next date, drops old non-owned and uppercase TEST titles, and keeps Test sci Stöckli', () => {
    const records = [
      record('later', 'Later event', '2026-07-11'),
      record('past-new', 'Past new event', '2026-06-01'),
      record('old-owned', 'Previously published event', '2026-06-01'),
      record('test-space', 'TEST fixture', '2026-07-04'),
      record('test-dash', 'TEST-fixture', '2026-07-05'),
      record('lower-test', 'Test sci Stöckli', '2026-07-06'),
      record('soon', 'Soon event', '2026-07-03'),
    ];
    const existing = [{ id: 'myswitzerland:old-owned' }];

    const selected = selectMySwitzerlandIndexFallbackRecords(records, existing, {
      today: '2026-07-01',
    });
    expect(selected.records.map(({ objectID }) => objectID)).toEqual(['soon', 'lower-test', 'later', 'old-owned']);
    expect(selected.eligibleNewCount).toBe(3);
  });

  it('caps the first staged run at 5000 new rows', () => {
    const records = Array.from({ length: 5002 }, (_, index) =>
      record(`staged-${index}`, `Staged event ${index}`, '2026-07-03'));
    const events = records.map(({ objectID }) => ({ id: `myswitzerland:${objectID}` }));
    const selected = capMySwitzerlandIndexFallbackEvents(events, [], 5000);

    expect(selected.events).toHaveLength(5000);
    expect(selected).toMatchObject({ eligibleNewCount: 5002, selectedNewCount: 5000, deferredNewCount: 2 });
  });

  it('stops new rows before events.json reaches the size GitHub rejects', () => {
    expect(EVENTS_JSON_CEILING_BYTES).toBeLessThan(100_000_000);
    expect(newRowsFittingEventsJson(54_600_000)).toBeGreaterThan(5000);
    expect(newRowsFittingEventsJson(EVENTS_JSON_CEILING_BYTES - 3_000_000)).toBe(1000);
    expect(newRowsFittingEventsJson(EVENTS_JSON_CEILING_BYTES)).toBe(0);
    expect(newRowsFittingEventsJson(EVENTS_JSON_CEILING_BYTES + 1)).toBe(0);
    expect(newRowsFittingEventsJson(undefined)).toBe(0);
  });

  it('measures the one file that new rows can still push over the limit', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'myswitzerland-blob-'));
    try {
      const datasetPath = path.join(dir, 'events.json');
      const slicePath = path.join(dir, 'myswitzerland.json');
      expect(growingEventsBlobBytes({ datasetPath, slicePath })).toBeUndefined();

      const monolithic = JSON.stringify({ events: [{ id: 'myswitzerland:1', title: 'x'.repeat(500) }] });
      writeFileSync(datasetPath, monolithic);
      writeFileSync(slicePath, '{}');
      expect(growingEventsBlobBytes({ datasetPath, slicePath })).toBe(monolithic.length);

      // An index is small whatever the archive weighs: the slice is what grows.
      writeFileSync(datasetPath, JSON.stringify({ totalEvents: 0, parts: [] }));
      const slice = JSON.stringify({ events: [{ id: 'myswitzerland:1', title: 'y'.repeat(900) }] });
      writeFileSync(slicePath, slice);
      expect(growingEventsBlobBytes({ datasetPath, slicePath })).toBe(slice.length);
      // So does the public copy, which stays one file.
      const indexed = path.join(dir, 'repo', 'data', 'events.json');
      const publicPath = path.join(dir, 'repo', 'public', 'data', 'events.json');
      for (const file of [indexed, publicPath]) mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(indexed, JSON.stringify({ totalEvents: 0, parts: [] }));
      writeFileSync(publicPath, 'z'.repeat(2_000));
      expect(growingEventsBlobBytes({ datasetPath: indexed, slicePath })).toBe(2_000);
      rmSync(slicePath);
      expect(newRowsFittingEventsJson(growingEventsBlobBytes({ datasetPath, slicePath }))).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps refreshing published rows when no new row fits', () => {
    const published = { id: 'myswitzerland:published' };
    const selected = capMySwitzerlandIndexFallbackEvents([{ id: 'myswitzerland:new' }, published], [published], 0);
    expect(selected.events).toEqual([published]);
    expect(selected.deferredNewCount).toBe(1);
  });

  it('keeps existing title, comune, and rich detail fields when index values are missing or generic', () => {
    const previous = {
      id: 'myswitzerland:keep',
      title: 'Titolo già pubblicato',
      comune: 'Lugano',
      price: { amount: 25, currency: 'CHF', isFree: false },
      address: { street: 'Via Roma 1', postalCode: '6900', locality: 'Lugano', region: 'TI' },
      organizer: { name: 'Organizzatore confermato' },
      performer: { name: 'Artista confermato' },
      category: 'Musica',
      venue: 'Teatro specifico',
      url: 'https://www.myswitzerland.com/it-ch/events/keep/',
    };
    const indexRow = {
      id: previous.id,
      title: 'Indice più recente',
      comune: 'Zurigo',
      description: 'Descrizione indice mantenuta',
      price: undefined,
      address: { region: 'ZH' },
      organizer: { name: 'Veranstalter' },
      performer: 'Unknown',
      category: 'Event',
      venue: 'Hall',
      url: 'https://www.myswitzerland.com/it-ch/',
    };

    expect(keepDetailFields(previous, indexRow)).toMatchObject({
      title: previous.title,
      comune: previous.comune,
      description: indexRow.description,
      price: previous.price,
      address: previous.address,
      organizer: previous.organizer,
      performer: previous.performer,
      category: previous.category,
      venue: previous.venue,
      url: previous.url,
    });

    expect(keepDetailFields(previous, {
      ...indexRow,
      price: { amount: 40, currency: 'CHF', isFree: false },
      address: { locality: 'Winterthur' },
      organizer: { name: 'New organizer' },
      performer: { name: 'New performer' },
      category: 'Music workshop',
      venue: 'Kulturhaus',
      url: 'https://www.myswitzerland.com/it-ch/events/new-event/',
    })).toMatchObject({
      title: previous.title,
      comune: previous.comune,
      price: { amount: 40 },
      address: { locality: 'Winterthur' },
      organizer: { name: 'New organizer' },
      performer: { name: 'New performer' },
      category: 'Music workshop',
      venue: 'Kulturhaus',
      url: 'https://www.myswitzerland.com/it-ch/events/new-event/',
    });
  });

  it('uses the nearest dates first when the index-processing budget expires', async () => {
    const records = [
      record('later', 'Later event', '2026-07-10'),
      record('soon', 'Soon event', '2026-07-02'),
      record('next', 'Next event', '2026-07-03'),
    ];
    let clock = 0;
    const fallback = await buildMySwitzerlandIndexFallbackEvents(
      records,
      [],
      async ({ objectID }) => {
        clock += 3;
        return { id: `myswitzerland:${objectID}`, title: objectID };
      },
      { today: '2026-07-01', budgetMs: 5, now: () => clock },
    );

    expect(fallback.events.map(({ id }) => id)).toEqual(['myswitzerland:soon', 'myswitzerland:next']);
    expect(fallback.budgetExpired).toBe(true);
  });

  it('holds new rows without comune/canton until the reverse-geocode cache records a response', () => {
    const waiting = { id: 'myswitzerland:waiting', geo: { lat: 46.1, lng: 8.9 } };
    const confirmedNoComune = { id: 'myswitzerland:no-comune', geo: { lat: 46.2, lng: 8.8 } };
    const old = { id: 'myswitzerland:already-owned' };
    const cache = { [reverseGeocodeCacheKey(46.2, 8.8)]: null };

    expect(retainGeoResolvedIndexFallbackEvents([waiting, confirmedNoComune, old], [old], cache))
      .toEqual([confirmedNoComune, old]);
  });
});
