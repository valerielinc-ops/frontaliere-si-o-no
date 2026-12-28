import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ASTRA_ROAD_EVENTS_MAX_AGE_MS,
  buildAstraRoadEventsResponse,
  readAstraFullSnapshot,
  runAstraRoadEventsPoll,
  serveAstraRoadEvents,
  storeAstraFullSnapshot,
} from '../functions/src/astraRoadEvents.js';
import { collectLegacyAstraPublication, describeSnapshotCapacity } from '../scripts/lib/astra-road-events-legacy.mjs';

const baseTime = Date.now();
const iso = (offset = 0) => new Date(baseTime + offset).toISOString();

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

function record(id: string, {
  title = 'A2 Chiasso -> S. Gottardo: fixture',
  changed = 0,
  end = 60 * 60_000,
  cancel = false,
} = {}) {
  const safeTitle = title.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return `<situationRecord id="${id}" version="0" xsi:type="AbnormalTraffic">
    <situationRecordVersionTime>${iso(changed)}</situationRecordVersionTime>
    <validity><validityStatus>active</validityStatus><validityTimeSpecification>
      <overallStartTime>${iso(-60_000)}</overallStartTime><overallEndTime>${iso(end)}</overallEndTime>
    </validityTimeSpecification></validity>
    <generalPublicComment><comment><values><value lang="it-CH">${safeTitle}</value></values></comment></generalPublicComment>
    ${cancel ? '<management><lifeCycleManagement><cancel>true</cancel></lifeCycleManagement></management>' : ''}
  </situationRecord>`;
}

const situation = (id: string, ...records: string[]) =>
  `<situation id="${id}" version="0">${records.join('')}</situation>`;

function soap(body = '', publicationOffset = 0) {
  return `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
    <s:Body><d2LogicalModel xmlns="http://datex2.eu/schema/2/2_0" modelBaseVersion="2">
      <payloadPublication xsi:type="SituationPublication"><publicationTime>${iso(publicationOffset)}</publicationTime>${body}</payloadPublication>
    </d2LogicalModel></s:Body>
  </s:Envelope>`;
}

function memoryDb() {
  let stored: Record<string, unknown> | null = null;
  const ref = {
    get: async () => ({ exists: stored !== null, data: () => stored }),
  };
  return {
    collection: () => ({ doc: () => ref }),
    runTransaction: async (operation: (transaction: {
      get: typeof ref.get,
      set: (_ref: typeof ref, value: Record<string, unknown>) => void,
    }) => Promise<unknown>) => {
      let next: Record<string, unknown> | null = null;
      const result = await operation({ get: ref.get, set: (_ref, value) => { next = value; } });
      if (next !== null) stored = next;
      return result;
    },
    read: () => stored,
    write: (value: Record<string, unknown>) => { stored = value; },
  };
}

function sha256(value: string | Buffer) {
  return createHash('sha256').update(value).digest('hex');
}

function largeCompressibleSoap(targetBytes: number, body = '') {
  const base = soap(body);
  const commentBytes = targetBytes - Buffer.byteLength(base, 'utf8') - 7;
  if (commentBytes <= 0) throw new Error('fixture target is too small');
  const xml = base.replace('<s:Body>', `<s:Body><!--${'x'.repeat(commentBytes)}-->`);
  return xml;
}

function largeRevokedSoap(window: number, targetBytes: number) {
  const title = `Revocato: ${'\\'.repeat(230)}`;
  const localizedTitles = ['it-CH', 'de-CH', 'fr-CH', 'en-CH']
    .map((locale) => `<value lang="${locale}">${title}</value>`).join('');
  const records = Array.from({ length: 1_800 }, (_, index) => {
    const id = `${window}-${index}`;
    return `<situation id="s-${id}" version="0"><situationRecord id="r-${id}" version="0" xsi:type="AbnormalTraffic">
      <situationRecordVersionTime>${iso(window * 10 * 60_000)}</situationRecordVersionTime>
      <validity><validityStatus>active</validityStatus><validityTimeSpecification>
        <overallStartTime>${iso(-60_000)}</overallStartTime><overallEndTime>${iso(60 * 60_000)}</overallEndTime>
      </validityTimeSpecification></validity>
      <generalPublicComment><comment><values>${localizedTitles}</values></comment></generalPublicComment>
    </situationRecord></situation>`;
  }).join('');
  const base = soap(records, window * 10 * 60_000);
  const commentBytes = targetBytes - Buffer.byteLength(base, 'utf8') - 7;
  if (commentBytes <= 0) throw new Error('revocation fixture exceeds target size');
  return base.replace('<s:Body>', `<s:Body><!--${'x'.repeat(commentBytes)}-->`);
}

