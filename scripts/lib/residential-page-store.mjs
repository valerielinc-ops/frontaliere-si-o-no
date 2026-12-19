/**
 * residential-page-store.mjs — archivio generico delle risposte HTTP lette da
 * un IP residenziale e consumate dalla VM al posto della richiesta di rete.
 *
 * Perche': i 38 membri Workday ricevono HTTP 429 al primo POST da un IP di
 * datacenter (GCP) e dal Mac residenziale rispondono 200. Il formato di alten
 * (`listing.html`, `detail-N.html`) non regge un POST JSON ne' centinaia di
 * pagine: qui l'unita' e' la RISPOSTA, indicizzata dalla richiesta
 * normalizzata (metodo + URL + corpo canonico).
 *
 * Formato (bucket `frontaliere-ticino-crawler`, `residential/<membro>/`):
 *   latest.json                         scritto PER ULTIMO
 *     { schema:1, format:'page-store/1', run:'runs/<YYYYMMDDTHHMMSSZ>/', fetchedAt,
 *       pages:<n voci>, complete:<bool>, host?, role? }
 *   runs/<ts>/manifest.json             indice senza corpi
 *     { schema:1, format, member, family, fetcher:'mac-residential', fetchedAt, complete,
 *       requests, storeFile, storeSha256, storeBytes, host?, role?,
 *       entries:[{ key, status, sha256, bytes }] }
 *   runs/<ts>/store.json.gz             { schema:1, format, member, family, fetchedAt,
 *       complete, entries:[{ key, method, url, body?, status, contentType, sha256, bytes, text }] }
 *
 * `complete:true` = il giro del Mac e' arrivato in fondo senza fermarsi (nessuna
 * 429, nessun tetto raggiunto) E la ripetizione senza rete ha trovato ogni
 * richiesta nello store. Solo allora la VM puo' azzerare il cooldown del membro;
 * con `complete:false` serve le sole richieste presenti e il resto va in rete.
 *
 * Il lettore riusa `createResidentialSource` di residential-snapshot.mjs (disco o
 * GCS col metadata server): nessun secondo codice di accesso a GCS.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  RESIDENTIAL_DEFAULT_MAX_AGE_MS,
  RESIDENTIAL_FETCHER,
  RESIDENTIAL_ROLES,
  createResidentialSource,
  residentialRunPath,
  sha256Hex,
} from './residential-snapshot.mjs';

export const PAGE_STORE_SCHEMA = 1;
export const PAGE_STORE_FORMAT = 'page-store/1';
export const PAGE_STORE_FILE = 'store.json.gz';
const FUTURE_SKEW_MS = 10 * 60 * 1000;
const RUN_RE = /^runs\/\d{8}T\d{6}Z\/$/;
const MEMBER_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
// Tetto di sicurezza dopo la decompressione: uno store vero e' di pochi MB.
const MAX_STORE_BYTES = 256 * 1024 * 1024;

/** @typedef {'store_missing'|'store_stale'|'store_corrupt'} PageStoreOutcome */

export class PageStoreError extends Error {
  /**
   * @param {PageStoreOutcome} outcome
   * @param {string} message
   */
  constructor(outcome, message) {
    super(message);
    this.name = 'PageStoreError';
    this.code = 'residential_page_store';
    this.outcome = outcome;
  }
}

export function isPageStoreError(error) {
  return error?.code === 'residential_page_store' || error?.name === 'PageStoreError';
}

// ---- chiave di richiesta ------------------------------------------------------

/** JSON con chiavi in ordine alfabetico a ogni livello: stessa stringa per lo stesso contenuto. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** URL senza fragment, host in minuscolo, query ordinata; un URL non valido resta com'e'. */
export function normalizeRequestUrl(raw) {
  try {
    const url = new URL(String(raw));
    url.hash = '';
    url.searchParams.sort();
    return url.toString();
  } catch {
    return String(raw);
  }
}

/** Corpo canonico: un JSON valido si riscrive con le chiavi ordinate, il resto resta com'e'. */
export function canonicalBody(body) {
  if (body === undefined || body === null || body === '') return '';
  const text = typeof body === 'string' ? body : Buffer.isBuffer(body) ? body.toString('utf8') : String(body);
  try {
    return canonicalJson(JSON.parse(text));
  } catch {
    return text;
  }
}

