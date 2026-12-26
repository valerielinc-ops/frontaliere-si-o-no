import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { FieldValue } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';
import { chunkPlateAuctionWrites, PLATE_AUCTION_BATCH_SIZE } from '../functions/src/plateAuctionBatch.js';
import { PLATE_AUCTION_MISSING_GRACE_MS } from '../functions/src/plateAuctionQualityCore.js';
import { getPublicPlateAuctionSnapshot, PLATE_AUCTION_COLLECTION, PLATE_AUCTION_SOURCE_COLLECTION, plateAuctionObservationChanged, plateAuctionRefreshOrder, refreshPlateAuctions } from '../functions/src/plateAuctions.js';
import { VD_BROWSER_USER_AGENT } from '../functions/src/plateAuctionsCore.js';
import { BE_AUCTION_URLS, FR_ECARI_CATALOGUE_URL, GR_ECARI_CATALOGUE_URL, TG_AUCTION_URLS } from '../functions/src/plateAuctionSourceUrls.js';
import { PLATE_AUCTION_API_RELAY_MAX_AGE_MS } from '../scripts/plate-auctions/connectors/api-relay.mjs';

const ECARI_NO_RUNNING_AUCTION = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures/ecari-no-running-auction.html'), 'utf8');
const EXPANDED_CARD_EMPTY_SAMPLE = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures/expanded-card-empty-sample.html'), 'utf8');

const GR_PARTIAL_FEED = `
  <div id="tabContent1"><table><tbody><tr class="L">
    <td><a onclick="openDetails(2230)"><div class="number">12219</div></a></td>
    <td class="amount">500</td><td class="amount">50</td><td class="amount">900</td>
    <td class="closingTime">2026/09/14 20:00:00</td><td>4</td>
  </tr></tbody></table></div>`;

const BE_CARD_SAMPLE = `
  <div class="auction-grid"><div class="auctions">
    <div>Auktionsende am 23.09.2026</div>
    <a href="/de/auction/109715" class="auction-element-link">
      <figure title="BE 13926"><figcaption>BE 13926</figcaption></figure>
      <div class="auction-element-title"><img src="/bundles/auction/icons/car.svg" alt="Icon eines Autos"/></div>
      <div class="auction-current-bid">CHF&nbsp;600</div>
      <div class="auction-element-text"><div class="auction-number-bids">1 Gebot</div>
        <div class="auction-ends-at-text">Endet am:</div><div>19:00:00</div>
      </div>
    </a>
  </div></div>`;
const TG_CARD_SAMPLE = BE_CARD_SAMPLE.replaceAll('BE', 'TG');

function fakeFirestore(previousRows: Record<string, unknown>[]) {
  const deletes: string[] = [];
  const sourceSets: Array<{ id: string; value: Record<string, unknown> }> = [];
  const writes: Array<{ collection: string; id: string; value: Record<string, unknown> }> = [];
  const rowDocs = previousRows.map((row) => ({ id: String(row.id), data: () => row }));
  const collection = (name: string) => ({
    doc(id: string) {
      return {
        collection: name,
        id,
        async get() { return { data: () => undefined }; },
        async set(value: Record<string, unknown>) {
          if (name === PLATE_AUCTION_SOURCE_COLLECTION) sourceSets.push({ id, value });
        },
      };
    },
    where(field: string, _operator: string, value: unknown) {
      return { limit: () => ({ get: async () => ({ docs: rowDocs.filter((doc) => doc.data()[field] === value) }) }) };
    },
    limit() {
      return { get: async () => ({ docs: [] }) };
    },
  });
  return {
    db: {
      collection,
      batch() {
        return {
          set(ref: { collection: string; id: string }, value: Record<string, unknown>) {
            writes.push({ collection: ref.collection, id: ref.id, value });
          },
          delete(ref: { collection: string; id: string }) {
            if (ref.collection === PLATE_AUCTION_COLLECTION) deletes.push(ref.id);
          },
          async commit() {},
        };
      },
    },
    deletes,
    sourceSets,
    writes,
  };
}

describe('Glarus Cloud Function collector', () => {
  it('collects the same verified public JSON source as the static builder', async () => {
    const store = fakeFirestore([]);
    const now = new Date();
    const payload = { status: true, data: [{ id: 1585, number: 3100, price: 150, typeid: 3, platetype: 'motorcycle_plate', available: 1, deleted: 0, registered: 0, reservationid: null }] };
    const request = {
      db: store.db as never, now,
      fetcher: async (url: string) => url === 'https://eschild.gl.ch/api/v1/plate' ? payload : '',
    };
    const result = await refreshPlateAuctions(request);
    expect(result.summaries.gl).toMatchObject({ status: 'active' });
    expect(store.writes.some(write => write.collection === PLATE_AUCTION_COLLECTION && write.id === 'gl-1585' && write.value.normalizedPlate === 'GL3100' && write.value.vehicleType === 'motorcycle' && write.value.startingPriceChf === 150)).toBe(true);
    expect(store.sourceSets.find(source => source.id === 'gl')?.value).toMatchObject({ status: 'active', rowCount: 1 });
  });
});

describe('Berne Cloud Function collector', () => {
  it('tries the alternate official host before degrading the source', async () => {
    const firestore = fakeFirestore([]);
    const calls: string[] = [];
    const result = await refreshPlateAuctions({
      db: firestore.db as never,
      fetcher: async (url: string) => {
        calls.push(url);
        if (url === BE_AUCTION_URLS[0]) throw new Error('HTTP 404');
        if (url === BE_AUCTION_URLS[1]) return BE_CARD_SAMPLE;
        return '';
      },
      now: new Date('2026-09-20T12:00:00.000Z'),
    });

    expect(calls).toContain(BE_AUCTION_URLS[0]);
    expect(calls).toContain(BE_AUCTION_URLS[1]);
    expect(result.summaries.be).toMatchObject({ status: 'active', rowCount: 1 });
    expect(firestore.writes.find((write) => write.collection === PLATE_AUCTION_COLLECTION && write.id === 'be-109715')?.value).toMatchObject({
      officialAuctionUrl: BE_AUCTION_URLS[0],
      officialDetailUrl: 'https://auktion-be.ch/de/auction/109715',
    });
  });
});

