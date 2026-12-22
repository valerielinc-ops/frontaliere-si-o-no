import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { latestTrafficCollectionSlotAtOrBefore } from '../functions/src/lib/trafficCollectionCalendar.js';
import {
  effectiveShadowTileCap, readTrafficShadowConfig, SHADOW_PILOT_FLAG, trafficShadowSlot,
} from '../functions/src/lib/trafficShadowConfig.js';
import { dispatchTrafficScheduler } from '../functions/src/trafficSchedulerDispatch.js';
import { makeTrafficShadowCorridors, trafficShadowTiles } from '../scripts/lib/traffic-shadow-corridors.mjs';
import { makeTrafficShadowLedger, TRAFFIC_SHADOW_LEASE_MS } from '../scripts/lib/traffic-shadow-ledger.mjs';
import { fetchTrafficShadowTile, makeTrafficShadowOutput, runTrafficShadowPilot } from '../scripts/lib/traffic-shadow-pilot.mjs';

const HOUR = 3_600_000;
const project = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, project));
const readJson = (path: string) => JSON.parse(read(path).toString('utf8'));
const beginning = new Date();
beginning.setUTCHours(0, 0, 0, 0);
const slot = latestTrafficCollectionSlotAtOrBefore(beginning.getTime())!.toISOString();
const slotAt = Date.parse(slot);
const accountEvidence = {
  period: slot.slice(0, 7),
  freeUnits: 200_000,
  sharedUnits: 15_000,
  validUntil: new Date(slotAt + HOUR).toISOString(),
};
const config = { enabled: true, tileCap: 10 };

function replayCorridors() {
  return makeTrafficShadowCorridors(
    JSON.parse(gunzipSync(read('tests/fixtures/border-routing-geometry-v4.osm.json.gz')).toString('utf8')),
    readJson('data/border-routing-geometry.json'), readJson('data/border-routing-geometry-review.json'),
  );
}

type State = Record<string, unknown>;

function fakeFirestore() {
  const docs = new Map<string, State>();
  let pending: Promise<unknown> = Promise.resolve();
  const get = async (path: string) => ({ data: () => structuredClone(docs.get(path)) });
  const db = {
    collection: (name: string) => ({
      doc: (id: string) => ({ path: `${name}/${id}`, get: () => get(`${name}/${id}`) }),
    }),
    runTransaction: (run: (tx: unknown) => Promise<unknown>) => {
      const next = pending.then(() => run({
        get: (ref: { path: string }) => get(ref.path),
        set: (ref: { path: string }, data: State, options?: { merge: boolean }) => {
          docs.set(ref.path, options?.merge ? { ...docs.get(ref.path), ...data } : data);
        },
        update: (ref: { path: string }, data: State) => {
          docs.set(ref.path, { ...docs.get(ref.path), ...data });
        },
      }));
      pending = next.catch(() => undefined);
      return next;
    },
  };
  return { docs, db };
}

