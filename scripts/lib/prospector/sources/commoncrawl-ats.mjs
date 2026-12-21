import { gunzipSync } from 'node:zlib';
import { boundedBody, openRangeRelay } from './overture.mjs';

const CATALOG = 'https://index.commoncrawl.org/collinfo.json';
const ARCHIVE = 'https://data.commoncrawl.org';
const CRAWL_ID = /^CC-MAIN-\d{4}-\d{2}$/u;
const MAGIC = Buffer.from('PAR1');
export const MAX_CATALOG_MANIFEST_BYTES = 1024 ** 2;
export const MAX_TOTAL_METADATA_BYTES = 2 * 1024 ** 2;
export const MAX_SHARDS_PER_CRAWL = 8;
export const MAX_PARQUET_REQUESTS = 2 * MAX_SHARDS_PER_CRAWL * 4;
export const MAX_DATA_RANGE_BYTES = 0;

const PROVIDERS = [
  'breezy.hr', 'greenhouse.io', 'lever.co', 'myworkdayjobs.com', 'myworkdaysite.com',
  'personio.com', 'personio.de', 'refline.ch', 'reflinejobs.io', 'smartrecruiters.com',
  'softgarden.de', 'softgarden.io', 'teamtailor.com', 'umantis.com',
];
export const PROJECTED_COLUMNS = ['url', 'url_host_name', 'fetch_status'];

function hostIntervals(host, includeSubdomains) {
  const stem = host.split('.').reverse().join(',');
  const suffixes = [[')', '*'], [':', ';']];
  if (includeSubdomains) suffixes.push([',', '-']);
  return suffixes.map(pair => pair.map(suffix => Buffer.from(stem + suffix)));
}

export function registryCoverage(registry) {
  if (registry?.version !== 1 || !registry.platforms || Array.isArray(registry.platforms)) {
    throw new Error('Registro ATS incompatibile');
  }
  return PROVIDERS.map(domain => {
    const entry = registry.platforms[domain];
    const status = entry?.status ?? 'unlisted';
    const shape = entry?.tenantShape ?? 'unknown';
    const seeded = domain === 'breezy.hr' && status === 'unlisted';
    const hostPattern = domain === 'refline.ch' ? 'numeric-path-on-shared-host' : seeded ? 'seeded-exact-host' : shape;
    const includeSubdomains = shape === 'subdomain' || shape === 'mixed';
    let hosts = [];
    if (seeded) hosts = ['microhabitat.breezy.hr'];
    else if (status === 'confirmed' && includeSubdomains) hosts = [domain];
    else if (status === 'confirmed' && shape === 'shared' && Array.isArray(entry.hostSamples)) {
      hosts = entry.hostSamples.filter(host => typeof host === 'string'
        && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/u.test(host) && (host === domain || host.endsWith('.' + domain))
        && (domain !== 'refline.ch' || host === 'apply.refline.ch'));
    }
    const distinctHosts = [...new Set(hosts)];
    const intervals = distinctHosts.flatMap(host => hostIntervals(host, includeSubdomains));
    return { domain, status, hostPattern, seeded, selectedHostPatterns: distinctHosts.length, intervals };
  });
}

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
  const collections = [];
  for (const crawl of latestCrawls(catalog)) {
    const manifest = ARCHIVE + '/crawl-data/' + crawl + '/cc-index-table.paths.gz';
    const lines = gunzipSync(await load(manifest), { maxOutputLength: MAX_CATALOG_MANIFEST_BYTES });
    const paths = warcShards(lines.toString('utf8'), crawl);
    collections.push({ crawl, manifest, paths });
  }
  return { catalog: CATALOG, catalogManifestBytes, collections };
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

export function stratifiedPositions(size) {
  const count = Math.min(size, 6);
  if (count < 2) return count === 1 ? [0] : [];
  return Array.from({ length: count }, (_, index) => Math.round(index * (size - 1) / (count - 1)));
}

function intersects(intervals, lower, upper) {
  return intervals.some(([start, end]) => upper.compare(start) >= 0 && lower.compare(end) < 0);
}

export function nextSamplePosition(samples, uncovered) {
  const gaps = [];
  const ordered = [...samples].sort((left, right) => left.position - right.position);
  for (const [index, right] of ordered.entries()) {
    if (index === 0) continue;
    const left = ordered[index - 1];
    const width = right.position - left.position;
    if (width < 2) continue;
    const canCompare = left.envelope && right.envelope
      && left.envelope.upper.compare(right.envelope.lower) <= 0;
    const matches = canCompare
      ? uncovered.filter(provider => intersects(provider.intervals, left.envelope.upper, right.envelope.lower)).length
      : 0;
    gaps.push({ position: left.position + Math.floor(width / 2), matches, width });
  }
  return gaps.sort((a, b) => b.matches - a.matches || b.width - a.width || a.position - b.position)[0]?.position;
}

export function compareSampleOrder(items) {
  const counts = { orderedNonoverlap: 0, overlapOrReverse: 0, unknown: 0 };
  for (let index = 1; index < items.length; index++) {
    const left = items[index - 1];
    const right = items[index];
    if (!left || !right) counts.unknown++;
    else if (left.upper.compare(right.lower) <= 0) counts.orderedNonoverlap++;
    else counts.overlapOrReverse++;
  }
  return counts;
}

