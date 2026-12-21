import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  latestCrawls, readParquetMetadata, selectCommonCrawlShards, summarizeRowGroups, warcShards,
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

  it('selects exactly one shard from each of the two actual manifest responses', async () => {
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
    expect(selected.shards.map(({ crawl, shard, warcShardCount }: {
      crawl: string; shard: string; warcShardCount: number;
    }) => [crawl, shard, warcShardCount])).toEqual([[recent, path(recent), 2], [prior, path(prior), 2]]);
  });

  const payload = Buffer.alloc(64, 0x12);
  const header = Buffer.from('PAR1');
  const metadata = Buffer.from([1, 2, 3, 4, 5]);
  const trailer = Buffer.alloc(8);
  trailer.writeUInt32LE(metadata.length);
  header.copy(trailer, 4);
  const file = Buffer.concat([header, payload, metadata, trailer]);
  const urls = [{ url: 'https://example.test/first' }, { url: 'https://example.test/second' }];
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
      return {};
    };
    const result = await readParquetMetadata(urls, { signal: AbortSignal.timeout(5000), fetcher, inspect, limit: 34 });
    expect(calls).toEqual([...ranges, ...ranges]);
    expect(result.metadataRange).toEqual({ requestedBytes: 34, requests: 8 });
    expect(result.observedDataRangeBytes).toBe(0);
  });

  it('stops at the cumulative metadata limit before getting the second footer', async () => {
    const { fetcher, calls } = rangeFixture();
    await expect(readParquetMetadata(urls, { signal: AbortSignal.timeout(5000), fetcher, limit: 33, inspect: async () => ({}) }))
      .rejects.toThrow('oltre budget');
    expect(calls).toEqual([...ranges, ...ranges.slice(0, 2)]);
  });

  it.each(['wrong-total', 'truncated'] as const)('rejects an incomplete Range response (%s)', async (mode) => {
    const { fetcher } = rangeFixture(mode);
    await expect(readParquetMetadata(urls, { signal: AbortSignal.timeout(5000), fetcher, inspect: async () => ({}) }))
      .rejects.toThrow('Range');
  });

  it('estimates exclusion without logging statistics and retains groups with unusable statistics', () => {
    const schema = [{ name: 'url_surtkey', type: 'BYTE_ARRAY', duckdb_type: 'VARCHAR' }];
    const group = (min: string | null, max: string, compressed_bytes: number, max_exact = true) =>
      ({ min, max, compressed_bytes, max_exact });
    const result = summarizeRowGroups(schema, [
      group('ch,refline)/', 'ch,refline)/job', 10),
      group('ch,refline,apply)/a', 'ch,refline,apply)/b', 11),
      group('ch,refline-other)/', 'ch,refline-other)/job', 12),
      group(null, 'ch,zz)/', 13),
      group('ch,a)/', 'ch,aa)/', 14, false),
      group('ch,zz)/', 'ch,aa)/', 15),
    ]);
    expect(result).toEqual({
      schema, groups: 6, overlapping: 2, excluded: 1, unknown: 3, estimatedRetainedCompressedBytes: 63,
    });
    expect(() => summarizeRowGroups([], [group('a', 'b', 1)])).toThrow('Schema');
  });
});