/**
 * Chiave della richiesta: `<METODO> <url normalizzato>` e, se c'e' un corpo,
 * ` #<sha256 del corpo canonico>`. Un GET e un POST dello stesso URL non si confondono;
 * due POST con gli stessi campi in ordine diverso si'. La variante opzionale
 * distingue due letture della stessa richiesta in fasi diverse del crawl.
 *
 * @param {{ method?: string, url: string, body?: unknown, storeVariant?: string }} request
 */
export function pageStoreKey({ method = 'GET', url, body, storeVariant } = {}) {
  const verb = String(method || 'GET').toUpperCase();
  const canonical = canonicalBody(body);
  const suffix = canonical ? ` #${sha256Hex(canonical).slice(0, 32)}` : '';
  return `${verb} ${normalizeRequestUrl(url)}${suffix}${storeVariant ? ` @${storeVariant}` : ''}`;
}

// ---- costruzione (lato fetcher) ---------------------------------------------------

/**
 * Voce di store da una risposta ricevuta. `text` e' il corpo come letto dalla rete.
 *
 * `location` e' l'header dei redirect (3xx): chi legge con `redirect: 'manual'` ne ha bisogno.
 *
 * @param {{ method?: string, url: string, body?: unknown, storeVariant?: string, status: number, contentType?: string, location?: string, text: string }} input
 */
export function buildPageStoreEntry({ method = 'GET', url, body, storeVariant, status, contentType = '', location = '', text }) {
  const buffer = Buffer.from(String(text), 'utf8');
  const canonical = canonicalBody(body);
  return {
    key: pageStoreKey({ method, url, body, storeVariant }),
    ...(storeVariant ? { storeVariant } : {}),
    method: String(method || 'GET').toUpperCase(),
    url: normalizeRequestUrl(url),
    ...(canonical ? { body: canonical } : {}),
    status,
    contentType: String(contentType || '').slice(0, 120),
    ...(location ? { location: String(location).slice(0, 2000) } : {}),
    sha256: sha256Hex(buffer),
    bytes: buffer.length,
    text: String(text),
  };
}

/**
 * Scrive su `stageDir` il run e (per ultimo) latest.json. Ritorna i percorsi relativi
 * dei file del run nell'ordine di upload. Le chiavi duplicate: vince l'ultima risposta.
 *
 * @param {{ stageDir: string, member: string, family?: string, fetchedAt: string, complete: boolean, requests?: number, entries: object[], host?: string, role?: string }} input
 */
