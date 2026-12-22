import { setTimeout as delay } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';
import { boundedBody, digest, openRangeRelay } from './overture.mjs';

const CATALOG = 'https://index.commoncrawl.org/collinfo.json';
const ARCHIVE = 'https://data.commoncrawl.org';
const CRAWL_ID = /^CC-MAIN-\d{4}-\d{2}$/u;
const MAGIC = Buffer.from('PAR1');
export const MAX_CATALOG_MANIFEST_BYTES = 1024 ** 2;
export const MAX_TOTAL_METADATA_BYTES = 2 * 1024 ** 2;
export const MAX_SHARDS_PER_CRAWL = 8;
export const MAX_PARQUET_REQUESTS = 2 * MAX_SHARDS_PER_CRAWL * 4;
export const MAX_DATA_RANGE_BYTES = 0;
export const FULL_MAX_SHARDS = 600;
export const FULL_MAX_RANGE_REQUESTS = FULL_MAX_SHARDS * 3;
export const FULL_MAX_REQUESTS = 2_000;
export const FULL_MAX_METADATA_BYTES = 32 * 1024 ** 2;
export const FULL_MIN_REQUEST_INTERVAL_MS = 500;
export const LOCATOR_CRAWL = 'CC-MAIN-2026-51';
export const LOCATOR_SHARDS = 300;
export const LOCATOR_MAX_BYTES = 16 * 1024 ** 2;
export const LOCATOR_EXPECTED_BYTES = Object.freeze({ 'personio.com': 20_767_527, 'refline.ch': 20_407_691 });
const LOCATOR_REFERENCES = Object.freeze({
  [LOCATOR_CRAWL]: LOCATOR_EXPECTED_BYTES,
  'CC-MAIN-2026-47': Object.freeze({ 'personio.com': 23_231_491, 'refline.ch': 20_395_639 }),
});

export function locatorReference(crawl) {
  if (!Object.hasOwn(LOCATOR_REFERENCES, crawl)) throw new Error('Raccolta locator non supportata');
  return LOCATOR_REFERENCES[crawl];
}

const FULL_USER_AGENT = 'FrontalieriTicino-Prospector-Metadata/1 (https://frontaliereticino.ch/)';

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

export async function selectCommonCrawlShards(signal, fetcher = fetch, {
  onBytes = () => {}, limit = MAX_CATALOG_MANIFEST_BYTES, pinnedCrawl = null,
} = {}) {
  let catalogManifestBytes = 0;
  async function load(url) {
    const response = await fetcher(url, { redirect: 'error', signal });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Inventario Common Crawl: HTTP ' + response.status);
    }
    const bytes = await boundedBody(response, limit - catalogManifestBytes);
    catalogManifestBytes += bytes.length;
    onBytes(bytes.length);
    return bytes;
  }

  const crawls = pinnedCrawl ? [pinnedCrawl] : latestCrawls(JSON.parse(await load(CATALOG)));
  const collections = [];
  for (const crawl of crawls) collections.push(await loadShardManifest(crawl, load));
  return { catalog: CATALOG, catalogManifestBytes, collections };
}

