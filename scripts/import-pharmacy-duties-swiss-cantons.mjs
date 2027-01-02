#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BASEL_STADT_SOURCE_URL,
  JURA_SOURCE_URL,
  SOLOTHURN_SOURCE_URL,
  ZURICH_SOURCE_URL,
  parseBaselStadtDutyPage,
  parseJuraCalendars,
  parseMoutierCalendar,
  parseSolothurnDutyPage,
  parseZurichDutyPage,
} from './lib/pharmacy-swiss-canton-parser.mjs';
import { fetchSourceViaRelay } from './lib/source-relay-fetch.mjs';
import { yearRoundDutyWindow } from '../services/pharmacies/dutyCalendar.mjs';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(SCRIPT_PATH), '..');
const REGISTRY_PATH = resolve(REPO_ROOT, 'data/pharmacy-sources-registry.json');
const TRANSCRIPTIONS_PATH = resolve(REPO_ROOT, 'data/pharmacy-duty-transcriptions.json');
const OUTPUT_PATH = resolve(REPO_ROOT, 'data/pharmacy-duties-swiss-cantons.json');
const FETCH_TIMEOUT_MS = 30_000;
const USER_AGENT = 'FrontaliereSwissPharmacyDutyBot/1.0 (+https://frontaliereticino.ch/bot)';
const JURA_SOURCE_KEY = 'jura';
const JURA_SCOPE = 'JU';
const JURA_PAGE_HOST = 'www.jura.ch';
const BASEL_STADT_SOURCE_KEY = 'basel-stadt';
const BASEL_STADT_SCOPE = 'BS';
const ZURICH_SOURCE_KEY = 'zurich';
const ZURICH_SCOPE = 'ZH';
const SOLOTHURN_SOURCE_KEY = 'solothurn';
const SOLOTHURN_SCOPE = 'SO';

function argumentValue(prefix) {
  const argument = process.argv.find((value) => value.startsWith(prefix));
  return argument ? argument.slice(prefix.length) : null;
}

