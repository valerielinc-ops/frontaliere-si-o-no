/**
 * residential-snapshot.mjs — lettore (e costruttore del manifest) della copia
 * di una sorgente scaricata da un IP residenziale e caricata su GCS.
 *
 * Perche': alcune sorgenti (oggi `alten`) rispondono con una challenge
 * Cloudflare a ogni IP di datacenter e passano da un IP residenziale. Il Mac
 * del proprietario scarica SOLO le pagine pubbliche e le carica nel bucket; la
 * VM le legge qui e le passa al parser di sempre. Nessun dato derivato viaggia
 * dal Mac: parser, guardie e commit restano nella pipeline normale.
 *
 * Formato (bucket `frontaliere-ticino-crawler`, prefisso `residential/<membro>/`):
 *   latest.json                         scritto PER ULTIMO
 *     { schema:1, run:'runs/<YYYYMMDDTHHMMSSZ>/', fetchedAt, pages:<n>, host?, role? }
 *   runs/<ts>/manifest.json
 *     { schema:1, member, fetcher:'mac-residential', fetchedAt, host?, role?,
 *       pages:[{ kind:'listing'|'detail', url, file, status, title, sha256, bytes }] }
 *   runs/<ts>/listing.html, runs/<ts>/detail-<n>.html
 *
 * `host` (nome corto della macchina che ha scaricato) e `role` ('primary' o
 * 'secondary') sono informativi: dicono quale Mac ha prodotto la copia. Il
 * lettore li ignora (non entrano in nessuna validazione).
 *
 * Solo `fetch` nativo e il metadata server di GCP: nessuna dipendenza nuova,
 * cosi' gira nel container della VM e su Cloud Run senza toccare l'immagine.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isCloudflareChallenge } from './cloudflare-challenge.mjs';

export const RESIDENTIAL_BUCKET = 'frontaliere-ticino-crawler';
export const RESIDENTIAL_PREFIX = 'residential';
export const RESIDENTIAL_SCHEMA = 1;
export const RESIDENTIAL_FETCHER = 'mac-residential';
export const RESIDENTIAL_DEFAULT_MAX_AGE_MS = 36 * 60 * 60 * 1000;
// Tolleranza per un orologio del Mac avanti rispetto alla VM.
const FUTURE_SKEW_MS = 10 * 60 * 1000;
const METADATA_TOKEN_URL = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';
const GCS_REQUEST_TIMEOUT_MS = 15_000;

const MEMBER_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
const RUN_RE = /^runs\/\d{8}T\d{6}Z\/$/;
const PAGE_FILE_RE = /^(?:listing|detail-\d{1,3})\.html$/;

/** @typedef {'snapshot_missing'|'snapshot_stale'|'snapshot_corrupt'|'snapshot_challenge'} ResidentialOutcome */

export class ResidentialSnapshotError extends Error {
  /**
   * @param {ResidentialOutcome} outcome
   * @param {string} message
   */
  constructor(outcome, message) {
    super(message);
    this.name = 'ResidentialSnapshotError';
    this.code = 'residential_snapshot';
    this.outcome = outcome;
  }
}

export function isResidentialSnapshotError(error) {
  return error?.code === 'residential_snapshot' || error?.name === 'ResidentialSnapshotError';
}

export function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/** `20261216T073015Z` da una data. */
export function residentialRunId(date) {
  return new Date(date).toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '');
}

export function residentialRunPath(date) {
  return `runs/${residentialRunId(date)}/`;
}

export function residentialObjectName(member, relativePath, prefix = RESIDENTIAL_PREFIX) {
  return `${prefix}/${member}/${relativePath}`;
}

function titleOf(html) {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(String(html || ''));
  return match ? match[1].replace(/\s+/g, ' ').trim() : '';
}

export const RESIDENTIAL_ROLES = ['primary', 'secondary'];
const HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

/**
 * Origine della copia, da `RESIDENTIAL_HOST` / `RESIDENTIAL_ROLE` (o argomenti).
 * Host di default: nome corto della macchina. Un ruolo diverso da
 * primary|secondary e' un errore di configurazione, non si scrive a meta'.
 *
 * @param {{ env?: Record<string, string | undefined>, hostname?: string }} [options]
 * @returns {{ host: string, role?: 'primary' | 'secondary' }}
 */
export function residentialOrigin({ env = process.env, hostname = os.hostname() } = {}) {
  const rawHost = String(env.RESIDENTIAL_HOST || '').trim() || String(hostname || '').split('.')[0];
  const host = HOST_RE.test(rawHost) ? rawHost : 'unknown';
  const rawRole = String(env.RESIDENTIAL_ROLE || '').trim();
  if (rawRole && !RESIDENTIAL_ROLES.includes(rawRole)) {
    throw new Error(`RESIDENTIAL_ROLE "${rawRole}" non valido (ammessi: ${RESIDENTIAL_ROLES.join(', ')})`);
  }
  return rawRole ? { host, role: rawRole } : { host };
}

function originFields({ host, role }) {
  return {
    ...(typeof host === 'string' && host ? { host } : {}),
    ...(RESIDENTIAL_ROLES.includes(role) ? { role } : {}),
  };
}