async function loadShardManifest(crawl, load) {
  const manifest = ARCHIVE + '/crawl-data/' + crawl + '/cc-index-table.paths.gz';
  const compressed = await load(manifest);
  const lines = gunzipSync(compressed, { maxOutputLength: MAX_CATALOG_MANIFEST_BYTES });
  return { crawl, manifest, paths: warcShards(lines.toString('utf8'), crawl), manifestSha256: digest(compressed) };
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
        const { report: { providerEstimates: _estimates, ...report }, envelope } = await inspect(bytes);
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

export function summarizeRowGroups(schema, groups, providers, locate = false) {
  const compatible = schema.some(column => column.name === 'url_surtkey'
    && column.type === 'BYTE_ARRAY' && column.duckdb_type === 'VARCHAR');
  if (!compatible || !Array.isArray(groups) || !groups.length) throw new Error('Schema o gruppi Common Crawl incompatibili');
  const intervals = providers.flatMap(provider => provider.intervals);
  const overlapByProvider = Object.fromEntries(providers.map(provider => [provider.domain, 0]));
  const providerEstimates = Object.fromEntries(providers.map(({ domain }) => [domain, {
    overlapping: 0, unknown: 0, retainedAllColumns: 0, retainedProjectedColumns: 0,
  }]));
  const statistics = { modern: 0, legacy: 0, legacyOnly: 0, agree: 0, differ: 0, exact: 0, inexact: 0, exactnessMissing: 0 };
  const summary = {
    groups: groups.length, excluded: 0, overlapping: 0, unknown: 0, projectionUnknown: 0,
    compressedBytes: { sampledAllColumns: 0, sampledProjectedColumns: 0, retainedAllColumns: 0, retainedProjectedColumns: 0 },
  };
  const usable = [];
  const matches = [];
  for (const [ordinal, group] of groups.entries()) {
    if (locate && group.row_group_id !== ordinal) throw new Error('Ordinale Parquet incompatibile');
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
    for (const provider of providers) {
      if (!provider.intervals.length || (bound && !intersects(provider.intervals, bound.lower, bound.upper))) continue;
      const estimate = providerEstimates[provider.domain];
      if (locate && bound) matches.push({
        provider: provider.domain, rowGroup: ordinal, projectedCompressedBytes: projectedEstimate,
        allColumnsCompressedBytes: all,
        exactness: min_exact === true && max_exact === true ? 'reported-exact' : 'flags-missing-estimate',
      });
      estimate[bound ? 'overlapping' : 'unknown']++;
      estimate.retainedAllColumns += all;
      estimate.retainedProjectedColumns += projectedEstimate;
    }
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
  return { report: { schema, ...summary, statistics, rowGroupOrder, overlapByProvider, providerEstimates }, envelope, ...(locate && { matches }) };
}


class MetadataStop extends Error {}

function parseContentRange(value) {
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/u.exec(value ?? '');
  const range = match?.slice(1).map(Number);
  if (!range?.every(Number.isSafeInteger)) throw new MetadataStop('content-range-invalid');
  const [start, end, total] = range;
  if (end < start || end >= total || total < 13) throw new MetadataStop('content-range-invalid');
  return { start, end, total };
}

async function fullFooter(url, requestRange, availableBytes) {
  async function get(range, count, expected = null) {
    const response = await requestRange(url, range, count, expected?.etag);
    try {
      if (response.status !== 206) throw new MetadataStop('range-http-' + response.status);
      if (response.headers.get('content-length') !== String(count)
        || ![null, 'identity'].includes(response.headers.get('content-encoding'))) {
        throw new MetadataStop('range-length-or-encoding');
      }
      const parsed = parseContentRange(response.headers.get('content-range'));
      const etag = response.headers.get('etag');
      if (!/^"[^"\x00-\x20\x7f]+"$/u.test(etag ?? '') || (expected && etag !== expected.etag)) {
        throw new MetadataStop('etag-missing-or-changed');
      }
      const start = expected?.start ?? parsed.total - 8;
      if (parsed.start !== start || parsed.end !== start + count - 1 || (expected && parsed.total !== expected.total)) {
        throw new MetadataStop('range-offset-or-total-changed');
      }
      let body;
      try {
        body = await boundedBody(response, count);
      } catch {
        throw new MetadataStop('range-body-invalid');
      }
      if (body.length !== count) throw new MetadataStop('range-body-invalid');
      return { body, etag, total: parsed.total };
    } finally {
      if (!response.bodyUsed) await response.body?.cancel();
    }
  }

  const trailer = await get('bytes=-8', 8);
  const footerBytes = trailer.body.readUInt32LE(0);
  if (!trailer.body.subarray(4).equals(MAGIC) || footerBytes === 0 || footerBytes > trailer.total - 12) {
    throw new MetadataStop('footer-invalid');
  }
  if (footerBytes + 4 > availableBytes()) throw new MetadataStop('metadata-byte-cap');
  const { etag, total } = trailer;
  const header = await get('bytes=0-3', 4, { etag, total, start: 0 });
  if (!header.body.equals(MAGIC)) throw new MetadataStop('header-invalid');
  const start = total - 8 - footerBytes;
  const footer = await get('bytes=' + start + '-' + (total - 9), footerBytes, { etag, total, start });
  return { bytes: Buffer.concat([header.body, footer.body, trailer.body]), etag, fileBytes: total };
}

function addCounters(destination, input) {
  for (const [key, count] of Object.entries(input)) destination[key] = (destination[key] ?? 0) + count;
}

function aggregateFullShard(aggregate, report) {
  for (const field of ['groups', 'excluded', 'overlapping', 'unknown', 'projectionUnknown']) aggregate[field] += report[field];
  addCounters(aggregate.compressedBytes, report.compressedBytes);
  addCounters(aggregate.statistics, report.statistics);
  for (const [domain, estimate] of Object.entries(report.providerEstimates)) {
    addCounters(aggregate.byProvider[domain] ??= {}, estimate);
  }
}

function fullMetadataTransport({ signal, fetcher, intervalMs, requestLimit, rangeRequestLimit, byteLimit }) {
  let requests = 0;
  let rangeRequests = 0;
  let requestedRangeBytes = 0;
  let inventoryBytes = 0;
  let lastRequest = -Infinity;
  const availableBytes = () => byteLimit - inventoryBytes - requestedRangeBytes;

  async function request(url, options, bytes = 0) {
    if (requests >= requestLimit || (bytes > 0 && rangeRequests >= rangeRequestLimit)) {
      throw new MetadataStop('metadata-request-cap');
    }
    if (bytes > availableBytes()) throw new MetadataStop('metadata-byte-cap');
    const wait = intervalMs - (performance.now() - lastRequest);
    if (wait > 0) await delay(Math.ceil(wait), undefined, { signal });
    signal.throwIfAborted();
    lastRequest = performance.now();
    requests++;
    if (bytes > 0) rangeRequests++;
    requestedRangeBytes += bytes;
    const headers = { ...options.headers, 'user-agent': FULL_USER_AGENT };
    const response = await fetcher(url, { ...options, headers, redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) });
    if ([403, 429, 503].includes(response.status)) {
      await response.body?.cancel();
      throw new MetadataStop('source-http-' + response.status);
    }
    return response;
  }


  function readFooter(path) {
    return fullFooter(ARCHIVE + '/' + path, (url, range, count, etag) => request(url, {
      headers: { range, 'accept-encoding': 'identity', ...(etag && { 'if-match': etag }) },
    }, count), availableBytes);
  }

  return {
    request, readFooter, availableBytes,
    addInventoryBytes(bytes) { inventoryBytes += bytes; },
    usage: () => ({ requests, rangeRequests, requestedRangeBytes, inventoryBytes }),
  };
}

