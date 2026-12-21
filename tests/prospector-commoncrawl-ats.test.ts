import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  compareSampleOrder, latestCrawls, nextSamplePosition, readParquetMetadata, registryCoverage,
  selectCommonCrawlShards, stratifiedPositions, summarizeRowGroups, warcShards,
} from '../scripts/lib/prospector/sources/commoncrawl-ats.mjs';

const recent = 'CC-MAIN-2026-51';
const prior = 'CC-MAIN-2026-47';
const catalog = [{ id: prior }, { id: recent }, { id: 'CC-MAIN-2025-51' }, { id: recent }];
const path = (crawl: string, subset = 'warc', part = '00000') =>
  `cc-index/table/cc-main/warc/crawl=${crawl}/subset=${subset}/part-${part}-a1.c000.zstd.parquet`;

describe('Common Crawl ATS metadata', () => {
  it('selects the two newest distinct crawl IDs and rejects an incomplete catalog', () => {
    expect(latestCrawls(catalog)).toEqual([recent, prior]);
    expect(() => latestCrawls([{ id: recent }, { id: recent }, { id: 'CC-MAIN-invalid' }])).toThrow();
  });

  it('accepts only the requested warc subset, orders paths, and rejects duplicate and malformed entries', () => {
    expect(warcShards([
      path(prior), path(recent, 'robotstxt'), path(recent, 'warc', '00001'), path(recent),
    ].join('\r\n'), recent)).toEqual([path(recent), path(recent, 'warc', '00001')]);
    expect(() => warcShards([path(recent), path(recent)].join('\n'), recent)).toThrow();
    expect(() => warcShards(path(recent).replace('part-', '../part-'), recent)).toThrow();
    expect(() => warcShards(path(recent, 'robotstxt'), recent)).toThrow();
  });

  it('keeps separately all warc paths in the two manifest responses', async () => {
    const fetched: string[] = [];
    const selected = await selectCommonCrawlShards(AbortSignal.timeout(5000), async (resource: string | URL | Request) => {
      const url = String(resource);
      fetched.push(url);
      if (url.endsWith('/collinfo.json')) return new Response(JSON.stringify(catalog));
      const crawl = url.includes(recent) ? recent : prior;
      return new Response(gzipSync([path(crawl, 'warc', '00001'), path(crawl)].join('\n')));
    });
    expect(fetched).toEqual([
      'https://index.commoncrawl.org/collinfo.json',
      `https://data.commoncrawl.org/crawl-data/${recent}/cc-index-table.paths.gz`,
      `https://data.commoncrawl.org/crawl-data/${prior}/cc-index-table.paths.gz`,
    ]);
    expect(selected.collections.map(({ crawl, paths }: { crawl: string; paths: string[] }) =>
      [crawl, paths])).toEqual([
      [recent, [path(recent), path(recent, 'warc', '00001')]],
      [prior, [path(prior), path(prior, 'warc', '00001')]],
    ]);
  });

  const payload = Buffer.alloc(64, 0x12);
  const header = Buffer.from('PAR1');
  const metadata = Buffer.from([1, 2, 3, 4, 5]);
  const trailer = Buffer.alloc(8);
  trailer.writeUInt32LE(metadata.length);
  header.copy(trailer, 4);
  const file = Buffer.concat([header, payload, metadata, trailer]);
  const collections = [recent, prior].map(crawl => ({ crawl, manifest: 'fixture', paths: [path(crawl)] }));
  const emptyInspection = { report: { overlapByProvider: {} }, envelope: null };
  const providers = registryCoverage({ version: 1, platforms: {
    'refline.ch': { status: 'confirmed', tenantShape: 'shared', hostSamples: ['apply.refline.ch'] },
    'myworkdayjobs.com': { status: 'confirmed', tenantShape: 'subdomain' },
  } });
  const ranges = ['bytes=0-3', 'bytes=73-80', 'bytes=68-72'];
  function rangeFixture(mode: 'ok' | 'wrong-total' | 'truncated' = 'ok') {
    const calls: string[] = [];
    const fetcher = async (_url: string | URL | Request, request?: RequestInit) => {
      if (request?.method === 'HEAD') return new Response(null, { headers: { 'content-length': String(file.length) } });
      const range = new Headers(request?.headers).get('range') ?? '';
      calls.push(range);
      if (!ranges.includes(range)) throw new Error('fixture received request for a data page');
      const [start, end] = range.slice(6).split('-').map(Number);
      const bytes = file.subarray(start, end + (mode === 'truncated' ? 0 : 1));
      return new Response(bytes, {
        status: 206,
        headers: {
          'content-length': String(end - start + 1),
          'content-range': `bytes ${start}-${end}/${file.length + (mode === 'wrong-total' ? 1 : 0)}`,
        },
      });
    };
    return { calls, fetcher };
  }

  it('passes only the original header and metadata footer to the decoder', async () => {
    const { fetcher, calls } = rangeFixture();
    const inspect = async (bytes: Buffer) => {
      expect(bytes).toEqual(Buffer.concat([header, metadata, trailer]));
      return emptyInspection;
    };
    const result = await readParquetMetadata(collections, { providers, signal: AbortSignal.timeout(5000), fetcher, inspect, limit: 34 });
    expect(calls).toEqual([...ranges, ...ranges]);
    expect(result.metadataRange).toEqual({ requestedBytes: 34, requests: 8 });
    expect(result.observedDataRangeBytes).toBe(0);
  });

  it('stops at the cumulative metadata limit before getting the second footer', async () => {
    const { fetcher, calls } = rangeFixture();
    await expect(readParquetMetadata(collections, { providers, signal: AbortSignal.timeout(5000), fetcher, limit: 33, inspect: async () => emptyInspection }))
      .rejects.toThrow('oltre budget');
    expect(calls).toEqual([...ranges, ...ranges.slice(0, 2)]);
  });

  it.each(['wrong-total', 'truncated'] as const)('rejects an incomplete Range response (%s)', async (mode) => {
    const { fetcher } = rangeFixture(mode);
    await expect(readParquetMetadata(collections, { providers, signal: AbortSignal.timeout(5000), fetcher, limit: 34, inspect: async () => emptyInspection }))
      .rejects.toThrow('Range');
  });

  it('estimates selected columns and conservatively includes legacy-only, malformed and inexact groups', () => {
    const schema = [{ name: 'url_surtkey', type: 'BYTE_ARRAY', duckdb_type: 'VARCHAR' }];
    const group = (min: string | null, max: string, flags = {}) => ({
      min, max, compressed_bytes: 100, projected_bytes: 20, projected_columns: 3, ...flags,
    });
    const { report, envelope } = summarizeRowGroups(schema, [
      group('ch,refline,apply)/a', 'ch,refline,apply)/b', {
        min_exact: true, max_exact: true, legacy_min: 'ch,refline,apply)/a', legacy_max: 'ch,refline,apply)/b',
      }),
      group('ch,refline,other)/a', 'ch,refline,other)/b'),
      group(null, 'ch,z)/', { legacy_min: 'ch,a)/', legacy_max: 'ch,z)/' }),
      group('ch,a)/', 'ch,b)/', { max_exact: false }),
      group('ch,a)/', 'ch,b)/', { projected_columns: 2, projected_bytes: 12 }),
      group('ch,zz)/', 'ch,aa)/'),
      group('ch,g)/', 'ch,h)/', { legacy_min: 'ch,g)/', legacy_max: 'ch,j)/' }),
    ], providers);
    expect(report).toMatchObject({
      groups: 7, overlapping: 1, excluded: 1, unknown: 5, projectionUnknown: 1,
      compressedBytes: { sampledAllColumns: 700, sampledProjectedColumns: 220,
        retainedAllColumns: 600, retainedProjectedColumns: 200 },
      statistics: { modern: 5, legacy: 3, legacyOnly: 1, agree: 1, differ: 1,
        exact: 1, inexact: 1, exactnessMissing: 3 },
      overlapByProvider: { 'refline.ch': 1, 'myworkdayjobs.com': 0 },
    });
    expect(envelope).toBeNull();
    expect(JSON.stringify(report)).not.toContain('ch,refline,apply)');
  });

  it('samples quantiles, then prefers a measured gap with an uncovered provider', () => {
    const envelope = (lower: string, upper: string) => ({ lower: Buffer.from(lower), upper: Buffer.from(upper) });
    expect(stratifiedPositions(300)).toEqual([0, 60, 120, 179, 239, 299]);
    expect(stratifiedPositions(3)).toEqual([0, 1, 2]);
    const samples = [
      { position: 0, envelope: envelope('ch,a)/', 'ch,b)/') },
      { position: 50, envelope: envelope('ch,g)/', 'ch,h)/') },
      { position: 80, envelope: envelope('ch,w)/', 'ch,x)/') },
    ];
    expect(nextSamplePosition(samples, providers)).toBe(65);
    expect(nextSamplePosition(samples, [])).toBe(25);
    expect(nextSamplePosition(samples.map((sample, index) => ({ ...sample, position: index })), providers)).toBeUndefined();
    expect(compareSampleOrder([samples[1].envelope, samples[0].envelope, null]))
      .toEqual({ orderedNonoverlap: 0, overlapOrReverse: 1, unknown: 1 });
  });
});