describe('V5 shadow dispatch and quota', () => {
  it('counts 96 nominal UTC slots per fortnight and rejects time substitutes', () => {
    const times = Array.from({ length: 14 * 24 }, (_, index) => beginning.getTime() + index * HOUR);
    expect(times.filter(time => trafficShadowSlot(new Date(time).toISOString(), time))).toHaveLength(96);
    expect(trafficShadowSlot(slot, slotAt + 20 * 60_000)).toBeNull();
    expect(trafficShadowSlot(slot.replace(':00.000Z', ':12.000Z'), slotAt + 15_000)).toBeNull();
    expect(trafficShadowSlot(slot, slotAt - 1)).toBeNull();
    expect(trafficShadowSlot(undefined, slotAt)).toBeNull();
  });

  it.each([
    { enabled: false, tileCap: 10, delayMs: 5_000, shadowInput: false },
    { enabled: true, tileCap: 0, delayMs: 5_000, shadowInput: false },
    { enabled: true, tileCap: 10, delayMs: 5_000, shadowInput: true },
    { enabled: true, tileCap: 10, delayMs: 21 * 60_000, shadowInput: false },
  ])('dispatches the ordinary slot and gates shadow by budget and age %j', async ({ enabled, tileCap, delayMs, shadowInput }) => {
    const fetchImpl = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 204 }));
    await dispatchTrafficScheduler({
      scheduledAt: slot, now: () => slotAt + delayMs,
      getRepoConfigImpl: async () => ({ pat: 'fixture', owner: 'example', repo: 'fixture' }),
      readShadowConfig: async () => ({ enabled, tileCap }), fetchImpl,
    });
    expect(JSON.parse(String(fetchImpl.mock.calls[0][1].body))).toEqual({
      ref: 'main',
      inputs: {
        collection_slot_utc: slot,
        ...(shadowInput ? { shadow_slot_utc: slot } : {}),
      },
    });
  });

  it('fails closed on missing or invalid config, RC failure and expired accounting', async () => {
    expect(effectiveShadowTileCap(JSON.stringify(accountEvidence), slotAt)).toBe(165_000);
    expect(effectiveShadowTileCap(JSON.stringify(accountEvidence), slotAt + HOUR)).toBe(0);
    expect(effectiveShadowTileCap(JSON.stringify({ ...accountEvidence, period: 'bad' }), slotAt)).toBe(0);
    expect(effectiveShadowTileCap('', slotAt)).toBe(0);
    expect(await readTrafficShadowConfig({ getFreshTemplate: async () => { throw Error('denied'); } }))
      .toEqual({ enabled: false, tileCap: 0 });
    expect(await readTrafficShadowConfig({
      now: () => slotAt,
      getFreshTemplate: async () => ({
        evaluate: () => ({
          getString: (key: string) => key === SHADOW_PILOT_FLAG ? 'true' : JSON.stringify(accountEvidence),
        }),
      }),
    })).toEqual({ enabled: true, tileCap: 165_000 });
  });

  it('reserves one unit under concurrent retry and preserves the public ledgers across the month boundary', async () => {
    const { db, docs } = fakeFirestore();
    const month = new Date(slotAt);
    month.setUTCDate(1);
    month.setUTCMonth(month.getUTCMonth() + 1);
    const newSlot = new Date(month.getTime()).toISOString();
    let time = slotAt;
    const ledger = makeTrafficShadowLedger(db, slot, () => time);
    docs.set('meta/trafficProviderQuota-tomtom-routing', { count: 100 });
    docs.set('meta/trafficProviderQuota-tomtom-flow', { count: 200 });
    expect(await ledger.claimSlot('first')).toBe(true);
    expect(await ledger.claimSlot('other')).toBe(false);
    expect(await ledger.reserveTile('first', 'same-xyz', 0)).toBe('quota-exhausted');
    expect(await Promise.all([
      ledger.reserveTile('first', 'same-xyz', 1), ledger.reserveTile('first', 'same-xyz', 1),
    ])).toEqual(['reserved', 'interrupted']);
    time += TRAFFIC_SHADOW_LEASE_MS;
    expect(await ledger.claimSlot('retry')).toBe(true);
    expect(await ledger.reserveTile('retry', 'same-xyz', 1)).toBe('interrupted');
    expect(await ledger.slotUnits('retry')).toBe(1);
    time = Date.parse(newSlot);
    const after = makeTrafficShadowLedger(db, newSlot, () => time);
    expect(await after.claimSlot('next')).toBe(true);
    expect(await after.reserveTile('next', 'same-xyz', 1)).toBe('reserved');
    expect(docs.get('meta/trafficProviderQuota-tomtom-routing')).toEqual({ count: 100 });
    expect(docs.get('meta/trafficProviderQuota-tomtom-flow')).toEqual({ count: 200 });
    expect(docs.get('meta/trafficProviderQuota-tomtom-tile-orbis-v1')).toEqual({
      count: 1, period: newSlot.slice(0, 7),
    });
  });
});