export function monthlyMetadataSource({ signal, inspect, fetcher = fetch, intervalMs = FULL_MIN_REQUEST_INTERVAL_MS,
  caps = { shards: FULL_MAX_SHARDS, requests: FULL_MAX_REQUESTS, bytes: FULL_MAX_METADATA_BYTES } }) {
  const limits = { shards: FULL_MAX_SHARDS, requests: FULL_MAX_REQUESTS, bytes: FULL_MAX_METADATA_BYTES };
  if (!Object.entries(limits).every(([field, max]) =>
    Number.isSafeInteger(caps[field]) && caps[field] > 0 && caps[field] <= max)) {
    throw new Error('Limiti del locator mensile incompatibili');
  }
  const transport = fullMetadataTransport({ signal, fetcher, intervalMs, requestLimit: caps.requests,
    rangeRequestLimit: FULL_MAX_RANGE_REQUESTS, byteLimit: caps.bytes });
  let readCatalogPromise;
  let scanned = false;

  async function load(url) {
    const available = transport.availableBytes();
    if (available <= 0) throw new MetadataStop('metadata-byte-cap');
    const response = await transport.request(url, { headers: { 'accept-encoding': 'identity' } });
    try {
      if (response.status !== 200 || (response.headers.get('content-encoding') ?? 'identity').toLowerCase() !== 'identity') {
        throw new MetadataStop('inventory-response-invalid');
      }
      const limit = Math.min(MAX_CATALOG_MANIFEST_BYTES, available);
      const declared = response.headers.get('content-length');
      if (declared !== null && (!/^\d+$/u.test(declared) || Number(declared) > limit)) {
        throw new MetadataStop('metadata-byte-cap');
      }
      const bytes = await boundedBody(response, limit);
      if (declared !== null && bytes.length !== Number(declared)) throw new MetadataStop('inventory-length-invalid');
      transport.addInventoryBytes(bytes.length);
      return bytes;
    } finally {
      if (!response.bodyUsed) await response.body?.cancel();
    }
  }

  function readCatalog() {
    readCatalogPromise ??= load(CATALOG).then(bytes => JSON.parse(bytes));
    return readCatalogPromise;
  }

  async function locate(crawls, plannerCaps) {
    if (scanned || !readCatalogPromise || !Object.keys(limits).every(field => caps[field] <= plannerCaps[field])) {
      throw new Error('Sessione del locator mensile incompatibile');
    }
    scanned = true;
    const latest = latestCrawls(await readCatalogPromise);
    if (crawls.length !== latest.length || latest.some((crawl, index) => crawl !== crawls[index])) {
      throw new Error('Coppia del locator mensile discordante dal catalogo');
    }

    const collections = [];
    let shards = 0;
    for (const crawl of crawls) {
      const inventory = await loadShardManifest(crawl, load);
      shards += inventory.paths.length;
      if (inventory.paths.length > LOCATOR_SHARDS || shards > caps.shards) {
        throw new MetadataStop('manifest-shard-cap');
      }
      collections.push(inventory);
    }

    const receipts = [];
    for (const { crawl, paths, manifestSha256 } of collections) {
      const locators = [];
      for (const path of paths) {
        const { bytes, etag, fileBytes } = await transport.readFooter(path);
        const { report, matches } = await inspect(bytes);
        if (report.unknown || report.projectionUnknown) throw new MetadataStop('locator-footer-coverage-incomplete');
        const filename = path.slice(path.lastIndexOf('/') + 1);
        for (const match of matches) {
          locators.push({ provider: match.provider, filename, etag, size: fileBytes,
            chunk_bytes: match.projectedCompressedBytes, ordinal: match.rowGroup });
        }
      }
      receipts.push({ crawl, manifest_sha256: manifestSha256, shard_count: paths.length,
        columns: PROJECTED_COLUMNS, locators });
    }
    const { requests, inventoryBytes, requestedRangeBytes } = transport.usage();
    return { receipts, usage: { shards, requests, bytes: inventoryBytes + requestedRangeBytes } };
  }

  return { readCatalog, locate };
}

