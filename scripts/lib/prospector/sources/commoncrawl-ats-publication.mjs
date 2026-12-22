import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

const PREFIX = 'prospector/commoncrawl-ats/historical/';
const LATEST = PREFIX + 'latest.json';
const OBJECT_LIMIT = 16 * 1024;
const CENSUS_BYTE_LIMIT = 64 * 1024 ** 2;
const CENSUS_REQUEST_LIMIT = 26;
const SHA256 = /^[a-f0-9]{64}$/u;
const GENERATION = /^[1-9][0-9]*$/u;
const CRAWL = /^CC-MAIN-[0-9]{4}-[0-9]{2}$/u;
const COLUMNS = ['url', 'url_host_name', 'fetch_status'];
const PROVIDERS = ['personio.com', 'refline.ch'];
const REPORT_FIELDS = [
  'version', 'mode', 'partial', 'projected_columns', 'collections', 'groups', 'requests',
  'manifest_bytes', 'max_requests', 'max_bytes', 'metadata_range_bytes', 'chunk_bytes',
  'total_http_body_bytes', 'providers', 'live_verified',
];

class InvalidPublication extends Error {}

function requireValid(condition, message) {
  if (!condition) throw new InvalidPublication(message);
}

function fields(value, expected) {
  if (!value || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return false;
  const keys = Reflect.ownKeys(value);
  return keys.length === expected.length && expected.every(key => Object.hasOwn(value, key));
}

function count(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

function matches(value, pattern) {
  return typeof value === 'string' && pattern.test(value);
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}

function jsonBytes(value) {
  return Buffer.from(JSON.stringify(canonical(value)));
}

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function payloadKey(sha256) {
  return PREFIX + 'reports/' + sha256 + '.json.gz';
}

function manifestKey(sha256) {
  return PREFIX + 'manifests/' + sha256 + '.json';
}

function isManifestKey(key) {
  const prefix = PREFIX + 'manifests/';
  return typeof key === 'string' && key.startsWith(prefix) && key.endsWith('.json')
    && matches(key.slice(prefix.length, -5), SHA256);
}

function formatReport(report) {
  requireValid(fields(report, REPORT_FIELDS) && report.version === 1
    && report.mode === 'historical-census' && report.partial === true && report.live_verified === 0
    && Array.isArray(report.projected_columns) && report.projected_columns.length === COLUMNS.length
    && COLUMNS.every((column, index) => report.projected_columns[index] === column)
    && Array.isArray(report.collections) && report.collections.length === 2,
  'report storico ATS incompatibile');
  for (const collection of report.collections) {
    requireValid(fields(collection, ['crawl', 'manifest_sha256', 'inventory_shards', 'read_shards', 'groups'])
      && matches(collection.crawl, CRAWL) && matches(collection.manifest_sha256, SHA256)
      && count(collection.inventory_shards, 1, 300) && count(collection.groups, 1, 3)
      && count(collection.read_shards, 1, Math.min(collection.inventory_shards, collection.groups)),
    'copertura raccolta ATS incompatibile');
  }
  const [first, second] = report.collections;
  requireValid(first.crawl !== second.crawl && report.groups === first.groups + second.groups
    && count(report.groups, 2, 4) && report.max_requests === CENSUS_REQUEST_LIMIT
    && report.requests === 2 + 6 * report.groups && report.requests <= report.max_requests
    && report.max_bytes === CENSUS_BYTE_LIMIT
    && count(report.manifest_bytes, 2, 2 * 128 * 1024)
    && count(report.metadata_range_bytes, 1, report.max_bytes)
    && count(report.chunk_bytes, 1, report.max_bytes)
    && count(report.total_http_body_bytes, 1, report.max_bytes)
    && report.total_http_body_bytes === report.manifest_bytes + report.metadata_range_bytes + report.chunk_bytes,
  'contatori Common Crawl incompatibili');

  const providers = PROVIDERS.filter(provider => Object.hasOwn(report.providers ?? {}, provider));
  requireValid(providers.length > 0 && fields(report.providers, providers), 'provider ATS incompatibili');
  let groups = 0;
  for (const provider of providers) {
    const row = report.providers[provider];
    requireValid(fields(row, ['groups', 'rows', 'matching_http_200', 'historical_tenants'])
      && count(row.groups, 1, report.groups) && count(row.rows, 0, Number.MAX_SAFE_INTEGER)
      && count(row.matching_http_200, 0, row.rows)
      && count(row.historical_tenants, 0, row.matching_http_200)
      && (row.matching_http_200 === 0) === (row.historical_tenants === 0),
    'contatori provider ATS incompatibili');
    groups += row.groups;
  }
  requireValid(groups === report.groups, 'gruppi ATS non riconciliati');

  return { ...report, collections: [...report.collections].sort((a, b) => a.crawl < b.crawl ? -1 : 1) };
}

export { formatReport as validateHistoricalAtsReport };

function parse(bytes) {
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new InvalidPublication('JSON della pubblicazione ATS incompatibile');
  }
}

async function verifyManifest(store, key) {
  const object = await store.read(key, OBJECT_LIMIT);
  requireValid(object && manifestKey(digest(object.bytes)) === key, 'manifest ATS assente o alterato');
  const manifest = parse(object.bytes);
  requireValid(fields(manifest, ['version', 'source', 'bytes', 'sha256', 'payload', 'payloadGeneration', 'collections'])
    && manifest.version === 1 && manifest.source === 'Common Crawl'
    && matches(manifest.sha256, SHA256) && manifest.payload === payloadKey(manifest.sha256)
    && matches(manifest.payloadGeneration, GENERATION) && count(manifest.bytes, 1, OBJECT_LIMIT),
  'manifest ATS incompatibile');
  const payload = await store.read(manifest.payload, manifest.bytes, manifest.payloadGeneration);
  requireValid(payload && payload.generation === manifest.payloadGeneration && payload.bytes.length === manifest.bytes
    && digest(payload.bytes) === manifest.sha256, 'payload ATS assente o alterato');
  let reportBytes;
  try {
    reportBytes = gunzipSync(payload.bytes, { maxOutputLength: OBJECT_LIMIT });
  } catch {
    throw new InvalidPublication('gzip ATS incompatibile');
  }
  const report = formatReport(parse(reportBytes));
  requireValid(jsonBytes(report).equals(reportBytes)
    && jsonBytes(report.collections).equals(jsonBytes(manifest.collections)), 'provenienza ATS incoerente');
  return { manifest, canonicalSha256: digest(reportBytes) };
}

async function readHistoricalAts(store) {
  const latest = await store.read(LATEST, OBJECT_LIMIT);
  if (!latest) {
    return { generation: '0', key: null, manifest: null, canonicalSha256: null, fallback: false };
  }
  const pointer = parse(latest.bytes);
  requireValid(matches(latest.generation, GENERATION) && fields(pointer, ['version', 'current', 'previous'])
    && pointer.version === 1 && isManifestKey(pointer.current)
    && (pointer.previous === null || isManifestKey(pointer.previous)), 'puntatore ATS incompatibile');
  for (const key of [pointer.current, pointer.previous].filter(Boolean)) {
    try {
      return { generation: latest.generation, key, fallback: key !== pointer.current, ...await verifyManifest(store, key) };
    } catch (error) {
      if (!(error instanceof InvalidPublication)) throw error;
    }
  }
  throw new InvalidPublication('nessuna generazione ATS valida nel puntatore');
}

export async function currentHistoricalAts(store, { requireCurrent = false } = {}) {
  const { generation, key, manifest, fallback } = await readHistoricalAts(store);
  requireValid(!requireCurrent || !fallback, 'manifest corrente ATS non attestato');
  return { generation, key, manifest };
}

// Backend storage compatibile con Overture: read(key, limit, generation?),
// putImmutable(key, bytes, type) e write(key, bytes, type, ifGenerationMatch).
export async function publishHistoricalAts(store, input) {
  const report = formatReport(input);
  const reportBytes = jsonBytes(report);
  const state = await readHistoricalAts(store);
  requireValid(!state.fallback, 'pubblicazione ATS sospesa: manifest corrente non valido');
  if (state.canonicalSha256 === digest(reportBytes)) return { outcome: 'unchanged', key: state.key };
  if (state.manifest) {
    // La forma canonica è crescente, ma il pianificatore confronta prima il crawl più recente.
    const [older, newer] = report.collections;
    const [currentOlder, currentNewer] = state.manifest.collections;
    if (newer.crawl < currentNewer.crawl
      || (newer.crawl === currentNewer.crawl && older.crawl <= currentOlder.crawl)) {
      return { outcome: 'not-newer', key: state.key, manifest: state.manifest };
    }
  }

  const bytes = gzipSync(reportBytes);
  const sha256 = digest(bytes);
  const payload = payloadKey(sha256);
  const payloadGeneration = await store.putImmutable(payload, bytes, 'application/gzip');
  requireValid(matches(payloadGeneration, GENERATION), 'generazione payload ATS incompatibile');
  const contents = jsonBytes({
    version: 1, source: 'Common Crawl', bytes: bytes.length, sha256, payload, payloadGeneration,
    collections: report.collections,
  });
  const key = manifestKey(digest(contents));
  await store.putImmutable(key, contents, 'application/json');
  await verifyManifest(store, key);
  await store.write(LATEST, jsonBytes({ version: 1, current: key, previous: state.key }),
    'application/json', state.generation);
  return { outcome: 'published', key };
}
