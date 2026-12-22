import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createPlacesClient } from '../scripts/lib/google-places/client.mjs';
import { createPlacesLedger, placesBillingMonth } from '../scripts/lib/google-places/ledger.mjs';
import { matchPlace } from '../scripts/lib/google-places/match.mjs';
import { normalizePlace } from '../scripts/lib/google-places/normalize.mjs';
import { classifyPlacesMask } from '../scripts/lib/google-places/skus.mjs';

const enterprise = 'E967-44BC-B44D';
const mask = 'places.id,places.websiteUri';
const options = { mask, use: 'prospector' };
const query = { textQuery: 'Synthetic Place' };
const fixed = Date.parse('2026-12-10T09:00:00Z');
const root = 'placesSpendLedger';
const batchId = 'first-lot';
const batchPath = `${root}/p13/batches/${batchId}`;
const idMask = 'places.id,nextPageToken';
const idsOnly = classifyPlacesMask('text', idMask).id;

function storage(initial = {}) {
  const docs = new Map<string, any>(Object.entries(initial));
  let tail: Promise<unknown> = Promise.resolve();
  return {
    docs,
    db: {
      doc: (path: string) => path,
      runTransaction: (callback: (tx: any) => unknown) => {
        const run = tail.then(async () => {
          const next = new Map(docs);
          const result = await callback({
            get: async (path: string) => ({ exists: next.has(path), data: () => structuredClone(next.get(path)) }),
            create: (path: string, value: unknown) => {
              if (next.has(path)) throw new Error('duplicate receipt');
              next.set(path, value);
            },
            update: (path: string, changes: Record<string, unknown>) => {
              const value = structuredClone(next.get(path));
              for (const [key, replacement] of Object.entries(changes)) {
                const parts = key.split('.');
                let current = value;
                for (const part of parts.slice(0, -1)) current = current[part];
                current[parts.at(-1)!] = replacement;
              }
              next.set(path, value);
            },
          });
          docs.clear();
          next.forEach((data, name) => docs.set(name, data));
          return result;
        });
        tail = run.catch(() => {});
        return run;
      },
    },
  };
}

function monthState(requests = 1_000, recurringMicros = 0, limit = 10_000, month = '2026-12') {
  return {
    version: 1, month, reconciled: true, recurringMicros,
    sku: { [enterprise]: { requests, limit }, [idsOnly]: { requests: 0, limit } },
    usedByUse: { prospector: { [enterprise]: 0, [idsOnly]: 0 }, seco_backlog: { [enterprise]: 0, [idsOnly]: 0 } },
    limitsByUse: {
      prospector: { [enterprise]: limit, [idsOnly]: limit }, seco_backlog: { [enterprise]: limit, [idsOnly]: limit },
    },
  };
}

function setup(state = monthState(), now = () => fixed) {
  const monthPath = `${root}/month-${state.month}`;
  const { db, docs } = storage({
    [monthPath]: state,
    [`${root}/seco-backlog`]: { version: 1, enabled: true, spentMicros: 99_965_000 },
  });
  const ledger = createPlacesLedger({ getDb: async () => db, now });
  return { ledger, db, docs, monthPath };
}