export function writePageStoreFiles({ stageDir, member, family = 'generic', fetchedAt, complete, requests = 0, entries, host, role }) {
  const run = residentialRunPath(fetchedAt);
  const runDir = path.join(stageDir, run);
  fs.mkdirSync(runDir, { recursive: true });
  const byKey = new Map();
  for (const entry of entries) byKey.set(entry.key, entry);
  const unique = [...byKey.values()];
  const origin = {
    ...(typeof host === 'string' && host ? { host } : {}),
    ...(RESIDENTIAL_ROLES.includes(role) ? { role } : {}),
  };
  const store = {
    schema: PAGE_STORE_SCHEMA,
    format: PAGE_STORE_FORMAT,
    member,
    family,
    fetchedAt,
    complete: complete === true,
    entries: unique,
  };
  const storeBuffer = zlib.gzipSync(Buffer.from(JSON.stringify(store), 'utf8'), { level: 9 });
  fs.writeFileSync(path.join(runDir, PAGE_STORE_FILE), storeBuffer);
  const manifest = {
    schema: PAGE_STORE_SCHEMA,
    format: PAGE_STORE_FORMAT,
    member,
    family,
    fetcher: RESIDENTIAL_FETCHER,
    fetchedAt,
    complete: store.complete,
    requests,
    ...origin,
    storeFile: PAGE_STORE_FILE,
    storeSha256: sha256Hex(storeBuffer),
    storeBytes: storeBuffer.length,
    entries: unique.map((entry) => ({ key: entry.key, status: entry.status, sha256: entry.sha256, bytes: entry.bytes })),
  };
  fs.writeFileSync(path.join(runDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const pointer = {
    schema: PAGE_STORE_SCHEMA,
    format: PAGE_STORE_FORMAT,
    run,
    fetchedAt,
    pages: unique.length,
    complete: store.complete,
    ...origin,
  };
  fs.writeFileSync(path.join(stageDir, 'latest.json'), `${JSON.stringify(pointer, null, 2)}\n`);
  return { run, runFiles: [PAGE_STORE_FILE, 'manifest.json'], pointer, manifest, entries: unique.length };
}

// ---- lettura (lato VM) -------------------------------------------------------------

function parseJson(buffer, what, fail) {
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch (error) {
    throw fail('store_corrupt', `${what} is not valid JSON: ${error.message}`);
  }
}

/**
 * Legge e valida il solo puntatore `latest.json` di un membro (un file piccolo): chi deve solo sapere se
 * esiste uno store utilizzabile (il piano delle ondate) non scarica manifest e pagine.
 *
 * @param {{ member: string, bucket?: string, prefix?: string, now?: number, maxAgeMs?: number, dir?: string, fetchImpl?: typeof fetch }} options
 * @returns {Promise<{ pointer: object, ageMs: number, source: object, read: (relativePath: string) => Promise<Buffer | null>, fail: (outcome: string, message: string) => PageStoreError }>}
 * @throws {PageStoreError}
 */
export async function readResidentialPointer({
  member,
  now = Date.now(),
  maxAgeMs = RESIDENTIAL_DEFAULT_MAX_AGE_MS,
  ...sourceOptions
} = {}) {
  if (!MEMBER_RE.test(String(member || ''))) {
    throw new PageStoreError('store_corrupt', `invalid member name "${member}"`);
  }
  let source;
  try {
    source = createResidentialSource({ member, ...sourceOptions });
  } catch (error) {
    throw new PageStoreError('store_corrupt', `${member}: ${error.message}`);
  }
  const fail = (outcome, message) => new PageStoreError(outcome, `${member}: ${message} (${source.label})`);
  // Gli errori della sorgente (GCS irraggiungibile, file illeggibile) diventano esiti tipizzati dello store.
  const read = async (relativePath) => {
    try {
      return await source.read(relativePath);
    } catch (error) {
      const outcome = error?.outcome === 'snapshot_corrupt' ? 'store_corrupt' : 'store_missing';
      throw fail(outcome, error?.message || String(error));
    }
  };

  const pointerBuffer = await read('latest.json');
  if (!pointerBuffer) throw fail('store_missing', 'latest.json not found');
  const pointer = parseJson(pointerBuffer, 'latest.json', fail);
  if (pointer?.schema !== PAGE_STORE_SCHEMA || pointer.format !== PAGE_STORE_FORMAT
    || typeof pointer.run !== 'string' || !RUN_RE.test(pointer.run) || typeof pointer.complete !== 'boolean') {
    throw fail('store_corrupt', 'latest.json is not a page-store pointer');
  }
  const fetchedMs = Date.parse(pointer.fetchedAt);
  if (!Number.isFinite(fetchedMs)) throw fail('store_corrupt', 'latest.json has an invalid fetchedAt');
  if (fetchedMs > now + FUTURE_SKEW_MS) throw fail('store_corrupt', 'latest.json fetchedAt is in the future');
  const ageMs = Math.max(0, now - fetchedMs);
  // un'eta' esattamente uguale al limite e' ancora valida (≤ 36 h, estremo incluso)
  if (ageMs > maxAgeMs) {
    throw fail('store_stale', `store is ${Math.round(ageMs / 3_600_000)}h old (limit ${Math.round(maxAgeMs / 3_600_000)}h)`);
  }
  return { pointer, ageMs, source, read, fail };
}

/**
 * Legge e valida l'ultimo store di un membro.
 *
 * @param {{ member: string, bucket?: string, prefix?: string, now?: number, maxAgeMs?: number, dir?: string, fetchImpl?: typeof fetch }} options
 * @returns {Promise<PageStore>}
 * @throws {PageStoreError}
 */
export async function readResidentialPageStore(options = {}) {
  const { member } = options;
  const { pointer, ageMs, source, read, fail } = await readResidentialPointer(options);

  const manifestBuffer = await read(`${pointer.run}manifest.json`);
  if (!manifestBuffer) throw fail('store_corrupt', `${pointer.run}manifest.json is missing`);
  const manifest = parseJson(manifestBuffer, 'manifest.json', fail);
  if (manifest?.schema !== PAGE_STORE_SCHEMA || manifest.format !== PAGE_STORE_FORMAT || manifest.member !== member
    || manifest.storeFile !== PAGE_STORE_FILE || typeof manifest.storeSha256 !== 'string' || !Array.isArray(manifest.entries)) {
    throw fail('store_corrupt', 'manifest.json has an unexpected shape');
  }
  if (manifest.fetchedAt !== pointer.fetchedAt || manifest.complete !== pointer.complete || manifest.entries.length !== pointer.pages) {
    throw fail('store_corrupt', 'manifest.json does not match latest.json');
  }

  const storeBuffer = await read(`${pointer.run}${PAGE_STORE_FILE}`);
  if (!storeBuffer) throw fail('store_corrupt', `${PAGE_STORE_FILE} is missing`);
  if (sha256Hex(storeBuffer) !== manifest.storeSha256
    || (Number.isFinite(manifest.storeBytes) && manifest.storeBytes !== storeBuffer.length)) {
    throw fail('store_corrupt', `${PAGE_STORE_FILE} does not match its sha256`);
  }
  let store;
  try {
    store = JSON.parse(zlib.gunzipSync(storeBuffer, { maxOutputLength: MAX_STORE_BYTES }).toString('utf8'));
  } catch (error) {
    throw fail('store_corrupt', `${PAGE_STORE_FILE} cannot be decoded: ${error.message}`);
  }
  if (store?.schema !== PAGE_STORE_SCHEMA || store.format !== PAGE_STORE_FORMAT || store.member !== member
    || store.fetchedAt !== pointer.fetchedAt || store.complete !== pointer.complete || !Array.isArray(store.entries)
    || store.entries.length !== manifest.entries.length) {
    throw fail('store_corrupt', `${PAGE_STORE_FILE} does not match its manifest`);
  }

  const entries = new Map();
  for (let index = 0; index < store.entries.length; index += 1) {
    const entry = store.entries[index];
    const indexed = manifest.entries[index];
    if (!entry || typeof entry.key !== 'string' || typeof entry.text !== 'string' || typeof entry.sha256 !== 'string'
      || !Number.isFinite(entry.status) || indexed?.key !== entry.key || indexed.sha256 !== entry.sha256) {
      throw fail('store_corrupt', 'store holds an invalid entry');
    }
    if (entries.has(entry.key)) throw fail('store_corrupt', `duplicate key ${entry.key.slice(0, 80)}`);
    if (sha256Hex(Buffer.from(entry.text, 'utf8')) !== entry.sha256) {
      throw fail('store_corrupt', `entry ${entry.key.slice(0, 80)} does not match its sha256`);
    }
    if (pageStoreKey({ method: entry.method, url: entry.url, body: entry.body, storeVariant: entry.storeVariant }) !== entry.key) {
      throw fail('store_corrupt', `entry ${entry.key.slice(0, 80)} does not match its request`);
    }
    entries.set(entry.key, entry);
  }
  return {
    member,
    run: pointer.run,
    fetchedAt: pointer.fetchedAt,
    ageMs,
    complete: pointer.complete,
    family: typeof store.family === 'string' ? store.family : 'generic',
    manifest,
    entries,
    source: source.label,
  };
}

/** @typedef {{ member: string, run: string, fetchedAt: string, ageMs: number, complete: boolean, family: string, manifest: object, entries: Map<string, any>, source: string }} PageStore */

/**
 * Cerca una richiesta in uno store gia' letto e conta hit/miss. Ritorna la voce o null.
 *
 * @param {PageStore} store
 */
export function createPageStoreLookup(store) {
  const counters = { hits: 0, misses: 0 };
  return {
    store,
    counters,
    get(request) {
      const entry = store.entries.get(pageStoreKey(request)) ?? null;
      if (entry) counters.hits += 1;
      else counters.misses += 1;
      return entry;
    },
  };
}