/**
 * Manifest schema 1 dal lato del fetcher. `pages` porta gia' sha256/bytes.
 * @param {{ member: string, fetchedAt: string, pages: object[], host?: string, role?: string }} input
 */
export function buildResidentialManifest({ member, fetchedAt, pages, host, role }) {
  return {
    schema: RESIDENTIAL_SCHEMA,
    member,
    fetcher: RESIDENTIAL_FETCHER,
    fetchedAt,
    ...originFields({ host, role }),
    pages: pages.map((page) => ({
      kind: page.kind,
      url: page.url,
      file: page.file,
      status: page.status,
      title: page.title,
      sha256: page.sha256,
      bytes: page.bytes,
    })),
  };
}

export function buildResidentialPointer({ run, fetchedAt, pages, host, role }) {
  return { schema: RESIDENTIAL_SCHEMA, run, fetchedAt, pages, ...originFields({ host, role }) };
}

/** Sorgente su disco: `dir` e' la copia locale di `residential/<membro>/`. */
function diskSource(dir) {
  return {
    label: `dir ${dir}`,
    async read(relativePath) {
      const target = path.join(dir, relativePath);
      try {
        return fs.readFileSync(target);
      } catch (error) {
        if (error?.code === 'ENOENT') return null;
        throw new ResidentialSnapshotError('snapshot_corrupt', `cannot read ${relativePath}: ${error.message}`);
      }
    },
  };
}