describe('Turgovia Cloud Function collector', () => {
  it('tries the alternate official host before degrading the source', async () => {
    const firestore = fakeFirestore([]);
    const calls: string[] = [];
    const result = await refreshPlateAuctions({
      db: firestore.db as never,
      fetcher: async (url: string) => {
        calls.push(url);
        if (url === TG_AUCTION_URLS[0]) throw new Error('HTTP 404');
        if (url === TG_AUCTION_URLS[1]) return TG_CARD_SAMPLE;
        return '';
      },
      now: new Date('2026-10-22T05:00:00.000Z'),
    });

    expect(calls).toContain(TG_AUCTION_URLS[0]);
    expect(calls).toContain(TG_AUCTION_URLS[1]);
    expect(result.summaries.tg).toMatchObject({ status: 'active', rowCount: 1 });
    expect(firestore.writes.find((write) => write.collection === PLATE_AUCTION_COLLECTION && write.id === 'tg-109715')?.value).toMatchObject({
      officialAuctionUrl: TG_AUCTION_URLS[0],
      officialDetailUrl: 'https://auktion.tg.ch/de/auction/109715',
    });
  });
});

describe('plate-auction Cloud Function schedule', () => {
  // From 2026-09-15 every run was cut off at BS (60 s / 256 MiB defaults) and
  // GR, SG, SH, SZ, TG, VS, ZH kept their 09-15 snapshot in the API relay.
  it('declares a timeout and memory that fit the whole pass', () => {
    const index = readFileSync(new URL('../functions/index.js', import.meta.url), 'utf8');
    const start = index.indexOf('export const refreshPlateAuctions = onSchedule(');
    expect(start).toBeGreaterThan(-1);
    const options = index.slice(start, index.indexOf('\n', index.indexOf('{', start)));
    expect(options).toMatch(/timeoutSeconds: 540/);
    expect(options).toMatch(/memory: '1GiB'/);
  });

  // `every 6 hours` is App Engine interval syntax: the next attempt counts from
  // the end of the previous one and moves when a deploy updates the job. On
  // 2026-09-25 the job attempted at 03:28 UTC and then not again before a
  // manual run at 10:24, past the 6 h the relay was built on. FR, TI and SZ
  // reach the static collector only through that relay.
  it('fires at fixed UTC times, often enough for the relay never to go stale', () => {
    const index = readFileSync(new URL('../functions/index.js', import.meta.url), 'utf8');
    const start = index.indexOf('export const refreshPlateAuctions = onSchedule(');
    const options = index.slice(start, index.indexOf('\n', index.indexOf('{', start)));
    expect(options).toMatch(/timeZone: 'UTC'/);
    const schedule = options.match(/schedule: '([^']+)'/)?.[1] ?? '';
    const [minute, hours, ...rest] = schedule.split(' ');
    expect(rest).toEqual(['*', '*', '*']);
    expect(minute).toMatch(/^\d{1,2}$/);
    expect(hours).toMatch(/^\d{1,2}(,\d{1,2})*$/);
    const runs = hours.split(',').map((hour) => Number(hour) * 60 + Number(minute));
    // Four fetches a day is the cap every active source's registry entry declares.
    expect(runs).toHaveLength(4);
    const gaps = runs.map((run, i) => ((runs[(i + 1) % runs.length] - run + 1440) % 1440) * 60_000);
    const timeoutMs = Number(options.match(/timeoutSeconds: (\d+)/)?.[1]) * 1000;
    for (const gap of gaps) expect(gap + timeoutMs).toBeLessThan(PLATE_AUCTION_API_RELAY_MAX_AGE_MS);

    // Each nominal slot of the static collector (cron `17 */6 * * *`) finds a
    // run that started less than an hour earlier and has had time to finish.
    const workflow = readFileSync(new URL('../.github/workflows/refresh-plate-auctions.yml', import.meta.url), 'utf8');
    expect(workflow).toMatch(/- cron: "17 \*\/6 \* \* \*"/);
    for (const slot of [17, 377, 737, 1097]) {
      const lead = Math.min(...runs.map((run) => (slot - run + 1440) % 1440));
      expect(lead * 60_000).toBeGreaterThanOrEqual(timeoutMs);
      expect(lead).toBeLessThan(60);
    }
  });

  it('attempts a bounded relay recovery before the static producer', () => {
    const workflow = readFileSync(new URL('../.github/workflows/refresh-plate-auctions.yml', import.meta.url), 'utf8');
    const heal = workflow.indexOf('Heal stale plate-auction relay before static refresh');
    const producer = workflow.indexOf('Refresh every active public catalogue');
    expect(heal).toBeGreaterThan(-1);
    expect(heal).toBeLessThan(producer);
    expect(workflow.slice(heal, producer)).toContain('continue-on-error: true');
    expect(workflow.slice(heal, producer)).toContain('FIREBASE_SERVICE_ACCOUNT_JSON');
    expect(workflow.slice(heal, producer)).toContain('run-plate-auctions-function.mjs --only-if-stale');
  });

  it('refreshes the heavy BS catalogue last, after every small source', () => {
    const keys = ['ag', 'bl', 'bs', 'gr', 'sz', 'zh'];
    expect(plateAuctionRefreshOrder(keys)).toEqual(['ag', 'bl', 'gr', 'sz', 'zh', 'bs']);
    expect(plateAuctionRefreshOrder(['ag', 'sz'])).toEqual(['ag', 'sz']);
  });
});

