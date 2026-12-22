import { createHash } from 'node:crypto';
import { chmod, link, lstat, mkdtemp, rm, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable, Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { resolveSwissLocalityCanton } from '../../swiss-locality-directory.mjs';
import { NON_PLATFORM_HOSTS } from '../config.mjs';
import { verifiedEmployerDomain } from '../platform-registry.mjs';
import { normalizeCompanyName } from '../coverage.mjs';
import { parseDiscoveryWebsite } from '../registrable.mjs';
import { BBOX, IT_REGIONS, MAX_PAYLOAD_BYTES, PREFIX, digest } from './overture.mjs';

const MAX_UNPACKED = 2 * 1024 ** 3;
const MAX_DATABASE = 256 * 1024 ** 2;
const MAX_TOTAL_PAYLOAD = 256 * 1024 ** 2;
const MAX_LINE = 512 * 1024;
const INDEX_VERSION = 1;
const DISCOVER_CATEGORIES = ['hotel', 'hospital'];
const TICINO_REGIONS = ['CH-TI', 'TI', 'TICINO'];
const DISCOVER_ROW_LIMIT = 100;
const DISCOVER_DOMAIN_LIMIT = 10;
export const OVERTURE_DISCOVER_QUERIES = Object.freeze(Object.fromEntries(DISCOVER_CATEGORIES.map(category => [
  category,
  `
    SELECT domain, locality, postcode
    FROM places INDEXED BY place_discover_${category}
    WHERE country = 'CH' AND category = '${category}' AND region = ?
    ORDER BY rowid LIMIT ?
  `,
])));
const HASH = /^[0-9a-f]{64}$/u;

class InvalidOverture extends Error {}

function loadJson(bytes) {
  try {
    return JSON.parse(bytes);
  } catch {
    throw new InvalidOverture('JSON incompatibile');
  }
}

function manifestRelease(key) {
  if (typeof key !== 'string' || !key.startsWith(PREFIX)) return null;
  const [release, name, ...rest] = key.slice(PREFIX.length).split('/');
  return /^\d{4}-\d{2}-\d{2}\.\d{1,6}$/u.test(release) && !rest.length
    && /^manifest-[0-9a-f]{64}\.json$/u.test(name) ? release : null;
}

function validateManifest(manifest, release) {
  if (manifest?.version !== 1 || manifest.release !== release || !/^2\.1\.\d+$/u.test(manifest.schema)
    || !HASH.test(manifest.sha256) || manifest.payload !== PREFIX + release + '/places-' + manifest.sha256 + '.jsonl.gz'
    || !/^\d+$/u.test(manifest.payloadGeneration) || !Number.isSafeInteger(manifest.bytes)
    || manifest.bytes < 1 || manifest.bytes > MAX_PAYLOAD_BYTES
    || !Number.isSafeInteger(manifest.rows) || manifest.rows < 1
    || !Number.isSafeInteger(manifest.counts?.CH) || manifest.counts.CH < 1 || manifest.counts.CH > manifest.rows
    || !Number.isSafeInteger(manifest.counts?.IT) || manifest.counts.IT < 0 || manifest.counts.IT > manifest.rows) {
    throw new InvalidOverture('manifest incompatibile');
  }
}

function fold(value) {
  return typeof value === 'string' ? value.normalize('NFKD').replace(/\p{M}+/gu, '')
    .toLowerCase().trim().replace(/\s+/gu, ' ') : '';
}

function initDatabase(db, maxDatabaseBytes) {
  const { page_size: pageSize } = db.prepare('PRAGMA page_size').get();
  db.exec('PRAGMA max_page_count = ' + Math.floor(maxDatabaseBytes / pageSize));
  db.exec(`
    PRAGMA cache_size = -16384;
    PRAGMA temp_store = FILE;
    PRAGMA user_version = ${INDEX_VERSION};
    CREATE TABLE source (release TEXT NOT NULL, schema TEXT NOT NULL, generation TEXT NOT NULL, sha256 TEXT NOT NULL);
    CREATE TABLE places (
      id TEXT NOT NULL, name TEXT NOT NULL, name_key TEXT NOT NULL, domain TEXT NOT NULL, category TEXT NOT NULL,
      country TEXT NOT NULL, region TEXT NOT NULL, locality TEXT NOT NULL, locality_key TEXT NOT NULL,
      postcode TEXT NOT NULL, latitude REAL NOT NULL, longitude REAL NOT NULL
    ) STRICT;
    BEGIN;
  `);
  return db.prepare('INSERT INTO places VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
}

async function buildDatabase(db, loadBody, manifest, limits) {
  const insert = initDatabase(db, limits.databaseBytes);
  const hash = createHash('sha256');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const counts = { CH: 0, IT: 0 };
  let rows = 0;
  let indexed = 0;
  let compressed = 0;
  let unpacked = 0;
  let pending = '';
  const [xmin, ymin, xmax, ymax] = BBOX;

  function consume(line) {
    if (line.length > MAX_LINE) throw new InvalidOverture('riga oltre limite');
    const row = loadJson(line);
    if (typeof row?.id !== 'string' || !row.id || !Array.isArray(row.addresses) || !row.addresses.length
      || !Number.isFinite(row.latitude) || !Number.isFinite(row.longitude)
      || row.latitude < ymin || row.latitude > ymax || row.longitude < xmin || row.longitude > xmax) {
      throw new InvalidOverture('riga Places incompatibile');
    }
    rows++;
    if (rows > manifest.rows) throw new InvalidOverture('più righe del manifest');
    const name = typeof row.name === 'string' ? row.name.slice(0, 240) : '';
    const nameKey = normalizeCompanyName(name);
    const category = fold(row.category || row.basic_category).slice(0, 120);
    const domains = new Set((Array.isArray(row.websites) ? row.websites : [])
      .filter(value => typeof value === 'string').map(value => parseDiscoveryWebsite(value)?.domain).filter(Boolean));
    const countries = new Set();
    for (const address of row.addresses) {
      const country = String(address?.country ?? '').trim().toUpperCase();
      const region = String(address?.region ?? '').trim().toUpperCase();
      if (country !== 'CH' && !(country === 'IT' && IT_REGIONS.includes(region))) {
        throw new InvalidOverture('indirizzo fuori dal perimetro Places');
      }
      countries.add(country);
      const locality = typeof address.locality === 'string' ? address.locality.slice(0, 200) : '';
      const postcode = typeof address.postcode === 'string' ? address.postcode.trim().slice(0, 16) : '';
      if (!nameKey || !locality || !postcode || row.operating_status === 'permanently_closed') continue;
      for (const domain of domains) {
        insert.run(row.id, name, nameKey, domain, category, country, region, locality, fold(locality), postcode, row.latitude, row.longitude);
        indexed++;
      }
    }
    for (const country of countries) counts[country]++;
  }

  const verify = new Transform({
    transform(chunk, _encoding, done) {
      compressed += chunk.length;
      try {
        limits.observeBytes(chunk.length);
      } catch (error) {
        return done(error);
      }
      if (compressed > manifest.bytes) return done(new InvalidOverture('payload oltre i byte dichiarati'));
      hash.update(chunk);
      done(null, chunk);
    },
  });
  const parse = new Writable({
    write(chunk, _encoding, done) {
      try {
        unpacked += chunk.length;
        if (unpacked > limits.unpackedBytes) throw new InvalidOverture('payload decompresso oltre limite');
        const lines = (pending + decoder.decode(chunk, { stream: true })).split('\n');
        pending = lines.pop();
        if (pending.length > MAX_LINE) throw new InvalidOverture('riga incompleta oltre limite');
        for (const line of lines) consume(line);
        done();
      } catch (error) {
        done(error);
      }
    },
  });
  const body = await loadBody();
  if (!body) throw new InvalidOverture('generazione del payload assente');
  await pipeline(Readable.from(body), verify, createGunzip(), parse);
  if (pending + decoder.decode() || compressed !== manifest.bytes || hash.digest('hex') !== manifest.sha256
    || rows !== manifest.rows || counts.CH !== manifest.counts.CH || counts.IT !== manifest.counts.IT) {
    throw new InvalidOverture('byte, checksum o conteggi discordanti');
  }
  db.prepare('INSERT INTO source VALUES (?, ?, ?, ?)').run(manifest.release, manifest.schema, manifest.payloadGeneration, manifest.sha256);
  db.exec(`
    CREATE INDEX place_identity ON places(country, name_key, postcode, locality_key, category);
    ${DISCOVER_CATEGORIES.map(category => `
      CREATE INDEX place_discover_${category} ON places(region)
        WHERE country = 'CH' AND category = '${category}';
    `).join('')}
    COMMIT;
  `);
  return { rows, indexed, compressed, unpacked };
}

/**
 * Prepare a single verified run-local database. No result path exists until
 * the entire gzip stream and its manifest agree. The caller keeps the
 * destination unique to the run and uses only a ready result.
 */
export async function prepareOvertureIndex(store, output, {
  databaseBytes = MAX_DATABASE, unpackedBytes = MAX_UNPACKED, totalPayloadBytes = MAX_TOTAL_PAYLOAD,
} = {}) {
  if (!Number.isSafeInteger(totalPayloadBytes) || totalPayloadBytes < 0 || totalPayloadBytes > MAX_TOTAL_PAYLOAD) {
    throw new Error('limite cumulativo payload incompatibile');
  }
  if (!isAbsolute(output)) throw new Error('l’indice Overture richiede un percorso assoluto');
  let transferred = 0;
  try {
    await lstat(output);
    return { outcome: 'unavailable', reason: 'output_exists', transferred };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  let pointer;
  try {
    const bytes = await store.read(PREFIX + 'latest.json', 16 * 1024);
    if (!bytes) return { outcome: 'unavailable', reason: 'missing_pointer', transferred };
    pointer = loadJson(bytes);
    if (pointer?.version !== 1 || !manifestRelease(pointer.current)
      || (pointer.previous !== null && (!manifestRelease(pointer.previous) || pointer.previous === pointer.current))) {
      return { outcome: 'unavailable', reason: 'invalid_pointer', transferred };
    }
  } catch {
    return { outcome: 'unavailable', reason: 'pointer_read_failed', transferred };
  }
  for (const [slot, key] of [['current', pointer.current], ['previous', pointer.previous]]) {
    if (!key) continue;
    const directory = await mkdtemp(join(dirname(output), '.overture-'));
    try {
      const release = manifestRelease(key);
      const bytes = await store.read(key, 256 * 1024);
      if (!bytes || key !== PREFIX + release + '/manifest-' + digest(bytes) + '.json') {
        throw new InvalidOverture('manifest assente o alterato');
      }
      const manifest = loadJson(bytes);
      validateManifest(manifest, release);
      if (manifest.bytes > totalPayloadBytes - transferred) throw new InvalidOverture('limite cumulativo payload');
      const temp = join(directory, 'places.sqlite');
      const db = new DatabaseSync(temp);
      let metrics;
      try {
        const loadBody = () => store.stream(manifest.payload, manifest.payloadGeneration, manifest.bytes);
        metrics = await buildDatabase(db, loadBody, manifest, {
          databaseBytes, unpackedBytes, observeBytes: count => {
            transferred += count;
            if (transferred > totalPayloadBytes) throw new InvalidOverture('limite cumulativo payload');
          },
        });
      } finally {
        db.close();
      }
      const dbBytes = (await stat(temp)).size;
      if (dbBytes > databaseBytes) throw new Error('indice fuori limite');
      await chmod(temp, 0o600);
      await link(temp, output);
      return { outcome: 'ready', slot, release, schema: manifest.schema, generation: manifest.payloadGeneration,
        sha256: manifest.sha256, path: output, dbBytes, transferred, ...metrics };
    } catch {
      // A failed attempt cannot publish a new path. Try only the named,
      // independently validated previous manifest before degrading to free sources.
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
  return { outcome: 'unavailable', reason: 'no_valid_generation', transferred };
}

export function openOvertureIndex(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const { user_version: version } = db.prepare('PRAGMA user_version').get();
    if (version !== INDEX_VERSION) throw new Error('versione indice Overture incompatibile');
    const source = db.prepare('SELECT release, schema, generation, sha256 FROM source').get();
    if (!source) throw new Error('sorgente indice Overture assente');
    const query = db.prepare(`
      SELECT id, name, domain, category, country, region, locality, postcode, latitude, longitude
      FROM places WHERE country = ? AND name_key = ? AND postcode = ? AND locality_key = ?
        AND (? = '' OR category = ?)
      LIMIT 21
    `);
    return {
      source,
      findByIdentity({ name, postcode, locality, category = '', country = 'CH' }) {
        if (!name || !postcode || !locality) return [];
        const categoryKey = fold(category);
        return query.all(country, normalizeCompanyName(name), String(postcode).trim(), fold(locality), categoryKey, categoryKey);
      },
      readDiscoverPartition(region, category, remainingRows) {
        return db.prepare(OVERTURE_DISCOVER_QUERIES[category]).iterate(region, Math.min(DISCOVER_ROW_LIMIT, remainingRows));
      },
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}


/** Read the prepared generation in bounded partitions and return aggregates only. */
export function observeOvertureDiscover(path, { store, coverage, platforms, webDomains, webOutcome }) {
  const p6Records = store.employerRegistry?.records;
  const report = {
    state: path ? 'index_unavailable' : 'index_absent',
    generation: null,
    coverage: {
      candidates: true,
      crawlers: 'checkout',
      web: webOutcome,
      p6CachedDomains: Boolean(p6Records),
      regions: TICINO_REGIONS,
    },
    categories: {},
    confirmed: 0,
    filed: 0,
  };
  if (!path) return report;

  let index;
  try {
    index = openOvertureIndex(path);
    const generation = index.source.generation;
    if (!/^\d{1,30}$/u.test(generation)) return report;

    const known = new Set();
    const addKnown = (value) => {
      const domain = verifiedEmployerDomain(value);
      if (domain) known.add(domain);
    };
    for (const candidate of Object.values(store.candidates)) addKnown(candidate.domain);
    for (const domain of coverage.domains) addKnown(domain);
    for (const host of coverage.hosts) addKnown(host);
    for (const domain of webDomains) addKnown(domain);
    for (const record of Object.values(p6Records || {})) addKnown(record?.positive?.result?.domain);
    const shared = new Set(NON_PLATFORM_HOSTS);
    for (const [key, platform] of Object.entries(platforms)) {
      if (platform?.status === 'rejected') continue;
      const domain = verifiedEmployerDomain(platform?.domain || key);
      if (domain) shared.add(domain);
    }

    const categories = {};
    for (const category of DISCOVER_CATEGORIES) {
      const counts = { scanned: 0, invalidGeography: 0, excludedDomain: 0, alreadyKnown: 0, potentiallyNew: 0, capReached: false };
      for (const region of TICINO_REGIONS) {
        for (const row of index.readDiscoverPartition(region, category, DISCOVER_ROW_LIMIT - counts.scanned)) {
          counts.scanned++;
          const domain = verifiedEmployerDomain(row.domain);
          if (resolveSwissLocalityCanton(row.locality, { postalCode: row.postcode, exactPostalCode: true }) !== 'TI') {
            counts.invalidGeography++;
          } else if (!domain || shared.has(domain)) {
            counts.excludedDomain++;
          } else if (known.has(domain)) {
            counts.alreadyKnown++;
          } else {
            known.add(domain);
            counts.potentiallyNew++;
          }
          if (counts.scanned === DISCOVER_ROW_LIMIT || counts.potentiallyNew === DISCOVER_DOMAIN_LIMIT) {
            counts.capReached = true;
            break;
          }
        }
        if (counts.capReached) break;
      }
      categories[category] = counts;
    }
    return { ...report, state: 'ready', generation, categories };
  } catch {
    return { ...report, state: index ? 'index_incompatible' : 'index_unavailable' };
  } finally {
    index?.close();
  }
}