export async function readParquetMetadata(collections, {
  signal, fetcher = fetch, limit, inspect, providers,
}) {
  if (collections.length !== 2) throw new Error('La prova richiede esattamente due raccolte');
  // Each shard permits HEAD and exactly three ranges. The relay never exposes pages to DuckDB.
  const offsets = [0, collections[0].paths.length];
  const relay = await openRangeRelay(collections.flatMap(({ paths }) => paths.map(path => ARCHIVE + '/' + path)), {
    fetcher: (url, options) => fetcher(url, { ...options, signal: AbortSignal.any([signal, options.signal]) }),
    limit,
  });
  try {
    let remaining = limit;
    const reports = [];
    for (const [crawlIndex, { crawl, manifest, paths }] of collections.entries()) {
      const samples = [];
      const covered = new Set();
      async function sample(position, selection) {
        if (remaining < 13) throw new Error('Budget cumulativo metadati Parquet esaurito');
        const { bytes, fileBytes, footerBytes } = await readParquetFooter(relay.urls[offsets[crawlIndex] + position], signal, remaining);
        remaining -= bytes.length;
        const { report, envelope } = await inspect(bytes);
        for (const [domain, groupCount] of Object.entries(report.overlapByProvider)) {
          if (groupCount > 0) covered.add(domain);
        }
        samples.push({
          position, selection, shard: paths[position], fileBytes, footerBytes,
          observedMetadataRangeBytes: bytes.length, report, envelope,
        });
      }
      for (const position of stratifiedPositions(paths.length)) await sample(position, 'quantile');
      while (samples.length < MAX_SHARDS_PER_CRAWL) {
        const position = nextSamplePosition(samples, providers.filter(provider => !covered.has(provider.domain)));
        if (position === undefined) break;
        await sample(position, 'gap');
      }
      samples.sort((left, right) => left.position - right.position);
      reports.push({
        crawl, manifest, warcShardCount: paths.length, sampledShardCount: samples.length,
        sampledPairOrder: compareSampleOrder(samples.map(sample => sample.envelope)),
        samples: samples.map(({ envelope: _envelope, ...sample }) => sample),
      });
    }
    return { collections: reports, metadataRange: relay.metrics(), observedDataRangeBytes: 0 };
  } finally {
    await relay.close();
  }
}

function bounds(min, max) {
  if (typeof min !== 'string' || typeof max !== 'string' || !min.includes(')') || !max.includes(')')) return null;
  const lower = Buffer.from(min);
  const upper = Buffer.from(max);
  return lower.compare(upper) <= 0 ? { lower, upper } : null;
}

export function summarizeRowGroups(schema, groups, providers) {
  const compatible = schema.some(column => column.name === 'url_surtkey'
    && column.type === 'BYTE_ARRAY' && column.duckdb_type === 'VARCHAR');
  if (!compatible || !Array.isArray(groups) || !groups.length) throw new Error('Schema o gruppi Common Crawl incompatibili');
  const intervals = providers.flatMap(provider => provider.intervals);
  const overlapByProvider = Object.fromEntries(providers.map(provider => [provider.domain, 0]));
  const statistics = { modern: 0, legacy: 0, legacyOnly: 0, agree: 0, differ: 0, exact: 0, inexact: 0, exactnessMissing: 0 };
  const summary = {
    groups: groups.length, excluded: 0, overlapping: 0, unknown: 0, projectionUnknown: 0,
    compressedBytes: { sampledAllColumns: 0, sampledProjectedColumns: 0, retainedAllColumns: 0, retainedProjectedColumns: 0 },
  };
  const usable = [];
  for (const group of groups) {
    const { min, max, min_exact, max_exact, legacy_min, legacy_max,
      compressed_bytes: all, projected_bytes: projected, projected_columns: projectedColumns } = group;
    if (!Number.isSafeInteger(all) || all <= 0) throw new Error('Dimensione compressa del gruppo incompatibile');
    const projectionKnown = projectedColumns === PROJECTED_COLUMNS.length
      && Number.isSafeInteger(projected) && projected > 0 && projected <= all;
    const projectedEstimate = projectionKnown ? projected : all;
    if (!projectionKnown) summary.projectionUnknown++;
    summary.compressedBytes.sampledAllColumns += all;
    summary.compressedBytes.sampledProjectedColumns += projectedEstimate;
    const modern = bounds(min, max);
    const legacy = bounds(legacy_min, legacy_max);
    if (modern) statistics.modern++;
    if (legacy) statistics.legacy++;
    if (!modern && legacy) statistics.legacyOnly++;
    if (modern && legacy) statistics[min === legacy_min && max === legacy_max ? 'agree' : 'differ']++;
    const inexact = min_exact === false || max_exact === false;
    if (modern) {
      const exact = min_exact === true && max_exact === true;
      statistics[inexact ? 'inexact' : exact ? 'exact' : 'exactnessMissing']++;
    }
    const conflictingBounds = modern && legacy && (min !== legacy_min || max !== legacy_max);
    const bound = inexact || conflictingBounds || !projectionKnown ? null : modern;
    usable.push(bound);
    if (!bound) {
      summary.unknown++;
    } else if (intersects(intervals, bound.lower, bound.upper)) {
      summary.overlapping++;
      for (const provider of providers) {
        if (intersects(provider.intervals, bound.lower, bound.upper)) overlapByProvider[provider.domain]++;
      }
    } else {
      summary.excluded++;
      continue;
    }
    summary.compressedBytes.retainedAllColumns += all;
    summary.compressedBytes.retainedProjectedColumns += projectedEstimate;
  }
  const rowGroupOrder = compareSampleOrder(usable);
  const envelope = summary.unknown === 0 && rowGroupOrder.overlapOrReverse === 0
    ? { lower: usable[0].lower, upper: usable.at(-1).upper } : null;
  return { report: { schema, ...summary, statistics, rowGroupOrder, overlapByProvider }, envelope };
}
