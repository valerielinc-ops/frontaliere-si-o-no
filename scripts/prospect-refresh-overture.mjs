import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { getServiceAccountAccessToken } from './lib/google-service-account-token.mjs';
import {
  BBOX, IT_REGIONS, MAX_PAYLOAD_BYTES, PREFIX, boundedBody, compareReleases, currentOverture, digest,
  openRangeRelay, publishOverture, selectOvertureShards,
} from './lib/prospector/sources/overture.mjs';

const BUCKET = 'frontaliere-ticino-crawler';
const STORAGE = 'https://storage.googleapis.com';
const TIMEOUT_MS = 12 * 60_000;

function sqlString(value) {
  return "'" + value.replaceAll("'", "''") + "'";
}

function duckdb(sql) {
  return new Promise((resolve, reject) => {
    const child = execFile('duckdb', ['-batch', '-bail', '-init', '/dev/null'], {
      timeout: TIMEOUT_MS,
      killSignal: 'SIGKILL',
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
    }, (error, stdout, stderr) => {
      if (error) reject(new Error('DuckDB: ' + (stderr.trim() || error.message)));
      else resolve(stdout);
    });
    child.stdin.on('error', reject);
    child.stdin.end(sql);
  });
}

export function extractSql(urls, directory, output) {
  const [xmin, ymin, xmax, ymax] = BBOX;
  const files = urls.map(sqlString).join(', ');
  const provinces = IT_REGIONS.map(sqlString).join(', ');
  return `
    SET memory_limit = '2 GiB';
    SET threads = 2;
    SET temp_directory = ${sqlString(directory)};
    SET max_temp_directory_size = '1 GiB';
    INSTALL httpfs;
    LOAD httpfs;
    INSTALL spatial;
    LOAD spatial;
    SET http_retries = 0;
    COPY (
      WITH eligible AS (
        SELECT id, version, names.primary AS name, taxonomy.primary AS category,
          basic_category, websites, phones, operating_status, sources,
          ST_X(geometry) AS longitude, ST_Y(geometry) AS latitude,
          list_filter(addresses, a -> upper(a.country) = 'CH'
            OR (upper(a.country) = 'IT' AND upper(trim(a.region)) IN (${provinces}))) AS addresses
        FROM read_parquet([${files}])
        WHERE bbox.xmin <= ${xmax} AND bbox.xmax >= ${xmin}
          AND bbox.ymin <= ${ymax} AND bbox.ymax >= ${ymin}
      )
      SELECT * FROM eligible WHERE len(addresses) > 0
      ORDER BY id
    ) TO ${sqlString(output)} (FORMAT JSON, ARRAY false, COMPRESSION gzip);
  `;
}

export async function inspectPayload(bytes) {
  if (!bytes.length || bytes.length > MAX_PAYLOAD_BYTES) throw new Error('payload Overture fuori limite');
  const counts = { CH: 0, IT: 0 };
  let rows = 0;
  const datasets = new Set();
  const licenses = new Set();
  let total = 0;
  let tail = '';
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const gunzip = Readable.from([bytes]).pipe(createGunzip());
  for await (const chunk of gunzip) {
    total += chunk.length;
    if (total > 2 * 1024 ** 3) throw new Error('payload Overture decompresso oltre limite');
    const lines = (tail + decoder.decode(chunk, { stream: true })).split('\n');
    tail = lines.pop();
    if (tail.length > 512 * 1024) throw new Error('riga Overture oltre limite');
    for (const line of lines) {
      const row = JSON.parse(line);
      if (typeof row.id !== 'string' || !row.id || !Array.isArray(row.addresses)
        || !row.addresses.length || !Array.isArray(row.sources) || !row.sources.length) {
        throw new Error('riga Overture incompatibile');
      }
      const [xmin, ymin, xmax, ymax] = BBOX;
      if (!Number.isFinite(row.longitude) || !Number.isFinite(row.latitude)
        || row.longitude < xmin || row.longitude > xmax || row.latitude < ymin || row.latitude > ymax) {
        throw new Error('coordinate Overture non valide');
      }
      const countries = new Set();
      for (const address of row.addresses) {
        const country = address?.country?.toUpperCase();
        if (country !== 'CH' && !(country === 'IT' && IT_REGIONS.includes(address.region?.trim().toUpperCase()))) {
          throw new Error('indirizzo fuori perimetro Overture');
        }
        countries.add(country);
      }
      rows++;
      for (const country of countries) counts[country]++;
      for (const source of row.sources) {
        if (typeof source?.dataset !== 'string' || !source.dataset) throw new Error('fonte Overture mancante');
        datasets.add(source.dataset);
        if (typeof source.license === 'string' && source.license) licenses.add(source.license);
      }
    }
  }
  if (tail + decoder.decode()) throw new Error('ultima riga Overture troncata');
  if (!counts.CH) throw new Error('estratto Overture senza sedi CH');
  return { rows, counts, datasets: [...datasets].sort(), licenses: [...licenses].sort() };
}