describe('plate-auction Firestore batching', () => {
  it('keeps every commit below Firestore’s 500-write limit', () => {
    const writes = Array.from({ length: 1001 }, (_, index) => ({ id: index }));
    const chunks = chunkPlateAuctionWrites(writes);
    expect(PLATE_AUCTION_BATCH_SIZE).toBeLessThan(500);
    expect(chunks.map((chunk) => chunk.length)).toEqual([400, 400, 201]);
    expect(chunks.flat()).toEqual(writes);
    expect(Math.max(...chunks.map((chunk) => chunk.length))).toBeLessThanOrEqual(400);
  });

  it('rejects an invalid batch size instead of risking an oversized commit', () => {
    expect(() => chunkPlateAuctionWrites([], 501)).toThrow(RangeError);
    expect(() => chunkPlateAuctionWrites([], 0)).toThrow(RangeError);
  });

  it('retires the rows of a source the registry no longer marks active', async () => {
    // Zeroing the source document while leaving its rows behind is the trap:
    // getPublicPlateAuctionSnapshot filters them out today, so nothing leaks,
    // but a re-activation would then serve days-old bids before the first
    // successful fetch. The delete must happen, and only for the blocked source.
    // JU (Ricardo, bloccato): TI, l'esempio precedente, è attivo dal 2026-09-25.
    const firestore = fakeFirestore([
      {
        id: 'ju-stale', sourceKey: 'JU', canton: 'Giura', platePrefix: 'JU',
        normalizedPlate: 'JU1', auctionStatus: 'active', currentBidChf: 400,
        endsAt: '2026-09-20T18:00:00.000Z', sourceFetchedAt: '2026-09-15T06:00:00.000Z',
        lastVerifiedAt: '2026-09-15T06:00:00.000Z', dataConfidence: 'partial',
        firstSeenAt: '2026-09-15T06:00:00.000Z',
      },
      {
        id: 'gr-live', sourceKey: 'GR', canton: 'Grigioni', platePrefix: 'GR',
        normalizedPlate: 'GR1', auctionStatus: 'active', currentBidChf: 500,
        endsAt: '2026-09-20T18:00:00.000Z', sourceFetchedAt: '2026-09-15T06:00:00.000Z',
        lastVerifiedAt: '2026-09-15T06:00:00.000Z', dataConfidence: 'partial',
        firstSeenAt: '2026-09-15T06:00:00.000Z',
      },
    ]);

    const result = await refreshPlateAuctions({
      db: firestore.db as never,
      fetcher: async () => '',
      now: new Date('2026-09-18T12:00:00.000Z'),
    });

    expect(firestore.deletes).toContain('ju-stale');
    expect(firestore.deletes).not.toContain('gr-live');
    expect(result.summaries.ju).toMatchObject({ status: 'blocked', rowCount: 0 });
  });

  it('keeps a live row when the Cloud Function sees a partial non-empty feed', async () => {
    const firestore = fakeFirestore([{
      id: 'gr-old', sourceKey: 'GR', canton: 'Grigioni', platePrefix: 'GR', normalizedPlate: 'GR1',
      auctionStatus: 'active', currentBidChf: 400, endsAt: '2026-09-14T18:00:00.000Z',
      sourceFetchedAt: '2026-09-12T12:00:00.000Z', lastVerifiedAt: '2026-09-12T12:00:00.000Z',
      dataConfidence: 'partial', firstSeenAt: '2026-09-12T12:00:00.000Z',
    }]);
    const calls: string[] = [];
    const result = await refreshPlateAuctions({
      db: firestore.db as never,
      fetcher: async (url) => {
        calls.push(url);
        return url === GR_ECARI_CATALOGUE_URL ? GR_PARTIAL_FEED : '';
      },
      now: new Date('2026-09-13T12:00:00.000Z'),
    });
    expect(calls).toContain(GR_ECARI_CATALOGUE_URL);
    expect(calls).not.toContain('https://eauktion.gr.ch/');
    expect(firestore.writes.find((write) => write.collection === PLATE_AUCTION_COLLECTION && write.id === 'gr-2230')?.value).toMatchObject({
      officialAuctionUrl: GR_ECARI_CATALOGUE_URL,
      officialDetailUrl: 'https://eauktion.gr.ch/ecari-auction/ui/app/details/app?id=2230&locale=de_CH',
    });
    expect(firestore.deletes).not.toContain('gr-old');
    expect(firestore.sourceSets.find((entry) => entry.id === 'gr')).toMatchObject({
      value: { status: 'degraded', errorCode: 'source_disappeared' },
    });
    // A blocked source (JU) is not fetched at all: the collector skips the
    // connector and publishes the registry state instead of a `zero_rows`
    // degradation it never measured.
    expect(firestore.sourceSets.find((entry) => entry.id === 'ju')).toMatchObject({
      value: { status: 'blocked', rowCount: 0, errorCode: null },
    });
    expect(result.summaries.gr).toMatchObject({ status: 'degraded', errorCode: 'source_disappeared' });
    expect(result.summaries.ju).toMatchObject({ status: 'blocked', rowCount: 0 });
    const agMetadata = firestore.sourceSets.find((entry) => entry.id === 'ag')?.value;
    expect(agMetadata).toMatchObject({
      officialUrl: 'https://www.auktion-ag.ch/de/',
      parserVersion: '1.1.0',
    });
    expect(agMetadata?.availableFields).not.toContain('startingPriceChf');
  });

  it('retries a transient GR eCari shell before marking the source degraded', async () => {
    const firestore = fakeFirestore([]);
    let grAttempts = 0;
    const result = await refreshPlateAuctions({
      db: firestore.db as never,
      fetcher: async (url) => {
        if (url !== GR_ECARI_CATALOGUE_URL) return '';
        grAttempts += 1;
        return grAttempts === 1 ? '<html><title>maintenance</title></html>' : GR_PARTIAL_FEED;
      },
      now: new Date('2026-09-13T12:00:00.000Z'),
    });

    expect(grAttempts).toBe(2);
    expect(result.summaries.gr).toMatchObject({ status: 'active', rowCount: 1 });
    expect(firestore.sourceSets.find((entry) => entry.id === 'gr')?.value).toMatchObject({ status: 'active', rowCount: 1 });
  });

  it('closes expired rows even when the upstream feed returns zero rows', async () => {
    const firestore = fakeFirestore([{
      id: 'gr-expired', sourceKey: 'GR', canton: 'Grigioni', platePrefix: 'GR', normalizedPlate: 'GR2',
      auctionStatus: 'active', currentBidChf: 1200, endsAt: '2026-09-13T11:00:00.000Z',
      sourceFetchedAt: '2026-09-13T10:00:00.000Z', lastVerifiedAt: '2026-09-13T10:00:00.000Z',
      dataConfidence: 'partial',
    }]);
    const result = await refreshPlateAuctions({
      db: firestore.db as never,
      fetcher: async () => '',
      now: new Date('2026-09-13T12:00:00.000Z'),
    });
    expect(result.summaries.gr).toMatchObject({ status: 'degraded', rowCount: 0, closedExpired: 1 });
    expect(firestore.writes).toEqual(expect.arrayContaining([
      expect.objectContaining({ collection: PLATE_AUCTION_COLLECTION, id: 'gr-expired', value: expect.objectContaining({ auctionStatus: 'closed', closedAt: '2026-09-13T11:00:00.000Z' }) }),
      expect.objectContaining({ collection: 'plate_auctions_history', id: expect.stringContaining('gr-expired-'), value: expect.objectContaining({ auctionStatus: 'closed' }) }),
    ]));
  });
});

/**
 * A Firestore that remembers between runs: merges, deletes and the
 * FieldValue.delete() sentinel are applied, so a second refresh reads what
 * the first one wrote — which is exactly where the ratchet lived.
 */
