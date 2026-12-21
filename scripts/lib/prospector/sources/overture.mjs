import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';

export const PREFIX = 'prospector/overture/';
export const BBOX = [5.95, 45.55, 10.55, 47.82];
export const IT_REGIONS = ['CO', 'VA', 'VB', 'IT-CO', 'IT-VA', 'IT-VB', 'COMO', 'VARESE', 'VERBANO-CUSIO-OSSOLA'];
export const MAX_PAYLOAD_BYTES = 192 * 1024 ** 2;
const MAX_RANGE_BYTES = 512 * 1024 ** 2;
const STAC = 'https://stac.overturemaps.org';
const AWS = 'https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com';
const RELEASE = /^\d{4}-\d{2}-\d{2}\.\d{1,6}$/u;
const SCHEMA = /^2\.1\.\d+$/u;
const DIGEST = /^[a-f0-9]{64}$/u;
const MAX_ITEMS = 96;
const MAX_SHARDS = 8;

export function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function compareReleases(left, right) {
  const [leftDate, leftPatch] = left.split('.');
  const [rightDate, rightPatch] = right.split('.');
  return leftDate.localeCompare(rightDate) || Number(leftPatch) - Number(rightPatch);
}

export async function boundedBody(response, limit) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body ?? []) {
    bytes += chunk.length;
    if (bytes > limit) throw new Error('risposta oltre il limite di byte');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes);
}

function intersects(bounds) {
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite)
    || bounds[0] > bounds[2] || bounds[1] > bounds[3]) throw new Error('bbox STAC non valida');
  return bounds[0] <= BBOX[2] && bounds[2] >= BBOX[0] && bounds[1] <= BBOX[3] && bounds[3] >= BBOX[1];
}

