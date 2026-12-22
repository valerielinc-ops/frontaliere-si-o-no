#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
/**
 * Build the cross-border pharmacy catalogue.
 *
 * Inputs:
 *   - Ticino's official public-pharmacy PDF (converted with pdftotext);
 *   - Italy's daily Ministry of Health open-data JSON;
 *   - an optional OpenStreetMap extract for ODbL field enrichment.
 *
 * The importer is fail-closed for the Italian dataset and refuses to replace
 * a complete Ticino catalogue with a suspiciously short PDF parse.
 */

import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import { PHARMACY_TIME_ZONE } from '../services/pharmacies/time.mjs';
import { validatePharmacyReleaseContract } from '../services/pharmacies/release-contract-validator.mjs';
import {
  httpFetchAndReadWithRetry,
  httpFetchWithRetry,
  isConnectionLevelFetchError,
  isRetryBudgetExhausted,
  transportErrorKind,
  WAF_IP_BLOCK_STATUS,
} from './lib/transient-fetch.mjs';
import {
  BORDER_MINIMUMS,
  CATALOGUE_SNAPSHOT_PATH,
  DUTIES_SNAPSHOT_PATH,
  pharmacySnapshotSha256,
  releaseIdForContract,
  verifyPharmacyReleaseContract,
} from './lib/pharmacy-border-release-validation.mjs';

import {
  ITALY_BORDER_PROVINCES,
  ITALY_PHARMACY_DATASET_PAGE,
  TICINO_PHARMACY_AREA,
  TICINO_PHARMACY_DIRECTORY_URL,
  TICINO_PHARMACY_DIRECTORY_MIRROR_URL,
  TICINO_PHARMACY_PDF_URL,
  TICINO_PHARMACY_PDF_URLS,
  buildItalianBorderRecords,
  buildOsmQuery,
  buildTicinoCompleteRecords,
  discoverTicinoPharmacyPdfUrls,
  isTicinoPharmacyPdfUrl,
  mirrorTicinoPharmacyPdfUrl,
  mergeTicinoSecondaryRecords,
  normalizePharmacyRecordsForFallback,
  parseTicinoPdfText,
  rebuildUrlAliasesAfterSlugChange,
  slugifyPharmacy,
  ticinoCivic,
  uniqueSlug,
} from './lib/pharmacy-border-parser.mjs';
import { OFCT_REGIONS, parsePharmacyListTable } from './lib/pharmacy-ticino-parser.mjs';
import { reconcileRetiredTicinoSlugs, restoreTicinoPhones } from './lib/pharmacy-ticino-identity.mjs';
import {
  buildPharmacyEnrichmentSnapshot,
  enrichPharmacyRecords,
  extractPharmacyPdfText,
  validatePharmacyEnrichmentConfig,
} from './lib/pharmacy-enrichment.mjs';
import { TICINO_DUTY_REGIONS } from './lib/pharmacy-duty-regions.mjs';

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = resolve(REPO_ROOT, 'data');
const TICINO_CURRENT_PATH = resolve(DATA_DIR, 'pharmacies-ticino.json');
const TICINO_OUTPUT_PATH = resolve(DATA_DIR, 'pharmacies-ticino-complete.json');
const TICINO_RETIRED_PATH = resolve(DATA_DIR, 'pharmacy-ticino-retired.json');
const ITALY_OUTPUT_PATH = resolve(DATA_DIR, 'pharmacies-italy-border.json');
const ENRICHMENT_OUTPUT_PATH = resolve(DATA_DIR, 'pharmacy-enrichment.json');
const ENRICHMENT_SOURCES_PATH = resolve(DATA_DIR, 'pharmacy-enrichment-sources.json');
const FACEBOOK_DISCOVERY_PATH = process.env.PHARMACY_FACEBOOK_DISCOVERY_PATH
  ? resolve(process.env.PHARMACY_FACEBOOK_DISCOVERY_PATH)
  : null;
const DUTIES_PATH = resolve(DATA_DIR, 'pharmacy-duties-ticino.json');
const DUTIES_STATUS_PATH = resolve(DATA_DIR, 'pharmacy-duties-ticino-status.json');
const DUTY_STAGE_DIR = process.env.PHARMACY_DUTY_STAGE_DIR ? resolve(process.env.PHARMACY_DUTY_STAGE_DIR) : null;
const DUTIES_INPUT_PATH = DUTY_STAGE_DIR ? resolve(DUTY_STAGE_DIR, 'pharmacy-duties-ticino.json') : DUTIES_PATH;
const DUTIES_STATUS_INPUT_PATH = DUTY_STAGE_DIR
  ? resolve(DUTY_STAGE_DIR, 'pharmacy-duties-ticino-status.json')
  : DUTIES_STATUS_PATH;
const USER_AGENT = 'FrontaliereTicino-Bot/1.0 (+https://frontaliereticino.ch/bot)';
const DAY_MS = 24 * 60 * 60 * 1000;
const CATALOGUE_MAX_AGE_MS = 35 * DAY_MS;
const DUTIES_MAX_AGE_MS = 2 * DAY_MS;
const TICINO_PDF_RANGE_CHUNK_BYTES = 64 * 1024;
const TICINO_PDF_MAX_BYTES = 10 * 1024 * 1024;

export { BORDER_MINIMUMS, pharmacySnapshotSha256, verifyPharmacyReleaseContract };

export const TICINO_SECONDARY_SOURCE_URLS = Object.freeze(OFCT_REGIONS.map((region) => region.url));

function freshnessFor(fetchedAt, evaluatedAt, maxAgeMs) {
  const fetchedMs = typeof fetchedAt === 'string' ? Date.parse(fetchedAt) : NaN;
  const evaluatedMs = typeof evaluatedAt === 'string' ? Date.parse(evaluatedAt) : NaN;
  if (!Number.isFinite(fetchedMs) || !Number.isFinite(evaluatedMs)) return 'unknown';
  const ageMs = evaluatedMs - fetchedMs;
  return ageMs < 0 || ageMs > maxAgeMs ? 'stale' : 'fresh';
}

function oldestRegionFetch(duties) {
  const timestamps = duties
    .map((duty) => ({ value: duty?.fetchedAt, parsed: Date.parse(duty?.fetchedAt || '') }))
    .filter((entry) => Number.isFinite(entry.parsed))
    .sort((a, b) => a.parsed - b.parsed);
  return timestamps[0]?.value || null;
}

function buildRegionReleaseStatus(region, duties, sourceErrors, preservedRegions, evaluatedAt) {
  const regionDuties = duties.filter((duty) => duty?.coverageName === region.name);
  const preserved = preservedRegions.has(region.key);
  const regionError = sourceErrors.some((error) => String(error).startsWith(`${region.key}:`));
  const fetchedAt = oldestRegionFetch(regionDuties);
  const freshness = freshnessFor(fetchedAt, evaluatedAt, DUTIES_MAX_AGE_MS);
  const coverage = preserved || regionError
    ? 'partial'
    : regionDuties.length > 0 ? 'covered' : 'not_published';
  let state = 'fresh';
  if (regionDuties.some((duty) => duty?.status === 'conflicting')) state = 'conflicting';
  else if (regionDuties.length === 0) state = 'not_published';
  else if (freshness === 'unknown') state = 'unknown';
  else if (preserved || regionError) state = 'partial';
  else if (freshness === 'stale') state = 'stale';
  else if (regionDuties.every((duty) => Number.isFinite(Date.parse(duty.endsAt)) && Date.parse(duty.endsAt) <= Date.parse(evaluatedAt))) state = 'expired';
  return {
    name: region.name,
    sourceUrl: region.url,
    dutyCount: regionDuties.length,
    fetchedAt,
    freshness,
    coverage,
    state,
    preserved,
  };
}

function aggregateReleaseState(catalogueFreshness, dutiesFreshness, regions) {
  if (catalogueFreshness === 'unknown' || dutiesFreshness === 'unknown') return 'unknown';
  if (catalogueFreshness === 'stale' || dutiesFreshness === 'stale') return 'stale';
  const states = Object.values(regions).map((region) => region.state);
  if (states.includes('conflicting')) return 'conflicting';
  if (states.every((state) => state === 'not_published')) return 'not_published';
  if (states.every((state) => state === 'expired')) return 'expired';
  if (states.some((state) => state !== 'fresh')) return 'partial';
  return 'fresh';
}

function enrichmentConfigForRun(config) {
  const rawIds = process.env.PHARMACY_GOOGLE_PLACES_IDS_JSON;
  if (rawIds === undefined) return config;
  let ids;
  try {
    ids = JSON.parse(rawIds);
  } catch (error) {
    throw new Error(`Invalid PHARMACY_GOOGLE_PLACES_IDS_JSON: ${error.message}`);
  }
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || !id)) {
    throw new Error('PHARMACY_GOOGLE_PLACES_IDS_JSON must be a JSON array of non-empty strings');
  }
  return {
    ...config,
    providers: {
      ...config.providers,
      googlePlaces: {
        ...config.providers?.googlePlaces,
        pharmacyIds: ids,
      },
    },
  };
}