function statefulFirestore(initial: Record<string, unknown>[] = []) {
  type Doc = Record<string, unknown>;
  const stores: Record<string, Map<string, Doc>> = {
    [PLATE_AUCTION_COLLECTION]: new Map(initial.map((row) => [String(row.id), { ...row }])),
    [PLATE_AUCTION_SOURCE_COLLECTION]: new Map(),
    plate_auctions_history: new Map(),
  };
  const store = (name: string) => (stores[name] ||= new Map());
  const currentSets: string[] = [];
  const fullReads: string[] = [];
  const isDelete = (value: unknown) => value instanceof FieldValue && value.isEqual(FieldValue.delete());
  const apply = (name: string, id: string, value: Doc, merge: boolean) => {
    const next: Doc = merge ? { ...(store(name).get(id) || {}) } : {};
    for (const [field, fieldValue] of Object.entries(value)) {
      if (isDelete(fieldValue)) {
        if (!merge) throw new Error('FieldValue.delete() cannot be used with set() without merge');
        delete next[field];
      } else next[field] = fieldValue;
    }
    store(name).set(id, next);
  };
  const collection = (name: string) => ({
    doc: (id: string) => ({
      collection: name,
      id,
      async get() { return { data: () => store(name).get(id) }; },
      async set(value: Doc, options?: { merge?: boolean }) { apply(name, id, value, options?.merge === true); },
    }),
    where: (field: string, _operator: string, value: unknown) => ({
      limit: () => ({
        get: async () => ({
          docs: [...store(name).entries()]
            .filter(([, doc]) => doc[field] === value)
            .map(([id, doc]) => ({ id, data: () => ({ ...doc }) })),
        }),
      }),
    }),
    limit: () => ({
      get: async () => {
        fullReads.push(name);
        return { docs: [...store(name).entries()].map(([id, doc]) => ({ id, data: () => ({ ...doc }) })) };
      },
    }),
  });
  return {
    db: {
      collection,
      batch() {
        const operations: Array<() => void> = [];
        return {
          set(ref: { collection: string; id: string }, value: Doc, options?: { merge?: boolean }) {
            if (ref.collection === PLATE_AUCTION_COLLECTION) currentSets.push(ref.id);
            operations.push(() => apply(ref.collection, ref.id, value, options?.merge === true));
          },
          delete(ref: { collection: string; id: string }) {
            operations.push(() => { store(ref.collection).delete(ref.id); });
          },
          async commit() { for (const operation of operations) operation(); },
        };
      },
    },
    /** Ids written to the current collection, and the collections read whole. */
    currentSets,
    fullReads,
    current: stores[PLATE_AUCTION_COLLECTION],
    history: stores.plate_auctions_history,
    sources: stores[PLATE_AUCTION_SOURCE_COLLECTION],
  };
}

describe('plate-auction Firestore pipeline: a preserved loss converges instead of ratcheting', () => {
  // Relative dates only: what matters is the spacing between runs.
  const HOUR = 60 * 60 * 1000;
  const base = new Date();
  const at = (hours: number) => new Date(base.getTime() + hours * HOUR);
  const afterGrace = new Date(base.getTime() + PLATE_AUCTION_MISSING_GRACE_MS);
  // The SO eCari catalogue's fixed-price tab: rows without a deadline, the
  // only kind a disappearance can be read as a sale for.
  const soFixedPricePage = (plates: number[]) => `
    <div id="tabContent1"><table><tbody></tbody></table></div>
    <div id="tabContent3"><table><tbody>${plates.map((plate) => `
      <tr class="L"><td><a onclick="openDetails(${plate})"><div class="number">${plate}</div></a></td><td class="amount">${300 + plate}</td></tr>`).join('')}
    </tbody></table></div>`;
  const plates = (count: number) => Array.from({ length: count }, (_unused, index) => 100 + index);
  const refresh = (firestore: ReturnType<typeof statefulFirestore>, now: Date, listed: number[]) => refreshPlateAuctions({
    db: firestore.db as never,
    fetcher: async (url: string) => (url.includes('eauktion.so.ch') ? soFixedPricePage(listed) : ''),
    now,
  });
  const vanishedIds = ['so-fixed-116', 'so-fixed-117', 'so-fixed-118', 'so-fixed-119'];
  const stamped = (firestore: ReturnType<typeof statefulFirestore>) => [...firestore.current.values()]
    .filter((doc) => doc.sourceKey === 'SO' && doc.missingSince !== undefined);

  it('reports a sudden loss once, then records it after the grace window', async () => {
    const firestore = statefulFirestore();
    await refresh(firestore, at(-6), plates(20));
    // 20 → 16: four vanish against a cap of three, so the guard trips.
    const run1 = await refresh(firestore, at(0), plates(16));
    expect(run1.summaries.so).toMatchObject({ status: 'degraded', errorCode: 'source_disappeared' });
    expect(stamped(firestore).map((doc) => doc.id).sort()).toEqual(vanishedIds);
    for (const doc of stamped(firestore)) expect(doc).toMatchObject({ auctionStatus: 'active', missingSince: at(0).toISOString() });

    // Same catalogue six hours later. Before, the four ghosts were judged
    // again with the same numbers and the source never left `degraded`.
    const run2 = await refresh(firestore, at(6), plates(16));
    expect(run2.summaries.so).toMatchObject({ status: 'active', rowCount: 16 });
    expect(stamped(firestore).map((doc) => doc.missingSince)).toEqual(Array(4).fill(at(0).toISOString()));
    expect([...firestore.history.values()].filter((doc) => doc.disappearedFromCatalogue)).toEqual([]);

    const run3 = await refresh(firestore, afterGrace, plates(16));
    expect(run3.summaries.so).toMatchObject({ status: 'active', rowCount: 16 });
    for (const id of vanishedIds) {
      const doc = firestore.current.get(id);
      expect(doc, id).toMatchObject({ auctionStatus: 'closed', disappearedFromCatalogue: true, dataConfidence: 'partial' });
      expect(doc, id).not.toHaveProperty('finalPriceChf');
      expect(doc, id).not.toHaveProperty('finalPriceVerifiedAt');
    }
    const recorded = [...firestore.history.values()].filter((doc) => doc.disappearedFromCatalogue);
    expect(recorded.map((doc) => doc.id).sort()).toEqual(vanishedIds);
  });

  it('never resolves an old absence on a run that may itself be truncated', async () => {
    const firestore = statefulFirestore();
    await refresh(firestore, at(-6), plates(20));
    await refresh(firestore, at(0), plates(16));
    // Past the grace window, but the page came back half as long.
    const run2 = await refresh(firestore, afterGrace, plates(8));
    expect(run2.summaries.so).toMatchObject({ status: 'degraded', errorCode: 'source_disappeared' });
    expect([...firestore.history.values()].filter((doc) => doc.disappearedFromCatalogue)).toEqual([]);
    const stamps = stamped(firestore).reduce<Record<string, number>>((count, doc) => ({
      ...count, [String(doc.missingSince)]: (count[String(doc.missingSince)] || 0) + 1,
    }), {});
    expect(stamps).toEqual({ [at(0).toISOString()]: 4, [afterGrace.toISOString()]: 8 });
  });

  it('deletes the stamp when a preserved row is listed again', async () => {
    const firestore = statefulFirestore();
    await refresh(firestore, at(-6), plates(20));
    await refresh(firestore, at(0), plates(16));
    const run2 = await refresh(firestore, at(6), plates(20));
    expect(run2.summaries.so).toMatchObject({ status: 'active', rowCount: 20 });
    expect(stamped(firestore)).toEqual([]);
    for (const id of vanishedIds) expect(firestore.current.get(id)).not.toHaveProperty('missingSince');
  });
});

