import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  LOCATOR_EXPECTED_BYTES, compareSampleOrder, latestCrawls, nextSamplePosition, readParquetMetadata, registryCoverage,
  runFullMetadata, selectCommonCrawlShards, stratifiedPositions, summarizeRowGroups, warcShards,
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

  const fullRanges = ['bytes=-8', 'bytes=0-3', 'bytes=68-72'];
  function fullFixture(mode = 'ok') {
    const calls: Array<{ range: string | null; match: string | null }> = [];
    const fetcher = async (resource: string | URL | Request, request?: RequestInit) => {
      const url = String(resource);
      const headers = new Headers(request?.headers);
      expect(headers.get('user-agent')).toMatch(/FrontalieriTicino/);
      const range = headers.get('range');
      calls.push({ range, match: headers.get('if-match') });
      if (url.endsWith('/collinfo.json')) return new Response(JSON.stringify(catalog));
      if (url.endsWith('.gz')) {
        const crawl = url.includes(recent) ? recent : prior;
        const count = mode === 'too-many' && crawl === recent ? 600 : 1;
        return new Response(gzipSync(Array.from({ length: count }, (_, n) =>
          path(crawl, 'warc', String(n).padStart(5, '0'))).join('\n')));
      }
      if (mode === 'quota' && range === 'bytes=-8' && url.includes(prior)) return new Response(null, { status: 429 });
      if (mode === 'http-200') return new Response(file);
      expect(range).toBeTruthy();
      const [start, end] = range === 'bytes=-8' ? [73, 80] : range!.slice(6).split('-').map(Number);
      return new Response(file.subarray(start, mode === 'short-body' ? end : end + 1), {
        status: 206,
        headers: {
          'content-length': String(end - start + 1),
          'content-range': mode === 'bad-suffix' ? 'bytes 0-7/81' : `bytes ${start}-${end}/81`,
          etag: mode === 'changed' && range === 'bytes=0-3' ? '"second"' : mode === 'weak' ? 'W/"first"' : '"first"',
        },
      });
    };
    const inspect = async (bytes: Buffer) => {
      expect(bytes).toEqual(Buffer.concat([header, metadata, trailer]));
      return { report: {
        groups: 2, excluded: 0, overlapping: 1, unknown: 1, projectionUnknown: 0,
        compressedBytes: { retainedProjectedColumns: 25 }, statistics: { modern: 1 },
        providerEstimates: { 'refline.ch': { overlapping: 1, unknown: 1,
          retainedAllColumns: 200, retainedProjectedColumns: 25 } },
      } };
    };
    return { calls, options: { signal: AbortSignal.timeout(5000), fetcher, inspect, intervalMs: 0 } };
  }

  it('validates every shard with three reads and fixed ETag, aggregating by crawl and provider', async () => {
    const { options, calls } = fullFixture();
    const result = await runFullMetadata(options);
    expect(calls.map(({ range }) => range)).toEqual([null, null, null, ...fullRanges, ...fullRanges]);
    expect(calls.slice(3).map(({ match }) => match)).toEqual([null, '"first"', '"first"', null, '"first"', '"first"']);
    expect(result).toMatchObject({
      coverage: 'complete', plannedShards: 2, validatedShards: 2, observedDataRangeBytes: 0,
      metadataRange: { requests: 6, requestedBytes: 34, validatedBytes: 34 }, totalRequests: 9,
    });
    expect(result.collections[0]).toMatchObject({ groups: 2, byProvider: {
      'refline.ch': { overlapping: 1, unknown: 1, retainedProjectedColumns: 25 },
    } });
  });

  it.each([
    ['changed', 'etag-missing-or-changed', 2],
    ['weak', 'etag-missing-or-changed', 1],
    ['bad-suffix', 'range-offset-or-total-changed', 1],
    ['short-body', 'range-body-invalid', 1],
    ['http-200', 'range-http-200', 1],
    ['quota', 'source-http-429', 4],
  ] as const)('stops %s without retry and reports partial coverage', async (mode, stopReason, count) => {
    const { options } = fullFixture(mode);
    const result = await runFullMetadata(options);
    expect(result).toMatchObject({ coverage: 'partial', stopReason, plannedShards: 2,
      validatedShards: mode === 'quota' ? 1 : 0, metadataRange: { requests: count }, observedDataRangeBytes: 0 });
  });

  it('enforces manifest and combined metadata limits before reading an unbudgeted footer', async () => {
    const oversized = fullFixture('too-many');
    const manifest = await runFullMetadata(oversized.options);
    expect(manifest).toMatchObject({ coverage: 'partial', stopReason: 'manifest-shard-cap', plannedShards: 601,
      validatedShards: 0, metadataRange: { requests: 0 } });
    const limited = fullFixture();
    const full = await runFullMetadata(limited.options);
    const short = fullFixture();
    const bounded = await runFullMetadata({ ...short.options, byteLimit: full.catalogManifestBytes + 16 });
    expect(bounded).toMatchObject({ coverage: 'partial', stopReason: 'metadata-byte-cap', plannedShards: 2,
      validatedShards: 0, metadataRange: { requests: 1, requestedBytes: 8 } });
  });

  function locatorFixture(mode = 'ok', crawl = recent) {
    const shardCount = mode === 'short-manifest' ? 299 : 300;
    const manifest = Array.from({ length: shardCount }, (_, n) =>
      path(crawl, 'warc', String(n).padStart(5, '0'))).join('\n');
    const compressedManifest = gzipSync(manifest);
    const manifestSha256 = createHash('sha256').update(compressedManifest).digest('hex');
    const source = 'https://data.commoncrawl.org/crawl-data/' + crawl + '/cc-index-table.paths.gz';
    const fetcher = async (resource: string | URL | Request, request?: RequestInit) => {
      const url = String(resource);
      if (url === source) return new Response(compressedManifest);
      expect(url).toContain('crawl=' + crawl + '/subset=warc/');
      const headers = new Headers(request?.headers);
      const range = headers.get('range');
      expect(fullRanges).toContain(range);
      const [start, end] = range === 'bytes=-8' ? [73, 80] : range!.slice(6).split('-').map(Number);
      const etag = mode === 'changed-etag' && range === 'bytes=0-3' ? '"changed"' : '"pinned"';
      if (range !== 'bytes=-8') expect(headers.get('if-match')).toBe('"pinned"');
      return new Response(file.subarray(start, end + 1), {
        status: 206,
        headers: { 'content-range': `bytes ${start}-${end}/81`, 'content-length': String(end - start + 1), etag },
      });
    };

    const locatorProviders = registryCoverage({ version: 1, platforms: {
      'personio.com': { status: 'confirmed', tenantShape: 'subdomain' },
      'refline.ch': { status: 'confirmed', tenantShape: 'shared', hostSamples: ['apply.refline.ch'] },
    } }).filter(({ domain }: { domain: string }) => Object.hasOwn(LOCATOR_EXPECTED_BYTES, domain));
    const schema = [{ name: 'url_surtkey', type: 'BYTE_ARRAY', duckdb_type: 'VARCHAR' }];
    let shard = 0;
    const inspect = async (bytes: Buffer) => {
      expect(bytes).toEqual(Buffer.concat([header, metadata, trailer]));
      const first = shard++ === 0;
      const group = (row_group_id: number, bound: string, projected_bytes: number) => ({
        row_group_id, min: bound, max: bound, projected_bytes, projected_columns: 3, compressed_bytes: 30_000_000,
      });
      const personioBytes = crawl === prior && mode !== 'wrong-projection' ? 23_231_491 : LOCATOR_EXPECTED_BYTES['personio.com'];
      const reflineBytes = crawl === prior ? 20_395_639 : LOCATOR_EXPECTED_BYTES['refline.ch'];
      const personio = group(0, 'com,personio,tenant)/suppressed', personioBytes);
      const refline = group(mode === 'invalid-ordinal' ? 4 : 1, 'ch,refline,apply)/3142', reflineBytes);
      const groups = first ? [personio, refline] : [group(0, 'aa,a)/', 10)];
      if (first && mode === 'discordant') groups.push({ ...personio, row_group_id: 2 });
      return summarizeRowGroups(schema, groups, locatorProviders, true);
    };
    return { options: { locator: true, signal: AbortSignal.timeout(5000), fetcher, inspect, intervalMs: 0 }, manifestSha256 };
  }

  it('locates both pinned-reference groups across exactly 300 shards and exports no raw bounds', async () => {
    const result = await runFullMetadata(locatorFixture().options);
    expect(result).toMatchObject({
      coverage: 'complete', plannedShards: 300, validatedShards: 300, totalRequests: 901,
      metadataRange: { requests: 900 }, observedDataRangeBytes: 0,
      locatorsByProvider: {
        'personio.com': { comparison: 'matches-reference', locator: { rowGroup: 0, etag: '"pinned"',
          manifestEntry: path(recent), fileBytes: 81, exactness: 'flags-missing-estimate',
          projectedCompressedBytes: LOCATOR_EXPECTED_BYTES['personio.com'] } },
        'refline.ch': { comparison: 'matches-reference', locator: { rowGroup: 1, etag: '"pinned"',
          manifestEntry: path(recent), projectedCompressedBytes: LOCATOR_EXPECTED_BYTES['refline.ch'] } },
      },
    });
    expect(JSON.stringify(result)).not.toMatch(/suppressed|3142|com,personio/u);
  });

  it('locates the older collection using its own projections and hashes the compressed manifest once', async () => {
    const { options, manifestSha256 } = locatorFixture('ok', prior);
    const result = await runFullMetadata({ ...options, locatorCrawl: prior });
    expect(result).toMatchObject({
      coverage: 'complete', plannedShards: 300, validatedShards: 300, totalRequests: 901,
      metadataRange: { requests: 900 }, observedDataRangeBytes: 0,
      collections: [{ crawl: prior, manifestSha256 }],
      locatorsByProvider: {
        'personio.com': { comparison: 'matches-reference', locator: {
          manifestEntry: path(prior), etag: '"pinned"', rowGroup: 0, fileBytes: 81, projectedCompressedBytes: 23_231_491,
        } },
        'refline.ch': { comparison: 'matches-reference', locator: {
          manifestEntry: path(prior), etag: '"pinned"', rowGroup: 1, fileBytes: 81, projectedCompressedBytes: 20_395_639,
        } },
      },
    });
    expect(result.catalogManifestBytes + result.metadataRange.requestedBytes).toBeLessThanOrEqual(16 * 1024 ** 2);
  });

  it('withholds an older locator with a discordant projection despite an exact overlap count', async () => {
    const { options } = locatorFixture('wrong-projection', prior);
    const result = await runFullMetadata({ ...options, locatorCrawl: prior });
    expect(result.locatorsByProvider).toMatchObject({
      'personio.com': { comparison: 'discordant', observedOverlap: 1, locator: null },
      'refline.ch': { comparison: 'matches-reference' },
    });
  });

  it('rejects an unsupported locator collection before any request', async () => {
    const { options } = locatorFixture();
    let calls = 0;
    await expect(runFullMetadata({ ...options, locatorCrawl: 'CC-MAIN-2025-51', fetcher: async () => {
      calls++;
      throw new Error('Unexpected fetch');
    } })).rejects.toThrow('Raccolta locator non supportata');
    expect(calls).toBe(0);
  });

  it('reports a discordant count without exporting a locator for that provider', async () => {
    const result = await runFullMetadata(locatorFixture('discordant').options);
    expect(result).toMatchObject({ coverage: 'complete', locatorsByProvider: {
      'personio.com': { comparison: 'discordant', observedOverlap: 2, locator: null },
      'refline.ch': { comparison: 'matches-reference' },
    } });
  });

  it.each([
    ['short-manifest', 'locator-manifest-count-mismatch', 0],
    ['changed-etag', 'etag-missing-or-changed', 2],
    ['invalid-ordinal', 'duckdb-footer-decode', 3],
  ] as const)('withholds locators for incomplete inventory (%s)', async (mode, stopReason, requests) => {
    expect(await runFullMetadata(locatorFixture(mode).options)).toMatchObject({
      coverage: 'partial', stopReason, validatedShards: 0, metadataRange: { requests },
      locatorsByProvider: { 'personio.com': { comparison: 'partial', locator: null },
        'refline.ch': { comparison: 'partial', locator: null } },
    });
  });

});