/**
 * Creates the same release metadata for the two snapshots. The payload hashes
 * exclude this metadata block to avoid a circular hash; the release digest
 * covers the complete contract representation except `releaseId` itself.
 * This binds scope, timezone, aggregate state and every regional status to the
 * exact catalogue+duties pair.
 */
export function buildPharmacyReleaseContract({ catalogue, duties, evaluatedAt }) {
  const catalogueFetchedAt = typeof catalogue?._fetchedAt === 'string' ? catalogue._fetchedAt : null;
  const dutiesFetchedAt = typeof duties?._fetchedAt === 'string' ? duties._fetchedAt : null;
  const evaluationTime = evaluatedAt || dutiesFetchedAt || catalogueFetchedAt;
  const catalogueSha256 = pharmacySnapshotSha256(catalogue);
  const dutiesSha256 = pharmacySnapshotSha256(duties);
  const snapshots = {
    catalogue: { path: CATALOGUE_SNAPSHOT_PATH, sha256: catalogueSha256, fetchedAt: catalogueFetchedAt },
    duties: { path: DUTIES_SNAPSHOT_PATH, sha256: dutiesSha256, fetchedAt: dutiesFetchedAt },
  };
  const preservedRegions = new Set(Array.isArray(duties?._preservedRegions) ? duties._preservedRegions : []);
  const sourceErrors = Array.isArray(duties?._errors) ? duties._errors : [];
  const dutiesList = Array.isArray(duties?.duties) ? duties.duties : [];
  const regions = Object.fromEntries(TICINO_DUTY_REGIONS.map((region) => [
    region.key,
    buildRegionReleaseStatus(region, dutiesList, sourceErrors, preservedRegions, evaluationTime),
  ]));
  const catalogueFreshness = freshnessFor(catalogueFetchedAt, evaluationTime, CATALOGUE_MAX_AGE_MS);
  const dutiesFreshness = freshnessFor(dutiesFetchedAt, evaluationTime, DUTIES_MAX_AGE_MS);
  const release = {
    version: 1,
    scope: {
      country: 'CH',
      canton: TICINO_PHARMACY_AREA,
      regions: TICINO_DUTY_REGIONS.map((region) => region.key),
    },
    timezone: PHARMACY_TIME_ZONE,
    state: aggregateReleaseState(catalogueFreshness, dutiesFreshness, regions),
    snapshots,
    regions,
  };
  return { ...release, releaseId: releaseIdForContract(release) };
}

/**
 * The border refresh is the final writer: it pairs the newly built catalogue
 * with the duty snapshot and status file before either is published. All
 * three files receive the same immutable release object.
 */
export function buildAtomicPharmacySnapshots({ catalogue, duties, status = {}, evaluatedAt }) {
  const release = buildPharmacyReleaseContract({ catalogue, duties, evaluatedAt });
  return {
    catalogue: { ...catalogue, _release: release },
    duties: { ...duties, _release: release },
    status: { ...status, _release: release },
  };
}

function option(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const asOf = option('--as-of') || new Date().toISOString().slice(0, 10);
const fetchedAt = new Date().toISOString();
const localItalyJson = option('--italy-json');
const localOsmJson = option('--osm-json');
const localTicinoText = option('--ticino-text');
const noOsm = process.argv.includes('--no-osm');
const noTicinoPdf = process.argv.includes('--no-ticino-pdf');

async function readJsonFile(filePath) {
  return JSON.parse(await readFile(resolve(filePath), 'utf8'));
}

async function readOptionalJsonFile(filePath, fallback) {
  try {
    return await readJsonFile(filePath);
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return fallback;
    throw error;
  }
}

async function readPreviousSnapshot(filePath, label) {
  try {
    const snapshot = await readJsonFile(filePath);
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot) || !Array.isArray(snapshot.pharmacies)) {
      throw new Error(`${label} snapshot must contain a pharmacies array`);
    }
    return snapshot;
  } catch (error) {
    // Only an absent snapshot means first execution. A parse error or any I/O
    // error must stop before a refresh can drop stable IDs, slugs or duties.
    if (error && typeof error === 'object' && error.code === 'ENOENT') return null;
    throw error;
  }
}

function recordsFromPayload(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.records)) return payload.records;
  if (Array.isArray(payload?.data)) return payload.data;
  return [];
}

export async function fetchText(url, { timeoutMs = 60_000, accept = '*/*', method = 'GET', body, headers = {} } = {}) {
  let response;
  try {
    response = await httpFetchWithRetry(url, {
      method,
      headers: { 'User-Agent': USER_AGENT, Accept: accept, 'Accept-Language': 'it,en;q=0.8', ...headers },
      ...(body === undefined ? {} : { body }),
      redirect: 'follow',
    }, {
      timeout: timeoutMs,
      label: 'pharmacy official source',
    });
  } catch (error) {
    const kind = transportErrorKind(error);
    const message = error instanceof Error ? error.message : String(error);
    const wrapped = new Error(`Failed to fetch ${url} (${kind}): ${message}`, { cause: error });
    if (isRetryBudgetExhausted(error)) wrapped.retryBudgetExhausted = true;
    throw wrapped;
  }
  if (!response.ok) {
    const error = new Error(`HTTP ${response.status} for ${url}`);
    error.status = response.status;
    if (isRetryBudgetExhausted(response)) error.retryBudgetExhausted = true;
    throw error;
  }
  return response.text();
}

async function fetchJson(url, init = {}) {
  return JSON.parse(await fetchText(url, { ...init, accept: 'application/json' }));
}