/** Sorgente GCS: JSON API con il token del metadata server. */
function gcsSource({ bucket, member, prefix, fetchImpl }) {
  let tokenPromise = null;
  const getToken = () => {
    tokenPromise ||= (async () => {
      const response = await fetchImpl(METADATA_TOKEN_URL, {
        headers: { 'Metadata-Flavor': 'Google' },
        signal: AbortSignal.timeout(GCS_REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`metadata server HTTP ${response.status}`);
      const body = await response.json();
      if (!body?.access_token) throw new Error('metadata server returned no access_token');
      return body.access_token;
    })();
    return tokenPromise;
  };
  return {
    label: `gs://${bucket}/${prefix}/${member}/`,
    async read(relativePath) {
      let token;
      try {
        token = await getToken();
      } catch (error) {
        throw new ResidentialSnapshotError('snapshot_missing', `cannot get a GCS token: ${error.message}`);
      }
      const name = residentialObjectName(member, relativePath, prefix);
      const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(name)}?alt=media`;
      let response;
      try {
        response = await fetchImpl(url, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(GCS_REQUEST_TIMEOUT_MS),
        });
      } catch (error) {
        throw new ResidentialSnapshotError('snapshot_missing', `GCS read of ${name} failed: ${error.message}`);
      }
      if (response.status === 404) return null;
      if (!response.ok) {
        throw new ResidentialSnapshotError('snapshot_missing', `GCS read of ${name} returned HTTP ${response.status}`);
      }
      return Buffer.from(await response.arrayBuffer());
    },
  };
}

/**
 * Sorgente di lettura di `residential/<membro>/`: su disco se `dir` e' dato,
 * altrimenti GCS (token del metadata server). Condivisa dai lettori (snapshot
 * di pagine e page-store): `read(relativePath)` ritorna un Buffer o null.
 *
 * @param {{ member: string, bucket?: string, prefix?: string, dir?: string, fetchImpl?: typeof fetch }} options
 * @returns {{ label: string, read: (relativePath: string) => Promise<Buffer | null> }}
 */
export function createResidentialSource({
  member,
  bucket = process.env.JOBS_RESIDENTIAL_BUCKET || RESIDENTIAL_BUCKET,
  prefix = RESIDENTIAL_PREFIX,
  dir = process.env.JOBS_RESIDENTIAL_SNAPSHOT_DIR || '',
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!MEMBER_RE.test(String(member || ''))) {
    throw new ResidentialSnapshotError('snapshot_corrupt', `invalid member name "${member}"`);
  }
  return dir ? diskSource(dir) : gcsSource({ bucket, member, prefix, fetchImpl });
}

/**
 * Comandi `gcloud storage` per caricare un run: i file del run prima,
 * `latest.json` per ultimo (rispetta CLOUDSDK_CONFIG).
 *
 * @param {{ stageDir: string, run: string, runFiles: string[], member: string, bucket?: string, prefix?: string }} input
 */
export function planResidentialUploads({ stageDir, run, runFiles, member, bucket = RESIDENTIAL_BUCKET, prefix = RESIDENTIAL_PREFIX }) {
  const runDest = `gs://${bucket}/${residentialObjectName(member, run, prefix)}`;
  return [{
    args: ['storage', 'cp', '--quiet', ...runFiles.map((file) => path.join(stageDir, run, file)), runDest],
  }, {
    args: ['storage', 'cp', '--quiet', path.join(stageDir, 'latest.json'), `gs://${bucket}/${residentialObjectName(member, 'latest.json', prefix)}`],
  }];
}

function parseJson(buffer, what) {
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch (error) {
    throw new ResidentialSnapshotError('snapshot_corrupt', `${what} is not valid JSON: ${error.message}`);
  }
}

/**
 * Legge e valida l'ultima copia di un membro.
 *
 * @param {{ member: string, bucket?: string, prefix?: string, now?: number, maxAgeMs?: number, dir?: string, fetchImpl?: typeof fetch }} options
 * @returns {Promise<{ member: string, run: string, fetchedAt: string, ageMs: number, manifest: object, pages: Array<object & { html: string }>, source: string }>}
 * @throws {ResidentialSnapshotError}
 */
export async function readResidentialSnapshot({
  member,
  bucket = process.env.JOBS_RESIDENTIAL_BUCKET || RESIDENTIAL_BUCKET,
  prefix = RESIDENTIAL_PREFIX,
  now = Date.now(),
  maxAgeMs = RESIDENTIAL_DEFAULT_MAX_AGE_MS,
  dir = process.env.JOBS_RESIDENTIAL_SNAPSHOT_DIR || '',
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!MEMBER_RE.test(String(member || ''))) {
    throw new ResidentialSnapshotError('snapshot_corrupt', `invalid member name "${member}"`);
  }
  const source = dir ? diskSource(dir) : gcsSource({ bucket, member, prefix, fetchImpl });
  const fail = (outcome, message) => new ResidentialSnapshotError(outcome, `${member}: ${message} (${source.label})`);

  const pointerBuffer = await source.read('latest.json');
  if (!pointerBuffer) throw fail('snapshot_missing', 'latest.json not found');
  const pointer = parseJson(pointerBuffer, 'latest.json');
  if (pointer?.schema !== RESIDENTIAL_SCHEMA || typeof pointer.run !== 'string' || !RUN_RE.test(pointer.run)) {
    throw fail('snapshot_corrupt', 'latest.json has an unexpected shape');
  }
  const fetchedMs = Date.parse(pointer.fetchedAt);
  if (!Number.isFinite(fetchedMs)) throw fail('snapshot_corrupt', 'latest.json has an invalid fetchedAt');
  if (fetchedMs > now + FUTURE_SKEW_MS) throw fail('snapshot_corrupt', 'latest.json fetchedAt is in the future');
  const ageMs = Math.max(0, now - fetchedMs);
  if (ageMs > maxAgeMs) {
    throw fail('snapshot_stale', `copy is ${Math.round(ageMs / 3_600_000)}h old (limit ${Math.round(maxAgeMs / 3_600_000)}h)`);
  }

  const manifestBuffer = await source.read(`${pointer.run}manifest.json`);
  if (!manifestBuffer) throw fail('snapshot_corrupt', `${pointer.run}manifest.json is missing`);
  const manifest = parseJson(manifestBuffer, 'manifest.json');
  if (manifest?.schema !== RESIDENTIAL_SCHEMA || manifest.member !== member || !Array.isArray(manifest.pages)) {
    throw fail('snapshot_corrupt', 'manifest.json has an unexpected shape');
  }
  if (manifest.fetchedAt !== pointer.fetchedAt || manifest.pages.length !== pointer.pages) {
    throw fail('snapshot_corrupt', 'manifest.json does not match latest.json');
  }
  if (manifest.pages.filter((page) => page?.kind === 'listing').length !== 1) {
    throw fail('snapshot_corrupt', 'manifest.json must hold exactly one listing page');
  }

  const pages = [];
  const seenFiles = new Set();
  for (const entry of manifest.pages) {
    if (!entry || !['listing', 'detail'].includes(entry.kind) || typeof entry.url !== 'string'
      || typeof entry.file !== 'string' || !PAGE_FILE_RE.test(entry.file) || seenFiles.has(entry.file)
      || typeof entry.sha256 !== 'string') {
      throw fail('snapshot_corrupt', 'manifest.json holds an invalid page entry');
    }
    seenFiles.add(entry.file);
    const buffer = await source.read(`${pointer.run}${entry.file}`);
    if (!buffer) throw fail('snapshot_corrupt', `${entry.file} is missing`);
    if (sha256Hex(buffer) !== entry.sha256 || (Number.isFinite(entry.bytes) && entry.bytes !== buffer.length)) {
      throw fail('snapshot_corrupt', `${entry.file} does not match its sha256`);
    }
    const html = buffer.toString('utf8');
    const title = titleOf(html) || String(entry.title || '');
    if (isCloudflareChallenge({ title, html, status: Number(entry.status) || 0 })
      || isCloudflareChallenge({ title: String(entry.title || ''), status: Number(entry.status) || 0 })) {
      throw fail('snapshot_challenge', `${entry.file} is an anti-bot challenge page`);
    }
    if (entry.status !== 200) throw fail('snapshot_corrupt', `${entry.file} was fetched with HTTP ${entry.status}`);
    pages.push({ ...entry, html });
  }

  return { member, run: pointer.run, fetchedAt: pointer.fetchedAt, ageMs, manifest, pages, source: source.label };
}

export const __test = { titleOf, RUN_RE, PAGE_FILE_RE };