describe('Places SKU', () => {
  it('classifies the entire wire mask by method and highest field tier', () => {
    expect(classifyPlacesMask('text', 'places.id,nextPageToken').unitMicros).toBe(0);
    expect(classifyPlacesMask('text', 'places.id,places.formattedAddress').unitMicros).toBe(32_000);
    expect(classifyPlacesMask('text', mask)).toMatchObject({ id: enterprise, freeUnits: 1_000, unitMicros: 35_000 });
    expect(classifyPlacesMask('details', 'id,formattedAddress').unitMicros).toBe(5_000);
    expect(classifyPlacesMask('details', 'id,regularOpeningHours').unitMicros).toBe(20_000);
    expect(classifyPlacesMask('nearby', 'places.id').unitMicros).toBe(32_000);
    expect(classifyPlacesMask('nearby', 'places.id,places.parkingOptions').unitMicros).toBe(40_000);
  });

  it.each(['*', 'places.reviews', 'places.photos', 'places.addressComponents.foo', 'places.rating', ''])('rejects %s before fetch or reservation', async invalid => {
    const fetchImpl = vi.fn();
    const reserve = vi.fn();
    const client = createPlacesClient({ apiKey: 'test', enabled: true, fetchImpl, ledger: { reserve } });
    await expect(client.searchText(query, { ...options, mask: invalid })).rejects.toThrow();
    expect(reserve).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('atomic Places spend', () => {
  it('gives two runners only one final global SKU unit and charges the marginal price', async () => {
    const { ledger, docs, monthPath } = setup(monthState(1_000, 0, 1_001));
    const fetchImpl = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ places: [] }));
    const newClient = () => createPlacesClient({ apiKey: 'test', enabled: true, fetchImpl, ledger, now: () => fixed });
    const results = await Promise.all([newClient().searchText(query, options), newClient().searchText(query, options)]);
    expect(results.filter(result => result.ok)).toHaveLength(1);
    expect(results).toContainEqual({ ok: false, reason: 'unit_limit' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][1]).toMatchObject({ redirect: 'manual', headers: { 'X-Goog-FieldMask': mask } });
    expect(docs.get(monthPath).recurringMicros).toBe(35_000);
  });

  it('enforces the last dollars for monthly and once-only backlog independently', async () => {
    const { ledger, docs, monthPath } = setup(monthState(1_000, 19_965_000));
    const reserve = (use: string, id = randomUUID()) => ledger.reserve({ id, skuId: enterprise, use, until: fixed + 10_000 });
    const id = randomUUID();
    expect(await reserve('prospector', id)).toMatchObject({ allowed: true });
    expect(await reserve('prospector', id)).toEqual({ allowed: false, reason: 'duplicate_attempt' });
    expect(await reserve('prospector')).toEqual({ allowed: false, reason: 'monthly_limit' });
    expect(await reserve('seco_backlog')).toMatchObject({ allowed: true });
    expect(await reserve('seco_backlog')).toEqual({ allowed: false, reason: 'backlog_limit' });
    expect(docs.get(monthPath).recurringMicros).toBe(20_000_000);
    expect(docs.get(`${root}/seco-backlog`).spentMicros).toBe(100_000_000);
  });

  it('uses the shared free boundary across uses', async () => {
    const { ledger } = setup(monthState(999));
    const reserve = (use: string) => ledger.reserve({ id: randomUUID(), skuId: enterprise, use, until: fixed + 10_000 });
    expect(await reserve('seco_backlog')).toMatchObject({ allowed: true, costMicros: 0 });
    expect(await reserve('prospector')).toMatchObject({ allowed: true, costMicros: 35_000 });
  });

  it('blocks before fetch on missing reconciliation and uncertain commits', async () => {
    const { ledger } = setup({ ...monthState(), reconciled: false });
    const fetchImpl = vi.fn();
    const now = () => fixed;
    const create = (methods: typeof ledger) => createPlacesClient({ apiKey: 'test', enabled: true, ledger: methods, now, fetchImpl });
    expect(await create(ledger).searchText(query, options)).toEqual({ ok: false, reason: 'ledger_unavailable' });
    const ready = setup();
    const ambiguous = { reserve: async (input: Parameters<typeof ledger.reserve>[0]) => {
      await ready.ledger.reserve(input);
      throw new Error('commit outcome unknown');
    } };
    expect(await create(ambiguous).searchText(query, options)).toEqual({ ok: false, reason: 'ledger_unavailable' });
    expect(ready.docs.get(ready.monthPath).recurringMicros).toBe(35_000);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each(['2026-12-01T08:00:00Z', '2027-07-01T07:00:00Z'])('rechecks Pacific midnight and re-reserves separated retries at %s', async boundary => {
    const midnight = Date.parse(boundary);
    let current = midnight - 120_000;
    const now = () => current;
    const beforeMonth = placesBillingMonth(current);
    const afterMonth = placesBillingMonth(midnight);
    expect(beforeMonth).not.toBe(afterMonth);
    const { db, docs } = storage({
      [`${root}/month-${beforeMonth}`]: monthState(1_000, 0, 10_000, beforeMonth),
      [`${root}/month-${afterMonth}`]: monthState(1_000, 0, 10_000, afterMonth),
    });
    const ledger = createPlacesLedger({ getDb: async () => db, now });
    const fetchImpl = vi.fn().mockRejectedValueOnce(new Error('network')).mockResolvedValue(Response.json({ places: [] }));
    const client = createPlacesClient({ apiKey: 'test', enabled: true, ledger, now, fetchImpl, sleep: async () => { current = midnight + 1; } });
    expect(await client.searchText(query, options)).toMatchObject({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(docs.get(`${root}/month-${beforeMonth}`).recurringMicros).toBe(35_000);
    expect(docs.get(`${root}/month-${afterMonth}`).recurringMicros).toBe(35_000);
    current = midnight - 60_000;
    expect(await client.searchText(query, options)).toEqual({ ok: false, reason: 'billing_boundary' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('does not retry redirects or forward the key', async () => {
    const { ledger } = setup();
    const fetchImpl = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'https://example.invalid' } }));
    const client = createPlacesClient({ apiKey: 'test', enabled: true, ledger, now: () => fixed, fetchImpl });
    expect(await client.searchText(query, options)).toEqual({ ok: false, reason: 'http', status: 302 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each([401, 403, 429])('stops the client on %s without spending for a retry', async status => {
    const { ledger } = setup();
    const fetchImpl = vi.fn(async () => new Response(null, { status }));
    const client = createPlacesClient({ apiKey: 'test', enabled: true, ledger, now: () => fixed, fetchImpl });
    expect(await client.searchText(query, options)).toEqual({ ok: false, reason: 'http', status });
    expect(await client.searchText(query, options)).toEqual({ ok: false, reason: 'stopped', status });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('durable Places batch reservations', () => {
  const batchOptions = { ...options, batchId };
  const openBatch = (attempts: number, use = 'prospector', month = '2026-12') => ({
    version: 1, status: 'open', use, month, attempts, freeOnly: true,
  });

  it('counts IDs Only and retries and enforces the cap across concurrent runners and restart', async () => {
    const { db, ledger, docs, monthPath } = setup();
    docs.set(batchPath, openBatch(498));
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockImplementation(async () => Response.json({ places: [] }));
    const client = (placesLedger = ledger) => createPlacesClient({
      apiKey: 'test', enabled: true, ledger: placesLedger, now: () => fixed, fetchImpl, sleep: async () => {},
    });
    expect(await client().searchText(query, { ...batchOptions, mask: idMask })).toMatchObject({ ok: true });
    const before = structuredClone(docs);
    const restarted = createPlacesLedger({ getDb: async () => db, now: () => fixed });
    const outcomes = await Promise.all([client(restarted), client()].map(runner =>
      runner.searchText(query, { ...batchOptions, mask: idMask })));
    expect(outcomes).toEqual(Array(2).fill({ ok: false, reason: 'batch_limit' }));
    expect(docs).toEqual(before);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(docs.get(batchPath).attempts).toBe(500);
    expect(docs.get(monthPath).sku[idsOnly].requests).toBe(2);
  });

  it('claims only the last remaining reservation across runners and keeps it after an abandoned dispatch', async () => {
    const { ledger, docs } = setup(monthState(999));
    docs.set(batchPath, openBatch(499));
    const last = {
      id: randomUUID(), skuId: enterprise, use: 'prospector', until: fixed + 10_000, batchId,
    };
    expect(await Promise.all([ledger.reserve(last), ledger.reserve({ ...last, id: randomUUID() })])).toEqual([
      { allowed: true, month: '2026-12', costMicros: 0 }, { allowed: false, reason: 'batch_limit' },
    ]);
    const beforeDuplicate = structuredClone(docs);
    expect(await ledger.reserve(last)).toEqual({ allowed: false, reason: 'duplicate_attempt' });
    expect(docs).toEqual(beforeDuplicate);
    expect(docs.get(`${root}/attempts/receipts/${last.id}`)).toMatchObject({ batchId });
    expect(docs.get(batchPath).attempts).toBe(500);
  });

  it('checks the shared free units before changing batch, receipt, or SKU state', async () => {
    const { ledger, docs, monthPath } = setup(monthState(999));
    docs.set(batchPath, openBatch(0));
    const request = { skuId: enterprise, until: fixed + 10_000 };
    expect(await ledger.reserve({ ...request, id: randomUUID(), use: 'seco_backlog' })).toMatchObject({ allowed: true });
    const before = structuredClone(docs);
    expect(await ledger.reserve({ ...request, id: randomUUID(), use: 'prospector', batchId })).toEqual({
      allowed: false, reason: 'batch_free_limit',
    });
    expect(docs).toEqual(before);
    expect(docs.get(monthPath).sku[enterprise].requests).toBe(1_000);
  });

  it('keeps the batch counter unchanged if the monthly or cumulative budget would be exceeded', async () => {
    const { ledger, docs } = setup(monthState(1_000, 20_000_000));
    for (const use of ['prospector', 'seco_backlog']) {
      docs.set(batchPath, { ...openBatch(0, use), freeOnly: false });
      const reserve = () => ledger.reserve({ id: randomUUID(), skuId: enterprise, use, until: fixed + 10_000, batchId });
      if (use === 'seco_backlog') expect(await reserve()).toMatchObject({ allowed: true });
      const before = structuredClone(docs);
      expect(await reserve()).toEqual({ allowed: false, reason: use === 'prospector' ? 'monthly_limit' : 'backlog_limit' });
      expect(docs).toEqual(before);
    }
  });

  it('denies an absent, closed, wrong-use, or expired batch and rejects unsafe document IDs', async () => {
    const { ledger, docs } = setup();
    const reservation = { id: randomUUID(), skuId: idsOnly, use: 'prospector', until: fixed + 10_000, batchId };
    expect(await ledger.reserve(reservation)).toEqual({ allowed: false, reason: 'batch_unavailable' });
    for (const batch of [
      { ...openBatch(0), status: 'closed' }, openBatch(0, 'seco_backlog'), openBatch(0, 'prospector', '2026-11'),
    ]) {
      docs.set(batchPath, batch);
      expect(await ledger.reserve(reservation)).toEqual({ allowed: false, reason: 'batch_unavailable' });
    }
    expect(await ledger.reserve({ ...reservation, batchId: '../bad' })).toEqual({ allowed: false, reason: 'invalid_batch' });
    expect(await ledger.reserve({ ...reservation, use: 'pharmacy' })).toEqual({ allowed: false, reason: 'invalid_batch' });
  });

  it('blocks a retry across Pacific midnight even when the new ledger month is provisioned', async () => {
    const midnight = Date.parse('2027-01-01T08:00:00Z');
    let current = midnight - 120_000;
    const now = () => current;
    const { ledger, docs } = setup(monthState(), now);
    docs.set(batchPath, openBatch(0));
    const january = `${root}/month-2027-01`;
    docs.set(january, monthState(999, 0, 10_000, '2027-01'));
    const fetchImpl = vi.fn().mockRejectedValueOnce(new Error('network'));
    let beforeRetry: typeof docs | undefined;
    const client = createPlacesClient({
      apiKey: 'test', enabled: true, ledger, now, fetchImpl,
      sleep: async () => {
        beforeRetry = structuredClone(docs);
        current = midnight + 1;
      },
    });
    expect(await client.searchText(query, { ...batchOptions, mask: idMask })).toEqual({ ok: false, reason: 'batch_unavailable' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(docs).toEqual(beforeRetry);
    expect(docs.get(batchPath).attempts).toBe(1);
    expect(docs.get(january).sku[idsOnly].requests).toBe(0);
  });
});

describe('normalization and seat verification', () => {
  it('keeps the original break at midnight and a proved international number', () => {
    const open = { day: 2, hour: 23, minute: 30 };
    const close = { day: 3, hour: 1, minute: 15 };
    expect(normalizePlace({
      id: 'synthetic', internationalPhoneNumber: '+39 (031) 123456',
      regularOpeningHours: { periods: [{ open, close }] },
    })).toEqual({
      placeId: 'synthetic', phone: '+39031123456', specialHours: null,
      openingHours: { alwaysOpen: false, periods: [{ open, close }] },
    });
  });

  it('rejects an ambiguous same-name result and a different seat', () => {
    const location = { latitude: 46, longitude: 8 };
    const site = { name: 'Example Clinic', location, postcode: '1234' };
    const place = { id: 'synthetic', displayName: { text: site.name }, location,
      addressComponents: [{ types: ['postal_code'], shortText: '1234' }] };
    expect(matchPlace(site, [place])).toBe(place);
    expect(matchPlace(site, [place, { ...place, id: 'other' }])).toBeNull();
    expect(matchPlace(site, [{ ...place, location: { ...location, latitude: 46.01 } }])).toBeNull();
    expect(matchPlace(site, [{ ...place, addressComponents: [{ types: ['postal_code'], shortText: '1235' }] }])).toBeNull();
  });
});
