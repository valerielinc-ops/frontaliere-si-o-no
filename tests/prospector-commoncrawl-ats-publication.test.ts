import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { publishObservedHistoricalAts } from '../scripts/prospect-publish-commoncrawl-ats.mjs';
import {
  currentHistoricalAts, publishHistoricalAts,
} from '../scripts/lib/prospector/sources/commoncrawl-ats-publication.mjs';

const LATEST = 'prospector/commoncrawl-ats/historical/latest.json';

function fixture(weeks = [51, 47]) {
  return {
    version: 1,
    mode: 'historical-census',
    partial: true,
    projected_columns: ['url', 'url_host_name', 'fetch_status'],
    collections: weeks.map(week => ({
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
    const { key, outcome } = await publishHistoricalAts(store, report);
    expect(outcome).toBe('published');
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
    expect(await publishHistoricalAts(store, report)).toEqual({ outcome: 'unchanged', key });
    expect(store.writes).toHaveLength(3);
  });

  it('riconosce due gzip diversi dello stesso JSON e usa CAS per una coppia nuova', async () => {
    const store = backend();
    const report = fixture();
    await publishHistoricalAts(store, report);
    const original = await currentHistoricalAts(store);
    const compressed = store.objects.get(original.manifest.payload)!.bytes;
    const canonical = gunzipSync(compressed);
    const alternate = gzipSync(canonical, { level: 0 });
    const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
    const alternateSha256 = digest(alternate);
    expect(alternateSha256).not.toBe(original.manifest.sha256);
    expect(gunzipSync(alternate)).toEqual(canonical);

    const payload = original.manifest.payload.replace(original.manifest.sha256, alternateSha256);
    const payloadGeneration = await store.putImmutable(payload, alternate, 'application/gzip');
    const manifestBytes = Buffer.from(JSON.stringify({
      ...original.manifest, payload, payloadGeneration, sha256: alternateSha256, bytes: alternate.length,
    }));
    const manifestKey = original.key!.replace(digest(store.objects.get(original.key!)!.bytes), digest(manifestBytes));
    await store.putImmutable(manifestKey, manifestBytes, 'application/json');
    const pointerGeneration = await store.write(LATEST, Buffer.from(JSON.stringify({
      version: 1, current: manifestKey, previous: null,
    })), 'application/json', original.generation);
    store.writes.length = 0;

    expect(await publishHistoricalAts(store, report)).toEqual({ outcome: 'unchanged', key: manifestKey });
    expect(store.writes).toEqual([]);
    expect((await currentHistoricalAts(store)).generation).toBe(pointerGeneration);

    const write = vi.spyOn(store, 'write');
    const next = await publishHistoricalAts(store, fixture([51, 48]));
    expect(next.outcome).toBe('published');
    expect(write).toHaveBeenCalledWith(LATEST, expect.any(Buffer), 'application/json', pointerGeneration);
    expect(JSON.parse(store.objects.get(LATEST)!.bytes.toString())).toEqual({
      version: 1, current: next.key, previous: manifestKey,
    });
    expect(store.writes).toHaveLength(3);
  });

  it('ferma le coppie superate o uguali nello stato che ha già osservato l’avanzamento', async () => {
    const store = backend();
    const delayed = fixture();
    await publishHistoricalAts(store, fixture([50, 46]));
    const newer = fixture([52, 46]);
    const { key: current } = await publishHistoricalAts(store, newer);
    store.writes.length = 0;
    const put = vi.spyOn(store, 'putImmutable');
    for (const report of [delayed, fixture([52, 45]), { ...newer, chunk_bytes: 1100, total_http_body_bytes: 1400 }]) {
      expect(await publishHistoricalAts(store, report)).toMatchObject({ outcome: 'not-newer', key: current });
    }
    expect(put).not.toHaveBeenCalled();
    expect(store.writes).toEqual([]);
    expect((await currentHistoricalAts(store)).key).toBe(current);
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
    const { key: first } = await publishHistoricalAts(store, fixture());
    const original = store.putImmutable;
    store.putImmutable = async (name, bytes, type) => {
      const generation = await original(name, bytes, type);
      return type === 'application/gzip' ? '999' : generation;
    };
    await expect(publishHistoricalAts(store, fixture([52, 51])))
      .rejects.toThrow('payload ATS assente o alterato');
    expect((await currentHistoricalAts(store)).key).toBe(first);
    expect(store.writes.filter(name => name === LATEST)).toHaveLength(1);
  });

  it('rende leggibile la versione precedente e ferma le scritture se il manifest corrente è corrotto', async () => {
    const store = backend();
    const { key: first } = await publishHistoricalAts(store, fixture());
    const current = await publishHistoricalAts(store, fixture([52, 51]));
    const object = store.objects.get(current.key!)!;
    object.bytes[0] ^= 1;
    expect((await currentHistoricalAts(store)).key).toBe(first);
    await expect(currentHistoricalAts(store, { requireCurrent: true })).rejects.toThrow('manifest corrente ATS non attestato');
    store.writes.length = 0;
    const put = vi.spyOn(store, 'putImmutable');
    await expect(publishHistoricalAts(store, fixture([53, 52]))).rejects.toThrow('manifest corrente non valido');
    expect(put).not.toHaveBeenCalled();
    expect(store.writes).toEqual([]);
  });

  it('preserva il puntatore del vincitore se il CAS perde dopo la lettura dello stato', async () => {
    const store = backend();
    await publishHistoricalAts(store, fixture([50, 47]));
    const write = store.write;
    let winningKey: string | null = null;
    store.write = async (...args) => {
      if (args[0] === LATEST) {
        store.write = write;
        const winner = await publishHistoricalAts(store, fixture([52, 51]));
        expect(winner.outcome).toBe('published');
        winningKey = winner.key;
      }
      return write(...args);
    };
    await expect(publishHistoricalAts(store, fixture())).rejects.toMatchObject({ status: 412 });
    expect(winningKey).not.toBeNull();
    expect((await currentHistoricalAts(store)).key).toBe(winningKey);
    expect(store.writes.filter(name => name === LATEST)).toHaveLength(2);
  });
});

describe('pubblicazione dal dry storico attestato', () => {
  const step = 'Read historical aggregates from the pinned receipts';
  const digest = '714170bc695eb2c03df126895b4ec7a054e821f2389c29eb691d37c634f4226e';
  const source = {
    databaseId: 50954218221, attempt: 1, workflowDatabaseId: 463297934,
    headSha: '4d97639011d8946717c102592ff0ef19e2e4efc7', headBranch: 'main',
    url: 'https://github.com/valerielinc-ops/frontaliere-si-o-no/actions/runs/50954218221/attempts/1',
    event: 'workflow_dispatch', status: 'completed', conclusion: 'success',
    jobs: [{ name: 'historical-dry', databaseId: 157300865853, conclusion: 'success',
      steps: [{ name: step, number: 6, conclusion: 'success' }] }],
  };

  function observed() {
    const report = fixture();
    report.collections[1] = { ...report.collections[1], groups: 2, read_shards: 2 };
    return {
      receipt_sha256: digest,
      groups_by_provider_and_collection: {
        'CC-MAIN-2026-47': { 'personio.com': 1, 'refline.ch': 1 },
        'CC-MAIN-2026-51': { 'personio.com': 1, 'refline.ch': 0 },
      },
      report: { ...report, groups: 3, requests: 20, chunk_bytes: 64_394_657,
        total_http_body_bytes: 64_394_957,
        providers: { ...report.providers, 'refline.ch': { groups: 1, rows: 3, matching_http_200: 2, historical_tenants: 1 } } },
    };
  }
  function log(record: ReturnType<typeof observed>) {
    const { groups_by_provider_and_collection, ...rest } = record;
    return 'historical-dry\t' + step + '\t' + new Date().toISOString()
      + ' ' + JSON.stringify({ groups_by_provider_and_collection, ...rest }) + '\n';
  }
  function transport(meta = source, output = log(observed())) {
    return async (args: string[]) => {
      expect(args.slice(0, 7)).toEqual(['run', 'view', '50954218221', '--repo',
        'valerielinc-ops/frontaliere-si-o-no', '--attempt', '1']);
      if (args.includes('--json')) return JSON.stringify(meta);
      expect(args.slice(7)).toEqual(['--job', '157300865853', '--log']);
      return output;
    };
  }
  function checkedBackend() {
    return Object.assign(backend(), { inspectAccess: async () => ({
      bucketPermissions: ['storage.objects.get', 'storage.objects.create', 'storage.objects.delete'],
    }) });
  }

  it('attesta run, ricevuta, manifest e payload, poi rileva il replay', async () => {
    const store = checkedBackend();
    const output = 'historical-dry\t' + step + '\t' + new Date().toISOString() + ' {\n';
    const first = await publishObservedHistoricalAts({
      gh: transport(source, output + log(observed())), openStore: async () => store,
    });
    expect(first).toMatchObject({ result: 'published', runId: source.databaseId, receiptSha256: digest,
      sourceSha: source.headSha, attempt: source.attempt, payloadGeneration: '1' });
    expect(first.payloadSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(store.writes).toHaveLength(3);
    expect(await publishObservedHistoricalAts({ gh: transport(), openStore: async () => store }))
      .toEqual({ ...first, result: 'unchanged' });
    expect(store.writes).toHaveLength(3);
  });

  it('chiude il replay manuale da una coppia superata senza scritture', async () => {
    const store = checkedBackend();
    const { key } = await publishHistoricalAts(store, fixture([52, 51]));
    const { manifest } = await currentHistoricalAts(store);
    const put = vi.spyOn(store, 'putImmutable');
    store.writes.length = 0;
    await expect(publishObservedHistoricalAts({ gh: transport(), openStore: async () => store }))
      .resolves.toMatchObject({ result: 'not-newer', manifest: key, payloadSha256: manifest.sha256,
        payloadGeneration: manifest.payloadGeneration });
    expect(put).not.toHaveBeenCalled();
    expect(store.writes).toEqual([]);
  });

  it.each([
    ['tentativo diverso', { ...source, attempt: 2 }, log(observed())],
    ['repository diverso', { ...source, url: 'https://example.test/actions/runs/50954218221' }, log(observed())],
    ['job diverso', { ...source, jobs: [{ ...source.jobs[0], databaseId: 1 }] }, log(observed())],
    ['step fallito', { ...source, jobs: [{ ...source.jobs[0],
      steps: [{ ...source.jobs[0].steps[0], conclusion: 'failure' }] }] }, log(observed())],
    ['log assente', source, ''],
    ['log doppio', source, log(observed()) + log(observed())],
    ['digest diverso', source, log({ ...observed(), receipt_sha256: '0'.repeat(64) })],
    ['copertura diversa', source, log({ ...observed(), groups_by_provider_and_collection: {
      ...observed().groups_by_provider_and_collection, 'CC-MAIN-2026-51': { 'personio.com': 0, 'refline.ch': 1 },
    } })],
  ])('rifiuta %s prima di aprire GCS', async (_name, meta, output) => {
    const openStore = vi.fn(async () => checkedBackend());
    await expect(publishObservedHistoricalAts({ gh: transport(meta, output), openStore })).rejects.toThrow();
    expect(openStore).not.toHaveBeenCalled();
  });

  it('non scrive quando il preflight GCS non attesta tutti i permessi', async () => {
    const store = checkedBackend();
    store.inspectAccess = async () => ({ bucketPermissions: ['storage.objects.get'] });
    await expect(publishObservedHistoricalAts({ gh: transport(), openStore: async () => store })).rejects.toThrow('permessi GCS');
    expect(store.writes).toEqual([]);
  });

  it('propaga il conflitto CAS senza attestare un puntatore', async () => {
    const store = checkedBackend();
    const write = store.write;
    store.write = async (...args) => {
      if (args[0] === LATEST) throw new Error('CAS conflict');
      return write(...args);
    };
    await expect(publishObservedHistoricalAts({ gh: transport(), openStore: async () => store })).rejects.toThrow('CAS conflict');
    expect(store.objects.has(LATEST)).toBe(false);
  });
});