describe('plate-auction Firestore pipeline: timed card turnover', () => {
  const HOUR = 60 * 60 * 1000;
  const base = new Date();
  const at = (hours: number) => new Date(base.getTime() + hours * HOUR);
  const cardPage = (now: Date, ids: number[]) => {
    const end = new Date(now.getTime() + 7 * 24 * HOUR);
    const date = [end.getUTCDate(), end.getUTCMonth() + 1, end.getUTCFullYear()]
      .map((part, index) => index < 2 ? String(part).padStart(2, '0') : String(part))
      .join('.');
    return `<div class="auction-grid"><div class="auctions">
      <div>Auktionsende am ${date}</div>
      ${ids.map((id) => `<a href="/de/auction/${id}" class="auction-element-link">
        <figure title="TG ${id}"><figcaption>TG ${id}</figcaption></figure>
        <div class="auction-current-bid">CHF&nbsp;600</div>
        <div class="auction-element-text"><div class="auction-number-bids">1 Gebot</div>
          <div class="auction-ends-at-text">Endet am:</div><div>19:00:00</div>
        </div>
      </a>`).join('')}
    </div></div>`;
  };
  const refresh = (firestore: ReturnType<typeof statefulFirestore>, now: Date, ids: number[]) => refreshPlateAuctions({
    db: firestore.db as never,
    fetcher: async (url: string) => (url.includes('auktion.tg.ch') ? cardPage(now, ids) : ''),
    now,
  });

  it('keeps TG active and preserves cards that rolled off the board', async () => {
    const firestore = statefulFirestore();
    const allIds = Array.from({ length: 44 }, (_unused, index) => 1000 + index);
    await refresh(firestore, at(-6), allIds);
    const result = await refresh(firestore, at(0), [
      ...allIds.slice(23),
      ...Array.from({ length: 29 }, (_unused, index) => 2000 + index),
    ]);

    expect(result.summaries.tg).toMatchObject({ status: 'active', rowCount: 50 });
    const missing = [...firestore.current.values()].filter((row) => row.sourceKey === 'TG' && row.missingSince !== undefined);
    expect(missing).toHaveLength(23);
    expect([...firestore.history.values()].filter((row) => row.sourceKey === 'TG' && row.disappearedFromCatalogue)).toEqual([]);
    expect(firestore.sources.get('tg')).toMatchObject({ status: 'active', errorCode: null });
  });
});

describe('plate-auction Firestore pipeline: an eCari page that says no auction is running', () => {
  const HOUR = 60 * 60 * 1000;
  const base = new Date();
  const at = (hours: number) => new Date(base.getTime() + hours * HOUR);
  const endedNwAuction = {
    id: 'nw-1491', sourceKey: 'NW', canton: 'Nidvaldo', platePrefix: 'NW', plateNumber: '1491', normalizedPlate: 'NW1491',
    listingType: 'auction', auctionStatus: 'active', startingPriceChf: 500, endsAt: at(-72).toISOString(),
    officialAuctionUrl: 'https://ecarinwprod.ilz.info/ecari-auction/ui/app/init?locale=de_CH', sourceFetchedAt: at(-80).toISOString(),
    lastVerifiedAt: at(-80).toISOString(), dataConfidence: 'partial', firstSeenAt: at(-150).toISOString(),
  };
  const refresh = (firestore: ReturnType<typeof statefulFirestore>, page: string) => refreshPlateAuctions({
    db: firestore.db as never,
    fetcher: async (url: string) => (url.includes('ecarinwprod.ilz.info') ? page : ''),
    now: at(0),
  });

  it('marks the source healthy and archives the ended rows', async () => {
    const firestore = statefulFirestore([endedNwAuction]);
    const result = await refresh(firestore, ECARI_NO_RUNNING_AUCTION);
    expect(result.summaries.nw).toMatchObject({ status: 'active', rowCount: 0 });
    expect(firestore.sources.get('nw')).toMatchObject({ status: 'active', errorCode: null, lastSuccessAt: at(0).toISOString() });
    expect(firestore.current.get('nw-1491')).toMatchObject({ auctionStatus: 'closed', closedAt: at(-72).toISOString() });
    expect([...firestore.history.keys()].some((id) => id.startsWith('nw-1491-'))).toBe(true);
  });

  it('keeps `zero_rows` for the same page without the explicit label', async () => {
    const firestore = statefulFirestore([endedNwAuction]);
    const result = await refresh(firestore, ECARI_NO_RUNNING_AUCTION.replaceAll('Keine laufende Versteigerung', ''));
    expect(result.summaries.nw).toMatchObject({ status: 'degraded', rowCount: 0 });
    expect(firestore.sources.get('nw')).toMatchObject({ status: 'degraded', errorCode: 'zero_rows' });
  });
});

