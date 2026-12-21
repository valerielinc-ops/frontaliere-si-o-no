import { gunzipSync } from 'node:zlib';
import { boundedBody, openRangeRelay } from './overture.mjs';

const CATALOG = 'https://index.commoncrawl.org/collinfo.json';
const ARCHIVE = 'https://data.commoncrawl.org';
const CRAWL_ID = /^CC-MAIN-\d{4}-\d{2}$/u;
const MAGIC = Buffer.from('PAR1');
export const MAX_CATALOG_MANIFEST_BYTES = 1024 ** 2;
export const MAX_METADATA_RANGE_BYTES = 512 * 1024;
export const MAX_DATA_RANGE_BYTES = 0;

// Provider domains for the estimate only. No site is contacted.
export const SAMPLE_ATS_DOMAINS = ['refline.ch', 'greenhouse.io', 'lever.co', 'myworkdayjobs.com'];

export function latestCrawls(catalog) {
  if (!Array.isArray(catalog)) throw new Error('Catalogo Common Crawl incompatibile');
  const ids = [...new Set(catalog.map(row => row?.id)
    .filter(id => typeof id === 'string' && CRAWL_ID.test(id)))].sort().reverse();
  if (ids.length < 2) throw new Error('Servono due raccolte Common Crawl distinte');
  return ids.slice(0, 2);
}

export function warcShards(manifest, crawl) {
  if (!CRAWL_ID.test(crawl)) throw new Error('Identificativo Common Crawl incompatibile');
  const prefix = 'cc-index/table/cc-main/warc/crawl=' + crawl + '/subset=warc/';
  const paths = manifest.split(/\r?\n/u).filter(line => line.startsWith(prefix));
  const filename = /^part-\d{5}-[a-z0-9.-]+\.parquet$/u;
  if (!paths.length || new Set(paths).size !== paths.length
    || paths.some(path => !filename.test(path.slice(prefix.length)))) {
    throw new Error('Inventario degli shard warc incompatibile');
  }
  return paths.sort();
}

export async function selectCommonCrawlShards(signal, fetcher = fetch) {
  let catalogManifestBytes = 0;
  async function load(url) {
    const response = await fetcher(url, { redirect: 'error', signal });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Inventario Common Crawl: HTTP ' + response.status);
    }
    const bytes = await boundedBody(response, MAX_CATALOG_MANIFEST_BYTES - catalogManifestBytes);
    catalogManifestBytes += bytes.length;
    return bytes;
  }

  const catalog = JSON.parse(await load(CATALOG));
  const shards = [];
  for (const crawl of latestCrawls(catalog)) {
    const manifest = ARCHIVE + '/crawl-data/' + crawl + '/cc-index-table.paths.gz';
    const lines = gunzipSync(await load(manifest), { maxOutputLength: MAX_CATALOG_MANIFEST_BYTES });
    const paths = warcShards(lines.toString('utf8'), crawl);
    shards.push({
      crawl, manifest, shard: paths[0], warcShardCount: paths.length, url: ARCHIVE + '/' + paths[0],
    });
  }
  return { catalog: CATALOG, catalogManifestBytes, shards };
}

async function readParquetFooter(url, signal, limit) {
  const response = await fetch(url, { method: 'HEAD', signal });
  const rawLength = response.headers.get('content-length') ?? '';
  const fileBytes = Number(rawLength);
  if (!response.ok || !/^\d+$/u.test(rawLength) || !Number.isSafeInteger(fileBytes) || fileBytes < 13) {
    throw new Error('Dimensione shard Parquet incompatibile');
  }

  async function range(start, end) {
    const bytes = end - start + 1;
    const remote = await fetch(url, { headers: { Range: 'bytes=' + start + '-' + end }, signal });
    if (remote.status !== 206 || remote.headers.get('content-range') !== 'bytes ' + start + '-' + end + '/' + fileBytes) {
      await remote.body?.cancel();
      throw new Error('Range Common Crawl incompleto o dimensione cambiata');
    }
    const body = await boundedBody(remote, bytes);
    if (body.length !== bytes) throw new Error('Range Common Crawl troncato');
    return body;
  }

  const header = await range(0, 3);
  const trailer = await range(fileBytes - 8, fileBytes - 1);
  const footerBytes = trailer.readUInt32LE(0);
  if (!header.equals(MAGIC) || !trailer.subarray(4).equals(MAGIC)
    || footerBytes === 0 || footerBytes > limit - 12 || footerBytes > fileBytes - 12) {
    throw new Error('Footer Parquet non valido o oltre budget');
  }
  const footer = await range(fileBytes - 8 - footerBytes, fileBytes - 9);
  return { fileBytes, footerBytes, bytes: Buffer.concat([header, footer, trailer]) };
}

export async function readParquetMetadata(shards, {
  signal, fetcher = fetch, limit = MAX_METADATA_RANGE_BYTES, inspect,
} = {}) {
  if (shards.length !== 2) throw new Error('La prova richiede esattamente due shard');
  const relay = await openRangeRelay(shards.map(shard => shard.url), {
    fetcher: (url, options) => fetcher(url, { ...options, signal: AbortSignal.any([signal, options.signal]) }),
    limit,
  });
  try {
    const samples = [];
    let remaining = limit;
    for (const [index, url] of relay.urls.entries()) {
      if (remaining < 13) throw new Error('Budget cumulativo metadati Parquet esaurito');
      const { bytes, fileBytes, footerBytes } = await readParquetFooter(url, signal, remaining);
      remaining -= bytes.length;
      const { url: _url, ...sample } = shards[index];
      samples.push({ ...sample, fileBytes, footerBytes, observedMetadataRangeBytes: bytes.length, ...await inspect(bytes) });
    }
    return { samples, metadataRange: relay.metrics(), observedDataRangeBytes: 0 };
  } finally {
    await relay.close();
  }
}

export function summarizeRowGroups(schema, groups) {
  const compatible = schema.some(column => column.name === 'url_surtkey'
    && column.type === 'BYTE_ARRAY' && column.duckdb_type === 'VARCHAR');
  if (!compatible || !Array.isArray(groups) || !groups.length) throw new Error('Schema o gruppi Common Crawl incompatibili');
  const intervals = SAMPLE_ATS_DOMAINS.flatMap(domain => {
    const stem = domain.split('.').reverse().join(',');
    // Parenthesis terminates the exact host. A comma introduces a subdomain.
    return [[stem + ')', stem + '*'], [stem + ',', stem + '-']].map(pair => pair.map(value => Buffer.from(value)));
  });

  const summary = { groups: groups.length, excluded: 0, overlapping: 0, unknown: 0, estimatedRetainedCompressedBytes: 0 };
  for (const group of groups) {
    const { min, max, min_exact, max_exact, compressed_bytes: compressedBytes } = group;
    if (!Number.isSafeInteger(compressedBytes) || compressedBytes <= 0) {
      throw new Error('Dimensione compressa del gruppo incompatibile');
    }
    const lower = typeof min === 'string' && min.length > 0 ? Buffer.from(min) : null;
    const upper = typeof max === 'string' && max.length > 0 ? Buffer.from(max) : null;
    if (!lower || !upper || min_exact === false || max_exact === false || lower.compare(upper) > 0) {
      summary.unknown++;
    } else if (intervals.some(([start, end]) => upper.compare(start) >= 0 && lower.compare(end) < 0)) {
      summary.overlapping++;
    } else {
      summary.excluded++;
      continue;
    }
    summary.estimatedRetainedCompressedBytes += compressedBytes;
  }
  return { schema, ...summary };
}
