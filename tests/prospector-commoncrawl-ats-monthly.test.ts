import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import type { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import {
  dryMonthlyHistoricalAts, historicalReadStore, publishScheduledHistoricalAts, readMonthlyAtsSlice,
} from '../scripts/prospect-dry-monthly-commoncrawl-ats.mjs';
import { planMonthlyHistoricalAts } from '../scripts/lib/prospector/sources/commoncrawl-ats-monthly.mjs';
import { currentHistoricalAts, publishHistoricalAts } from '../scripts/lib/prospector/sources/commoncrawl-ats-publication.mjs';

import { runMonthlyAtsLocator } from '../scripts/prospect-refresh-commoncrawl-ats.mjs';
import { summarizeRowGroups } from '../scripts/lib/prospector/sources/commoncrawl-ats.mjs';

const current = 'CC-MAIN-2026-51';
const older = 'CC-MAIN-2026-47';
const earliest = 'CC-MAIN-2026-44';
const personio = 'personio.com';
const refline = 'refline.ch';
const digest = 'a'.repeat(64);
const MiB = 1024 ** 2;

const catalog = [earliest, current, older, current].map(id => ({ id }));
const usage = { shards: 600, requests: 1803, bytes: 18 * MiB };
const absent = { generation: '0', key: null, manifest: null };
const published = (first: string, second: string) => ({
  generation: '7', key: 'verified-pointer-target',
  manifest: { collections: [first, second].map(crawl => ({ crawl, manifest_sha256: digest })) },
});

function group(provider: string, part: number, bytes = 20 * MiB) {
  return {
    provider, filename: 'part-' + String(part).padStart(5, '0') + '-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.c000.zstd.parquet',
    etag: '"cafe-10"', size: 100 * MiB, chunk_bytes: bytes, ordinal: 0,
  };
}

function receipt(crawl: string, ...locators: ReturnType<typeof group>[]) {
  return { crawl, manifest_sha256: digest, shard_count: 300, columns: ['url', 'url_host_name', 'fetch_status'], locators };
}

function setup(receipts = [receipt(current, group(personio, 1)), receipt(older, group(refline, 2))]) {
  return {
    readCatalog: vi.fn(async () => catalog),
    readPublication: vi.fn<() => Promise<unknown>>(async () => absent),
    locate: vi.fn(async () => ({ receipts, usage })),
  };
}

describe('pianificatore storico ATS mensile', () => {
  it.each([
    [published(older, current), 'unchanged'],
    [published('CC-MAIN-2027-04', current), 'older'],
  ])('salta le coppie già pubblicate prima del locator', async (state, outcome) => {
    const deps = setup();
    deps.readPublication.mockResolvedValue(state);
    await expect(planMonthlyHistoricalAts(deps)).resolves.toEqual({ outcome, crawls: [current, older] });
    expect(deps.locate).not.toHaveBeenCalled();
  });

  it('distingue lo stato non verificabile da un archivio mai inizializzato', async () => {
    const deps = setup();
    deps.readPublication.mockResolvedValue({ ...absent, generation: '7' });
    await expect(planMonthlyHistoricalAts(deps)).rejects.toThrow('non attestato');
    const sourceError = new Error('manifest corrotto');
    deps.readPublication.mockRejectedValue(sourceError);
    await expect(planMonthlyHistoricalAts(deps)).rejects.toBe(sourceError);
    expect(deps.locate).not.toHaveBeenCalled();
  });

  it('riproduce la scelta dei tre gruppi in qualunque ordine e passa i cap cumulativi', async () => {
    const newest = receipt(current, group(refline, 2, 20_407_691), group(personio, 1, 20_767_527));
    const previous = receipt(older, group(personio, 3, 23_231_491), group(refline, 4, 20_395_639));
    const deps = setup([newest, previous]);
    const result = await planMonthlyHistoricalAts(deps);
    expect(deps.locate).toHaveBeenCalledExactlyOnceWith(
      [current, older], { shards: 600, requests: 2000, bytes: 32 * MiB },
    );
    expect(result).toMatchObject({
      outcome: 'ready', metadata: usage,
      slice: { projectedBytes: 61_570_857, reservedBytes: 2 * 128 * 1024 + 3 * (512 * 1024 + 12), maxBytes: 64 * MiB },
    });
    if (result.outcome !== 'ready' || !result.receipt) throw new Error('receipt missing');
    expect(result.receipt.receipts.map(item => item.locators.map(locator => locator.provider)))
      .toEqual([[personio, refline], [refline]]);
    deps.readCatalog.mockResolvedValue([...catalog].reverse());
    deps.locate.mockResolvedValue({
      receipts: [previous, newest].map(item => ({ ...item, locators: [...item.locators].reverse() })), usage,
    });
    expect(await planMonthlyHistoricalAts(deps)).toEqual(result);
  });

  it('preferisce i provider distinti e risolve una collisione sul gruppo fisico', async () => {
    const shared = group(personio, 1, MiB);
    const alternate = group(personio, 2, 2 * MiB);
    const result = await planMonthlyHistoricalAts(setup([
      receipt(current, shared, { ...shared, provider: refline }, alternate),
      receipt(older, group(personio, 3, MiB)),
    ]));
    if (result.outcome !== 'ready' || !result.receipt) throw new Error('receipt missing');
    expect(result.receipt.receipts[0].locators).toEqual([alternate, { ...shared, provider: refline }]);
  });

  it.each([
    [receipt(older)],
    [receipt(older, group(refline, 2, 50 * MiB))],
    [receipt(older, group(refline, 2, 44 * MiB - 1))],
  ])('segnala la mancata copertura separatamente dalle ricevute invalide', async previous => {
    await expect(planMonthlyHistoricalAts(setup([receipt(current, group(personio, 1)), previous])))
      .resolves.toEqual({ outcome: 'no-coverage', crawls: [current, older], metadata: usage });
  });

  it.each([{ requests: 2001 }, { bytes: 32 * MiB + 1 }, { shards: 599 }])('blocca contatori del locator discordanti', async excess => {
    const deps = setup();
    const located = await deps.locate();
    deps.locate.mockResolvedValue({ ...located, usage: { ...usage, ...excess } });
    await expect(planMonthlyHistoricalAts(deps)).rejects.toThrow(/budget|Contatori/u);
  });

  it('rifiuta ETag deboli, gruppi duplicati e versioni discordanti', async () => {
    const valid = group(personio, 1);
    const previous = receipt(older, group(refline, 2));
    for (const locators of [[{ ...valid, etag: 'W/"cafe"' }], [valid, valid],
      [valid, { ...valid, ordinal: 1, etag: '"dead"' }]]) {
      await expect(planMonthlyHistoricalAts(setup([receipt(current, ...locators), previous])))
        .rejects.toThrow(/Gruppo|Versioni/u);
    }
  });
});


describe('locator mensile ATS con trasporto simulato', () => {
  function transportFixture({ changed = false, shards = 1, unknown = false, encoding = 'Identity', coverage = true } = {}) {
    const head = Buffer.from('PAR1');
    const footer = Buffer.from([1, 2, 3, 4, 5]);
    const trailer = Buffer.alloc(8);
    trailer.writeUInt32LE(footer.length);
    head.copy(trailer, 4);
    const parquet = Buffer.concat([head, Buffer.alloc(64), footer, trailer]);
    const manifest = (crawl: string) => gzipSync(Array.from({ length: crawl === older ? shards : 1 }, (_, part) =>
      `cc-index/table/cc-main/warc/crawl=${crawl}/subset=warc/${group(personio, part).filename}`
    ).join('\n'));
    const catalogBytes = Buffer.from(JSON.stringify(catalog));
    const bufferFor = (path: string) => path.includes(current) ? manifest(current) : manifest(older);
    const calls: Array<{ url: string; range: string | null }> = [];
    const fetcher = async (resource: string | URL | Request, options?: RequestInit) => {
      const url = String(resource);
      const headers = new Headers(options?.headers);
      const range = headers.get('range');
      calls.push({ url, range });
      expect(options?.redirect).toBe('error');
      expect(headers.get('accept-encoding')).toBe('identity');
      if (url.endsWith('/collinfo.json')) return new Response(catalogBytes, { headers: { 'content-encoding': encoding } });
      if (url.endsWith('.gz')) return new Response(bufferFor(url), { headers: { 'content-encoding': encoding } });
      if (!range) throw new Error('Range atteso');
      const [start, end] = range === 'bytes=-8' ? [73, 80] : range.slice(6).split('-').map(Number);
      if (range !== 'bytes=-8') expect(headers.get('if-match')).toBe('"cafe-10"');
      return new Response(parquet.subarray(start, end + 1), { status: 206, headers: {
        'content-range': `bytes ${start}-${end}/${parquet.length}`,
        'content-length': String(end - start + 1),
        etag: changed && url.includes(older) && range === 'bytes=0-3' ? '"changed"' : '"cafe-10"',
      } });
    };
    const decode = async (file: string, _signal: AbortSignal,
      providers: ReturnType<typeof import('../scripts/lib/prospector/sources/commoncrawl-ats.mjs').registryCoverage>,
      locate: boolean) => {
      expect(await readFile(file)).toEqual(Buffer.concat([head, footer, trailer]));
      const bound = coverage ? 'com,personio,test)/' : 'org,unrelated,test)/';
      return summarizeRowGroups([{name: 'url_surtkey', type: 'BYTE_ARRAY', duckdb_type: 'VARCHAR'}], [{
        row_group_id: 0, min: bound, max: bound, min_exact: !unknown, max_exact: true,
        compressed_bytes: 30, projected_bytes: 20, projected_columns: 3,
      }], providers, locate);
    };
    const deps = { decode, fetcher, intervalMs: 0,
      registry: { version: 1, platforms: {
        [personio]: {status: 'confirmed', tenantShape: 'subdomain'},
        [refline]: {status: 'confirmed', tenantShape: 'shared', hostSamples: ['apply.refline.ch']},
      } },
      readPublication: async () => absent,
    };
    const inventoryBytes = catalogBytes.length + manifest(current).length + manifest(older).length;
    return { deps, calls, manifest, inventoryBytes };
  }

  it.each([
    [published(older, current), 'unchanged'],
    [published('CC-MAIN-2027-04', current), 'older'],
  ])('legge solo il catalogo per la coppia %j', async (state, outcome) => {
    const { deps, calls } = transportFixture();
    const result = await runMonthlyAtsLocator({ ...deps, readPublication: async () => state });
    expect(result.outcome).toBe(outcome);
    expect(calls).toEqual([{ url: 'https://index.commoncrawl.org/collinfo.json', range: null }]);
  });

  it('fissa la coppia, conta tutti i GET e restituisce ricevute con manifest ed ETag', async () => {
    const { deps, calls, manifest, inventoryBytes } = transportFixture();
    const result = await runMonthlyAtsLocator(deps);
    expect(calls.filter(({ url }) => url.endsWith('/collinfo.json'))).toHaveLength(1);
    expect(calls.filter(({ range }) => range)).toHaveLength(6);
    expect(result).toMatchObject({ outcome: 'ready', crawls: [current, older],
      metadata: { shards: 2, requests: 9, bytes: inventoryBytes + 34 },
      receipt: { receipts: [current, older].map(crawl => ({
        crawl, manifest_sha256: createHash('sha256').update(manifest(crawl)).digest('hex'),
        shard_count: 1, locators: [group(personio, 0, 20)].map(item => ({ ...item, size: 81 })),
      })) },
    });
  });

  it('rifiuta gli shard eccedenti nella seconda raccolta prima dei footer', async () => {
    const { deps, calls } = transportFixture({ shards: 301 });
    await expect(runMonthlyAtsLocator(deps)).rejects.toThrow('manifest-shard-cap');
    expect(calls).toHaveLength(3);
  });

  it('rifiuta un ETag mutato nella seconda raccolta', async () => {
    const { deps, calls } = transportFixture({ changed: true });
    await expect(runMonthlyAtsLocator(deps)).rejects.toThrow('etag-missing-or-changed');
    expect(calls).toHaveLength(8);
  });

  it('rifiuta un footer senza copertura attestabile', async () => {
    const { deps, calls } = transportFixture({ unknown: true });
    await expect(runMonthlyAtsLocator(deps)).rejects.toThrow('locator-footer-coverage-incomplete');
    expect(calls).toHaveLength(6);
  });

  it('si ferma nella seconda raccolta al limite di richieste cumulativo', async () => {
    const { deps, calls } = transportFixture();
    await expect(runMonthlyAtsLocator({ ...deps, caps: { shards: 600, requests: 7, bytes: 32 * MiB } }))
      .rejects.toThrow('metadata-request-cap');
    expect(calls).toHaveLength(7);
  });

  it('riserva i byte dei Range tenendo conto di catalogo e manifest', async () => {
    const { deps, calls, inventoryBytes } = transportFixture();
    await expect(runMonthlyAtsLocator({ ...deps, caps: { shards: 600, requests: 2000, bytes: inventoryBytes + 32 } }))
      .rejects.toThrow('metadata-byte-cap');
    expect(calls).toHaveLength(7);
  });

  it('rifiuta codifiche diverse da Identity prima di leggere i manifest', async () => {
    const { deps, calls } = transportFixture({ encoding: 'gzip' });
    await expect(runMonthlyAtsLocator(deps)).rejects.toThrow('inventory-response-invalid');
    expect(calls).toHaveLength(1);
  });

  it('nel dry invariato misura un GET catalogo e nessuna chiamata al reader', async () => {
    const { deps, calls } = transportFixture();
    const readSlice = vi.fn();
    const result = await dryMonthlyHistoricalAts({ ...deps, readSlice,
      readPublication: async () => published(older, current) });
    expect(result).toMatchObject({ outcome: 'unchanged',
      requests: { catalog: 1, locatorManifest: 0, locatorRange: 0, reader: 0 } });
    expect(calls).toHaveLength(1);
    expect(readSlice).not.toHaveBeenCalled();
  });

  it('invia al reader la ricevuta, il digest e la coppia verificati con ambiente ristretto', async () => {
    const { deps } = transportFixture();
    const execute = vi.fn((file, args, options, callback) => {
      expect(file).toBe('python3');
      expect(args.slice(2)).toEqual(['--expected-crawls', current, older]);
      expect(Object.keys(options.env).sort()).toEqual(['PATH', 'RECEIPT_SHA256']);
      const stdin = Object.assign(new EventEmitter(), {
        end(payload: Buffer) {
          const receipt = JSON.parse(payload.toString());
          expect(receipt.receipts.map((row: { crawl: string }) => row.crawl)).toEqual([current, older]);
          expect(createHash('sha256').update(payload).digest('hex')).toBe(options.env.RECEIPT_SHA256);
          callback(null, JSON.stringify({ receipt_sha256: options.env.RECEIPT_SHA256, report: { requests: 14 } }));
        },
      });
      return { stdin };
    });
    const readSlice = (plan: Parameters<typeof readMonthlyAtsSlice>[0]) =>
      readMonthlyAtsSlice(plan, execute as unknown as typeof execFile);
    expect(await dryMonthlyHistoricalAts({ ...deps, readSlice })).toMatchObject({ outcome: 'ready',
      requests: { catalog: 1, locatorManifest: 2, locatorRange: 6, reader: 14 } });
    expect(execute).toHaveBeenCalledOnce();
  });

  it('espone solo letture GCS storiche con il token read-only', async () => {
    const accessToken = vi.fn(async () => 'fixture-token');
    const read = vi.fn(async () => null);
    const write = vi.fn();
    const credentials = {};
    const store = await historicalReadStore(credentials, {
      accessToken, storage: () => ({ read, write }) as unknown as ReturnType<typeof import('../scripts/prospect-refresh-overture.mjs').googleStorage>,
    });
    expect(accessToken).toHaveBeenCalledWith(credentials, 'https://www.googleapis.com/auth/devstorage.read_only');
    expect(Object.keys(store)).toEqual(['read']);
    expect(() => store.read('other/pointer')).toThrow('prefisso');
    const pointer = 'prospector/commoncrawl-ats/historical/latest.json';
    await store.read(pointer, 1024);
    expect(read).toHaveBeenCalledExactlyOnceWith(pointer, 1024);
    expect(write).not.toHaveBeenCalled();
  });

  const pointer = 'prospector/commoncrawl-ats/historical/latest.json';
  const readOnly = 'https://www.googleapis.com/auth/devstorage.read_only';
  const readWrite = 'https://www.googleapis.com/auth/devstorage.read_write';

  function scheduledFixture(config = {}) {
    const { deps, calls, inventoryBytes } = transportFixture(config);
    const objects = new Map<string, { generation: string; bytes: Buffer<ArrayBuffer> }>();
    const grantedAccess = {
      bucketPermissions: ['storage.objects.get', 'storage.objects.create', 'storage.objects.delete'],
      permissionProbe: null, retentionSeconds: null, softDeleteSeconds: null, hasLifecycle: false, retentionProbe: null,
    };
    let generation = 0;
    const store = {
      read: vi.fn(async (key: string, limit: number, pinned?: string) => {
        const object = objects.get(key);
        if (!object || (pinned && pinned !== object.generation)) return null;
        if (object.bytes.length > limit) throw new Error('read limit');
        return object;
      }),
      write: vi.fn(async (key: string, bytes: Buffer, _type: string, expected: string) => {
        if ((objects.get(key)?.generation ?? '0') !== expected) throw new Error('CAS conflict');
        const next = String(++generation);
        objects.set(key, { generation: next, bytes: Buffer.from(bytes) });
        return next;
      }),
      putImmutable: vi.fn((key: string, bytes: Buffer, type: string) => store.write(key, bytes, type, '0')),
      inspectAccess: vi.fn(async () => grantedAccess),
    };
    const credentials = { client_email: 'fixture@example.test', private_key: 'fixture-key' };
    const accessToken = vi.fn(async (_credentials, scope: string) => scope);
    const requireWriteScope = async () => { throw new Error('fixture: write scope required'); };
    const storage = vi.fn((token: string) => {
      if (token === readOnly) return {
        read: store.read, write: requireWriteScope, putImmutable: requireWriteScope, inspectAccess: requireWriteScope,
      };
      expect(token).toBe(readWrite);
      return store;
    });
    return { options: { ...deps, credentials, accessToken, storage }, calls, store, objects, inventoryBytes, grantedAccess };
  }

  function reportFor(collections: Array<{ crawl: string; manifest_sha256: string; inventory_shards: number;
    read_shards: number; groups: number }>, chunkBytes = 40) {
    return {
      version: 1, mode: 'historical-census', partial: true,
      projected_columns: ['url', 'url_host_name', 'fetch_status'],
      collections,
      groups: 2, requests: 14, max_requests: 26, max_bytes: 64 * MiB,
      manifest_bytes: 100, metadata_range_bytes: 200, chunk_bytes: chunkBytes, total_http_body_bytes: 300 + chunkBytes,
      providers: { [personio]: { groups: 2, rows: 4, matching_http_200: 2, historical_tenants: 1 } },
      live_verified: 0,
    };
  }

  function seededReport(crawls = [older, earliest]) {
    return reportFor(crawls.map(crawl => ({
      crawl, manifest_sha256: digest, inventory_shards: 1, read_shards: 1, groups: 1,
    })));
  }

  function scheduledObservation(plan: Parameters<typeof readMonthlyAtsSlice>[0]) {
    const coverage = Object.fromEntries(plan.crawls.map(crawl => [crawl, { [personio]: 1 }]));
    const collections = (plan.receipt.receipts as Array<ReturnType<typeof receipt>>).map(row => ({
      crawl: row.crawl, manifest_sha256: row.manifest_sha256,
      inventory_shards: row.shard_count, read_shards: 1, groups: 1,
    }));
    const checksum = createHash('sha256').update(JSON.stringify(plan.receipt)).digest('hex');
    return { receipt_sha256: checksum, groups_by_provider_and_collection: coverage, report: reportFor(collections) };
  }

  it.each([
    ['unchanged', [current, older]],
    ['older', ['CC-MAIN-2027-04', current]],
  ])('chiude il cron %s con un GET catalogo e il solo scope read-only', async (outcome, crawls) => {
    const { options, calls, store } = scheduledFixture();
    await publishHistoricalAts(store, seededReport(crawls));
    store.write.mockClear();
    const readSlice = vi.fn();
    const result = await publishScheduledHistoricalAts({ ...options, readSlice });
    expect(result).toMatchObject({ outcome, requests: { catalog: 1, locatorManifest: 0, locatorRange: 0, reader: 0 } });
    expect(options.accessToken).toHaveBeenCalledExactlyOnceWith(options.credentials, readOnly);
    expect(calls).toHaveLength(1);
    expect(readSlice).not.toHaveBeenCalled();
    expect(store.inspectAccess).not.toHaveBeenCalled();
    expect(store.write).not.toHaveBeenCalled();
  });

  it('preserva il puntatore senza copertura sufficiente e senza scope di scrittura', async () => {
    const { options, store, inventoryBytes } = scheduledFixture({ coverage: false });
    const prior = await publishHistoricalAts(store, seededReport());
    store.write.mockClear();
    const readSlice = vi.fn();
    const result = await publishScheduledHistoricalAts({ ...options, readSlice });
    expect(result).toMatchObject({ outcome: 'no-coverage',
      metadata: { shards: 2, requests: 9, bytes: inventoryBytes + 34 },
      requests: { catalog: 1, locatorManifest: 2, locatorRange: 6, reader: 0 } });
    expect(options.accessToken).toHaveBeenCalledExactlyOnceWith(options.credentials, readOnly);
    expect(readSlice).not.toHaveBeenCalled();
    expect(store.write).not.toHaveBeenCalled();
    expect((await currentHistoricalAts(store)).key).toBe(prior.key);
  });

  it('richiede uno stato corrente attestabile prima del catalogo e dello scope di scrittura', async () => {
    const { options, calls, store, objects } = scheduledFixture();
    await expect(publishScheduledHistoricalAts(options)).rejects.toThrow('Puntatore storico ATS corrente assente');
    await publishHistoricalAts(store, seededReport([earliest, 'CC-MAIN-2026-40']));
    const latest = await publishHistoricalAts(store, seededReport());
    objects.get(latest.key!)!.bytes[0] ^= 1;
    options.accessToken.mockClear();
    store.write.mockClear();
    await expect(publishScheduledHistoricalAts(options)).rejects.toThrow('manifest corrente ATS non attestato');
    expect(options.accessToken).toHaveBeenCalledExactlyOnceWith(options.credentials, readOnly);
    expect(calls).toEqual([]);
    expect(store.write).not.toHaveBeenCalled();
  });

  it('riconcilia ricevuta, report e quote prima di scrivere e attesta la generazione pubblicata', async () => {
    const { options, store } = scheduledFixture();
    await publishHistoricalAts(store, seededReport());
    store.write.mockClear();
    const readSlice = vi.fn(async plan => {
      expect(options.accessToken).toHaveBeenCalledExactlyOnceWith(options.credentials, readOnly);
      return scheduledObservation(plan);
    });
    const result = await publishScheduledHistoricalAts({ ...options, readSlice });
    expect(result).toMatchObject({ outcome: 'published', crawls: [current, older],
      metadata: { shards: 2, requests: 9 },
      requests: { catalog: 1, locatorManifest: 2, locatorRange: 6, reader: 14 },
      receipt_sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      report: { max_bytes: 64 * MiB, max_requests: 26, groups: 2, chunk_bytes: 40, live_verified: 0 },
    });
    expect(result).not.toHaveProperty('receipt');
    expect(options.accessToken.mock.calls).toEqual([[options.credentials, readOnly], [options.credentials, readWrite]]);
    expect(store.inspectAccess).toHaveBeenCalledOnce();
    expect(store.write).toHaveBeenCalledTimes(3);
    expect(store.write.mock.calls.every(([key]) => key.startsWith('prospector/commoncrawl-ats/historical/'))).toBe(true);
    const { manifest, key } = await currentHistoricalAts(store, { requireCurrent: true });
    expect(result).toMatchObject({ publication: { manifest: key, payloadGeneration: manifest.payloadGeneration,
      payloadSha256: manifest.sha256 } });
  });

  it.each([
    ['digest', (observed: ReturnType<typeof scheduledObservation>) => ({ ...observed, receipt_sha256: digest })],
    ['copertura', (observed: ReturnType<typeof scheduledObservation>) => ({
      ...observed, groups_by_provider_and_collection: { [current]: { [personio]: 2 } },
    })],
    ['raccolta', (observed: ReturnType<typeof scheduledObservation>) => ({
      ...observed, report: { ...observed.report, collections: seededReport().collections },
    })],
    ['byte proiettati', (observed: ReturnType<typeof scheduledObservation>) => ({
      ...observed, report: { ...observed.report, chunk_bytes: 41, total_http_body_bytes: 341 },
    })],
    ['cap richieste', (observed: ReturnType<typeof scheduledObservation>) => ({
      ...observed, report: { ...observed.report, requests: 27 },
    })],
    ['schema del report', (observed: ReturnType<typeof scheduledObservation>) => ({
      ...observed, report: { ...observed.report, tenant: 'fixture-segreta' },
    })],
  ] as const)('rifiuta la discordanza %s prima dello scope di scrittura', async (_case, mutate) => {
    const { options, store } = scheduledFixture();
    await publishHistoricalAts(store, seededReport());
    store.write.mockClear();
    await expect(publishScheduledHistoricalAts({
      ...options, readSlice: async plan => mutate(scheduledObservation(plan)),
    })).rejects.toThrow(/ATS|Common Crawl/u);
    expect(options.accessToken).toHaveBeenCalledExactlyOnceWith(options.credentials, readOnly);
    expect(store.inspectAccess).not.toHaveBeenCalled();
    expect(store.write).not.toHaveBeenCalled();
  });

  it('richiede tutti i permessi attestati prima della prima scrittura', async () => {
    const { options, store, grantedAccess } = scheduledFixture();
    await publishHistoricalAts(store, seededReport());
    store.inspectAccess.mockResolvedValueOnce({
      ...grantedAccess, bucketPermissions: ['storage.objects.get', 'storage.objects.create'],
    });
    store.write.mockClear();
    await expect(publishScheduledHistoricalAts({ ...options, readSlice: async plan => scheduledObservation(plan) }))
      .rejects.toThrow('Permessi GCS');
    expect(store.write).not.toHaveBeenCalled();
  });

  it('conserva l’avanzamento concorrente osservato dal publisher dopo la lettura', async () => {
    const { options, store } = scheduledFixture();
    await publishHistoricalAts(store, seededReport());
    let winner: string | null = null;
    const result = await publishScheduledHistoricalAts({ ...options, readSlice: async plan => {
      winner = (await publishHistoricalAts(store, seededReport(['CC-MAIN-2027-04', current]))).key;
      store.write.mockClear();
      return scheduledObservation(plan);
    } });
    expect(winner).not.toBeNull();
    expect(result).toMatchObject({ outcome: 'not-newer', publication: { manifest: winner } });
    expect(store.write).not.toHaveBeenCalled();
  });

  it('arresta il publish se il puntatore scompare fra le due fasi', async () => {
    const { options, store, objects } = scheduledFixture();
    await publishHistoricalAts(store, seededReport());
    store.write.mockClear();
    await expect(publishScheduledHistoricalAts({ ...options, readSlice: async plan => {
      objects.delete(pointer);
      return scheduledObservation(plan);
    } })).rejects.toThrow('Puntatore storico ATS corrente assente');
    expect(store.write).not.toHaveBeenCalled();
  });

});

it('mantiene i percorsi manuali e vincola il nuovo job al solo cron del sito su main', async () => {
  const workflow = parse(await readFile(
    new URL('../.github/workflows/prospector-commoncrawl-ats-census.yml', import.meta.url), 'utf8',
  ));
  expect(workflow.on.schedule).toEqual([{ cron: '37 1 28 * *' }]);
  expect(workflow.on.workflow_dispatch.inputs.mode).toMatchObject({
    default: 'dry', options: ['dry', 'publish-observed', 'dry-monthly'],
  });
  expect(workflow.concurrency).toEqual({ group: 'prospector-commoncrawl-ats', 'cancel-in-progress': false });
  const dry = workflow.jobs['historical-dry'];
  const manual = workflow.jobs['historical-monthly-dry'];
  const scheduled = workflow.jobs['historical-monthly-scheduled'];
  for (const manualJob of [dry, manual, workflow.jobs['publish-observed']]) {
    expect(manualJob.if).toContain("github.event_name == 'workflow_dispatch'");
  }
  expect(dry.steps).toHaveLength(5);
  expect(dry.steps.at(-1).name).toBe('Read historical aggregates from the pinned receipts');
  expect(scheduled.if).toBe("github.event_name == 'schedule' && github.repository == 'valerielinc-ops/frontaliere-si-o-no' && github.ref == 'refs/heads/main'");
  expect(scheduled['timeout-minutes']).toBe(38);
  expect(scheduled.steps.slice(0, -1)).toEqual(manual.steps.slice(0, -1));
  expect(scheduled.steps.at(-1).run).toBe(manual.steps.at(-1).run);
});
