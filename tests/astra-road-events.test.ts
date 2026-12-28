import { describe, expect, it, vi } from 'vitest';
import {
  ASTRA_ROAD_EVENTS_MAX_AGE_MS,
  buildAstraRoadEventsResponse,
  readAstraFullSnapshot,
  runAstraRoadEventsPoll,
  serveAstraRoadEvents,
  storeAstraFullSnapshot,
} from '../functions/src/astraRoadEvents.js';

const baseTime = Date.now();
const iso = (offset = 0) => new Date(baseTime + offset).toISOString();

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
  };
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
    expect(JSON.stringify(db.read())).not.toContain('A2 Chiasso');
    expect(JSON.stringify(db.read()).length).toBeLessThan(700_000);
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

  it('returns unknown and no-store when data is missing, stale, or the method is not GET', async () => {
    const db = memoryDb();
    const missing = await buildAstraRoadEventsResponse(db, { now: baseTime });
    expect(missing).toMatchObject({ status: 'unknown', events: null, fetchedAt: null });

    await storeAstraFullSnapshot(db, soap(situation('queue-1', record('record-1'))), {
      requestedAt: baseTime,
      fetchedAt: baseTime,
    });
    const stale = await buildAstraRoadEventsResponse(db, { now: baseTime + ASTRA_ROAD_EVENTS_MAX_AGE_MS + 1 });
    expect(stale).toMatchObject({ status: 'unknown', events: null });

    const response = responseMock();
    await serveAstraRoadEvents({ method: 'POST' }, response, { db, now: baseTime });
    expect(response.statusCode).toBe(405);
    expect(response.headers['Cache-Control']).toBe('no-store');
  });
});