describe('V5 shadow runtime', () => {
  it('reconstructs ten matching V4 references and makes one tile per shared XYZ', () => {
    const corridors = replayCorridors();
    const references = corridors.crossings.flatMap(crossing => crossing.corridors);
    expect(references).toHaveLength(10);
    expect(references.every(reference => reference.coordinates.length > 3)).toBe(true);
    const tiles = [...trafficShadowTiles(corridors.crossings)];
    expect(tiles.some(tile => tile.targets.length > 1)).toBe(true);
    expect(tiles.flatMap(tile => tile.targets)).toHaveLength(10);
    expect(() => makeTrafficShadowCorridors(
      { timestamp: 'wrong' }, readJson('data/border-routing-geometry.json'), {},
    )).toThrow('shadow-geometry-provenance-mismatch');
  });

  it('records all directional cells including absent tiles and refuses the repeated slot', async () => {
    const { db } = fakeFirestore();
    const corridors = replayCorridors();
    const requestTile = vi.fn(async () => ({ status: 'missing-tile', features: [] }));
    const output = {
      inspect: vi.fn(async (): Promise<string | null> => null),
      create: vi.fn(async (_value: unknown) => 'recorded'),
    };
    const args = {
      slot, owner: 'first', now: () => slotAt, corridors, readConfig: async () => config,
      loadKey: async () => 'fixture', ledger: makeTrafficShadowLedger(db, slot, () => slotAt),
      output, requestTile,
    };
    expect(await runTrafficShadowPilot(args)).toBe('recorded');
    expect(requestTile).toHaveBeenCalledTimes([...trafficShadowTiles(corridors.crossings)].length);
    expect(output.create).toHaveBeenCalledWith(expect.objectContaining({
      units: { tileReserved: requestTile.mock.calls.length, routing: 0, flowSegment: 0 },
      cells: Array(10).fill(expect.objectContaining({
        l1: { status: 'missing-tile' }, l2: 'missing-route-proof', l3: 'missing-independent-reference',
      })),
    }));
    output.inspect.mockResolvedValueOnce('already-recorded');
    expect(await runTrafficShadowPilot({ ...args, owner: 'retry' })).toBe('already-recorded');
    expect(output.create).toHaveBeenCalledTimes(1);
  });

  it('makes no request after revocation immediately following a reservation', async () => {
    const requestTile = vi.fn();
    const readConfig = vi.fn().mockResolvedValue(config)
      .mockResolvedValueOnce(config).mockResolvedValueOnce(config).mockResolvedValueOnce({ enabled: false, tileCap: 0 });
    const { db } = fakeFirestore();
    const output = { inspect: async () => null, create: vi.fn(async (_value: unknown) => 'recorded') };
    await runTrafficShadowPilot({
      slot, owner: 'first', corridors: replayCorridors(), now: () => slotAt, readConfig, output,
      loadKey: async () => 'fixture', ledger: makeTrafficShadowLedger(db, slot, () => slotAt), requestTile,
    });
    expect(requestTile).not.toHaveBeenCalled();
    expect(output.create).toHaveBeenCalledWith(expect.objectContaining({
      units: { tileReserved: 1, routing: 0, flowSegment: 0 },
      cells: Array(10).fill(expect.objectContaining({ l1: { status: 'disabled' } })),
    }));
  });

  it('checks HTTP freshness and rejects oversized decoded bodies without network', async () => {
    const tile = { z: 17, x: 120, y: 150 };
    const date = new Date(slotAt).toUTCString();
    const fetchImpl = vi.fn(async () => new Response(new Uint8Array(2 * 1024 * 1024 + 1), { headers: { date } }));
    expect(await fetchTrafficShadowTile(tile, 'fixture', fetchImpl, () => slotAt))
      .toMatchObject({ status: 'tile-too-large' });
    expect(await fetchTrafficShadowTile(tile, 'fixture', async () => new Response(null, {
      headers: { date, age: '301' },
    }), () => slotAt)).toMatchObject({ status: 'stale-tile', cacheAgeMs: 301_000 });
  });

  it('creates a private slot object at generation zero and treats CAS loss as a repeat', async () => {
    const file = {
      download: vi.fn().mockResolvedValueOnce([Buffer.from('{"slot":null}')]),
      save: vi.fn().mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(Object.assign(Error('exists'), { code: 412 })) };
    const output = makeTrafficShadowOutput(file);
    expect(await output.create({ slot })).toBe('recorded');
    expect(file.save).toHaveBeenCalledWith(JSON.stringify({ slot }), expect.objectContaining({
      preconditionOpts: { ifGenerationMatch: 0 },
    }));
    expect(await output.create({ slot })).toBe('already-recorded');
    expect(await output.inspect(slot)).toBe('existing-invalid');
  });

  it('keeps the shadow runner optional and verifies its checked-in entrypoint and token scope', () => {
    const workflow = read('.github/workflows/traffic-scheduler.yml').toString('utf8');
    expect(workflow).toMatch(/shadow-pilot:\s+if:.*inputs\.shadow_slot_utc != ''/);
    expect(workflow).toMatch(/shadow-pilot:[\s\S]*?permissions:\s+contents: read/);
    expect(workflow).toContain('node scripts/run-traffic-shadow-pilot.mjs');
    expect(workflow).toContain('vars.TRAFFIC_SHADOW_PILOT_SERVICE_ACCOUNT');
    expect(workflow).not.toContain('TRAFFIC_SHADOW_PILOT_SERVICE_ACCOUNT_JSON');
    expect(read('scripts/run-traffic-shadow-pilot.mjs').length).toBeGreaterThan(0);
  });
});