describe('plate-auction Cloud Function: FR e TI geo-fenced, raccolti da Zurigo', () => {
  // Il 2026-09-25 FR e TI servono il catalogo eCari solo a IP svizzeri: la
  // function in europe-west6 è il loro unico collector diretto e il collector
  // statico legge le sue righe dal relay. Qui si prova che il giro li include.
  const FR_URL = FR_ECARI_CATALOGUE_URL;
  const TI_URL = 'https://www.carieauktion.ti.ch/ecari-auktion/';
  const ECARI_FR = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures/ecari-no-running-auction-fr.html'), 'utf8');
  const ECARI_IT = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures/ecari-no-running-auction-it.html'), 'utf8');
  const HOUR = 60 * 60 * 1000;
  const now = new Date();
  const liveRow = (sourceId: number, plate: number) => `
    <div id="tabContent1"><table><tbody><tr class="L">
      <td><a onclick="openDetails(${sourceId})"><div class="number">${plate}</div></a></td>
      <td class="amount">500</td><td class="amount">50</td><td class="amount">700</td>
      <td class="closingTime">${new Date(now.getTime() + 72 * HOUR).toISOString().slice(0, 19).replace('T', ' ').replaceAll('-', '/')}</td><td>2</td>
    </tr></tbody></table></div>`;

  it('fetches FR (with the SwissSign intermediate) and TI and publishes their rows', async () => {
    const firestore = statefulFirestore();
    const calls: Array<{ url: string; options?: Record<string, unknown> }> = [];
    const result = await refreshPlateAuctions({
      db: firestore.db as never,
      fetcher: async (url: string, options?: Record<string, unknown>) => {
        calls.push({ url, options });
        if (url === FR_URL) return liveRow(1768, 691);
        if (url === TI_URL) return liveRow(1532, 13457);
        return '';
      },
      now,
    });
    expect(result.summaries.fr).toMatchObject({ status: 'active', rowCount: 1 });
    expect(result.summaries.ti).toMatchObject({ status: 'active', rowCount: 1 });
    expect(firestore.current.get('fr-1768')).toMatchObject({ sourceKey: 'FR', normalizedPlate: 'FR691', auctionStatus: 'active' });
    expect(firestore.current.get('ti-1532')).toMatchObject({ sourceKey: 'TI', normalizedPlate: 'TI13457', auctionStatus: 'active' });
    expect(firestore.sources.get('fr')).toMatchObject({ status: 'active', lastSuccessAt: now.toISOString(), rowCount: 1 });
    expect(firestore.sources.get('ti')).toMatchObject({ status: 'active', lastSuccessAt: now.toISOString(), rowCount: 1 });
    // appls.ocn.ch non invia l'intermedio SwissSign: senza `ca` la TLS fallisce.
    expect(calls.find((call) => call.url === FR_URL)?.options?.ca).toEqual(expect.stringContaining('BEGIN CERTIFICATE'));
    expect(calls.find((call) => call.url === TI_URL)?.options?.ca).toBeUndefined();
  });

  it('reads the French and Italian eCari empty pages as an answered, empty catalogue', async () => {
    const firestore = statefulFirestore();
    const result = await refreshPlateAuctions({
      db: firestore.db as never,
      fetcher: async (url: string) => (url === FR_URL ? ECARI_FR : url === TI_URL ? ECARI_IT : ''),
      now,
    });
    expect(result.summaries.fr).toMatchObject({ status: 'active', rowCount: 0 });
    expect(result.summaries.ti).toMatchObject({ status: 'active', rowCount: 0 });
    expect(firestore.sources.get('fr')).toMatchObject({ status: 'active', errorCode: null });
    expect(firestore.sources.get('ti')).toMatchObject({ status: 'active', errorCode: null });
  });
});

describe('plate-auction Cloud Function: card catalogue between auction rounds', () => {
  it('uses the browser-facing request identity for live VD cards', async () => {
    const firestore = statefulFirestore();
    const calls: Array<{ url: string; options?: Record<string, unknown> }> = [];
    const result = await refreshPlateAuctions({
      db: firestore.db as never,
      fetcher: async (url: string, options?: Record<string, unknown>) => {
        calls.push({ url, options });
        return url.includes('encheres-vd.ch') ? EXPANDED_CARD_EMPTY_SAMPLE : '';
      },
      now: new Date('2026-10-21T22:00:00.000Z'),
    });
    expect(result.summaries.vd).toMatchObject({ status: 'active' });
    expect(calls.find((call) => call.url === 'https://www.encheres-vd.ch/fr/')?.options?.userAgent)
      .toBe(VD_BROWSER_USER_AGENT);
  });

  it('keeps an empty official card page healthy and closes expired VD rows', async () => {
    const fetchedAt = '2026-10-04T21:30:00.000Z';
    const firestore = statefulFirestore([{
      id: 'vd-1768', sourceKey: 'VD', canton: 'Vaud', platePrefix: 'VD', plateNumber: '691', normalizedPlate: 'VD691',
      listingType: 'auction', auctionStatus: 'active', currentBidChf: 950, endsAt: '2026-10-04T20:00:00.000Z',
      officialAuctionUrl: 'https://www.encheres-vd.ch/fr/', sourceFetchedAt: '2026-10-04T12:25:00.000Z',
      lastVerifiedAt: '2026-10-04T12:25:00.000Z', dataConfidence: 'partial', firstSeenAt: '2026-10-04T12:25:00.000Z',
    }]);
    const result = await refreshPlateAuctions({
      db: firestore.db as never,
      fetcher: async (url: string) => url.includes('encheres-vd.ch') ? EXPANDED_CARD_EMPTY_SAMPLE : '',
      now: new Date(fetchedAt),
    });
    expect(result.summaries.vd).toMatchObject({ status: 'active', rowCount: 0 });
    expect(firestore.sources.get('vd')).toMatchObject({
      status: 'active', rowCount: 0, errorCode: null, lastSuccessAt: fetchedAt,
    });
    expect(firestore.current.get('vd-1768')).toMatchObject({
      auctionStatus: 'closed', closedAt: '2026-10-04T20:00:00.000Z',
    });
  });
});