async function fetchBuffer(url) {
  let response;
  try {
    response = await httpFetchWithRetry(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/pdf,*/*' },
      redirect: 'follow',
    }, {
      timeout: 60_000,
      label: 'pharmacy official source',
    });
  } catch (error) {
    const kind = transportErrorKind(error);
    const message = error instanceof Error ? error.message : String(error);
    const wrapped = new Error(`Failed to fetch ${url} (${kind}): ${message}`, { cause: error });
    if (isRetryBudgetExhausted(error)) wrapped.retryBudgetExhausted = true;
    throw wrapped;
  }
  if (!response.ok) {
    const error = new Error(`HTTP ${response.status} for ${url}`);
    error.status = response.status;
    if (isRetryBudgetExhausted(response)) error.retryBudgetExhausted = true;
    throw error;
  }
  return Buffer.from(await response.arrayBuffer());
}

function isDatedTicinoPdfUrl(url) {
  try {
    return /[_-]\d{8}\.pdf$/i.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

function parseContentRange(value) {
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(String(value || ''));
  if (!match) return null;
  return { start: Number(match[1]), end: Number(match[2]), total: Number(match[3]) };
}

/**
 * Download a dated official Ticino PDF in bounded ranges when a runner cannot
 * complete a normal GET to the canton host. `If-Range` binds every chunk to
 * the same representation; an object changed mid-download is rejected rather
 * than producing a mixed catalogue.
 */
export async function fetchTicinoPdfByRanges(
  url,
  fetchImpl = globalThis.fetch,
  { chunkBytes = TICINO_PDF_RANGE_CHUNK_BYTES, maxBytes = TICINO_PDF_MAX_BYTES } = {},
) {
  if (!isDatedTicinoPdfUrl(url)) throw new Error(`Range fallback requires a dated Ticino PDF URL: ${url}`);
  if (!Number.isInteger(chunkBytes) || chunkBytes <= 0) throw new Error('Range chunk size must be a positive integer');
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) throw new Error('Range maximum size must be a positive integer');

  const readRange = async (start, end, validator = null) => httpFetchAndReadWithRetry(url, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/pdf,*/*',
      Range: `bytes=${start}-${end}`,
      ...(validator ? { 'If-Range': validator } : {}),
    },
    redirect: 'follow',
  }, {
    timeout: 30_000,
    label: 'Ticino pharmacy PDF range',
    fetchImpl,
    readResponse: async (response) => ({
      status: response.status,
      contentRange: response.headers.get('content-range'),
      validator: response.headers.get('etag') || response.headers.get('last-modified'),
      buffer: Buffer.from(await response.arrayBuffer()),
    }),
  });

  const first = await readRange(0, chunkBytes - 1);
  const firstRange = parseContentRange(first.contentRange);
  if (first.status !== 206 || !firstRange || firstRange.start !== 0
    || firstRange.end + 1 !== first.buffer.length || firstRange.total < first.buffer.length) {
    throw new Error(`Ticino PDF range response is invalid: ${first.status} ${first.contentRange || '<missing>'}`);
  }
  if (!first.validator) throw new Error('Ticino PDF range response has no ETag or Last-Modified validator');
  if (firstRange.total > maxBytes) throw new Error(`Ticino PDF exceeds the ${maxBytes}-byte range fallback cap`);

  const chunks = [first.buffer];
  for (let start = firstRange.end + 1; start < firstRange.total; start += chunkBytes) {
    const end = Math.min(firstRange.total - 1, start + chunkBytes - 1);
    const chunk = await readRange(start, end, first.validator);
    const range = parseContentRange(chunk.contentRange);
    if (chunk.status !== 206 || !range || range.start !== start || range.end !== end
      || range.total !== firstRange.total || chunk.buffer.length !== end - start + 1) {
      throw new Error(`Ticino PDF range response is invalid: ${chunk.status} ${chunk.contentRange || '<missing>'}`);
    }
    if (chunk.validator !== first.validator) {
      throw new Error('Ticino PDF changed while the ranged fallback was downloading it');
    }
    chunks.push(chunk.buffer);
  }

  const buffer = Buffer.concat(chunks);
  if (buffer.length !== firstRange.total || !buffer.subarray(0, 4).equals(Buffer.from('%PDF'))
    || !buffer.subarray(-1024).includes(Buffer.from('%%EOF'))) {
    throw new Error('Ticino PDF ranged fallback did not produce a complete PDF document');
  }
  return buffer;
}

/**
 * Fetch the official Ticino catalogue through the canonical host first, then
 * retry the same published PDF through the canton mirror when the primary
 * transport budget is exhausted. Persistent HTTP errors still fail closed.
 */
export async function fetchTicinoPdfDocument(
  fetchSource = fetchBuffer,
  fetchDirectory = fetchText,
  fetchRangeSource = fetchSource === fetchBuffer ? fetchTicinoPdfByRanges : null,
) {
  const failures = [];
  let lastError;
  for (const [index, sourceUrl] of TICINO_PHARMACY_PDF_URLS.entries()) {
    try {
      return { buffer: await fetchSource(sourceUrl), sourceUrl };
    } catch (error) {
      lastError = error;
      const isLegacyPdfMissing = Number(error?.status ?? error?.response?.status) === 404;
      const canTryAnotherOfficialSource = isLegacyPdfMissing
        || isRetryBudgetExhausted(error)
        || isConnectionLevelFetchError(error);
      failures.push({ sourceUrl, error, canTryAnotherOfficialSource });
      if (!canTryAnotherOfficialSource) throw error;
      if (fetchRangeSource && isDatedTicinoPdfUrl(sourceUrl)) {
        try {
          const buffer = await fetchRangeSource(sourceUrl);
          console.warn(`[import-pharmacies-border] ${sourceUrl} recovered through bounded HTTP ranges`);
          return { buffer, sourceUrl };
        } catch (rangeError) {
          const rangeCanTryAnotherOfficialSource = isRetryBudgetExhausted(rangeError)
            || isConnectionLevelFetchError(rangeError);
          failures.push({
            sourceUrl,
            error: rangeError,
            canTryAnotherOfficialSource: rangeCanTryAnotherOfficialSource,
            transport: 'range',
          });
        }
      }
      if (index === TICINO_PHARMACY_PDF_URLS.length - 1) break;
      const reason = isLegacyPdfMissing
        ? 'is no longer published'
        : 'failed at the transport layer after its bounded retry policy';
      console.warn(`[import-pharmacies-border] ${sourceUrl} ${reason}; trying the official Ticino mirror`);
    }
  }

  let directoryHtml;
  let directoryUrl;
  const directoryCandidates = [TICINO_PHARMACY_DIRECTORY_URL, TICINO_PHARMACY_DIRECTORY_MIRROR_URL];
  for (const [index, candidateUrl] of directoryCandidates.entries()) {
    try {
      directoryHtml = await fetchDirectory(candidateUrl, { accept: 'text/html' });
      directoryUrl = candidateUrl;
      break;
    } catch (error) {
      lastError = error;
      const canTryAnotherOfficialSource = isRetryBudgetExhausted(error) || isConnectionLevelFetchError(error);
      failures.push({
        sourceUrl: candidateUrl,
        error,
        canTryAnotherOfficialSource,
      });
      if (!canTryAnotherOfficialSource) throw error;
      if (index < directoryCandidates.length - 1) {
        console.warn(`[import-pharmacies-border] ${candidateUrl} failed; trying the official Ticino directory mirror`);
      }
    }
  }
  if (!directoryHtml || !directoryUrl) throw aggregateTicinoSourceFailure(failures, lastError);
  const discoveredUrl = discoverTicinoPharmacyPdfUrls(directoryHtml, directoryUrl).at(-1);
  const discoveredCandidates = [discoveredUrl, mirrorTicinoPharmacyPdfUrl(discoveredUrl)]
    .filter((url, index, candidates) => url && candidates.indexOf(url) === index);
  for (const sourceUrl of discoveredCandidates) {
    try {
      return { buffer: await fetchSource(sourceUrl), sourceUrl };
    } catch (error) {
      lastError = error;
      const isLegacyPdfMissing = Number(error?.status ?? error?.response?.status) === 404;
      const canPreserveAfterFailure = isLegacyPdfMissing
        || isRetryBudgetExhausted(error)
        || isConnectionLevelFetchError(error);
      failures.push({ sourceUrl, error, canTryAnotherOfficialSource: canPreserveAfterFailure });
      if (!canPreserveAfterFailure) throw error;
      if (sourceUrl !== discoveredCandidates.at(-1)) {
        console.warn(`[import-pharmacies-border] ${sourceUrl} failed; trying the official Ticino mirror`);
      }
    }
  }
  throw aggregateTicinoSourceFailure(failures, lastError);
}

function aggregateTicinoSourceFailure(failures, lastError = failures.at(-1)?.error) {
  const summary = failures
    .map(({ sourceUrl, error }) => `${sourceUrl}: ${transportErrorKind(error)}`)
    .join('; ');
  const aggregate = new Error(`All official Ticino pharmacy sources failed: ${summary}`, { cause: lastError });
  aggregate.sourceFailures = failures.map(({ sourceUrl, error, canTryAnotherOfficialSource, transport = 'get' }) => ({
    sourceUrl,
    transport,
    kind: transportErrorKind(error),
    message: error instanceof Error ? error.message : String(error),
    canTryAnotherSource: canTryAnotherOfficialSource,
  }));
  // The caller may safely preserve the previous snapshot only when every
  // failure was a bounded transport/missing-document outcome. A 403/401 or a
  // parse/validation error must remain a hard failure instead of becoming a
  // misleading stale-data success.
  if (failures.length > 0 && failures.every(({ canTryAnotherOfficialSource }) => canTryAnotherOfficialSource)) {
    aggregate.retryBudgetExhausted = true;
  }
  return aggregate;
}

export async function fetchTicinoPdfBuffer(fetchSource = fetchBuffer, fetchDirectory = fetchText) {
  return (await fetchTicinoPdfDocument(fetchSource, fetchDirectory)).buffer;
}

async function discoverItalyDownloadUrl() {
  if (process.env.PHARMACY_ITALY_DOWNLOAD_URL) return process.env.PHARMACY_ITALY_DOWNLOAD_URL;
  const page = await fetchText(ITALY_PHARMACY_DATASET_PAGE, { accept: 'text/html' });
  const matches = [...page.matchAll(/(?:https?:\/\/[^"'<>\s]+\/)?FRM_FARMA_5_\d{8}\.json/gi)]
    .map((match) => match[0]);
  const latest = matches.at(-1);
  if (!latest) throw new Error('Italian Ministry dataset page did not expose a JSON download URL');
  return latest.startsWith('http') ? latest : `https://www.dati.salute.gov.it/sites/default/files/opendata/${latest}`;
}

async function readItalyInput() {
  if (localItalyJson) {
    // A local fixture is an input convenience, never public provenance: do
    // not ship `/tmp/...` or a workstation path in the checked-in snapshot.
    return { records: recordsFromPayload(await readJsonFile(localItalyJson)), downloadUrl: ITALY_PHARMACY_DATASET_PAGE };
  }
  try {
    const downloadUrl = await discoverItalyDownloadUrl();
    return { records: recordsFromPayload(JSON.parse(await fetchText(downloadUrl, { accept: 'application/json' }))), downloadUrl };
  } catch (error) {
    if (!isRetryBudgetExhausted(error)) throw error;
    const message = error instanceof Error ? error.message : String(error);
    const sourceError = `Italian pharmacy catalogue refresh was not published after transient source failure: ${message}`;
    console.warn(`[import-pharmacies-border] ${sourceError}; preserving the previous snapshot`);
    return { records: null, downloadUrl: null, sourceError };
  }
}

async function readOsmInput() {
  if (noOsm) return { elements: [], source: null };
  if (localOsmJson) {
    const parsed = await readJsonFile(localOsmJson);
    return { elements: parsed.elements || [], source: localOsmJson };
  }
  try {
    const url = `https://overpass-api.de/api/interpreter?data=${encodeURIComponent(buildOsmQuery())}`;
    const parsed = JSON.parse(await fetchText(url, { timeoutMs: 120_000, accept: 'application/json' }));
    return { elements: parsed.elements || [], source: 'https://www.openstreetmap.org/' };
  } catch (error) {
    // OSM is optional enrichment. A rate limit or temporary Overpass outage
    // must not block the official identity/address refresh; the parser keeps a
    // warning and carries forward previously verified field-level enrichment.
    const message = error instanceof Error ? error.message : String(error);
    return { elements: [], source: null, warning: `OpenStreetMap enrichment unavailable: ${message}` };
  }
}

function ticinoSourceStatus(error) {
  return Number(error?.status ?? error?.response?.status);
}

function canUseTicinoSecondarySource(error) {
  const status = ticinoSourceStatus(error);
  return isRetryBudgetExhausted(error)
    || isConnectionLevelFetchError(error)
    || status === 404
    || WAF_IP_BLOCK_STATUS.has(status);
}

const sleep = (milliseconds) => new Promise((resolveSleep) => setTimeout(resolveSleep, milliseconds));

/**
 * Fetch the four OFCT anagraphic pages as a bounded secondary source.
 *
 * This connector is intentionally sequential and honours OFCT's published
 * crawl delay. It is a recovery/corroboration source: because Locarnese has
 * no equivalent OFCT anagraphic table, callers must merge these rows into a
 * known-complete snapshot instead of publishing this subset as a replacement.
 */
export async function fetchTicinoOfctCatalogue(
  fetchRegion = (url, options) => fetchText(url, options),
  { regions = OFCT_REGIONS, delayMs = 10_000, sleepFn = sleep } = {},
) {
  const rows = [];
  const sourceRegions = [];
  const warnings = [];
  const failures = [];

  for (let index = 0; index < regions.length; index += 1) {
    const region = regions[index];
    try {
      const html = await fetchRegion(region.url, { accept: 'text/html' });
      const parsed = parsePharmacyListTable(html);
      if (parsed.rows.length === 0) {
        throw new Error(`${region.key}: OFCT anagraphic table was empty or changed`);
      }
      rows.push(...parsed.rows.map((row) => ({ ...row, sourceUrl: region.url })));
      sourceRegions.push(region.key);
      if (parsed.skipped > 0) {
        warnings.push(`${region.key}: OFCT skipped ${parsed.skipped} malformed row(s)`);
      }
    } catch (error) {
      failures.push({
        region: region.key,
        sourceUrl: region.url,
        error,
        canPreserve: canUseTicinoSecondarySource(error),
      });
    }
    if (index < regions.length - 1 && delayMs > 0) await sleepFn(delayMs);
  }

  if (rows.length === 0) {
    const summary = failures
      .map(({ region, error }) => `${region}: ${transportErrorKind(error)}`)
      .join('; ');
    const aggregate = new Error(`All OFCT Ticino secondary sources failed: ${summary || 'no rows published'}`, {
      cause: failures.at(-1)?.error,
    });
    aggregate.sourceFailures = failures.map(({ region, sourceUrl, error, canPreserve }) => ({
      region,
      sourceUrl,
      status: ticinoSourceStatus(error) || null,
      message: error instanceof Error ? error.message : String(error),
      canPreserve,
    }));
    if (failures.length > 0 && failures.every(({ canPreserve }) => canPreserve)) {
      aggregate.retryBudgetExhausted = true;
    }
    throw aggregate;
  }

  if (failures.length > 0) {
    warnings.push(`OFCT secondary source partial: ${failures.map(({ region }) => region).join(', ')} unavailable`);
  }
  return {
    rows,
    sourceRegions,
    sourceUrls: sourceRegions.map((key) => regions.find((region) => region.key === key)?.url).filter(Boolean),
    warnings,
    failures: failures.map(({ region, sourceUrl, error }) => ({
      region,
      sourceUrl,
      status: ticinoSourceStatus(error) || null,
      message: error instanceof Error ? error.message : String(error),
    })),
  };
}

async function readTicinoPdfText() {
  if (localTicinoText) return { text: await readFile(resolve(localTicinoText), 'utf8'), source: localTicinoText };
  if (noTicinoPdf) return { text: '', source: null };
  const tempDir = await mkdtemp(resolve(tmpdir(), 'frontaliere-pharmacies-'));
  const pdfPath = resolve(tempDir, 'ticino-pharmacies.pdf');
  try {
    const document = await fetchTicinoPdfDocument();
    await writeFile(pdfPath, document.buffer);
    const { stdout } = await execFileAsync('pdftotext', ['-layout', pdfPath, '-'], { maxBuffer: 4 * 1024 * 1024 });
    return { text: stdout, source: document.sourceUrl };
  } catch (error) {
    if (!canUseTicinoSecondarySource(error)) throw error;
    try {
      const secondary = await fetchTicinoOfctCatalogue();
      const message = error instanceof Error ? error.message : String(error);
      const sourceError = `Ticino PDF unavailable; recovered ${secondary.rows.length} rows from OFCT: ${message}`;
      console.warn(`[import-pharmacies-border] ${sourceError}`);
      return {
        text: '',
        source: null,
        sourceError,
        secondaryRows: secondary.rows,
        secondarySourceRegions: secondary.sourceRegions,
        secondarySourceUrls: secondary.sourceUrls,
        secondaryWarnings: secondary.warnings,
        secondaryAttempted: true,
      };
    } catch (secondaryError) {
      const message = error instanceof Error ? error.message : String(error);
      const secondaryMessage = secondaryError instanceof Error ? secondaryError.message : String(secondaryError);
      const sourceError = `Ticino catalogue refresh was not published after bounded source failures: ${message}; ${secondaryMessage}`;
      console.warn(`[import-pharmacies-border] ${sourceError}; preserving the previous snapshot`);
      return { text: '', source: null, sourceError, secondaryAttempted: true };
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

export async function readPreviousTicino(filePath = TICINO_OUTPUT_PATH) {
  return (await readPreviousSnapshot(filePath, 'Ticino')) || { pharmacies: [] };
}

export async function readPreviousTicinoSnapshots({ completePath = TICINO_OUTPUT_PATH, legacyPath = TICINO_CURRENT_PATH } = {}) {
  const complete = await readPreviousSnapshot(completePath, 'Ticino');
  const legacy = await readPreviousSnapshot(legacyPath, 'Ticino legacy');
  if (!complete) return legacy || { pharmacies: [] };
  if (!legacy?.pharmacies?.length) return complete;
  const pharmacies = [...(complete.pharmacies || [])];
  const knownIds = new Set(pharmacies.map((pharmacy) => pharmacy.id));
  const usedSlugs = new Set(pharmacies.map((pharmacy) => pharmacy.slug).filter(Boolean));
  const legacyOnly = [];
  for (const pharmacy of legacy.pharmacies) {
    if (knownIds.has(pharmacy.id)) continue;
    // The complete snapshot owns the canonical slug. Legacy records remain in
    // the identity pool for duty reconciliation, but a fallback release must
    // still satisfy the global route uniqueness gate when the same venue was
    // emitted under different IDs by the two historical sources.
    const slug = typeof pharmacy.slug === 'string' && pharmacy.slug
      ? uniqueSlug(pharmacy.slug, usedSlugs)
      : pharmacy.slug;
    legacyOnly.push({
      record: slug === pharmacy.slug ? pharmacy : { ...pharmacy, slug },
      renamed: slug !== pharmacy.slug,
    });
    knownIds.add(pharmacy.id);
  }
  const mergedPharmacies = [...pharmacies, ...legacyOnly.map(({ record }) => record)];
  const canonicalSlugs = new Set(mergedPharmacies.map((pharmacy) => pharmacy.slug).filter(Boolean));
  return {
    ...complete,
    pharmacies: [
      ...pharmacies,
      ...legacyOnly.map(({ record, renamed }) => renamed
        ? rebuildUrlAliasesAfterSlugChange(record, canonicalSlugs)
        : record),
    ],
  };
}

export async function readPreviousItaly(filePath = ITALY_OUTPUT_PATH) {
  return (await readPreviousSnapshot(filePath, 'Italy')) || { pharmacies: [] };
}

async function readPreviousPharmacyEnrichment(filePath = ENRICHMENT_OUTPUT_PATH) {
  const snapshot = await readOptionalJsonFile(filePath, {
    schemaVersion: 1,
    generatedAt: new Date(0).toISOString(),
    records: {},
    warnings: [],
  });
  if (!snapshot || snapshot.schemaVersion !== 1 || typeof snapshot.records !== 'object' || Array.isArray(snapshot.records)) {
    throw new Error('Pharmacy enrichment snapshot must contain schemaVersion 1 and a records object');
  }
  return snapshot;
}

export async function readDutySnapshot(filePath = DUTIES_PATH) {
  const dataset = await readJsonFile(filePath);
  if (!dataset || typeof dataset !== 'object' || !Array.isArray(dataset.duties)) {
    throw new Error('Ticino duties snapshot must contain a duties array');
  }
  return dataset;
}

export async function readDutyPharmacyIds(filePath = DUTIES_PATH) {
  const dataset = await readDutySnapshot(filePath);
  return [...new Set(dataset.duties.map((duty) => duty?.pharmacyId).filter(Boolean))];
}

async function writeJson(filePath, payload) {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

function assertBorderRecords(records) {
  if (!records.length) throw new Error('Cross-border pharmacy import produced no records');
  const ids = new Set();
  const slugs = new Set();
  for (const pharmacy of records) {
    for (const field of ['id', 'name', 'slug', 'address', 'postalCode', 'city', 'country', 'sourceUrl', 'lastVerifiedAt']) {
      if (!String(pharmacy[field] || '').trim()) throw new Error(`Cross-border pharmacy is missing ${field}: ${JSON.stringify(pharmacy)}`);
    }
    if (pharmacy.country === 'IT' && !String(pharmacy.ministryId || '').trim()) {
      throw new Error(`Italian pharmacy is missing ministryId: ${pharmacy.id || pharmacy.name || '<unknown>'}`);
    }
    if (ids.has(pharmacy.id)) throw new Error(`Duplicate pharmacy id: ${pharmacy.id}`);
    if (slugs.has(pharmacy.slug)) throw new Error(`Duplicate pharmacy slug: ${pharmacy.slug}`);
    ids.add(pharmacy.id);
    slugs.add(pharmacy.slug);
    if (pharmacy.country === 'CH' && pharmacy.canton !== TICINO_PHARMACY_AREA) throw new Error(`Swiss pharmacy is outside Ticino: ${pharmacy.id}`);
    if (pharmacy.country === 'IT' && !ITALY_BORDER_PROVINCES.includes(pharmacy.province)) throw new Error(`Italian pharmacy is outside the configured border provinces: ${pharmacy.id}`);
    if (!['CH', 'IT'].includes(pharmacy.country)) throw new Error(`Unsupported pharmacy country: ${pharmacy.id}`);
  }
}

/**
 * Keeps a known-complete Italian snapshot when the official source exhausts
 * its transient retry budget. The old fetch timestamp is deliberately kept so
 * freshness/health consumers see stale data rather than a false fresh fetch.
 */
export function buildPreservedItalySnapshot(previous, sourceError) {
  const pharmacies = normalizePharmacyRecordsForFallback(previous?.pharmacies);
  if (pharmacies.length < BORDER_MINIMUMS.italy) {
    throw new Error(`Cannot preserve the Italian snapshot: only ${pharmacies.length} records (minimum ${BORDER_MINIMUMS.italy})`);
  }
  for (const [province, minimum] of Object.entries(BORDER_MINIMUMS.italyByProvince)) {
    const count = pharmacies.filter((pharmacy) => pharmacy.province === province).length;
    if (count < minimum) {
      throw new Error(`Cannot preserve the Italian snapshot: only ${count} records for ${province} (minimum ${minimum})`);
    }
  }
  assertBorderRecords(pharmacies);
  return {
    ...previous,
    _pharmacyCount: pharmacies.length,
    _errors: [String(sourceError || 'Italian catalogue refresh was not published; previous snapshot preserved')],
    _preserved: true,
    pharmacies,
  };
}

/**
 * Builds the Ticino catalogue payload before release metadata is attached.
 * A suspicious PDF parse keeps the previous payload and its last successful
 * `_fetchedAt`; the explicit marker makes the resulting release partial (or
 * stale when that preserved timestamp has aged out).
 */
export function buildTicinoCatalogueSnapshot({
  parsed,
  previous,
  fetchedAt,
  osmElements = [],
  requiredIds = [],
  sourceError = null,
  sourceUrl = TICINO_PHARMACY_PDF_URL,
  secondaryRows = [],
  secondarySourceRegions = [],
  secondarySourceUrls = [],
  secondaryWarnings = [],
}) {
  const rows = Array.isArray(parsed?.rows) ? parsed.rows : [];
  const warnings = [
    ...(Array.isArray(parsed?.warnings) ? parsed.warnings : []),
    ...secondaryWarnings,
  ];
  const previousPharmacies = Array.isArray(previous?.pharmacies) ? previous.pharmacies : [];
  const preserved = rows.length < BORDER_MINIMUMS.ticino;
  const secondaryRecovery = preserved
    && secondaryRows.length > 0
    && previousPharmacies.length >= BORDER_MINIMUMS.ticino;
  let pharmacies;
  let publishedFetchedAt = fetchedAt;
  let errors = [];

  if (secondaryRecovery) {
    pharmacies = mergeTicinoSecondaryRecords(secondaryRows, {
      previous: previousPharmacies,
      fetchedAt,
      osmElements,
      sourceUrl,
    });
    publishedFetchedAt = typeof previous?._fetchedAt === 'string' ? previous._fetchedAt : null;
    const recoveryMessage = sourceError
      || `PDF parse produced ${rows.length} records; refreshed ${secondaryRows.length} records from OFCT and preserved the complete snapshot`;
    warnings.push(recoveryMessage);
    errors = [recoveryMessage];
  } else if (preserved) {
    warnings.push(sourceError || `PDF parse produced ${rows.length} records; preserving the previous ${previousPharmacies.length}-record dataset`);
    pharmacies = normalizePharmacyRecordsForFallback(previousPharmacies);
    publishedFetchedAt = typeof previous?._fetchedAt === 'string' ? previous._fetchedAt : null;
    errors = [sourceError || 'Ticino catalogue refresh was not published; previous snapshot preserved'];
  } else {
    pharmacies = buildTicinoCompleteRecords(rows, {
      previous: previousPharmacies,
      fetchedAt,
      osmElements,
      requiredIds,
      sourceUrl,
    });
  }

  if (pharmacies.length < BORDER_MINIMUMS.ticino) {
    throw new Error(`Ticino import produced only ${pharmacies.length} records; refusing to publish a truncated dataset (minimum ${BORDER_MINIMUMS.ticino})`);
  }

  return {
    _source: preserved ? (previous?._source || sourceUrl) : sourceUrl,
    _sourceCanonical: TICINO_PHARMACY_PDF_URL,
    _sourceRegions: secondaryRecovery
      ? [...TICINO_SECONDARY_SOURCE_URLS]
      : (previous?._sourceRegions || []),
    ...(secondarySourceUrls.length > 0 ? { _sourceSecondary: [...secondarySourceUrls] } : {}),
    _sourcePublishedAt: previous?._sourcePublishedAt || '2026-01-15',
    _fetchedAt: publishedFetchedAt,
    _userAgent: USER_AGENT,
    _pharmacyCount: pharmacies.length,
    _errors: errors,
    _warnings: warnings,
    _scope: { country: 'CH', canton: TICINO_PHARMACY_AREA },
    ...(preserved ? { _preserved: true } : {}),
    pharmacies,
  };
}

function ticinoPhoneDigits(value) {
  return (value || '').replace(/\D/g, '');
}

function ofctIdentityKey({ name, postalCode, city }) {
  const normalizedName = slugifyPharmacy(name);
  const normalizedCity = slugifyPharmacy(city);
  if (!normalizedName || !normalizedCity || !/^\d{4}$/.test(postalCode ?? '')) return null;
  return [normalizedName, postalCode, normalizedCity].join('|');
}

/**
 * Repair a persisted ID borrowed from another pharmacy. The current record and
 * both legacy identities must be corroborated by two distinct addresses on the
 * same official regional catalogue. Every other conflict reaches the finalizer.
 */
export function repairTicinoCatalogueIdentityCollisions(previous, legacy, regionalRows, fetchedAt) {
  const previousById = new Map(previous.pharmacies.map((record) => [record.id, record]));
  const regionalByIdentity = new Map();
  for (const row of regionalRows) {
    const key = ofctIdentityKey(row);
    const address = slugifyPharmacy(row.address);
    if (!key || !address || !TICINO_SECONDARY_SOURCE_URLS.includes(row.sourceUrl)) continue;
    const rows = regionalByIdentity.get(key) || [];
    if (!rows.some((other) => other.sourceUrl === row.sourceUrl && slugifyPharmacy(other.address) === address)) {
      rows.push(row);
    }
    regionalByIdentity.set(key, rows);
  }

  const officialMatch = (record) => {
    if (record.sourceType !== 'official') return null;
    const rows = regionalByIdentity.get(ofctIdentityKey(record));
    const address = slugifyPharmacy(record.address);
    if (!address) return null;
    const matches = (rows || []).filter((row) => row.sourceUrl === record.sourceUrl
      && slugifyPharmacy(row.address) === address);
    return matches.length === 1 ? matches[0] : null;
  };
  const legacyById = new Map();
  const legacyByOfficialRow = new Map();
  for (const record of legacy.pharmacies) {
    const row = officialMatch(record);
    if (!row) continue;
    legacyById.set(record.id, row);
    const owners = legacyByOfficialRow.get(row) || [];
    owners.push(record);
    legacyByOfficialRow.set(row, owners);
  }
  const fullyCorroboratedIdentityGroup = (record) => {
    const rows = regionalByIdentity.get(ofctIdentityKey(record)) || [];
    // Larger homonym groups need group-level reconciliation, not pair repair.
    return rows.length > 0 && rows.length <= 2
      && rows.every((row) => legacyByOfficialRow.get(row)?.length === 1);
  };

  const currentOwnerMatches = (owner, observed, repairingId) => {
    if (!owner || owner.sourceType !== 'official') return false;
    const ownerRow = officialMatch(owner);
    if (ownerRow === observed) return true;
    if (ownerRow) {
      if (ofctIdentityKey(ownerRow) !== ofctIdentityKey(observed)
        || legacyById.get(owner.id) !== observed) return false;
      const reciprocalOwners = legacyByOfficialRow.get(ownerRow);
      if (reciprocalOwners?.length !== 1 || reciprocalOwners[0].id !== repairingId) return false;
      const reciprocalCurrent = previousById.get(repairingId);
      return Boolean(reciprocalCurrent && officialMatch(reciprocalCurrent) === observed);
    }
    if (!isTicinoPharmacyPdfUrl(owner.sourceUrl)) return false;

    // The canton PDF may spell out "Farmacia" and omit a street's given name.
    // Require the civic and official phone as independent corroboration.
    const name = (value) => slugifyPharmacy(value).replace(/^farmacia-/, '');
    const street = (value) => slugifyPharmacy(value).replace(/-\d+(?:-?[a-z])?$/, '');
    const civic = ticinoCivic(owner.address);
    const ownerStreet = street(owner.address);
    const [streetType, ...streetName] = ownerStreet.split('-');
    const ownerPhone = ticinoPhoneDigits(owner.phone);
    if (!civic || !streetName.length || !ownerPhone) return false;

    const matches = [...regionalByIdentity.values()].flat().filter((row) => {
      const regionalStreet = street(row.address);
      return owner.postalCode === row.postalCode
        && slugifyPharmacy(owner.city) === slugifyPharmacy(row.city)
        && name(owner.name) === name(row.name)
        && civic === ticinoCivic(row.address)
        && ownerPhone === ticinoPhoneDigits(row.phone)
        && (ownerStreet === regionalStreet
          || (regionalStreet.startsWith(`${streetType}-`) && regionalStreet.endsWith(`-${streetName.join('-')}`)));
    });
    return matches.length === 1 && matches[0] === observed;
  };

  const pharmacies = previous.pharmacies.map((record) => {
    const observed = officialMatch(record);
    const expected = legacyById.get(record.id);
    if (!observed || !expected || observed.sourceUrl !== expected.sourceUrl
      || observed.postalCode !== expected.postalCode
      || slugifyPharmacy(observed.city) !== slugifyPharmacy(expected.city)
      || slugifyPharmacy(observed.address) === slugifyPharmacy(expected.address)
      || !fullyCorroboratedIdentityGroup(record)
      || !fullyCorroboratedIdentityGroup(expected)) return record;
    const owners = legacyByOfficialRow.get(observed);
    const expectedOwners = legacyByOfficialRow.get(expected);
    if (owners?.length !== 1 || expectedOwners?.length !== 1
      || !currentOwnerMatches(previousById.get(owners[0].id), observed, record.id)) return record;

    // Rebuild from the corroborated site. The wrong site's enrichment must
    // not survive the repair, but the stable ID and canonical slug still do.
    const [restored] = buildTicinoCompleteRecords([expected], {
      previous: [{ ...expectedOwners[0], slug: record.slug }],
      fetchedAt,
    });
    return restored;
  });
  return { ...previous, pharmacies };
}

/**
 * Il PDF cantonale scrive il civico con la lettera (`21B`) dove la pagina OFCT
 * scrive il solo numero (`21`). Poiche' un civico diverso non trasferisce l'ID,
 * la stessa farmacia nasceva due volte e il suo turno aveva due corrispondenze.
 * Il record precedente prende il civico del PDF solo quando nome, CAP,
 * localita', via e telefono OFCT lo indicano senza alternative.
 */
export function alignTicinoCivicSuffix(previous, pdfRows, regionalRows) {
  const group = (rows) => {
    const byKey = new Map();
    for (const row of rows) {
      const key = ofctIdentityKey(row);
      if (key) byKey.set(key, [...(byKey.get(key) || []), row]);
    }
    return byKey;
  };
  // La stessa riga OFCT arriva da due raccolte: conta una volta sola.
  const regional = new Map(regionalRows
    .filter((row) => TICINO_SECONDARY_SOURCE_URLS.includes(row.sourceUrl))
    .map((row) => [[ofctIdentityKey(row), slugifyPharmacy(row.address), ticinoPhoneDigits(row.phone)].join('|'), row]));
  const previousByKey = group(previous.pharmacies);
  const pdfByKey = group(pdfRows);
  const regionalByKey = group([...regional.values()]);
  const street = (value) => slugifyPharmacy(value).replace(/-\d+(?:-?[a-z])?$/, '');

  const pharmacies = previous.pharmacies.map((record) => {
    const key = ofctIdentityKey(record);
    if (!key || record.sourceType !== 'official') return record;
    if ([previousByKey, pdfByKey, regionalByKey].some((rows) => rows.get(key)?.length !== 1)) return record;
    const [pdf] = pdfByKey.get(key);
    const [ofct] = regionalByKey.get(key);
    const civic = ticinoCivic(record.address);
    const pdfCivic = ticinoCivic(pdf.address);
    // Stesso numero, lettera presente da un solo lato: `21A` e `21B` no.
    const bare = (value) => value.replace(/[a-z]$/, '');
    if (!civic || !pdfCivic || civic === pdfCivic || bare(civic) !== bare(pdfCivic)
      || (civic !== bare(civic) && pdfCivic !== bare(pdfCivic))) return record;
    const phone = ticinoPhoneDigits(record.phone);
    if (street(record.address) !== street(pdf.address)
      || slugifyPharmacy(record.address) !== slugifyPharmacy(ofct.address)
      || !phone || phone !== ticinoPhoneDigits(ofct.phone)
      // Il PDF non sempre estrae il telefono; quando c'e', deve coincidere.
      || (ticinoPhoneDigits(pdf.phone) && phone !== ticinoPhoneDigits(pdf.phone))) return record;
    return { ...record, address: pdf.address };
  });
  return { ...previous, pharmacies };
}

const LUGANESE_COLLISION = {
  city: 'Lugano',
  sourceUrl: 'https://www.ofct.ch/luganese/',
  postalCode: '6900',
  cantonPostalCode: '6904',
  cantonName: 'Farmacia Contrada dei Patrizi',
  owner: {
    id: 'ti-farmacia-contrada-dei-patrizi-molino-nuovo-lugano',
    names: ['Farmacia Contrada dei Patrizi Molino Nuovo'],
    address: 'Via Trevano 1',
  },
  displaced: {
    id: 'ti-farmacia-stella-lugano',
    names: ['Farmacia Stella', 'Farmacia Stella SA'],
    address: 'Via Trevano 80',
  },
};

/** Keep the #21523 repair bounded to the two independently verified sites. */
export function buildTicinoCatalogueWithIdentityRecovery(options, legacy, regionalRows, pair = LUGANESE_COLLISION) {
  const original = options.previous.pharmacies;
  const build = (previous) => buildTicinoCatalogueSnapshot({
    ...options,
    previous: alignTicinoCivicSuffix(previous, options.parsed?.rows || [], regionalRows || []),
  });
  const normallyRepaired = legacy
    ? repairTicinoCatalogueIdentityCollisions(options.previous, legacy, regionalRows, options.fetchedAt)
    : options.previous;
  const { owner, displaced, postalCode, sourceUrl } = pair;
  const norm = slugifyPharmacy;
  const samePlace = (row, site) => norm(row.city) === norm(pair.city) && norm(row.address) === norm(site.address);
  const matchesProfile = (row, site) => samePlace(row, site) && row.postalCode === postalCode
    && row.sourceUrl === sourceUrl && site.names.some((name) => norm(row.name) === norm(name));
  const [currentOwner] = original.filter(({ id }) => id === owner.id);
  const [currentDisplaced] = original.filter(({ id }) => id === displaced.id);
  const cantonOwner = currentOwner?.sourceType === 'official' && isTicinoPharmacyPdfUrl(currentOwner.sourceUrl)
    && currentOwner.postalCode === pair.cantonPostalCode && norm(currentOwner.name) === norm(pair.cantonName)
    && samePlace(currentOwner, owner);
  const regionalOwner = currentOwner?.sourceType === 'official' && matchesProfile(currentOwner, owner);
  const borrowedSite = currentDisplaced && samePlace(currentDisplaced, owner);
  const restoredSites = regionalOwner && currentDisplaced?.sourceType === 'official' && matchesProfile(currentDisplaced, displaced);
  if (!borrowedSite && !restoredSites) return build(normallyRepaired);

  const fail = () => {
    throw new Error('Ticino Luganese: ambiguous catalogue identity in documented two-site recovery');
  };
  if (!legacy || (borrowedSite
    && (!cantonOwner || currentDisplaced.sourceType !== 'official' || !matchesProfile(currentDisplaced, owner)))) fail();

  const sites = [owner, displaced];
  const ids = new Set(sites.map(({ id }) => id));
  const hasOtherOccupant = (rows) => rows.some((row) => !ids.has(row.id)
    && sites.some((site) => samePlace(row, site)));
  if (hasOtherOccupant(original) || hasOtherOccupant(legacy.pharmacies)) fail();

  const replacements = new Map();
  for (const site of sites) {
    const current = original.filter(({ id }) => id === site.id);
    const historical = legacy.pharmacies.filter(({ id }) => id === site.id);
    const candidates = regionalRows.filter((row) => samePlace(row, site)
      || (norm(row.city) === norm(pair.city) && site.names.some((name) => norm(row.name) === norm(name))));
    // The same OFCT row can arrive via both import and duty staging.
    const distinct = new Map(candidates.map((row) => [
      JSON.stringify([norm(row.name), norm(row.address), row.postalCode, row.sourceUrl, ticinoPhoneDigits(row.phone)]),
      row,
    ]));
    const [regional] = distinct.values();
    if (current.length !== 1 || !current[0].slug || historical.length !== 1
      || historical[0].sourceType !== 'official' || !matchesProfile(historical[0], site)
      || distinct.size !== 1 || !matchesProfile(regional, site)) fail();

    // Use only the independently corroborated historical profile as the seed.
    const [restored] = buildTicinoCompleteRecords([regional], {
      previous: [{ ...historical[0], slug: current[0].slug }],
      fetchedAt: options.fetchedAt,
    });
    if (restored.id !== site.id || restored.slug !== current[0].slug) fail();
    replacements.set(site.id, restored);
  }

  const apply = (pharmacies) => pharmacies.map((row) => replacements.get(row.id) ?? row);
  const catalogue = build({ ...normallyRepaired, pharmacies: apply(normallyRepaired.pharmacies) });
  if (hasOtherOccupant(catalogue.pharmacies)) fail();
  for (const site of sites) {
    const built = catalogue.pharmacies.filter(({ id }) => id === site.id);
    const restored = replacements.get(site.id);
    if (built.length !== 1) fail();
    const [record] = built;
    const pdfNames = site === owner ? [...site.names, pair.cantonName] : site.names;
    const matchesPdf = isTicinoPharmacyPdfUrl(record.sourceUrl)
      && (record.postalCode === postalCode || (site === owner && record.postalCode === pair.cantonPostalCode))
      && pdfNames.some((name) => norm(record.name) === norm(name));
    if (!samePlace(record, site) || record.slug !== restored.slug || record.sourceType !== 'official'
      || (!matchesProfile(record, site) && !matchesPdf)
      || catalogue.pharmacies.filter(({ slug }) => slug === restored.slug).length !== 1) fail();
  }
  // The complete PDF may have supplied the old postcode for the verified owner.
  return {
    ...catalogue,
    _sourceSecondary: [...new Set([...(catalogue._sourceSecondary ?? []), sourceUrl])],
    pharmacies: apply(catalogue.pharmacies),
  };
}

/**
 * Pure reconciliation entry point used by the importer and its supplemental
 * slug-collision regression tests; it does not read or write snapshot files.
 */
export function reconcileTicinoDutyReferences(catalogue, stagedDuties) {
  const { _regionalCatalogueRows: regionalRows = [], ...snapshot } = stagedDuties;
  const pharmacies = [...catalogue.pharmacies];
  const usedSlugs = new Set(pharmacies.map(({ slug }) => slug));
  const supplementalSources = new Set();
  const duties = snapshot.duties.map(({ _sourceIdentity: identity, ...duty }) => {
    const existing = pharmacies.find(({ id }) => id === duty.pharmacyId);
    const key = identity ? ofctIdentityKey(identity) : null;
    const matching = key ? pharmacies.filter((record) => ofctIdentityKey(record) === key) : [];
    const conflictingId = existing && identity
      && (existing.postalCode !== identity.postalCode || (matching.length === 1 && matching[0].id !== existing.id));
    if (matching.length > 1 || conflictingId) {
      throw new Error(`Ticino duty ${duty.id}: ambiguous catalogue identity`);
    }

    // Existing IDs also cover established aliases for renamed pharmacies.
    let record = matching[0] || existing;
    if (!record && key && TICINO_SECONDARY_SOURCE_URLS.includes(duty.sourceUrl)) {
      const candidates = regionalRows.filter((row) => row.sourceUrl === duty.sourceUrl
        && ofctIdentityKey(row) === key);
      if (candidates.length === 1) {
        const [row] = candidates;
        const address = slugifyPharmacy(row.address);
        const occupiedLocation = pharmacies.some((pharmacy) => pharmacy.postalCode === row.postalCode
          && slugifyPharmacy(pharmacy.address) === address);
        if (address && !occupiedLocation) {
          [record] = buildTicinoCompleteRecords([row], { fetchedAt: duty.fetchedAt, usedSlugs });
          if (pharmacies.some(({ id }) => id === record.id)) {
            throw new Error(`Ticino duty ${duty.id}: supplemental catalogue ID already belongs to another pharmacy`);
          }
          pharmacies.push(record);
          supplementalSources.add(row.sourceUrl);
        }
      }
    }
    if (!record) {
      throw new Error(`Ticino duty ${duty.id}: no unique catalogue identity for ${duty.pharmacyId}`);
    }
    return {
      ...duty,
      pharmacyId: record.id,
      ...(identity && duty.status === 'pending_review' ? { status: 'verified', verifiedAt: duty.fetchedAt } : {}),
    };
  });

  pharmacies.sort((a, b) => `${a.city} ${a.name}`.localeCompare(`${b.city} ${b.name}`, 'it'));
  return {
    catalogue: {
      ...catalogue,
      _pharmacyCount: pharmacies.length,
      ...(supplementalSources.size ? {
        _sourceSecondary: [...new Set([...(catalogue._sourceSecondary || []), ...supplementalSources])],
      } : {}),
      pharmacies,
    },
    duties: { ...snapshot, duties },
  };
}

/**
 * Ultimo passo sul catalogo ticinese: slug ritirati, poi telefoni OFCT. I
 * telefoni vengono dopo perche' una scheda ritirata ancora presente farebbe
 * sembrare ambigua la riga OFCT della stessa sede.
 */
export function finalizeTicinoCatalogue({ catalogue, duties, regionalRows, registry, published, fetchedAt: retiredAt }) {
  const reconciled = reconcileRetiredTicinoSlugs({
    pharmacies: catalogue.pharmacies,
    duties: duties.duties,
    published: published?.pharmacies || [],
    registry,
    retiredAt,
  });
  const pharmacies = restoreTicinoPhones(reconciled.pharmacies, regionalRows, {
    checkedAt: duties._fetchedAt || retiredAt,
    sourceUrls: TICINO_SECONDARY_SOURCE_URLS,
  });
  return {
    catalogue: { ...catalogue, _pharmacyCount: pharmacies.length, pharmacies },
    duties: { ...duties, duties: reconciled.duties },
    registry: reconciled.registry,
  };
}

async function main() {
  const [italy, osm, ticinoInput, previous, previousAtomicCatalogue, previousItaly, stagedStatus, enrichmentSources, previousEnrichment, facebookDiscovery, retiredRegistry] = await Promise.all([
    readItalyInput(),
    readOsmInput(),
    readTicinoPdfText(),
    readPreviousTicinoSnapshots(),
    readPreviousSnapshot(TICINO_OUTPUT_PATH, 'Ticino complete'),
    readPreviousItaly(),
    readOptionalJsonFile(DUTIES_STATUS_INPUT_PATH, null),
    readJsonFile(ENRICHMENT_SOURCES_PATH),
    readPreviousPharmacyEnrichment(),
    FACEBOOK_DISCOVERY_PATH ? readOptionalJsonFile(FACEBOOK_DISCOVERY_PATH, null) : Promise.resolve(null),
    // Senza registro gli alias sparirebbero in silenzio: l'assenza ferma il giro.
    readJsonFile(TICINO_RETIRED_PATH),
  ]);
  const enrichmentConfigErrors = validatePharmacyEnrichmentConfig(enrichmentSources);
  if (enrichmentConfigErrors.length > 0) throw new Error(`Invalid pharmacy enrichment source registry:\n${enrichmentConfigErrors.join('\n')}`);
  const enrichmentConfig = enrichmentConfigForRun(enrichmentSources);
  if (DUTY_STAGE_DIR && (!stagedStatus || typeof stagedStatus !== 'object' || Array.isArray(stagedStatus))) {
    throw new Error('Atomic pharmacy finalizer requires the duty status artifact from the same fetch job');
  }

  const allDutiesFailed = stagedStatus?._allRegionsFailed === true;
  let dutiesSnapshot;
  let statusSnapshot;
  let ticinoOutput;
  let retiredOutput = retiredRegistry;

  if (allDutiesFailed) {
    const previousDuties = await readDutySnapshot(DUTIES_PATH);
    const previousStatus = await readOptionalJsonFile(DUTIES_STATUS_PATH, {});
    const preservationErrors = previousAtomicCatalogue
      ? [
        ...validatePharmacyReleaseContract(previousAtomicCatalogue._release).map((error) => `catalogue: ${error}`),
        ...validatePharmacyReleaseContract(previousDuties._release).map((error) => `duties: ${error}`),
        ...validatePharmacyReleaseContract(previousStatus?._release).map((error) => `duty status: ${error}`),
        ...verifyPharmacyReleaseContract({ catalogue: previousAtomicCatalogue, duties: previousDuties, status: previousStatus }),
      ]
      : ['complete Ticino catalogue snapshot is missing'];
    if (previousStatus?._release?.releaseId !== previousAtomicCatalogue?._release?.releaseId) {
      preservationErrors.push('previous duty status does not belong to the previous atomic release');
    }
    if (preservationErrors.length > 0) {
      throw new Error(`Cannot preserve the previous atomic Ticino release after an all-region duty failure:\n${preservationErrors.join('\n')}`);
    }
    dutiesSnapshot = previousDuties;
    statusSnapshot = previousStatus;
    ticinoOutput = previousAtomicCatalogue;
    console.warn('[import-pharmacies-border] all duty regions failed; preserving the previous catalogue+duties+status release explicitly');
  } else {
    dutiesSnapshot = await readDutySnapshot(DUTIES_INPUT_PATH);
    statusSnapshot = stagedStatus || {};
  }

  const dutyPharmacyIds = [...new Set(dutiesSnapshot.duties.map((duty) => duty?.pharmacyId).filter(Boolean))];

  if (!allDutiesFailed) {
    const ticinoParsed = parseTicinoPdfText(ticinoInput.text);
    let secondaryRows = ticinoInput.secondaryRows || [];
    let secondarySourceRegions = ticinoInput.secondarySourceRegions || [];
    let secondarySourceUrls = ticinoInput.secondarySourceUrls || [];
    let secondaryWarnings = ticinoInput.secondaryWarnings || [];
    let sourceError = ticinoInput.sourceError || null;
    if (ticinoParsed.rows.length < BORDER_MINIMUMS.ticino
      && secondaryRows.length === 0
      && !ticinoInput.secondaryAttempted
      && !noTicinoPdf) {
      try {
        const secondary = await fetchTicinoOfctCatalogue();
        secondaryRows = secondary.rows;
        secondarySourceRegions = secondary.sourceRegions;
        secondarySourceUrls = secondary.sourceUrls;
        secondaryWarnings = secondary.warnings;
        sourceError ||= `Ticino PDF parse produced only ${ticinoParsed.rows.length} records; OFCT secondary recovery supplied ${secondaryRows.length} rows`;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        sourceError ||= `Ticino PDF parse produced only ${ticinoParsed.rows.length} records and OFCT recovery failed: ${message}`;
      }
    }
    const regionalRows = [...secondaryRows, ...(dutiesSnapshot._regionalCatalogueRows || [])];
    const legacy = regionalRows.length > 0
      ? await readPreviousSnapshot(TICINO_CURRENT_PATH, 'Ticino legacy')
      : null;
    ticinoOutput = buildTicinoCatalogueWithIdentityRecovery({
      parsed: ticinoParsed,
      previous,
      fetchedAt,
      osmElements: osm.elements,
      requiredIds: dutyPharmacyIds,
      sourceError,
      sourceUrl: isTicinoPharmacyPdfUrl(ticinoInput.source || '')
        ? ticinoInput.source
        : (previous?._source || TICINO_PHARMACY_PDF_URL),
      secondaryRows,
      secondarySourceRegions,
      secondarySourceUrls,
      secondaryWarnings,
    }, legacy, regionalRows);
    ({ catalogue: ticinoOutput, duties: dutiesSnapshot } = reconcileTicinoDutyReferences(ticinoOutput, dutiesSnapshot));
    ({ catalogue: ticinoOutput, duties: dutiesSnapshot, registry: retiredOutput } = finalizeTicinoCatalogue({
      catalogue: ticinoOutput,
      duties: dutiesSnapshot,
      regionalRows,
      registry: retiredRegistry,
      published: previousAtomicCatalogue,
      fetchedAt,
    }));
  }
  const ticinoPharmacies = ticinoOutput.pharmacies;

  const italyOutput = italy.sourceError
    ? buildPreservedItalySnapshot(previousItaly, italy.sourceError)
    : {
      _source: ITALY_PHARMACY_DATASET_PAGE,
      _sourceDownloadUrl: italy.downloadUrl,
      _license: 'Italian Open Data Licence v2.0',
      _fetchedAt: fetchedAt,
      _asOf: asOf,
      _userAgent: USER_AGENT,
      _pharmacyCount: 0,
      _errors: [],
      _warnings: osm.elements.length ? [] : [osm.warning || 'OpenStreetMap enrichment unavailable; optional fields remain source-limited'],
      _scope: { country: 'IT', provinces: ITALY_BORDER_PROVINCES },
      _osmAttribution: osm.elements.length ? 'OpenStreetMap contributors, ODbL 1.0' : null,
      pharmacies: [],
    };
  const italianPharmacies = italy.sourceError
    ? italyOutput.pharmacies
    : buildItalianBorderRecords(italy.records, {
      fetchedAt,
      asOf,
      osmElements: osm.elements,
      datasetUrl: ITALY_PHARMACY_DATASET_PAGE,
      previous: previousItaly.pharmacies || [],
    });
  if (!italy.sourceError) {
    italyOutput._pharmacyCount = italianPharmacies.length;
    italyOutput.pharmacies = italianPharmacies;
  }
  if (italianPharmacies.length < BORDER_MINIMUMS.italy) {
    throw new Error(`Italian border filter produced only ${italianPharmacies.length} records; refusing to publish a truncated dataset (minimum ${BORDER_MINIMUMS.italy})`);
  }
  for (const [province, minimum] of Object.entries(BORDER_MINIMUMS.italyByProvince)) {
    const count = italianPharmacies.filter((pharmacy) => pharmacy.province === province).length;
    if (count < minimum) {
      throw new Error(`Italian border filter produced only ${count} records for ${province}; refusing to publish a truncated dataset (minimum ${minimum})`);
    }
  }
  assertBorderRecords([...ticinoPharmacies, ...italianPharmacies]);

  const enrichmentResult = await enrichPharmacyRecords(
    [...ticinoPharmacies, ...italianPharmacies],
    enrichmentConfig,
    {
      previous: previousEnrichment,
      checkedAt: fetchedAt,
      fetchDocument: (url) => fetchText(url, { accept: 'text/html' }),
      fetchPdfText: async (url) => extractPharmacyPdfText(await fetchBuffer(url)),
      fetchJson,
      // A pending reservation owned by another serialized refresh run must
      // not spend that run's quota from the same main snapshot. The workflow
      // leaves all other pharmacy duties running and only disables Places.
      googleApiKey: process.env.PHARMACY_SKIP_GOOGLE_PLACES === '1'
        ? undefined
        : process.env.GOOGLE_MAPS_API_KEY,
      googleReservationMonth: process.env.PHARMACY_GOOGLE_PLACES_IDS_JSON === undefined
        ? undefined
        : process.env.PHARMACY_GOOGLE_PLACES_RESERVATION_MONTH ?? '',
      facebookPageId: process.env.PHARMACY_FACEBOOK_PAGE_ID,
      facebookAccessToken: process.env.PHARMACY_FACEBOOK_PAGE_ACCESS_TOKEN,
      facebookPublicDiscovery: facebookDiscovery,
    },
  );
  const enrichmentOutput = buildPharmacyEnrichmentSnapshot(previousEnrichment, enrichmentResult, fetchedAt);

  // A preserved catalogue is a valid fallback for identity continuity. When at
  // least one duty region succeeds, publish that fresh/partial duty snapshot
  // with the preserved catalogue under a new release so the duty freshness
  // signal does not freeze behind an unrelated catalogue outage. The
  // catalogue keeps its old _fetchedAt and _preserved marker; its own SLA
  // still decides whether the release is publishable, while the marker and
  // source error keep the outage observable. An all-region duty failure still
  // keeps the previous atomic triple intact.
  const publishTicinoRelease = !allDutiesFailed;
  if (publishTicinoRelease) {
    if (ticinoOutput._preserved === true) {
      console.warn('[import-pharmacies-border] Ticino catalogue was preserved; publishing the fresh duty snapshot in a new atomic release while retaining the fallback marker');
    }
    const atomic = buildAtomicPharmacySnapshots({
      catalogue: ticinoOutput,
      duties: dutiesSnapshot,
      status: statusSnapshot,
      evaluatedAt: fetchedAt,
    });
    const releaseErrors = [
      ...validatePharmacyReleaseContract(atomic.catalogue._release).map((error) => `catalogue: ${error}`),
      ...validatePharmacyReleaseContract(atomic.duties._release).map((error) => `duties: ${error}`),
      ...validatePharmacyReleaseContract(atomic.status._release).map((error) => `duty status: ${error}`),
      ...verifyPharmacyReleaseContract({ catalogue: atomic.catalogue, duties: atomic.duties, status: atomic.status }),
    ];
    if (releaseErrors.length > 0) throw new Error(`Atomic pharmacy release failed self-verification:\n${releaseErrors.join('\n')}`);
    await writeJson(TICINO_OUTPUT_PATH, atomic.catalogue);
    await writeJson(DUTIES_PATH, atomic.duties);
    await writeJson(DUTIES_STATUS_PATH, atomic.status);
    await writeJson(TICINO_RETIRED_PATH, retiredOutput);
  } else {
    console.warn('[import-pharmacies-border] all duty regions failed; retaining the previous atomic catalogue+duties+status release');
  }
  await writeJson(ITALY_OUTPUT_PATH, italyOutput);
  await writeJson(ENRICHMENT_OUTPUT_PATH, enrichmentOutput);

  console.log(`[import-pharmacies-border] Ticino: ${ticinoPharmacies.length}; Italy CO/VA/VB: ${italianPharmacies.length}; OSM enrichment records: ${osm.elements.length}; external pharmacy sources: ${Object.keys(enrichmentOutput.records).length}`);
  for (const warning of enrichmentOutput.warnings) console.warn(`[import-pharmacies-border] ${warning}`);
}

if (process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  main().catch((error) => {
    console.error(`[import-pharmacies-border] fatal: ${error?.stack || error}`);
    process.exitCode = 1;
  });
}