export function googleStorage(token) {
  async function request(path, { method = 'GET', params, body, type } = {}) {
    const url = new URL(path, STORAGE);
    url.search = new URLSearchParams(params);
    const headers = { authorization: 'Bearer ' + token };
    if (type) headers['content-type'] = type;
    const response = await fetch(url, {
      method, headers, body, redirect: 'error', signal: AbortSignal.timeout(90_000),
    });
    if (response.ok || response.status === 404 || response.status === 412) return response;
    await response.body?.cancel();
    throw Object.assign(new Error('Cloud Storage HTTP ' + response.status), { status: response.status });
  }

  async function responseJson(response) {
    return JSON.parse(await boundedBody(response, 32 * 1024));
  }

  async function read(name, limit, generation) {
    const endpoint = '/storage/v1/b/' + BUCKET + '/o/' + encodeURIComponent(name);
    if (!generation) {
      const metadata = await request(endpoint, { params: { fields: 'generation,size' } });
      if (metadata.status === 404) return null;
      const object = await responseJson(metadata);
      generation = object.generation;
      if (!/^\d+$/u.test(generation) || !/^\d+$/u.test(object.size) || Number(object.size) > limit) {
        throw new Error('metadati GCS Overture incompatibili');
      }
    }
    const media = await request(endpoint, { params: { alt: 'media', generation } });
    if (media.status === 404) return null;
    return { generation, bytes: await boundedBody(media, limit) };
  }

  async function write(name, bytes, type, ifGenerationMatch) {
    const response = await request('/upload/storage/v1/b/' + BUCKET + '/o', {
      method: 'POST', body: bytes, type, params: { name, uploadType: 'media', ifGenerationMatch, fields: 'generation' },
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Object.assign(new Error('scrittura GCS HTTP ' + response.status), { status: response.status });
    }
    const { generation } = await responseJson(response);
    if (!/^\d+$/u.test(generation)) throw new Error('generazione GCS mancante');
    return generation;
  }

  return {
    read,
    write,
    async inspectAccess() {
      const requested = ['storage.objects.get', 'storage.objects.create', 'storage.objects.delete'];
      const params = new URLSearchParams(requested.map(permission => ['permissions', permission]));
      const info = {};
      try {
        const response = await request('/storage/v1/b/' + BUCKET + '/iam/testPermissions', { params });
        info.bucketPermissions = (await responseJson(response)).permissions ?? [];
      } catch (error) {
        info.permissionProbe = error.status ?? 'unavailable';
      }
      try {
        const response = await request('/storage/v1/b/' + BUCKET, { params: { fields: 'retentionPolicy,lifecycle,softDeletePolicy' } });
        const bucket = await responseJson(response);
        info.retentionSeconds = bucket.retentionPolicy?.retentionPeriod ?? null;
        info.softDeleteSeconds = bucket.softDeletePolicy?.retentionDurationSeconds ?? null;
        info.hasLifecycle = Boolean(bucket.lifecycle?.rule?.length);
      } catch (error) {
        info.retentionProbe = error.status ?? 'unavailable';
      }
      return info;
    },
    async putImmutable(name, bytes, type) {
      try {
        return await write(name, bytes, type, '0');
      } catch (error) {
        if (error.status !== 412) throw error;
        const existing = await read(name, bytes.length);
        if (!existing?.bytes.equals(bytes)) throw new Error('oggetto Overture immutabile differente');
        return existing.generation;
      }
    },
  };
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length !== 1 || !['--dry-run', '--publish'].includes(argv[0])) {
    throw new Error('Uso: node scripts/prospect-refresh-overture.mjs --dry-run|--publish');
  }
  const publish = argv[0] === '--publish';
  if (publish && (process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REF !== 'refs/heads/main'
    || process.env.GITHUB_EVENT_NAME !== 'schedule' || process.env.GITHUB_REPOSITORY !== 'valerielinc-ops/frontaliere-si-o-no')) {
    throw new Error('pubblicazione riservata al giro mensile su main');
  }
  const creds = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON ?? '{}');
  const token = await getServiceAccountAccessToken(creds, publish
    ? 'https://www.googleapis.com/auth/devstorage.read_write' : 'https://www.googleapis.com/auth/devstorage.read_only');
  const store = googleStorage(token);
  const current = await currentOverture(store);
  if (!publish) {
    console.log(JSON.stringify({
      latestRead: current.generation === '0' ? 'absent' : 'verified',
      ...await store.inspectAccess(),
      publishPreconditionsVerified: false,
    }));
  }
  const selected = await selectOvertureShards();
  if (current.manifest && compareReleases(selected.release, current.manifest.release) < 0) {
    throw new Error('release STAC precedente alla versione pubblicata');
  }
  if (publish && current.manifest?.release === selected.release) {
    console.log(JSON.stringify({ release: selected.release, result: 'già pubblicata' }));
    return;
  }
  const directory = await mkdtemp(join(tmpdir(), 'prospector-overture-'));
  const relay = await openRangeRelay(selected.shards);
  try {
    const output = join(directory, 'places.jsonl.gz');
    await duckdb(extractSql(relay.urls, directory, output));
    const range = relay.metrics();
    if ((await stat(output)).size > MAX_PAYLOAD_BYTES) throw new Error('estratto Overture oltre limite');
    const bytes = await readFile(output);
    const summary = await inspectPayload(bytes);
    const manifest = {
      ...selected, bbox: BBOX, coordinates: 'GeoParquet Point, longitude (X) / latitude (Y)',
      geography: 'addresses[].country, Italian province in addresses[].region', ...summary, range,
      attribution: 'https://docs.overturemaps.org/attribution/',
    };
    const key = publish ? await publishOverture(store, current, manifest, bytes) : null;
    console.log(JSON.stringify({ ...manifest, bucketPrefix: PREFIX, publishedManifest: key, bytes: bytes.length, sha256: digest(bytes) }));
  } finally {
    await relay.close();
    await rm(directory, { recursive: true, force: true });
  }
}

if (isInvokedDirectly(import.meta.url)) {
  main().catch(error => {
    console.error('Overture: ' + error.message);
    process.exitCode = 1;
  });
}