describe('plate-auction history: a copy only when the observation changed', () => {
  const stored = {
    id: 'ag-58771', sourceKey: 'AG', auctionStatus: 'active', currentBidChf: 1200, bidCount: 4, rawSnapshotHash: 'a',
    sourceFetchedAt: '2026-10-01T05:47:04.000Z', lastVerifiedAt: '2026-10-01T05:47:04.000Z', lastSeenAt: '2026-10-01T05:47:04.000Z', firstSeenAt: '2026-09-20T00:00:00.000Z',
  };
  const refetched = { ...stored, sourceFetchedAt: '2026-10-01T11:47:05.000Z', lastVerifiedAt: '2026-10-01T11:47:05.000Z', lastSeenAt: '2026-10-01T11:47:05.000Z' };

  it('ignores the fetch stamps and records any other difference', () => {
    expect(plateAuctionObservationChanged(refetched, undefined)).toBe(true);
    expect(plateAuctionObservationChanged(refetched, stored)).toBe(false);
    expect(plateAuctionObservationChanged(refetched, { ...stored, missingSince: '2026-10-01T00:00:00.000Z' })).toBe(false);
    expect(plateAuctionObservationChanged({ ...refetched, currentBidChf: 1300, bidCount: 5, rawSnapshotHash: 'b' }, stored)).toBe(true);
    expect(plateAuctionObservationChanged({ ...refetched, dataConfidence: 'verified' }, stored)).toBe(true);
    const { currentBidChf: _dropped, ...withoutBid } = refetched;
    expect(plateAuctionObservationChanged(withoutBid, stored)).toBe(true);
  });

  // A new BS catalogue edition changes the PDF URL on every row (16'388 copies
  // on 2026-10-02) while price and status stay the same.
  it('ignores officialDetailUrl alone, but not together with a price or status change', () => {
    const withPdf = { ...stored, officialDetailUrl: 'https://www.bs.ch/x/wuko-pw-35.pdf' };
    const newEdition = { ...refetched, officialDetailUrl: 'https://www.bs.ch/x/wuko-pw-36.pdf' };
    expect(plateAuctionObservationChanged(newEdition, withPdf)).toBe(false);
    expect(plateAuctionObservationChanged({ ...newEdition, currentBidChf: 1300 }, withPdf)).toBe(true);
    expect(plateAuctionObservationChanged({ ...newEdition, auctionStatus: 'closed' }, withPdf)).toBe(true);
  });

  it('writes no history when only the BS catalogue edition changes, and the current row takes the new URL', async () => {
    const HOUR = 60 * 60 * 1000;
    const base = new Date();
    const indexPage = (edition: number) => `<a href="/original_file/aaa/wuko-pw-${edition}.pdf">auto</a><a href="/original_file/bbb/wuko-mr-${edition}.pdf">moto</a>`;
    const pdfText = 'BS 186 4,000.00 Nein BS 213 4,000.00 Ja BS 777 1,500.00 Nein';
    const firestore = statefulFirestore();
    const refresh = (hours: number, edition: number) => refreshPlateAuctions({
      db: firestore.db as never,
      fetcher: async (url: string, options: { responseType?: string } = {}) => {
        if (options.responseType === 'pdf-text') return { text: pdfText, pages: [pdfText] };
        return url.includes('bs.ch') ? indexPage(edition) : '';
      },
      now: new Date(base.getTime() + hours * HOUR),
      bucket: null,
    });
    const bsHistory = () => [...firestore.history.keys()].filter((id) => id.startsWith('bs-'));
    const bsCurrent = () => [...firestore.current.values()].filter((doc) => doc.sourceKey === 'BS');

    await refresh(0, 35);
    const first = bsHistory().length;
    expect(first).toBeGreaterThan(0);
    expect(bsCurrent().every((doc) => String(doc.officialDetailUrl).includes('-35.pdf'))).toBe(true);
    await refresh(6, 36);
    expect(bsHistory()).toHaveLength(first);
    expect(bsCurrent().every((doc) => String(doc.officialDetailUrl).includes('-36.pdf'))).toBe(true);
  });

  // Each refresh used to copy every row: ~68'600 history documents a day.
  it('adds history only for the plate whose price moved between refreshes', async () => {
    const HOUR = 60 * 60 * 1000;
    const base = new Date();
    const page = (prices: Record<number, number>) => `
      <div id="tabContent1"><table><tbody></tbody></table></div>
      <div id="tabContent3"><table><tbody>${Object.entries(prices).map(([plate, price]) => `
        <tr class="L"><td><a onclick="openDetails(${plate})"><div class="number">${plate}</div></a></td><td class="amount">${price}</td></tr>`).join('')}
      </tbody></table></div>`;
    const prices = Object.fromEntries(Array.from({ length: 20 }, (_unused, index) => [100 + index, 400 + index]));
    const firestore = statefulFirestore();
    const refresh = (hours: number, listed: Record<number, number>) => refreshPlateAuctions({
      db: firestore.db as never,
      fetcher: async (url: string) => (url.includes('eauktion.so.ch') ? page(listed) : ''),
      now: new Date(base.getTime() + hours * HOUR),
    });
    const soHistory = () => [...firestore.history.keys()].filter((id) => id.startsWith('so-'));

    await refresh(0, prices);
    expect(soHistory()).toHaveLength(20);
    await refresh(6, prices);
    expect(soHistory()).toHaveLength(20);
    await refresh(12, { ...prices, 105: 999 });
    expect(soHistory()).toHaveLength(21);
    expect(soHistory().filter((id) => id.includes('-105-'))).toHaveLength(2);
    // The published row still advances on every refresh.
    const latest = new Date(base.getTime() + 12 * HOUR).toISOString();
    const { auctions } = await getPublicPlateAuctionSnapshot(firestore.db as never);
    expect(auctions).toHaveLength(20);
    expect(auctions.every((row) => row.lastSeenAt === latest)).toBe(true);
  });
});

