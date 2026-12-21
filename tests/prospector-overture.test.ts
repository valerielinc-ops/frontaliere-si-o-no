import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  PREFIX, compareReleases, currentOverture, openRangeRelay, publishOverture, selectOvertureShards,
} from '../scripts/lib/prospector/sources/overture.mjs';
import { extractSql, inspectPayload } from '../scripts/prospect-refresh-overture.mjs';

const release = '2026-12-16.2';
const schema = '2.1.0';
const asset = 'https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/release/' + release
  + '/theme=places/type=place/part-00001-test.parquet';
const root = 'https://stac.overturemaps.org';
const collection = '/' + release + '/places/place/';
const line = { id: 'synthetic-employer', longitude: 8.9, latitude: 46.1, addresses: [{ country: 'CH', region: 'CH-TI' }],
  sources: [{ dataset: 'Synthetic', license: 'CC0' }] };
const payload = gzipSync(JSON.stringify(line) + '\n');
const latest = PREFIX + 'latest.json';

function stac(shard: string, version = schema) {
  const docs = new Map<string, object>([
    ['/catalog.json', { latest: release }],
    ['/' + release + '/catalog.json', { 'release:version': release, 'schema:version': version }],
    [collection + 'collection.json', { links: [
      { rel: 'item', href: root + collection + '00000/00000.json' },
      { rel: 'item', href: root + collection + '00001/00001.json' },
    ] }],
    [collection + '00000/00000.json', { collection: 'place', type: 'Feature', bbox: [-97, 31, -87, 39] }],
    [collection + '00001/00001.json', { collection: 'place', type: 'Feature', bbox: [8, 45, 11, 49], assets: { aws: { href: shard } } }],
  ]);
  return async (url: RequestInfo | URL) => Response.json(docs.get(String(url).slice(root.length)), { status: 200 });
}

function fakeStore() {
  const objects = new Map<string, { bytes: Buffer; generation: string }>();
  let seq = 0;
  async function write(name: string, bytes: Buffer, _type: string, expected: string) {
    if ((objects.get(name)?.generation ?? '0') !== expected) {
      throw Object.assign(new Error('CAS mismatch'), { status: 412 });
    }
    const generation = String(++seq);
    objects.set(name, { bytes, generation });
    return generation;
  }
  const store = {
    async read(name: string, limit: number, generation?: string) {
      const object = objects.get(name);
      if (!object || (generation && object.generation !== generation)) return null;
      if (object.bytes.length > limit) throw new Error('limit');
      return object;
    },
    write,
    async putImmutable(name: string, bytes: Buffer, type: string) {
      const object = objects.get(name);
      if (!object) return write(name, bytes, type, '0');
      if (!object.bytes.equals(bytes)) throw new Error('immutable mismatch');
      return object.generation;
    },
  };
  return { store, objects };
}

describe('P10A Overture Places', () => {
  it('esclude lo shard fuori bbox e rifiuta un asset o schema inatteso', async () => {
    await expect(selectOvertureShards(stac(asset))).resolves.toMatchObject({ release, schema, shards: [asset], examinedItems: 2 });
    await expect(selectOvertureShards(stac('https://example.test/places.parquet'))).rejects.toThrow('percorso AWS');
    await expect(selectOvertureShards(stac(asset, '3.0.0'))).rejects.toThrow('incompatibile');
    expect(extractSql(['http://127.0.0.1/0.parquet'], '/tmp', '/tmp/out.gz')).toContain('bbox.ymin');
    expect(compareReleases('2026-12-16.10', release)).toBeGreaterThan(0);
  });

  it('serve HTTP Range su loopback, conta le richieste duplicate e rifiuta oltre budget', async () => {
    const observed: string[] = [];
    const relay = await openRangeRelay([asset], {
      limit: 6,
      fetcher: async (url, options) => {
        expect(url).toBe(asset);
        if (options?.method === 'HEAD') return new Response(null, { headers: { 'content-length': '10' } });
        observed.push(new Headers(options?.headers).get('range') ?? '');
        return new Response('bcd', { status: 206, headers: { 'content-length': '3', 'content-range': 'bytes 1-3/10' } });
      },
    });
    try {
      expect((await fetch(relay.urls[0], { method: 'HEAD' })).headers.get('content-length')).toBe('10');
      for (let request = 0; request < 2; request++) {
        const result = await fetch(relay.urls[0], { headers: { range: 'bytes=1-3' } });
        expect(result.status).toBe(206);
        expect(await result.text()).toBe('bcd');
      }
      expect(relay.metrics()).toEqual({ requestedBytes: 6, requests: 3 });
      expect((await fetch(relay.urls[0], { headers: { range: 'bytes=1-3' } })).status).toBe(502);
      expect(observed).toEqual(['bytes=1-3', 'bytes=1-3']);
      expect(relay.metrics).toThrow('oltre budget');
    } finally {
      await relay.close();
    }
  });

  it('rifiuta un 200 pieno a un GET Range', async () => {
    const relay = await openRangeRelay([asset], {
      fetcher: async () => new Response('abcd', { headers: { 'content-length': '4' } }),
    });
    try {
      expect((await fetch(relay.urls[0], { headers: { range: 'bytes=0-3' } })).status).toBe(502);
      expect(relay.metrics).toThrow('incompleto');
    } finally {
      await relay.close();
    }
  });

  it('rilegge il payload gzip, controlla territorio e troncamenti', async () => {
    await expect(inspectPayload(payload)).resolves.toEqual({ rows: 1, counts: { CH: 1, IT: 0 }, datasets: ['Synthetic'], licenses: ['CC0'] });
    await expect(inspectPayload(payload.subarray(0, -3))).rejects.toThrow();
    const swapped = { ...line, longitude: line.latitude, latitude: line.longitude };
    await expect(inspectPayload(gzipSync(JSON.stringify(swapped) + '\n'))).rejects.toThrow('coordinate');
    const foreign = { ...line, addresses: [{ country: 'IT', region: 'MI' }] };
    await expect(inspectPayload(gzipSync(JSON.stringify(foreign) + '\n'))).rejects.toThrow('fuori perimetro');
  });

  it('pubblica col CAS, resta idempotente e recupera il manifest precedente dopo troncamento o checksum errato', async () => {
    const { store, objects } = fakeStore();
    const empty = await currentOverture(store);
    const first = await publishOverture(store, empty, { release, schema }, payload);
    await expect(publishOverture(store, empty, { release, schema }, payload)).rejects.toMatchObject({ status: 412 });
    const previous = await currentOverture(store);
    expect(previous.prior).toBe(first);
    await expect(publishOverture(store, previous, { release, schema }, payload)).resolves.toBeNull();
    const newer = '2026-12-16.10';
    await publishOverture(store, previous, { release: newer, schema }, payload);
    const current = await currentOverture(store);
    const currentPayload = current.manifest!.payload;
    const stored = objects.get(currentPayload)!;
    for (const damaged of [payload.subarray(0, -1), Buffer.alloc(payload.length)]) {
      objects.set(currentPayload, { ...stored, bytes: damaged });
      await expect(currentOverture(store)).resolves.toMatchObject({ prior: first, manifest: { release } });
    }
    expect(objects.has(latest)).toBe(true);
  });
});