async function readJson(filePath) {
  return JSON.parse(await readFile(filePath, 'utf8'));
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256(value) {
  return createHash('sha256').update(stableJson(value)).digest('hex');
}

function sourceFromRegistry(registry, sourceKey, expectedUrl, label) {
  const source = registry?.sources?.[sourceKey];
  if (!source || source.officialSourceUrl !== expectedUrl) {
    throw new Error(`${label} source registry is missing the allowlisted official page`);
  }
  if (source.status !== 'active') throw new Error(`${label} source is not active: ${source.status || 'unknown'}`);
  return source;
}

function absoluteJuraUrl(value) {
  const url = new URL(value, JURA_SOURCE_URL);
  if (url.protocol !== 'https:' || url.hostname !== JURA_PAGE_HOST || !url.pathname.toLocaleLowerCase('en-US').endsWith('.pdf')) {
    return null;
  }
  return url.href;
}

function stripHtml(value) {
  return String(value || '').replace(/<[^>]+>/g, ' ').replace(/&(?:amp|#38);/g, '&').replace(/&(?:quot|#34);/g, '"').replace(/&(?:apos|#39);/g, "'").replace(/\s+/g, ' ').trim();
}

function discoverJuraPdfUrls(html) {
  const candidates = [];
  const linkPattern = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = linkPattern.exec(html))) {
    const url = absoluteJuraUrl(match[1]);
    if (!url) continue;
    const description = `${url} ${stripHtml(match[2])}`.toLocaleLowerCase('fr');
    candidates.push({ url, description });
  }
  // Jura sometimes leaves an expired PDF link beside the replacement. The
  // page orders the current replacement last; prefer it while retaining the
  // host/path allowlist above.
  const pick = (needle) => [...candidates].reverse().find((candidate) => candidate.description.includes(needle))?.url || null;
  const result = {
    delemont: pick('delemont'),
    ajoie: pick('ajoie'),
    moutier: pick('moutier'),
  };
  const missing = Object.entries(result).filter(([, value]) => !value).map(([key]) => key);
  if (missing.length > 0) throw new Error(`Jura page did not expose the expected PDF plans: ${missing.join(', ')}`);
  return result;
}

export async function fetchResponse(url, { binary = false, fetchImpl = globalThis.fetch, relayFetch = fetchSourceViaRelay } = {}) {
  // `www.jura.ch` refuses the GitHub runners in two ways: 403 on the page, and
  // on the PDFs a connection closed before any answer (run 53224733172).
  const viaRelay = async () => {
    if (new URL(url).origin !== new URL(JURA_SOURCE_URL).origin) return undefined;
    const relayed = await relayFetch(url, { binary, fetchImpl });
    return relayed?.status === 200 ? (binary ? relayed.bytes : relayed.text) : undefined;
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    let response;
    try {
      response = await fetchImpl(url, {
        headers: {
          'User-Agent': USER_AGENT,
          'Accept-Language': 'fr-CH,fr;q=0.9,en;q=0.5',
        },
        redirect: 'follow',
        signal: controller.signal,
      });
    } catch (error) {
      const body = await viaRelay();
      if (body !== undefined) return body;
      const cause = error?.cause?.code || error?.cause?.message;
      throw new Error(`${error instanceof Error ? error.message : String(error)}${cause ? ` (${cause})` : ''} for ${url}`, { cause: error });
    }
    if (response.status === 403) {
      const body = await viaRelay();
      if (body !== undefined) return body;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
    return binary ? Buffer.from(await response.arrayBuffer()) : response.text();
  } finally {
    clearTimeout(timer);
  }
}

function pdfToText(buffer, mode = 'layout') {
  return execFileSync('pdftotext', [`-${mode}`, '-', '-'], {
    input: buffer,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
}

async function parseJuraSource({ source, fetchedAt }) {
  const calendarYear = new Date(fetchedAt).getUTCFullYear();
  if (!Number.isInteger(calendarYear)) throw new Error(`Invalid fetch timestamp for Jura calendar: ${fetchedAt}`);
  const html = await fetchResponse(source.officialSourceUrl);
  const urls = discoverJuraPdfUrls(html);
  const [delemontPdf, ajoiePdf, moutierPdf] = await Promise.all([
    fetchResponse(urls.delemont, { binary: true }),
    fetchResponse(urls.ajoie, { binary: true }),
    fetchResponse(urls.moutier, { binary: true }),
  ]);
  const temporaryDir = await mkdtemp(resolve(tmpdir(), 'frontaliere-swiss-pharmacy-'));
  const moutierPdfPath = resolve(temporaryDir, 'moutier.pdf');
  const moutierImagePrefix = resolve(temporaryDir, 'moutier');
  try {
    await writeFile(moutierPdfPath, moutierPdf);
    execFileSync('pdftoppm', ['-png', '-r', '144', '-singlefile', moutierPdfPath, moutierImagePrefix], {
      maxBuffer: 4 * 1024 * 1024,
    });
    const moutier = await parseMoutierCalendar({
      bboxHtml: pdfToText(moutierPdf, 'bbox-layout'),
      imagePath: `${moutierImagePrefix}.png`,
      sourceUrl: urls.moutier,
      fetchedAt,
      calendarYear,
    });
    const delemontText = pdfToText(delemontPdf);
    return parseJuraCalendars({
      delemontText,
      delemontPdf,
      delemontTranscription: delemontText.trim() ? undefined : (await readJson(TRANSCRIPTIONS_PATH)).delemont,
      delemontSourceUrl: urls.delemont,
      ajoieText: pdfToText(ajoiePdf),
      ajoieSourceUrl: urls.ajoie,
      fetchedAt,
      calendarYear,
      moutier: {
        ...moutier,
        meta: { sourceUrl: urls.moutier, fetchedAt },
      },
    });
  } finally {
    await rm(temporaryDir, { recursive: true, force: true });
  }
}

async function parseBaselStadtSource({ source, fetchedAt }) {
  const html = await fetchResponse(source.officialSourceUrl);
  return parseBaselStadtDutyPage({
    html,
    sourceUrl: source.officialSourceUrl,
    fetchedAt,
  });
}

async function parseZurichSource({ source, fetchedAt }) {
  const html = await fetchResponse(source.officialSourceUrl);
  return parseZurichDutyPage({
    html,
    sourceUrl: source.officialSourceUrl,
    fetchedAt,
  });
}

async function parseSolothurnSource({ source, fetchedAt }) {
  const html = await fetchResponse(source.officialSourceUrl);
  return parseSolothurnDutyPage({
    html,
    sourceUrl: source.officialSourceUrl,
    fetchedAt,
  });
}

function isoDate(value) {
  const match = /^(\d{4}-\d{2}-\d{2})T/.exec(String(value || ''));
  return match ? match[1] : null;
}

function calendarDate(value) {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString().slice(0, 10) : null;
}

function calendarDays(year) {
  return Math.round((Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / 86_400_000);
}

function buildSnapshot({ source, fetchedAt, parsed }) {
  const rows = parsed.rows;
  const pharmacies = parsed.pharmacies;
  const { validFrom, validTo } = parsed;
  const observedCalendarDays = (Date.parse(validTo) - Date.parse(validFrom)) / 86_400_000 + 1;
  if (!Number.isInteger(observedCalendarDays) || observedCalendarDays < 1) throw new Error('Periodo comune del Giura non valido');
  const payload = {
    _schemaVersion: 1,
    _source: source.officialSourceUrl,
    _sourceKey: JURA_SOURCE_KEY,
    _fetchedAt: fetchedAt,
    _attemptedAt: fetchedAt,
    _timezone: 'Europe/Zurich',
    _scope: { country: 'CH', canton: JURA_SCOPE, coverageType: 'canton' },
    _coverage: {
      validFrom,
      validTo,
      observedCalendarDays,
      uncoveredCalendarDays: 0,
      coverage: 'covered',
    },
    _releaseReady: true,
    _state: 'fresh',
    _errors: [],
    _warnings: ['Moutier è pubblicato dalla pagina ufficiale del Giura come distretto di servizio; la card mantiene il perimetro regionale dichiarato dalla fonte.'],
    _unresolvedIdentities: [],
    coverageName: 'Delémont, Ajoie e Moutier',
    pharmacies,
    duties: rows,
  };
  const release = {
    version: 1,
    releaseId: `pharmacy-swiss-canton-v1-${sha256(payload)}`,
    evaluatedAt: fetchedAt,
    state: 'fresh',
    source: { key: JURA_SOURCE_KEY, url: source.officialSourceUrl },
    scope: payload._scope,
    coverage: payload._coverage,
  };
  return { ...payload, _release: release };
}

/** Coverage of a year-round service: one row per day of the declared window, or nothing. */
function yearRoundCoverage({ label, fetchedAt, rows }) {
  const dutyWindow = yearRoundDutyWindow(fetchedAt);
  const observedDays = new Set(rows.map((row) => row.startsAt)).size;
  if (!dutyWindow || rows.length !== dutyWindow.calendarDays || observedDays !== dutyWindow.calendarDays) {
    throw new Error(`${label} parsed rows do not cover the full declared calendar`);
  }
  return {
    validFrom: dutyWindow.validFrom,
    validTo: dutyWindow.validTo,
    observedCalendarDays: observedDays,
    uncoveredCalendarDays: 0,
    coverage: 'covered',
  };
}

function buildBaselStadtSnapshot({ source, fetchedAt, parsed }) {
  const coverage = yearRoundCoverage({ label: 'Basel-Stadt', fetchedAt, rows: parsed.rows });
  const payload = {
    _schemaVersion: 1,
    _source: source.officialSourceUrl,
    _sourceKey: BASEL_STADT_SOURCE_KEY,
    _fetchedAt: fetchedAt,
    _attemptedAt: fetchedAt,
    _timezone: 'Europe/Zurich',
    _scope: { country: 'CH', canton: BASEL_STADT_SCOPE, coverageType: 'canton' },
    _coverage: coverage,
    _releaseReady: true,
    _state: 'fresh',
    _errors: [],
    _warnings: [],
    _unresolvedIdentities: [],
    coverageName: parsed.coverageName,
    pharmacies: parsed.pharmacies,
    duties: parsed.rows,
  };
  const release = {
    version: 1,
    releaseId: `pharmacy-swiss-canton-v1-${sha256(payload)}`,
    evaluatedAt: fetchedAt,
    state: 'fresh',
    source: { key: BASEL_STADT_SOURCE_KEY, url: source.officialSourceUrl },
    scope: payload._scope,
    coverage: payload._coverage,
  };
  return { ...payload, _release: release };
}

function buildZurichSnapshot({ source, fetchedAt, parsed }) {
  const coverage = yearRoundCoverage({ label: 'Zürich', fetchedAt, rows: parsed.rows });
  const payload = {
    _schemaVersion: 1,
    _source: source.officialSourceUrl,
    _sourceKey: ZURICH_SOURCE_KEY,
    _fetchedAt: fetchedAt,
    _attemptedAt: fetchedAt,
    _timezone: 'Europe/Zurich',
    _scope: { country: 'CH', canton: ZURICH_SCOPE, coverageType: 'canton' },
    _coverage: coverage,
    _releaseReady: true,
    _state: 'fresh',
    _errors: [],
    _warnings: [],
    _unresolvedIdentities: [],
    coverageName: parsed.coverageName,
    pharmacies: parsed.pharmacies,
    duties: parsed.rows,
  };
  const release = {
    version: 1,
    releaseId: `pharmacy-swiss-canton-v1-${sha256(payload)}`,
    evaluatedAt: fetchedAt,
    state: 'fresh',
    source: { key: ZURICH_SOURCE_KEY, url: source.officialSourceUrl },
    scope: payload._scope,
    coverage: payload._coverage,
  };
  return { ...payload, _release: release };
}

function buildSolothurnSnapshot({ source, fetchedAt, parsed }) {
  const rows = parsed.rows;
  const timestamps = rows.flatMap((row) => [Date.parse(row.startsAt), Date.parse(row.endsAt)]).filter(Number.isFinite);
  const validFrom = calendarDate(new Date(Math.min(...timestamps)).toISOString());
  const validTo = calendarDate(new Date(Math.max(...timestamps)).toISOString());
  const observedDates = new Set(rows.map((row) => isoDate(row.startsAt)).filter(Boolean));
  const regions = new Set(rows.map((row) => row.coverageName));
  if (!validFrom || !validTo || regions.size !== 3 || observedDates.size === 0) {
    throw new Error('Solothurn parsed rows do not expose all three regional calendar bounds');
  }
  const payload = {
    _schemaVersion: 1,
    _source: source.officialSourceUrl,
    _sourceKey: SOLOTHURN_SOURCE_KEY,
    _fetchedAt: fetchedAt,
    _attemptedAt: fetchedAt,
    _timezone: 'Europe/Zurich',
    _scope: { country: 'CH', canton: SOLOTHURN_SCOPE, coverageType: 'region' },
    _coverage: {
      validFrom,
      validTo,
      observedCalendarDays: observedDates.size,
      uncoveredCalendarDays: 0,
      coverage: 'covered',
    },
    _releaseReady: true,
    _state: 'fresh',
    _errors: [],
    _warnings: ['AVSO pubblica il calendario per le tre regioni Dorneck-Thierstein, Olten e Solothurn; le fasce sono quelle ufficiali domenicali/festive dichiarate per ciascuna regione.'],
    _unresolvedIdentities: [],
    coverageName: parsed.coverageName,
    pharmacies: parsed.pharmacies,
    duties: rows,
  };
  const release = {
    version: 1,
    releaseId: `pharmacy-swiss-canton-v1-${sha256(payload)}`,
    evaluatedAt: fetchedAt,
    state: 'fresh',
    source: { key: SOLOTHURN_SOURCE_KEY, url: source.officialSourceUrl },
    scope: payload._scope,
    coverage: payload._coverage,
  };
  return { ...payload, _release: release };
}

function failedSnapshot(previous, attemptedAt, error) {
  const message = `jura-duty: ${error instanceof Error ? error.message : String(error)}`;
  const calendarYear = new Date(attemptedAt).getUTCFullYear();
  const validYear = Number.isInteger(calendarYear) ? calendarYear : new Date().getUTCFullYear();
  const base = previous && typeof previous === 'object' ? previous : {
    _schemaVersion: 1,
    _source: JURA_SOURCE_URL,
    _sourceKey: JURA_SOURCE_KEY,
    _fetchedAt: null,
    _timezone: 'Europe/Zurich',
    _scope: { country: 'CH', canton: JURA_SCOPE, coverageType: 'canton' },
    _coverage: { validFrom: `${validYear}-01-01`, validTo: `${validYear}-12-31`, observedCalendarDays: 0, uncoveredCalendarDays: calendarDays(validYear), coverage: 'not_published' },
    _errors: [],
    _warnings: [],
    _unresolvedIdentities: [],
    coverageName: 'Delémont, Ajoie e Moutier',
    pharmacies: [],
    duties: [],
  };
  const release = {
    ...(base._release || {}),
    version: 1,
    releaseId: typeof base._release?.releaseId === 'string' ? base._release.releaseId : `pharmacy-swiss-canton-failed-${sha256({ attemptedAt, message })}`,
    evaluatedAt: attemptedAt,
    state: 'stale',
    source: { key: JURA_SOURCE_KEY, url: JURA_SOURCE_URL },
    scope: base._scope,
    coverage: base._coverage,
  };
  return {
    ...base,
    _attemptedAt: attemptedAt,
    _releaseReady: false,
    _state: 'stale',
    _errors: [...(Array.isArray(base._errors) ? base._errors : []), message],
    _release: release,
  };
}

function failedBaselStadtSnapshot(previous, attemptedAt, error) {
  const message = `basel-stadt-duty: ${error instanceof Error ? error.message : String(error)}`;
  const calendarYear = new Date(attemptedAt).getUTCFullYear();
  const validYear = Number.isInteger(calendarYear) ? calendarYear : new Date().getUTCFullYear();
  const base = previous && typeof previous === 'object' ? previous : {
    _schemaVersion: 1,
    _source: BASEL_STADT_SOURCE_URL,
    _sourceKey: BASEL_STADT_SOURCE_KEY,
    _fetchedAt: null,
    _timezone: 'Europe/Zurich',
    _scope: { country: 'CH', canton: BASEL_STADT_SCOPE, coverageType: 'canton' },
    _coverage: { validFrom: `${validYear}-01-01`, validTo: `${validYear}-12-31`, observedCalendarDays: 0, uncoveredCalendarDays: calendarDays(validYear), coverage: 'not_published' },
    _errors: [],
    _warnings: [],
    _unresolvedIdentities: [],
    coverageName: 'Basilea Città',
    pharmacies: [],
    duties: [],
  };
  const release = {
    ...(base._release || {}),
    version: 1,
    releaseId: typeof base._release?.releaseId === 'string' ? base._release.releaseId : `pharmacy-swiss-canton-failed-${sha256({ attemptedAt, message })}`,
    evaluatedAt: attemptedAt,
    state: 'stale',
    source: { key: BASEL_STADT_SOURCE_KEY, url: BASEL_STADT_SOURCE_URL },
    scope: base._scope,
    coverage: base._coverage,
  };
  return {
    ...base,
    _attemptedAt: attemptedAt,
    _releaseReady: false,
    _state: 'stale',
    _errors: [...(Array.isArray(base._errors) ? base._errors : []), message],
    _release: release,
  };
}

function failedZurichSnapshot(previous, attemptedAt, error) {
  const message = `zurich-duty: ${error instanceof Error ? error.message : String(error)}`;
  const calendarYear = new Date(attemptedAt).getUTCFullYear();
  const validYear = Number.isInteger(calendarYear) ? calendarYear : new Date().getUTCFullYear();
  const base = previous && typeof previous === 'object' ? previous : {
    _schemaVersion: 1,
    _source: ZURICH_SOURCE_URL,
    _sourceKey: ZURICH_SOURCE_KEY,
    _fetchedAt: null,
    _timezone: 'Europe/Zurich',
    _scope: { country: 'CH', canton: ZURICH_SCOPE, coverageType: 'canton' },
    _coverage: { validFrom: `${validYear}-01-01`, validTo: `${validYear}-12-31`, observedCalendarDays: 0, uncoveredCalendarDays: calendarDays(validYear), coverage: 'not_published' },
    _errors: [],
    _warnings: [],
    _unresolvedIdentities: [],
    coverageName: 'Zurigo',
    pharmacies: [],
    duties: [],
  };
  const release = {
    ...(base._release || {}),
    version: 1,
    releaseId: typeof base._release?.releaseId === 'string' ? base._release.releaseId : `pharmacy-swiss-canton-failed-${sha256({ attemptedAt, message })}`,
    evaluatedAt: attemptedAt,
    state: 'stale',
    source: { key: ZURICH_SOURCE_KEY, url: ZURICH_SOURCE_URL },
    scope: base._scope,
    coverage: base._coverage,
  };
  return {
    ...base,
    _attemptedAt: attemptedAt,
    _releaseReady: false,
    _state: 'stale',
    _errors: [...(Array.isArray(base._errors) ? base._errors : []), message],
    _release: release,
  };
}

function failedSolothurnSnapshot(previous, attemptedAt, error) {
  const message = `solothurn-duty: ${error instanceof Error ? error.message : String(error)}`;
  const calendarYear = new Date(attemptedAt).getUTCFullYear();
  const validYear = Number.isInteger(calendarYear) ? calendarYear : new Date().getUTCFullYear();
  const base = previous && typeof previous === 'object' ? previous : {
    _schemaVersion: 1,
    _source: SOLOTHURN_SOURCE_URL,
    _sourceKey: SOLOTHURN_SOURCE_KEY,
    _fetchedAt: null,
    _timezone: 'Europe/Zurich',
    _scope: { country: 'CH', canton: SOLOTHURN_SCOPE, coverageType: 'region' },
    _coverage: { validFrom: `${validYear}-01-01`, validTo: `${validYear}-12-31`, observedCalendarDays: 0, uncoveredCalendarDays: calendarDays(validYear), coverage: 'not_published' },
    _errors: [],
    _warnings: [],
    _unresolvedIdentities: [],
    coverageName: 'Soletta · Dorneck-Thierstein, Olten e Soletta',
    pharmacies: [],
    duties: [],
  };
  const release = {
    ...(base._release || {}),
    version: 1,
    releaseId: typeof base._release?.releaseId === 'string' ? base._release.releaseId : `pharmacy-swiss-canton-failed-${sha256({ attemptedAt, message })}`,
    evaluatedAt: attemptedAt,
    state: 'stale',
    source: { key: SOLOTHURN_SOURCE_KEY, url: SOLOTHURN_SOURCE_URL },
    scope: base._scope,
    coverage: base._coverage,
  };
  return {
    ...base,
    _attemptedAt: attemptedAt,
    _releaseReady: false,
    _state: 'stale',
    _errors: [...(Array.isArray(base._errors) ? base._errors : []), message],
    _release: release,
  };
}

async function writeJson(filePath, value) {
  await mkdir(dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await rename(temporaryPath, filePath);
}

export async function importSwissCantonPharmacyDuties({ attemptedAt = new Date().toISOString(), write = true, only = null } = {}) {
  const registry = await readJson(REGISTRY_PATH);
  let previousOutput = { schemaVersion: 1, generatedAt: attemptedAt, snapshots: {} };
  try {
    previousOutput = await readJson(OUTPUT_PATH);
  } catch {
    // A first run has no previous snapshot to preserve.
  }
  const includeJura = !only || only === 'all' || only === JURA_SOURCE_KEY || only === JURA_SCOPE;
  const includeBaselStadt = !only || only === 'all' || only === BASEL_STADT_SOURCE_KEY || only === BASEL_STADT_SCOPE;
  const includeZurich = !only || only === 'all' || only === ZURICH_SOURCE_KEY || only === ZURICH_SCOPE;
  const includeSolothurn = !only || only === 'all' || only === SOLOTHURN_SOURCE_KEY || only === SOLOTHURN_SCOPE;
  if (!includeJura && !includeBaselStadt && !includeZurich && !includeSolothurn) throw new Error(`Unknown Swiss canton importer target: ${only}`);

  const previousJura = previousOutput?.snapshots?.[JURA_SCOPE] || null;
  const previousBaselStadt = previousOutput?.snapshots?.[BASEL_STADT_SCOPE] || null;
  const previousZurich = previousOutput?.snapshots?.[ZURICH_SCOPE] || null;
  const previousSolothurn = previousOutput?.snapshots?.[SOLOTHURN_SCOPE] || null;
  let source = null;
  let baselStadtSource = null;
  let zurichSource = null;
  let solothurnSource = null;
  let snapshot = previousJura;
  let baselStadtSnapshot = previousBaselStadt;
  let zurichSnapshot = previousZurich;
  let solothurnSnapshot = previousSolothurn;
  let juraError = null;
  let baselStadtError = null;
  let zurichError = null;
  let solothurnError = null;

  if (includeJura) {
    source = sourceFromRegistry(registry, JURA_SOURCE_KEY, JURA_SOURCE_URL, 'Jura');
    try {
      const parsed = await parseJuraSource({ source, fetchedAt: attemptedAt });
      snapshot = buildSnapshot({ source, fetchedAt: attemptedAt, parsed });
    } catch (error) {
      juraError = error;
      snapshot = failedSnapshot(previousJura, attemptedAt, error);
    }
  }

  if (includeBaselStadt) {
    baselStadtSource = sourceFromRegistry(registry, BASEL_STADT_SOURCE_KEY, BASEL_STADT_SOURCE_URL, 'Basel-Stadt');
    try {
      const parsed = await parseBaselStadtSource({ source: baselStadtSource, fetchedAt: attemptedAt });
      baselStadtSnapshot = buildBaselStadtSnapshot({ source: baselStadtSource, fetchedAt: attemptedAt, parsed });
    } catch (error) {
      baselStadtError = error;
      baselStadtSnapshot = failedBaselStadtSnapshot(previousBaselStadt, attemptedAt, error);
    }
  }

  if (includeZurich) {
    zurichSource = sourceFromRegistry(registry, ZURICH_SOURCE_KEY, ZURICH_SOURCE_URL, 'Zürich');
    try {
      const parsed = await parseZurichSource({ source: zurichSource, fetchedAt: attemptedAt });
      zurichSnapshot = buildZurichSnapshot({ source: zurichSource, fetchedAt: attemptedAt, parsed });
    } catch (error) {
      zurichError = error;
      zurichSnapshot = failedZurichSnapshot(previousZurich, attemptedAt, error);
    }
  }

  if (includeSolothurn) {
    solothurnSource = sourceFromRegistry(registry, SOLOTHURN_SOURCE_KEY, SOLOTHURN_SOURCE_URL, 'Solothurn');
    try {
      const parsed = await parseSolothurnSource({ source: solothurnSource, fetchedAt: attemptedAt });
      solothurnSnapshot = buildSolothurnSnapshot({ source: solothurnSource, fetchedAt: attemptedAt, parsed });
    } catch (error) {
      solothurnError = error;
      solothurnSnapshot = failedSolothurnSnapshot(previousSolothurn, attemptedAt, error);
    }
  }

  const snapshots = {
    ...(previousOutput?.snapshots || {}),
    ...(snapshot ? { [JURA_SCOPE]: snapshot } : {}),
    ...(baselStadtSnapshot ? { [BASEL_STADT_SCOPE]: baselStadtSnapshot } : {}),
    ...(zurichSnapshot ? { [ZURICH_SCOPE]: zurichSnapshot } : {}),
    ...(solothurnSnapshot ? { [SOLOTHURN_SCOPE]: solothurnSnapshot } : {}),
  };
  const output = {
    schemaVersion: 1,
    generatedAt: attemptedAt,
    snapshots,
  };
  const successfulSources = {
    ...(includeJura && !juraError && source ? { [JURA_SOURCE_KEY]: { ...source, sourceFetchedAt: attemptedAt } } : {}),
    ...(includeBaselStadt && !baselStadtError && baselStadtSource ? { [BASEL_STADT_SOURCE_KEY]: { ...baselStadtSource, sourceFetchedAt: attemptedAt } } : {}),
    ...(includeZurich && !zurichError && zurichSource ? { [ZURICH_SOURCE_KEY]: { ...zurichSource, sourceFetchedAt: attemptedAt } } : {}),
    ...(includeSolothurn && !solothurnError && solothurnSource ? { [SOLOTHURN_SOURCE_KEY]: { ...solothurnSource, sourceFetchedAt: attemptedAt } } : {}),
  };
  const updatedRegistry = Object.keys(successfulSources).length > 0
    ? {
      ...registry,
      generatedAt: attemptedAt,
      sources: { ...registry.sources, ...successfulSources },
    }
    : registry;
  const fetchErrors = { jura: juraError, baselStadt: baselStadtError, zurich: zurichError, solothurn: solothurnError };
  const fetchError = juraError || baselStadtError || zurichError || solothurnError || null;
  if (write) {
    await writeJson(OUTPUT_PATH, output);
    if (Object.keys(successfulSources).length > 0) await writeJson(REGISTRY_PATH, updatedRegistry);
  }
  return {
    output,
    snapshot,
    baselStadtSnapshot,
    zurichSnapshot,
    solothurnSnapshot,
    source,
    baselStadtSource,
    zurichSource,
    solothurnSource,
    fetchError,
    fetchErrors,
    registry: updatedRegistry,
  };
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const attemptedAt = argumentValue('--at=') || process.env.PHARMACY_SWISS_CANTON_FETCHED_AT || undefined;
  const only = argumentValue('--only=') || null;
  const result = await importSwissCantonPharmacyDuties({ attemptedAt, write: !dryRun, only });
  console.log(JSON.stringify({
    snapshots: Object.fromEntries(Object.entries(result.output.snapshots).map(([canton, snapshot]) => [canton, {
      state: snapshot._state,
      releaseReady: snapshot._releaseReady,
      pharmacies: snapshot.pharmacies.length,
      duties: snapshot.duties.length,
      errors: snapshot._errors,
    }])),
    fetchErrors: Object.fromEntries(Object.entries(result.fetchErrors).map(([key, error]) => [key, error ? String(error.message || error) : null])),
  }, null, 2));
  if (result.fetchError || Object.values(result.output.snapshots).some((snapshot) => snapshot._releaseReady !== true)) process.exitCode = 1;
}

if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) await main();