// ~16'700 of the ~16'800 listed rows are identical from one run to the next.
// Rewriting them only moved three dates, and the snapshot then read the whole
// collection back.
describe('plate-auction refresh: an unchanged row costs no write and no second read', () => {
  const HOUR = 60 * 60 * 1000;
  const base = new Date();
  const at = (hours: number) => new Date(base.getTime() + hours * HOUR).toISOString();
  const page = (prices: Record<number, number>) => `
    <div id="tabContent1"><table><tbody></tbody></table></div>
    <div id="tabContent3"><table><tbody>${Object.entries(prices).map(([plate, price]) => `
      <tr class="L"><td><a onclick="openDetails(${plate})"><div class="number">${plate}</div></a></td><td class="amount">${price}</td></tr>`).join('')}
    </tbody></table></div>`;
  const prices = Object.fromEntries(Array.from({ length: 20 }, (_unused, index) => [100 + index, 400 + index]));
  const without = (...plates: number[]) => Object.fromEntries(Object.entries(prices).filter(([plate]) => !plates.includes(Number(plate))));
  type Published = { auctions: Array<Record<string, unknown>>; generatedAt: string };

  async function run(firestore: ReturnType<typeof statefulFirestore>, hours: number, listed: Record<number, number> | Error) {
    firestore.currentSets.length = 0;
    firestore.fullReads.length = 0;
    const published: Published[] = [];
    const result = await refreshPlateAuctions({
      db: firestore.db as never,
      fetcher: async (url: string) => {
        if (!url.includes('eauktion.so.ch')) return '';
        if (listed instanceof Error) throw listed;
        return page(listed);
      },
      now: new Date(base.getTime() + hours * HOUR),
      bucket: { file: () => ({ save: async (data: Buffer) => { published.push(JSON.parse(gunzipSync(data).toString('utf8'))); } }) } as never,
    });
    const fullReads = [...firestore.fullReads];
    // What a reader rebuilding from Firestore would serve must be the same.
    const rebuilt = await getPublicPlateAuctionSnapshot(firestore.db as never);
    expect(published).toHaveLength(1);
    expect({ ...published[0], generatedAt: '' }).toEqual({ ...JSON.parse(JSON.stringify(rebuilt)), generatedAt: '' });
    const row = (plate: number) => published[0].auctions.find((auction) => auction.id === `so-fixed-${plate}`);
    return { result, fullReads, row, sets: [...firestore.currentSets] };
  }

  it('writes only the changed row and publishes every listed row with the dates of this run', async () => {
    const firestore = statefulFirestore();
    expect((await run(firestore, 0, prices)).sets).toHaveLength(20);

    const unchanged = await run(firestore, 6, prices);
    expect(unchanged.sets).toEqual([]);
    expect(unchanged.fullReads).not.toContain(PLATE_AUCTION_COLLECTION);
    expect(unchanged.row(100)).toMatchObject({ sourceFetchedAt: at(6), lastVerifiedAt: at(6), lastSeenAt: at(6), firstSeenAt: at(0) });
    expect(firestore.current.get('so-fixed-100')).toMatchObject({ lastSeenAt: at(0) });

    const repriced = await run(firestore, 12, { ...prices, 105: 999 });
    expect(repriced.sets).toEqual(['so-fixed-105']);
    expect(repriced.row(105)).toMatchObject({ currentBidChf: 999, lastVerifiedAt: at(12) });
    expect(repriced.row(100)).toMatchObject({ currentBidChf: 400, lastVerifiedAt: at(12) });
  });

  it('keeps the dates of the last successful fetch while the source is failing', async () => {
    const firestore = statefulFirestore();
    await run(firestore, 0, prices);
    await run(firestore, 6, prices);
    const failed = await run(firestore, 12, new Error('HTTP 404'));
    expect(failed.result.summaries.so).toMatchObject({ status: 'degraded', errorCode: 'fetch_failed' });
    expect(failed.sets).toEqual([]);
    expect(failed.row(100)).toMatchObject({ sourceFetchedAt: at(6), lastVerifiedAt: at(6), lastSeenAt: at(6) });
  });

  it('dates a sold plate from the last fetch that listed it, not from its last write', async () => {
    const firestore = statefulFirestore();
    await run(firestore, 0, prices);
    await run(firestore, 6, prices);
    const sold = await run(firestore, 12, without(119));
    expect(sold.sets).toEqual(['so-fixed-119']);
    expect(sold.row(119)).toMatchObject({ auctionStatus: 'closed', closedAt: at(6), lastSeenAt: at(6), sourceFetchedAt: at(6) });
    expect(sold.row(118)).toMatchObject({ auctionStatus: 'active', lastSeenAt: at(12) });
  });

  it('freezes the dates of a missing row and moves them again once it is relisted', async () => {
    const firestore = statefulFirestore();
    await run(firestore, 0, prices);
    await run(firestore, 6, prices);
    const partial = await run(firestore, 12, without(116, 117, 118, 119));
    expect(partial.sets).toEqual(['so-fixed-116', 'so-fixed-117', 'so-fixed-118', 'so-fixed-119']);
    expect(firestore.current.get('so-fixed-119')).toMatchObject({ missingSince: at(12), lastSeenAt: at(6) });
    expect(partial.row(119)).toMatchObject({ auctionStatus: 'active', lastSeenAt: at(6), lastVerifiedAt: at(6) });
    expect(partial.row(100)).toMatchObject({ lastSeenAt: at(12) });

    const stillMissing = await run(firestore, 18, without(116, 117, 118, 119));
    expect(stillMissing.sets).toEqual([]);
    expect(stillMissing.row(119)).toMatchObject({ lastSeenAt: at(6) });

    const relisted = await run(firestore, 24, prices);
    expect(relisted.sets).toHaveLength(4);
    expect(firestore.current.get('so-fixed-119')).not.toHaveProperty('missingSince');
    expect(relisted.row(119)).toMatchObject({ auctionStatus: 'active', lastSeenAt: at(24) });
  });
});

describe('plate-auction refresh publishes the public snapshot', () => {
  const page = `
    <div id="tabContent1"><table><tbody></tbody></table></div>
    <div id="tabContent3"><table><tbody>
      <tr class="L"><td><a onclick="openDetails(101)"><div class="number">101</div></a></td><td class="amount">400</td></tr>
    </tbody></table></div>`;
  const run = (bucket: unknown) => refreshPlateAuctions({
    db: statefulFirestore().db as never,
    fetcher: async (url: string) => (url.includes('eauktion.so.ch') ? page : ''),
    now: new Date(),
    bucket: bucket as never,
  });

  it('saves the snapshot once, after the sources are written', async () => {
    const saved: string[] = [];
    const result = await run({ file: (name: string) => ({ save: async () => { saved.push(name); } }) });
    expect(saved).toEqual(['plate-auctions/public-snapshot.json.gz']);
    expect(result.publicSnapshot).toMatchObject({ bytes: expect.any(Number) });
    expect(result.summaries.so).toMatchObject({ status: 'active' });
  });

  it('keeps the refresh result when publishing fails', async () => {
    const result = await run({ file: () => ({ save: async () => { throw new Error('storage unavailable'); } }) });
    expect(result.publicSnapshot).toEqual({ error: 'storage unavailable' });
    expect(result.summaries.so).toMatchObject({ status: 'active' });
  });

  it('normalizes stale Firestore source metadata before publishing the API snapshot', async () => {
    const sourceDocument = {
      id: 'ag',
      data: () => ({
        officialUrl: 'https://www.auktion-ag.ch',
        status: 'active',
        rowCount: 12,
      }),
    };
    const db = {
      collection(name: string) {
        if (name === PLATE_AUCTION_SOURCE_COLLECTION) {
          return { limit: () => ({ get: async () => ({ docs: [sourceDocument] }) }) };
        }
        return { limit: () => ({ get: async () => ({ docs: [] }) }) };
      },
    };

    const snapshot = await getPublicPlateAuctionSnapshot(db as never);

    expect(snapshot.sources.ag).toMatchObject({
      officialUrl: 'https://www.auktion-ag.ch/de/',
      status: 'active',
      rowCount: 12,
    });
  });
});
