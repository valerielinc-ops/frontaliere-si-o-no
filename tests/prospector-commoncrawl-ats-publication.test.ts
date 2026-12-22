import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  currentHistoricalAts, publishHistoricalAts,
} from '../scripts/lib/prospector/sources/commoncrawl-ats-publication.mjs';

const LATEST = 'prospector/commoncrawl-ats/historical/latest.json';

function fixture() {
  return {
    version: 1,
    mode: 'historical-census',
    partial: true,
    projected_columns: ['url', 'url_host_name', 'fetch_status'],
    collections: [51, 47].map(week => ({
      crawl: 'CC-MAIN-2026-' + week, manifest_sha256: String(week).repeat(32),
      inventory_shards: 300, read_shards: 1, groups: 1,
    })),
    groups: 2, requests: 14, max_requests: 26, max_bytes: 64 * 1024 ** 2,
    manifest_bytes: 100, metadata_range_bytes: 200, chunk_bytes: 1000, total_http_body_bytes: 1300,
    providers: { 'personio.com': { groups: 2, rows: 12, matching_http_200: 8, historical_tenants: 3 } },
    live_verified: 0,
  };
}

function backend() {
  const objects = new Map<string, { bytes: Buffer; generation: string }>();
  const writes: string[] = [];
  let generation = 0;
  const store = {
    objects, writes,
    async read(name: string, maxBytes: number, pinned?: string) {
      const object = objects.get(name);
      if (!object || (pinned && pinned !== object.generation)) return null;
      if (object.bytes.length > maxBytes) throw new Error('read limit');
      return object;
    },
    async write(name: string, bytes: Buffer, _type: string, expected: string) {
      if ((objects.get(name)?.generation ?? '0') !== expected) {
        throw Object.assign(new Error('CAS conflict'), { status: 412 });
      }
      const next = String(++generation);
      objects.set(name, { bytes: Buffer.from(bytes), generation: next });
      writes.push(name);
      return next;
    },
    async putImmutable(name: string, bytes: Buffer, type: string) {
      const existing = objects.get(name);
      if (!existing) return store.write(name, bytes, type, '0');
      if (!existing.bytes.equals(bytes)) throw new Error('immutable collision');
      return existing.generation;
    },
  };
  return store;
}

describe('pubblicazione storica Common Crawl ATS', () => {
  it('attesta gzip, manifest e generazione, poi non scrive a un replay identico', async () => {
    const store = backend();
    const report = fixture();
    const key = await publishHistoricalAts(store, report);
    const state = await currentHistoricalAts(store);
    expect(state.key).toBe(key);
    expect(state.manifest.source).toBe('Common Crawl');
    const published = store.objects.get(state.manifest.payload)!;
    expect(JSON.parse(gunzipSync(published.bytes).toString())).toEqual({
      ...report, collections: [...report.collections].reverse(),
    });
    expect(state.manifest.bytes).toBe(published.bytes.length);
    expect(state.manifest.sha256).toBe(createHash('sha256').update(published.bytes).digest('hex'));
    expect(state.manifest.payloadGeneration).toBe(published.generation);
    expect(store.writes).toEqual([state.manifest.payload, key, LATEST]);
    report.collections.reverse();
    expect(await publishHistoricalAts(store, report)).toBeNull();
    expect(store.writes).toHaveLength(3);
  });

  it.each([
    (report: ReturnType<typeof fixture>) => ({ ...report, tenant: 'fixture' }),
    (report: ReturnType<typeof fixture>) => ({ ...report, collections: [report.collections[0], report.collections[0]] }),
    (report: ReturnType<typeof fixture>) => ({ ...report, total_http_body_bytes: 10 }),
    (report: ReturnType<typeof fixture>) => ({ ...report, requests: 27 }),
    (report: ReturnType<typeof fixture>) => ({ ...report, partial: false }),
    (report: ReturnType<typeof fixture>) => ({ ...report, live_verified: 1 }),
    (report: ReturnType<typeof fixture>) => ({ ...report, providers: { other: report.providers['personio.com'] } }),
    (report: ReturnType<typeof fixture>) => ({
      ...report, providers: { 'personio.com': { ...report.providers['personio.com'], groups: 1 } },
    }),
  ])('rifiuta report non conformi senza scrivere', async mutate => {
    const store = backend();
    await expect(publishHistoricalAts(store, mutate(fixture()))).rejects.toThrow();
    expect(store.writes).toEqual([]);
  });

  it('lascia il puntatore intatto se il backend altera la generazione del payload', async () => {
    const store = backend();
    const first = await publishHistoricalAts(store, fixture());
    const original = store.putImmutable;
    store.putImmutable = async (name, bytes, type) => {
      const generation = await original(name, bytes, type);
      return type === 'application/gzip' ? '999' : generation;
    };
    await expect(publishHistoricalAts(store, { ...fixture(), chunk_bytes: 1100, total_http_body_bytes: 1400 }))
      .rejects.toThrow('payload ATS assente o alterato');
    expect((await currentHistoricalAts(store)).key).toBe(first);
    expect(store.writes.filter(name => name === LATEST)).toHaveLength(1);
  });

  it('rende leggibile la versione precedente dopo corruzione della corrente', async () => {
    const store = backend();
    const first = await publishHistoricalAts(store, fixture());
    await publishHistoricalAts(store, { ...fixture(), chunk_bytes: 1100, total_http_body_bytes: 1400 });
    const { manifest } = await currentHistoricalAts(store);
    const object = store.objects.get(manifest.payload)!;
    object.bytes[0] ^= 1;
    expect((await currentHistoricalAts(store)).key).toBe(first);
  });

  it('fa vincere un solo autore concorrente senza sovrascrivere il puntatore', async () => {
    const store = backend();
    const settled = await Promise.allSettled([
      publishHistoricalAts(store, fixture()),
      publishHistoricalAts(store, { ...fixture(), chunk_bytes: 1100, total_http_body_bytes: 1400 }),
    ]);
    const success = settled.filter(outcome => outcome.status === 'fulfilled');
    expect(success).toHaveLength(1);
    expect(settled).toContainEqual(expect.objectContaining({ status: 'rejected', reason: expect.objectContaining({ status: 412 }) }));
    expect((await currentHistoricalAts(store)).key).toBe(success[0].value);
    expect(store.writes.filter(name => name === LATEST)).toHaveLength(1);
  });
});