export async function runFullMetadata({
  signal, inspect, fetcher = fetch, intervalMs = FULL_MIN_REQUEST_INTERVAL_MS,
  locator = false, locatorCrawl = LOCATOR_CRAWL, byteLimit = locator ? LOCATOR_MAX_BYTES : FULL_MAX_METADATA_BYTES,
}) {
  const expectedByProvider = locator ? locatorReference(locatorCrawl) : null;
  const shardLimit = locator ? LOCATOR_SHARDS : FULL_MAX_SHARDS;
  const rangeRequestLimit = locator ? LOCATOR_SHARDS * 3 : FULL_MAX_RANGE_REQUESTS;
  const requestLimit = locator ? rangeRequestLimit + 1 : FULL_MAX_REQUESTS;
  const exactByteLimit = Math.min(byteLimit, locator ? LOCATOR_MAX_BYTES : FULL_MAX_METADATA_BYTES);
  const matches = new Map();
  const summaries = [];
  let plannedShards = null;
  let validatedShards = 0;
  let validatedMetadataRangeBytes = 0;
  let stopReason = null;
  const transport = fullMetadataTransport({ signal, fetcher, intervalMs, requestLimit, rangeRequestLimit, byteLimit: exactByteLimit });

  try {
    const inventory = await selectCommonCrawlShards(signal, transport.request, {
      onBytes: transport.addInventoryBytes,
      limit: Math.min(exactByteLimit, MAX_CATALOG_MANIFEST_BYTES),
      pinnedCrawl: locator ? locatorCrawl : null,
    });
    plannedShards = inventory.collections.reduce((total, collection) => total + collection.paths.length, 0);
    for (const { crawl, manifest, paths, manifestSha256 } of inventory.collections) {
      summaries.push({ crawl, manifest, ...(locator && { manifestSha256 }), plannedShards: paths.length, validatedShards: 0,
        groups: 0, excluded: 0, overlapping: 0, unknown: 0, projectionUnknown: 0,
        compressedBytes: {}, statistics: {}, byProvider: {} });
    }
    if (plannedShards > shardLimit) throw new MetadataStop('manifest-shard-cap');
    if (locator && plannedShards !== LOCATOR_SHARDS) throw new MetadataStop('locator-manifest-count-mismatch');
    for (const [index, { paths }] of inventory.collections.entries()) {
      for (const path of paths) {
        const { bytes, etag, fileBytes } = await transport.readFooter(path);
        let inspection;
        try {
          inspection = await inspect(bytes);
        } catch {
          throw new MetadataStop('duckdb-footer-decode');
        }
        if (locator) {
          for (const match of inspection.matches) {
            // Keep at most the first locator per provider. The aggregate detects duplicates.
            if (!matches.has(match.provider)) matches.set(match.provider, { ...match, manifestEntry: path, etag, fileBytes });
          }
        }
        aggregateFullShard(summaries[index], inspection.report);
        validatedMetadataRangeBytes += bytes.length;
        summaries[index].validatedShards++;
        validatedShards++;
      }
    }
  } catch (error) {
    stopReason = signal.aborted ? 'duration-cap' : error instanceof MetadataStop ? error.message : 'catalog-or-source-error';
  }

  const locatorResult = expectedByProvider && Object.fromEntries(Object.entries(expectedByProvider).map(([domain, expectedBytes]) => {
    const counts = summaries[0]?.byProvider[domain];
    const match = matches.get(domain);
    const verified = stopReason === null && counts?.overlapping === 1 && counts.unknown === 0
      && match?.projectedCompressedBytes === expectedBytes;
    return [domain, {
      expectedOverlap: 1, expectedProjectedCompressedBytes: expectedBytes,
      observedOverlap: counts?.overlapping ?? 0, observedUnknown: counts?.unknown ?? 0,
      observedProjectedCompressedBytes: counts?.retainedProjectedColumns ?? 0,
      comparison: stopReason ? 'partial' : verified ? 'matches-reference' : 'discordant',
      locator: verified ? match : null,
    }];
  }));

  const { requests, rangeRequests, requestedRangeBytes, inventoryBytes: catalogManifestBytes } = transport.usage();
  return { catalog: locator ? null : CATALOG, catalogManifestBytes, plannedShards, validatedShards, collections: summaries,
    ...(locator && { locatorsByProvider: locatorResult }),
    coverage: stopReason === null ? 'complete' : 'partial', stopReason,
    metadataRange: { requests: rangeRequests, requestedBytes: requestedRangeBytes, validatedBytes: validatedMetadataRangeBytes },
    totalRequests: requests, observedDataRangeBytes: 0 };
}