function responseMock() {
  return {
    statusCode: 0,
    body: null as unknown,
    headers: {} as Record<string, string>,
    set(name: string, value: string) { this.headers[name] = value; return this; },
    status(code: number) { this.statusCode = code; return this; },
    json(value: unknown) { this.body = value; return this; },
  };
}

describe('ASTRA private full snapshot and public projection', () => {
  it('writes a complete, compressed snapshot and exposes only a fresh verified road projection', async () => {
    const db = memoryDb();
    const xml = soap(situation('chiasso-gotthard', record('record-1')));
    await expect(storeAstraFullSnapshot(db, xml, { requestedAt: baseTime, fetchedAt: baseTime + 1 }))
      .resolves.toMatchObject({ status: 'stored', situations: 1 });

    const response = await buildAstraRoadEventsResponse(db, { now: baseTime + 2 });
    expect(response).toMatchObject({
      status: 'fresh',
      source: 'Federal Roads Office (FEDRO) Traffic Data Platform (TDP)',
      events: [{ road: 'A2', cantons: ['TI', 'UR'], title: 'A2 Chiasso -> S. Gottardo: fixture' }],
    });
    expect(db.read()).toMatchObject({ schemaVersion: 1, requestedAt: baseTime, fetchedAt: baseTime + 1 });
    await expect(readAstraFullSnapshot(db, { now: baseTime + 2 }))
      .resolves.toMatchObject({ status: 'ok', snapshot: { schemaVersion: 1 } });
    expect(JSON.stringify(db.read())).not.toContain('A2 Chiasso');
    expect(JSON.stringify(db.read()).length).toBeLessThan(700_000);
  });

  it('round-trips a complete compressed v1 snapshot whose decoded JSON exceeds the old 3 MB reader cap', async () => {
    const db = memoryDb();
    const xml = largeCompressibleSoap(2_999_900);
    expect(Buffer.byteLength(xml, 'utf8')).toBe(2_999_900);

    await expect(storeAstraFullSnapshot(db, xml, { requestedAt: baseTime, fetchedAt: baseTime + 1 }))
      .resolves.toMatchObject({ status: 'stored', situations: 0 });

    const stored = db.read();
    expect(stored).toMatchObject({ schemaVersion: 1 });
    const decodedBytes = gunzipSync(Buffer.from(String(stored?.payloadGzipBase64), 'base64')).byteLength;
    expect(decodedBytes).toBeGreaterThan(3_000_000);
    expect(Buffer.byteLength(JSON.stringify(stored), 'utf8')).toBeLessThan(700_000);

    await expect(readAstraFullSnapshot(db, { now: baseTime + 2 }))
      .resolves.toMatchObject({ status: 'ok', snapshot: { schemaVersion: 1 } });
    await expect(buildAstraRoadEventsResponse(db, { now: baseTime + 2 }))
      .resolves.toMatchObject({ status: 'fresh', events: [] });
  });

  it('reads a v1 snapshot over 12 MB when two bounded feed windows retain revocations', async () => {
    const db = memoryDb();
    const targetXmlBytes = 2_999_900;
    const firstWindow = largeRevokedSoap(0, targetXmlBytes);
    const secondWindow = largeRevokedSoap(1, targetXmlBytes);
    await expect(storeAstraFullSnapshot(db, firstWindow, { requestedAt: baseTime, fetchedAt: baseTime + 1 }))
      .resolves.toMatchObject({ status: 'stored', situations: 1_800 });
    await expect(storeAstraFullSnapshot(db, secondWindow, {
      requestedAt: baseTime + 10 * 60_000,
      fetchedAt: baseTime + 10 * 60_000 + 1,
    })).resolves.toMatchObject({ status: 'stored', situations: 3_600 });

    const stored = db.read();
    if (!stored) throw new Error('expected retained-revocation snapshot');
    const decodedBytes = gunzipSync(Buffer.from(String(stored.payloadGzipBase64), 'base64')).byteLength;
    expect(decodedBytes).toBeGreaterThan(12_000_000);
    expect(decodedBytes).toBeLessThanOrEqual(64_000_000);
    expect(Buffer.byteLength(JSON.stringify(stored), 'utf8')).toBeLessThan(700_000);
    await expect(readAstraFullSnapshot(db, { now: baseTime + 10 * 60_000 + 2 }))
      .resolves.toMatchObject({ status: 'ok', snapshot: { state: { situations: expect.any(Array) } } });
    await expect(buildAstraRoadEventsResponse(db, { now: baseTime + 10 * 60_000 + 2 }))
      .resolves.toMatchObject({ status: 'fresh', events: [] });
  });

  it('keeps a revocation through an out-of-order full response and never publishes the cancelled notice', async () => {
    const db = memoryDb();
    const active = soap(situation('queue-1', record('record-1')), 0);
    const cancelled = soap(situation('queue-1', record('record-1', { changed: 1_000, cancel: true })), 1_000);
    const delayedActive = soap(situation('queue-1', record('record-1')), 500);

    await storeAstraFullSnapshot(db, active, { requestedAt: baseTime, fetchedAt: baseTime + 1 });
    await storeAstraFullSnapshot(db, cancelled, { requestedAt: baseTime + 1_000, fetchedAt: baseTime + 1_001 });
    await expect(storeAstraFullSnapshot(db, delayedActive, { requestedAt: baseTime + 2_000, fetchedAt: baseTime + 2_001 }))
      .resolves.toMatchObject({ status: 'stale' });

    const response = await buildAstraRoadEventsResponse(db, { now: baseTime + 2_002 });
    expect(response).toMatchObject({ status: 'fresh', events: [] });
  });

  it('does not replace the last good full snapshot when the response is partial or over the document cap', async () => {
    const db = memoryDb();
    const valid = soap(situation('queue-1', record('record-1')));
    await storeAstraFullSnapshot(db, valid, { requestedAt: baseTime, fetchedAt: baseTime + 1 });
    const before = db.read();
    await expect(storeAstraFullSnapshot(db, '<soap:Envelope', {
      requestedAt: baseTime + 1,
      fetchedAt: baseTime + 2,
    })).rejects.toThrow();
    expect(db.read()).toEqual(before);

    let seed = 0x12345678;
    let segment = '';
    const chunks: string[] = [];
    for (let index = 0; index < 760_000; index += 1) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      segment += String.fromCharCode(48 + ((seed >>> 0) % 62));
      if (segment.length === 8_000) {
        chunks.push(segment);
        segment = '';
      }
    }
    chunks.push(segment);
    const noisy = chunks.join('');
    const oversized = soap(situation('large', record('record-large', { title: noisy })), 1);
    await expect(storeAstraFullSnapshot(db, oversized, {
      requestedAt: baseTime + 2,
      fetchedAt: baseTime + 3,
    })).rejects.toThrow('snapshot-too-large');
    expect(db.read()).toEqual(before);
  });

  it('keeps every valid legacy situation when only the private 3 MB seed limit is exceeded', async () => {
    const db = memoryDb();
    const xml = largeCompressibleSoap(3_000_001, [
      situation('legacy-one', record('legacy-record-one')),
      situation('legacy-two', record('legacy-record-two')),
    ].join(''));
    expect(Buffer.byteLength(xml, 'utf8')).toBe(3_000_001);

    await expect(storeAstraFullSnapshot(db, xml, { requestedAt: baseTime, fetchedAt: baseTime + 1 }))
      .resolves.toEqual({ status: 'input-too-large' });
    const legacy = await collectLegacyAstraPublication({
      db,
      xml,
      requestedAt: baseTime,
      fetchedAt: baseTime + 1,
    });

    expect(legacy.seedStatus).toBe('limit');
    expect(legacy.capacity).toEqual({ xml: 'up to 4 MB', document: 'up to 350 kB' });
    expect(legacy.publication.situations.map(({ id }) => id)).toEqual(['legacy-one', 'legacy-two']);
    expect(db.read()).toBeNull();
    await expect(readAstraFullSnapshot(db, { now: baseTime + 2 }))
      .resolves.toEqual({ status: 'missing', snapshot: null });
    await expect(buildAstraRoadEventsResponse(db, { now: baseTime + 2 }))
      .resolves.toMatchObject({ status: 'unknown', events: null, fetchedAt: null });
  });

  it('reports only size bands of a refused publication', () => {
    const body = situation('private-id', record('private-record'));
    const bandsAt = (bytes: number) => describeSnapshotCapacity(largeCompressibleSoap(bytes, body), { requestedAt: baseTime });
    expect(bandsAt(4_000_000).xml).toBe('up to 4 MB');
    expect(bandsAt(4_000_001).xml).toBe('up to 6 MB');
    expect(bandsAt(24_000_001).xml).toBe('over 24 MB');
    expect(JSON.stringify(bandsAt(4_000_001))).not.toMatch(/private|\d{4,}/);
  });

  it('keeps the legacy feed when the size cannot be described', async () => {
    const parsePublication = vi.fn(() => ({ publicationTime: baseTime, situations: [] }));
    await expect(collectLegacyAstraPublication({
      xml: 'not a publication',
      requestedAt: baseTime,
      fetchedAt: baseTime + 1,
      storeSnapshot: vi.fn().mockResolvedValue({ status: 'input-too-large' }),
      parsePublication,
    })).resolves.toMatchObject({ seedStatus: 'limit', capacity: null });
  });

  it.each(['stale-request', 'conflicting-publication', 'invalid-input'])
    ('keeps semantic snapshot failure %s blocking the legacy wrapper', async (status) => {
      const parsePublication = vi.fn(() => ({ publicationTime: baseTime, situations: [] }));
      await expect(collectLegacyAstraPublication({
        xml: soap(),
        requestedAt: baseTime,
        fetchedAt: baseTime + 1,
        storeSnapshot: vi.fn().mockResolvedValue({ status }),
        parsePublication,
      })).rejects.toThrow(`snapshot ${status}`);
      expect(parsePublication).not.toHaveBeenCalled();
    });

  it('checks semantic validity, stale order, and publication conflicts before the capacity fallback', async () => {
    const db = memoryDb();
    const prior = soap(situation('prior', record('prior-record')));
    await expect(storeAstraFullSnapshot(db, prior, { requestedAt: baseTime, fetchedAt: baseTime + 1 }))
      .resolves.toMatchObject({ status: 'stored' });
    const oversized = largeCompressibleSoap(3_000_001, situation('next', record('next-record')));

    await expect(storeAstraFullSnapshot(db, oversized, { requestedAt: baseTime, fetchedAt: baseTime + 2 }))
      .resolves.toEqual({ status: 'stale-request' });
    await expect(collectLegacyAstraPublication({
      db,
      xml: oversized,
      requestedAt: baseTime + 2,
      fetchedAt: baseTime + 3,
    })).rejects.toThrow('snapshot conflicting-publication');
    await expect(storeAstraFullSnapshot(db, oversized, { requestedAt: baseTime + 2, fetchedAt: baseTime + 3 }))
      .resolves.toEqual({ status: 'conflicting-publication' });
    await expect(storeAstraFullSnapshot(db, `<${'x'.repeat(3_000_000)}`, {
      requestedAt: baseTime + 2,
      fetchedAt: baseTime + 3,
    })).rejects.toThrow('Invalid or unsupported ASTRA XML');
  });

  it('fails closed before the TDP request when disabled, unconfigured, or denied by the shared quota', async () => {
    const db = memoryDb();
    const reserve = vi.fn().mockResolvedValue({ allowed: false, reason: 'dedupe-window' });
    const fetchImpl = vi.fn();

    await expect(runAstraRoadEventsPoll({ enabled: false, token: 'fixture-token', db, reserve, fetchImpl }))
      .resolves.toEqual({ status: 'disabled' });
    await expect(runAstraRoadEventsPoll({ enabled: true, token: '', db, reserve, fetchImpl }))
      .resolves.toEqual({ status: 'missing-token' });
    await expect(runAstraRoadEventsPoll({ enabled: true, token: 'fixture-token', db, reserve, fetchImpl }))
      .resolves.toMatchObject({ status: 'quota-denied', reason: 'dedupe-window' });
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('uses only a synthetic full fixture and persists after the shared reservation succeeds', async () => {
    const db = memoryDb();
    const xml = soap(situation('queue-1', record('record-1')));
    const reserve = vi.fn().mockResolvedValue({ allowed: true });
    const order: string[] = [];
    reserve.mockImplementation(async () => { order.push('reserve'); return { allowed: true }; });
    const fetchImpl = vi.fn().mockImplementation(async () => {
      order.push('fetch');
      return new Response(xml, { status: 200 });
    });
    let clock = baseTime;
    const result = await runAstraRoadEventsPoll({
      enabled: true,
      token: 'fixture-only-token',
      db,
      reserve,
      fetchImpl,
      now: () => clock++,
    });
    expect(result).toMatchObject({ status: 'stored', situations: 1 });
    expect(order).toEqual(['reserve', 'fetch']);
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(fetchImpl.mock.calls[0][1].headers['User-Agent']).toBe('data-check/1.0');
    expect(fetchImpl.mock.calls[0][1].headers).not.toHaveProperty('If-Modified-Since');
    expect(fetchImpl.mock.calls[0][1].body).toContain('<updateMethod>singleElementUpdate</updateMethod>');
    expect(JSON.stringify(db.read())).not.toContain('fixture-only-token');
  });

  it('bounds the scheduled poll response before parsing or writing', async () => {
    const db = memoryDb();
    const xml = largeCompressibleSoap(3_000_001);
    const fetchImpl = vi.fn().mockResolvedValue(new Response(xml, { status: 200 }));
    const result = await runAstraRoadEventsPoll({
      enabled: true,
      token: 'fixture-only-token',
      db,
      reserve: vi.fn().mockResolvedValue({ allowed: true }),
      fetchImpl,
      now: () => baseTime,
    });
    expect(result).toEqual({ status: 'invalid-full-snapshot', reason: 'response-too-large' });
    expect(db.read()).toBeNull();
  });

  it('returns unknown and no-store when data is missing, stale, or the method is not GET', async () => {
    const db = memoryDb();
    const missing = await buildAstraRoadEventsResponse(db, { now: baseTime });
    expect(missing).toMatchObject({ status: 'unknown', events: null, fetchedAt: null });
    expect(missing).not.toHaveProperty('diagnostic');

    await storeAstraFullSnapshot(db, soap(situation('queue-1', record('record-1'))), {
      requestedAt: baseTime,
      fetchedAt: baseTime,
    });
    const stale = await buildAstraRoadEventsResponse(db, { now: baseTime + ASTRA_ROAD_EVENTS_MAX_AGE_MS + 1 });
    expect(stale).toMatchObject({ status: 'unknown', events: null });
    expect(stale).not.toHaveProperty('diagnostic');

    const response = responseMock();
    await serveAstraRoadEvents({ method: 'POST' }, response, { db, now: baseTime });
    expect(response.statusCode).toBe(405);
    expect(response.headers['Cache-Control']).toBe('no-store');
  });

  it('logs only fixed diagnostics for missing, stale, malformed, and oversized v1 snapshots', async () => {
    const overResponseLimitDb = memoryDb();
    await expect(storeAstraFullSnapshot(overResponseLimitDb, largeCompressibleSoap(3_000_001), {
      requestedAt: baseTime,
      fetchedAt: baseTime + 1,
    })).resolves.toEqual({ status: 'input-too-large' });
    expect(overResponseLimitDb.read()).toBeNull();
    await expect(storeAstraFullSnapshot(overResponseLimitDb, soap(), {
      requestedAt: baseTime,
      fetchedAt: baseTime - 1,
    })).resolves.toEqual({ status: 'invalid-input' });

    const db = memoryDb();
    await expect(readAstraFullSnapshot(db, { now: baseTime }))
      .resolves.toEqual({ status: 'missing', snapshot: null });
    await storeAstraFullSnapshot(db, soap(situation('queue-1', record('record-1'))), {
      requestedAt: baseTime,
      fetchedAt: baseTime + 1,
    });
    const stored = db.read();
    if (!stored) throw new Error('expected v1 snapshot fixture');

    await expect(readAstraFullSnapshot(db, { now: baseTime + 2, maxAgeMs: 0 }))
      .resolves.toMatchObject({ status: 'stale', snapshot: { schemaVersion: 1 } });

    db.write({ ...stored, payloadSha256: '0'.repeat(64) });
    await expect(readAstraFullSnapshot(db, { now: baseTime + 2 }))
      .resolves.toEqual({ status: 'invalid', snapshot: null });
    await expect(buildAstraRoadEventsResponse(db, { now: baseTime + 2 }))
      .resolves.toMatchObject({ status: 'unknown', events: null });

    db.write({ ...stored, payloadGzipBase64: 'A'.repeat(700_001) });
    await expect(readAstraFullSnapshot(db, { now: baseTime + 2 }))
      .resolves.toEqual({ status: 'invalid', snapshot: null });

    const payloadGzipBase64 = gzipSync(Buffer.alloc(64_000_001, 0x78)).toString('base64');
    db.write({
      schemaVersion: 1,
      source: 'Federal Roads Office (FEDRO) Traffic Data Platform (TDP)',
      publicationTime: baseTime,
      requestedAt: baseTime,
      fetchedAt: baseTime,
      xmlSha256: '0'.repeat(64),
      payloadSha256: sha256(payloadGzipBase64),
      payloadGzipBase64,
    });
    await expect(readAstraFullSnapshot(db, { now: baseTime + 1 }))
      .resolves.toEqual({ status: 'invalid', snapshot: null });

    const oversizedXml = 'x'.repeat(3_000_001);
    const oversizedXmlPayload = JSON.stringify({ schemaVersion: 1, xml: oversizedXml, state: {} });
    const oversizedXmlGzipBase64 = gzipSync(Buffer.from(oversizedXmlPayload, 'utf8')).toString('base64');
    db.write({
      schemaVersion: 1,
      source: 'Federal Roads Office (FEDRO) Traffic Data Platform (TDP)',
      publicationTime: baseTime,
      requestedAt: baseTime,
      fetchedAt: baseTime,
      xmlSha256: sha256(oversizedXml),
      payloadSha256: sha256(oversizedXmlGzipBase64),
      payloadGzipBase64: oversizedXmlGzipBase64,
    });
    await expect(readAstraFullSnapshot(db, { now: baseTime + 1 }))
      .resolves.toEqual({ status: 'invalid', snapshot: null });

    const diagnostics = vi.mocked(console.warn).mock.calls
      .filter(([message]) => message === 'ASTRA road events snapshot read diagnostic')
      .map(([, fields]) => fields?.diagnostic);
    expect(diagnostics).toEqual(['missing', 'stale', 'format', 'format', 'limit', 'limit', 'limit']);
    expect(JSON.stringify(diagnostics)).not.toMatch(/stack|sha256|error|exception/iu);
  });

  it('classifies a future fetched timestamp as format without exposing raw validation details', async () => {
    const db = memoryDb();
    await storeAstraFullSnapshot(db, soap(situation('queue-1', record('record-1'))), {
      requestedAt: baseTime,
      fetchedAt: baseTime + 10,
    });
    await expect(readAstraFullSnapshot(db, { now: baseTime + 9 }))
      .resolves.toEqual({ status: 'invalid', snapshot: null });
    const response = await buildAstraRoadEventsResponse(db, { now: baseTime + 9 });
    expect(response).toMatchObject({ status: 'unknown', events: null });
    expect(response).not.toHaveProperty('diagnostic');
    expect(console.warn).toHaveBeenCalledWith('ASTRA road events snapshot read diagnostic', { diagnostic: 'format' });
  });
});