export async function selectOvertureShards(fetcher = fetch) {
  let bytes = 0;
  async function json(path) {
    const response = await fetcher(STAC + path, {
      redirect: 'error', signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error('lettura STAC fallita: HTTP ' + response.status);
    const body = await boundedBody(response, Math.min(512 * 1024, 8 * 1024 ** 2 - bytes));
    bytes += body.length;
    return JSON.parse(body);
  }
  const release = (await json('/catalog.json')).latest;
  if (typeof release !== 'string' || !RELEASE.test(release)) throw new Error('release STAC non valida');
  const base = '/' + release;
  const releaseCatalog = await json(base + '/catalog.json');
  const schema = releaseCatalog['schema:version'];
  if (releaseCatalog['release:version'] !== release || !SCHEMA.test(schema)) {
    throw new Error('schema o release STAC incompatibile');
  }
  const path = base + '/places/place/';
  const collection = await json(path + 'collection.json');
  const items = collection.links.filter(link => link.rel === 'item');
  if (!items.length || items.length > MAX_ITEMS) throw new Error('inventario STAC Places fuori limite');
  const assets = [];
  for (const item of items) {
    const url = new URL(item.href, STAC + path);
    if (url.origin !== STAC || url.search || url.hash || !url.pathname.startsWith(path)
      || !/^\d+\/\d+\.json$/u.test(url.pathname.slice(path.length))) {
      throw new Error('item STAC fuori dalla collezione attesa');
    }
    const feature = await json(url.pathname);
    if (feature.collection !== 'place' || feature.type !== 'Feature') throw new Error('item STAC non valido');
    if (!intersects(feature.bbox)) continue;
    const asset = feature.assets?.aws?.href;
    const prefix = AWS + '/release/' + release + '/theme=places/type=place/';
    if (typeof asset !== 'string' || !asset.startsWith(prefix)
      || !/^part-[a-zA-Z0-9.-]+\.parquet$/u.test(asset.slice(prefix.length))) {
      throw new Error('asset Places fuori dal percorso AWS atteso');
    }
    assets.push(asset);
  }
  const shards = [...new Set(assets)].sort();
  if (!shards.length || shards.length > MAX_SHARDS) throw new Error('shard Overture selezionati fuori limite');
  return { release, schema, shards, examinedItems: items.length, metadataBytes: bytes };
}

export async function openRangeRelay(shards, { fetcher = fetch, limit = MAX_RANGE_BYTES } = {}) {
  let requestedBytes = 0;
  let requests = 0;
  let failed = false;
  const server = createServer(async (request, response) => {
    try {
      const slot = request.url.match(/^\/(\d+)\.parquet$/u);
      const url = slot && shards[Number(slot[1])];
      if (!url || !['HEAD', 'GET'].includes(request.method)) throw new Error('richiesta relay sconosciuta');
      const head = request.method === 'HEAD';
      const range = request.headers.range;
      const bounds = /^bytes=(\d+)-(\d+)$/u.exec(range ?? '');
      const start = Number(bounds?.[1]);
      const end = Number(bounds?.[2]);
      const size = end - start + 1;
      if (++requests > 2_000 || (!head && (!Number.isSafeInteger(end) || size < 1 || size > limit - requestedBytes))) {
        throw new Error('intervallo o budget relay non valido');
      }
      if (!head) requestedBytes += size;
      const remote = await fetcher(url, {
        method: request.method, redirect: 'error', signal: AbortSignal.timeout(30_000),
        headers: head ? { 'accept-encoding': 'identity' } : { range, 'accept-encoding': 'identity' },
      });
      const length = remote.headers.get('content-length');
      const contentRange = remote.headers.get('content-range');
      const parts = /^bytes (\d+)-(\d+)\/(\d+)$/u.exec(contentRange ?? '');
      if (!/^\d+$/u.test(length ?? '') || (head ? remote.status !== 200
        : remote.status !== 206 || Number(length) !== size || Number(parts?.[1]) !== start
          || Number(parts?.[2]) !== end || !Number.isSafeInteger(Number(parts?.[3])) || end >= Number(parts?.[3]))
        || ![null, 'identity'].includes(remote.headers.get('content-encoding'))) {
        await remote.body?.cancel();
        throw new Error('risposta Range inattesa');
      }
      if (head) {
        response.writeHead(200, { 'content-length': length, 'accept-ranges': 'bytes' }).end();
        return;
      }
      const bytes = await boundedBody(remote, size);
      if (bytes.length !== size) throw new Error('risposta Range troncata');
      response.writeHead(206, {
        'content-length': length, 'content-range': contentRange, 'accept-ranges': 'bytes',
      }).end(bytes);
    } catch {
      failed = true;
      response.writeHead(502).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    urls: shards.map((_, index) => 'http://127.0.0.1:' + server.address().port + '/' + index + '.parquet'),
    metrics() {
      if (failed) throw new Error('relay Overture incompleto o oltre budget');
      return { requestedBytes, requests };
    },
    close() {
      server.closeAllConnections();
      return new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}

function manifestKey(release, bytes) {
  return PREFIX + release + '/manifest-' + digest(bytes) + '.json';
}

function payloadKey(release, checksum) {
  return PREFIX + release + '/places-' + checksum + '.jsonl.gz';
}

function manifestRelease(key) {
  const exact = /^prospector\/overture\/([^/]+)\/manifest-([a-f0-9]{64})\.json$/u.exec(key ?? '');
  return exact && RELEASE.test(exact[1]) ? exact[1] : null;
}

async function verifyManifest(store, key) {
  const release = manifestRelease(key);
  if (!release) throw new Error('riferimento manifest non valido');
  const object = await store.read(key, 256 * 1024);
  if (!object || key !== manifestKey(release, object.bytes)) throw new Error('manifest Overture mancante o alterato');
  const manifest = JSON.parse(object.bytes);
  if (manifest.version !== 1 || manifest.release !== release || !SCHEMA.test(manifest.schema)
    || !DIGEST.test(manifest.sha256) || manifest.payload !== payloadKey(release, manifest.sha256)
    || !/^\d+$/u.test(manifest.payloadGeneration) || !Number.isSafeInteger(manifest.bytes)
    || manifest.bytes <= 0 || manifest.bytes > MAX_PAYLOAD_BYTES) throw new Error('manifest Overture incompatibile');
  const payload = await store.read(manifest.payload, manifest.bytes, manifest.payloadGeneration);
  if (!payload || payload.bytes.length !== manifest.bytes || digest(payload.bytes) !== manifest.sha256) {
    throw new Error('checksum o dimensione payload Overture non validi');
  }
  return manifest;
}

export async function currentOverture(store) {
  const latest = await store.read(PREFIX + 'latest.json', 16 * 1024);
  if (!latest) return { generation: '0', prior: null, manifest: null };
  const pointer = JSON.parse(latest.bytes);
  if (pointer.version !== 1 || !manifestRelease(pointer.current)
    || (pointer.previous !== null && !manifestRelease(pointer.previous))) {
    throw new Error('puntatore Overture incompatibile');
  }
  for (const key of [pointer.current, pointer.previous].filter(Boolean)) {
    try {
      const manifest = await verifyManifest(store, key);
      return { generation: latest.generation, prior: key, manifest };
    } catch (error) {
      if (error.status && error.status !== 404) throw error;
    }
  }
  throw new Error('nessuna generazione Overture valida nel puntatore');
}

export async function publishOverture(store, state, manifest, bytes) {
  if (state.manifest && compareReleases(manifest.release, state.manifest.release) < 0) {
    throw new Error('release Overture precedente alla versione pubblicata');
  }
  if (state.manifest?.release === manifest.release) return null;
  const sha256 = digest(bytes);
  const payload = payloadKey(manifest.release, sha256);
  const payloadGeneration = await store.putImmutable(payload, bytes, 'application/gzip');
  const contents = Buffer.from(JSON.stringify({
    ...manifest, version: 1, bytes: bytes.length, sha256, payload, payloadGeneration,
  }));
  const key = manifestKey(manifest.release, contents);
  await store.putImmutable(key, contents, 'application/json');
  await verifyManifest(store, key);
  const pointer = Buffer.from(JSON.stringify({ version: 1, current: key, previous: state.prior }));
  await store.write(PREFIX + 'latest.json', pointer, 'application/json', state.generation);
  return key;
}
