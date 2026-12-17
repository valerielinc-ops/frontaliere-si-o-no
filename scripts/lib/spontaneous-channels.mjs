/**
 * Canale delle candidature spontanee: un dato SEPARATO dagli annunci.
 *
 * I crawler scartano da sempre le voci «Spontanbewerbung», «Candidatura
 * spontanea» ecc. (scripts/lib/spontaneous-application.mjs): sono un
 * contenitore di candidature, non un posto, e a ottobre due erano finite
 * online come posti veri. Lo scarto resta identico. Quello che cambia e' che la
 * voce scartata non si perde: nel punto in cui viene scartata il crawler la
 * passa a `recordSpontaneousChannel`, che la annota in memoria; a fine scrittura
 * della slice `flushSpontaneousChannels` la porta nel sidecar del crawler,
 * `data/spontaneous-channels/by-crawler/<crawler>.json`.
 *
 * Confini, per costruzione:
 *  - niente passa mai da `data/jobs/` ne' dal formato di un annuncio: nessun
 *    consumatore degli annunci puo' vederli;
 *  - un record per datore, con la chiave di `employerCapKey` (il nome mostrato,
 *    non `companyKey`, che un aggregatore condivide fra datori diversi);
 *  - solo link `https` del datore o del suo portale: un aggregatore noto, un
 *    IP, un host interno o un indirizzo con credenziali non entrano;
 *  - un sidecar non si riduce mai per assenza: una voce che non compare piu' nel
 *    feed non la toglie nessuno, la toglie solo la verifica (due fallite =
 *    `inactive`), quindi un feed vuoto o guasto non cancella niente;
 *  - la verifica (https 200 + pagina che parla di candidatura spontanea) si fa
 *    ogni 30 giorni, una richiesta alla volta e a ritmo basso. Un errore di
 *    rete, un 429 o un 5xx non contano come fallimento: la causa e' transitoria
 *    e si ritenta dopo 24 ore.
 *
 * Il modulo non importa nulla di pesante (solo fs/path e due piccoli moduli di
 * libreria): lo raggiungono anche il writer di slice e il codice comune dei
 * crawler, quindi niente cicli di import.
 */
import fs from 'node:fs';
import path from 'node:path';
import { employerCapKey } from '../../functions/src/lib/employerCap.js';
import { isKnownAggregatorDomain } from './known-aggregator-domains.mjs';
import { SPONTANEOUS_APPLICATION_RE } from './spontaneous-application.mjs';

export const SPONTANEOUS_CHANNELS_SCHEMA_VERSION = 1;
export const CHANNEL_STATUS = Object.freeze({ PENDING: 'pending', ACTIVE: 'active', INACTIVE: 'inactive' });
/** Ogni quanti giorni un canale gia' verificato si ricontrolla. */
export const VERIFY_INTERVAL_DAYS = 30;
/** Dopo quanti esiti negativi veri (non transitori) un canale diventa `inactive`. */
export const MAX_FAILED_VERIFICATIONS = 2;
/** Attesa prima di ritentare dopo un esito negativo o transitorio. */
export const VERIFY_RETRY_AFTER_HOURS = 24;

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const MAX_COMPANY_LENGTH = 160;
const MAX_URL_LENGTH = 600;
const MAX_BODY_CHARS = 600_000;
const FETCH_TIMEOUT_MS = 15_000;
const DEFAULT_USER_AGENT = 'FrontaliereTicino-Bot/1.0 (+https://frontaliereticino.ch/)';
const SOURCE_CRAWLER_RE = /^[a-z0-9][a-z0-9._-]*$/;

let tmpSeq = 0;

/** Scrittura atomica (tmp + rename): un OOM a meta' non lascia un sidecar troncato. */
function writeJsonAtomic(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${tmpSeq++}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* best-effort */ }
    throw err;
  }
}

const CHANNELS_ROOT_PARTS = ['data', 'spontaneous-channels'];

/** Cartella dei sidecar per crawler, a partire dalla radice del repo. */
export function spontaneousChannelsDir(root) {
  return path.join(root, ...CHANNELS_ROOT_PARTS, 'by-crawler');
}

/** File compatto aggregato, a partire dalla radice del repo. */
export function spontaneousChannelsAggregatePath(root) {
  return path.join(root, 'data', 'spontaneous-channels.json');
}

/**
 * Cosa deve dire una pagina per essere «la pagina della candidatura spontanea»:
 * il vocabolario degli scarti piu' le forme che compaiono nel testo di una
 * pagina (non nel solo titolo di un annuncio).
 */
const SPONTANEOUS_PAGE_RE = new RegExp(
  `${SPONTANEOUS_APPLICATION_RE.source}`
  + '|candidatur[ae]\\s+(?:aperta|libera)|offres?\\s+spontan|(?:allgemeine|offene)\\s+bewerbung|initiativ(?:e)?\\s+application|spontan(?:e|ea|ee|ée|ées)?\\s+(?:application|candidat)',
  'i',
);

/** True se il testo di una pagina parla di candidatura spontanea. */
export function pageMentionsSpontaneousApplication(text = '') {
  return SPONTANEOUS_PAGE_RE.test(String(text || ''));
}

/** Lingua del titolo di una voce spontanea, dal vocabolario che l'ha riconosciuta ('' se non lo si capisce). */
export function titleLangOf(title = '') {
  const value = String(title || '').toLowerCase();
  if (/\b(?:spontan|initiativ|blind)\s*bewerbung|allgemeine\s+bewerbung/.test(value)) return 'de';
  if (/candidature\s+spontan|postulation\s+spontan|offres?\s+spontan/.test(value)) return 'fr';
  if (/candidatura\s+spontan/.test(value)) return 'it';
  if (/(?:spontaneous|unsolicited)\s+application/.test(value)) return 'en';
  return '';
}

function isPrivateOrInternalHost(host) {
  if (!host || !host.includes('.')) return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(':')) return true;
  return /(?:^|\.)(?:localhost|local|internal|lan|home|corp)$/.test(host);
}

/**
 * Link ufficiale ammesso: `https`, senza credenziali, host pubblico, non un
 * aggregatore noto. Restituisce l'URL pulito (senza frammento ne' parametri di
 * tracciamento) o '' se non e' ammesso.
 */
export function normalizeChannelUrl(rawUrl = '') {
  const text = String(rawUrl || '').trim();
  if (!text || text.length > MAX_URL_LENGTH) return '';
  let url;
  try { url = new URL(text); } catch { return ''; }
  if (url.protocol !== 'https:') return '';
  if (url.username || url.password) return '';
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (isPrivateOrInternalHost(host)) return '';
  if (isKnownAggregatorDomain(host)) return '';
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (/^(?:utm_|fbclid$|gclid$|mc_|_ga$)/i.test(key)) url.searchParams.delete(key);
  }
  return url.href;
}

function cleanText(value, max = MAX_COMPANY_LENGTH) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function toIso(now) {
  const date = now instanceof Date ? now : new Date(now ?? Date.now());
  return Number.isFinite(date.getTime()) ? date.toISOString() : new Date().toISOString();
}

/** Chiave del datore: quella di `employerCapKey`, sul nome mostrato. */
export function channelEmployerKey({ company, companyKey } = {}) {
  return employerCapKey({ company, companyKey });
}

/**
 * Normalizza una voce scartata in un avvistamento, o null se non si puo'
 * registrare (datore ignoto, link non ammesso, crawler senza nome valido).
 */
export function normalizeSighting(entry = {}) {
  const sourceCrawler = cleanText(entry.sourceCrawler, 80).toLowerCase();
  if (!SOURCE_CRAWLER_RE.test(sourceCrawler)) return null;
  const company = cleanText(entry.company);
  const employerKey = channelEmployerKey({ company, companyKey: entry.companyKey });
  if (!employerKey) return null;
  const url = normalizeChannelUrl(entry.url);
  if (!url) return null;
  const title = cleanText(entry.title, 200);
  const canton = /^[A-Za-z]{2}$/.test(String(entry.canton || '')) ? String(entry.canton).toUpperCase() : '';
  return {
    employerKey,
    companyKey: cleanText(entry.companyKey, 80) || sourceCrawler,
    company: company || cleanText(entry.companyKey, 80),
    url,
    canton,
    location: cleanText(entry.location, 80),
    titleLang: /^(?:it|en|de|fr)$/.test(String(entry.titleLang || '')) ? String(entry.titleLang) : titleLangOf(title),
    title,
    sourceCrawler,
  };
}

// ── Avvistamenti in memoria ──────────────────────────────────────────────

const defaultBuffer = new Map();

/** Buffer isolato, per i test e per chi vuole raccogliere senza toccare quello del processo. */
export function createSightingBuffer() {
  return new Map();
}

/**
 * Annota una voce spontanea scartata. Non scrive nulla: la scrittura la fa
 * `flushSpontaneousChannels`. Per lo stesso crawler e datore tiene un solo
 * avvistamento (a parita' vince l'URL minore, cosi' l'esito non dipende
 * dall'ordine del feed). Restituisce true se la voce e' stata annotata.
 */
export function recordSpontaneousChannel(entry, { buffer = defaultBuffer } = {}) {
  const sighting = normalizeSighting(entry);
  if (!sighting) return false;
  const key = `${sighting.sourceCrawler}\u0000${sighting.employerKey}`;
  const previous = buffer.get(key);
  if (!previous || sighting.url < previous.url) {
    buffer.set(key, previous ? { ...sighting, canton: sighting.canton || previous.canton } : sighting);
  } else if (!previous.canton && sighting.canton) {
    previous.canton = sighting.canton;
  }
  return true;
}

/** Avvistamenti non ancora scritti, di un crawler o di tutti. */
export function pendingSpontaneousSightings({ sourceCrawler = null, buffer = defaultBuffer } = {}) {
  return [...buffer.values()].filter((item) => !sourceCrawler || item.sourceCrawler === sourceCrawler);
}

/** Svuota gli avvistamenti non scritti (per i test e per chi riparte da zero). */
export function resetSpontaneousSightings({ buffer = defaultBuffer } = {}) {
  buffer.clear();
}

function drainSightings(sourceCrawler, buffer) {
  const taken = [];
  for (const [key, item] of buffer) {
    if (item.sourceCrawler !== sourceCrawler) continue;
    taken.push(item);
    buffer.delete(key);
  }
  return taken.sort((a, b) => a.employerKey.localeCompare(b.employerKey));
}

// ── Sidecar per crawler ──────────────────────────────────────────────────

function readSliceChannels(filePath) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return [];
  }
  const channels = Array.isArray(parsed?.channels) ? parsed.channels : [];
  return channels.filter((item) => item && typeof item.employerKey === 'string' && item.employerKey);
}

function isRecheckAgeReached(record, nowMs) {
  const checked = Date.parse(record.lastCheckedAt || record.lastVerifiedAt || '');
  return !Number.isFinite(checked) || nowMs - checked >= VERIFY_INTERVAL_DAYS * DAY_MS;
}

/**
 * Fonde gli avvistamenti nei record esistenti. Non toglie mai un record per
 * assenza. Un record `inactive` rivisto nel feed con lo stesso link torna
 * `pending` solo se l'ultimo controllo ha piu' di 30 giorni; con un link
 * diverso riparte da `pending`.
 */
export function mergeSightingsIntoChannels(existing, sightings, { now = new Date() } = {}) {
  const nowIso = toIso(now);
  const nowMs = Date.parse(nowIso);
  const byKey = new Map(existing.map((item) => [item.employerKey, { ...item }]));
  let changed = false;
  for (const sighting of sightings) {
    const previous = byKey.get(sighting.employerKey);
    if (!previous) {
      byKey.set(sighting.employerKey, {
        employerKey: sighting.employerKey,
        companyKey: sighting.companyKey,
        company: sighting.company,
        url: sighting.url,
        canton: sighting.canton,
        location: sighting.location,
        titleLang: sighting.titleLang,
        sourceCrawler: sighting.sourceCrawler,
        firstSeenAt: nowIso,
        lastCheckedAt: null,
        lastVerifiedAt: null,
        verifyFailures: 0,
        status: CHANNEL_STATUS.PENDING,
      });
      changed = true;
      continue;
    }
    if (previous.status === CHANNEL_STATUS.INACTIVE) {
      if (previous.url !== sighting.url) {
        Object.assign(previous, {
          url: sighting.url, lastCheckedAt: null, lastVerifiedAt: null, verifyFailures: 0, status: CHANNEL_STATUS.PENDING,
        });
        changed = true;
      } else if (isRecheckAgeReached(previous, nowMs)) {
        Object.assign(previous, { verifyFailures: 0, status: CHANNEL_STATUS.PENDING });
        changed = true;
      }
    }
    for (const field of ['canton', 'location', 'titleLang']) {
      if (!previous[field] && sighting[field]) {
        previous[field] = sighting[field];
        changed = true;
      }
    }
  }
  const channels = [...byKey.values()].sort((a, b) => a.employerKey.localeCompare(b.employerKey));
  return { channels, changed };
}

/**
 * Scrive nel sidecar di `sourceCrawler` gli avvistamenti raccolti. Senza
 * avvistamenti non tocca il file; se nulla cambia non lo riscrive. Mai un
 * errore verso il crawler: una scrittura riuscita o un `written: false`.
 */
export function flushSpontaneousChannels(sourceCrawler, {
  dir,
  now = new Date(),
  buffer = defaultBuffer,
} = {}) {
  if (!dir) throw new TypeError('flushSpontaneousChannels: dir is required');
  const key = cleanText(sourceCrawler, 80).toLowerCase();
  if (!SOURCE_CRAWLER_RE.test(key)) return { written: false, count: 0, reason: 'invalid-crawler' };
  const sightings = drainSightings(key, buffer);
  if (sightings.length === 0) return { written: false, count: 0, reason: 'no-sightings' };
  const filePath = path.join(dir, `${key}.json`);
  const existing = readSliceChannels(filePath);
  const { channels, changed } = mergeSightingsIntoChannels(existing, sightings, { now });
  if (!changed) return { written: false, count: channels.length, reason: 'unchanged' };
  writeJsonAtomic(filePath, {
    version: SPONTANEOUS_CHANNELS_SCHEMA_VERSION,
    sourceCrawler: key,
    channels,
  });
  return { written: true, count: channels.length, reason: 'written' };
}

// ── Verifica ─────────────────────────────────────────────────────────────

/** True se il canale va (ri)verificato adesso. */
export function isVerificationDue(record, { now = new Date() } = {}) {
  if (!record || record.status === CHANNEL_STATUS.INACTIVE) return false;
  const nowMs = Date.parse(toIso(now));
  const checked = Date.parse(record.lastCheckedAt || '');
  if (!Number.isFinite(checked)) return true;
  const failedOrTransient = (Number(record.verifyFailures) || 0) > 0 || record.status === CHANNEL_STATUS.PENDING;
  const wait = failedOrTransient ? VERIFY_RETRY_AFTER_HOURS * HOUR_MS : VERIFY_INTERVAL_DAYS * DAY_MS;
  return nowMs - checked >= wait;
}

/**
 * Una verifica: https 200 sul link (dopo i redirect: ancora https, ancora non
 * un aggregatore) e una pagina che parla di candidatura spontanea.
 * @returns {Promise<{outcome: 'ok'|'failed'|'transient', reason: string}>}
 */
export async function verifyChannelUrl(url, { fetchImpl = globalThis.fetch, userAgent = DEFAULT_USER_AGENT, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  if (!normalizeChannelUrl(url)) return { outcome: 'failed', reason: 'url-not-allowed' };
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'follow',
      // HR4YOU answers 500 without an Accept-Language; a plain language header is all it needs.
      headers: { 'user-agent': userAgent, accept: 'text/html,application/xhtml+xml', 'accept-language': 'it,de;q=0.9,fr;q=0.8,en;q=0.7' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    return { outcome: 'transient', reason: `network:${err?.name || 'error'}` };
  }
  const status = Number(response?.status);
  if (status === 429 || status >= 500) return { outcome: 'transient', reason: `http-${status}` };
  if (status !== 200) return { outcome: 'failed', reason: `http-${status || 'unknown'}` };
  const finalUrl = String(response?.url || url);
  if (!normalizeChannelUrl(finalUrl)) return { outcome: 'failed', reason: 'redirect-not-allowed' };
  let body = '';
  try {
    body = String(await response.text()).slice(0, MAX_BODY_CHARS);
  } catch {
    return { outcome: 'transient', reason: 'body-unreadable' };
  }
  if (!pageMentionsSpontaneousApplication(body)) return { outcome: 'failed', reason: 'page-without-spontaneous-application' };
  return { outcome: 'ok', reason: 'verified' };
}

/** Applica l'esito di una verifica a un record (nuovo oggetto). */
export function applyVerification(record, verdict, { now = new Date() } = {}) {
  const nowIso = toIso(now);
  const next = { ...record, lastCheckedAt: nowIso };
  if (verdict.outcome === 'ok') {
    return { ...next, status: CHANNEL_STATUS.ACTIVE, lastVerifiedAt: nowIso, verifyFailures: 0 };
  }
  if (verdict.outcome === 'failed') {
    const failures = (Number(record.verifyFailures) || 0) + 1;
    return {
      ...next,
      verifyFailures: failures,
      status: failures >= MAX_FAILED_VERIFICATIONS ? CHANNEL_STATUS.INACTIVE : record.status,
    };
  }
  return next;
}

const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Verifica i canali dovuti dei sidecar in `dir`, uno alla volta e a ritmo basso.
 * `max` limita le richieste del giro; `sourceCrawler` restringe a un crawler.
 */
export async function verifyDueChannels({
  dir,
  sourceCrawler = null,
  now = new Date(),
  max = 20,
  delayMs = 2500,
  fetchImpl = globalThis.fetch,
  sleep = sleepMs,
  write = true,
} = {}) {
  if (!dir) throw new TypeError('verifyDueChannels: dir is required');
  const summary = { checked: 0, ok: 0, failed: 0, transient: 0, inactivated: 0, files: 0, results: [] };
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort();
  } catch {
    return summary;
  }
  if (sourceCrawler) files = files.filter((name) => name === `${sourceCrawler}.json`);
  for (const name of files) {
    if (summary.checked >= max) break;
    const filePath = path.join(dir, name);
    const channels = readSliceChannels(filePath);
    let dirty = false;
    const updated = [];
    for (const record of channels) {
      if (summary.checked >= max || !isVerificationDue(record, { now })) {
        updated.push(record);
        continue;
      }
      if (summary.checked > 0) await sleep(delayMs);
      const verdict = await verifyChannelUrl(record.url, { fetchImpl });
      const next = applyVerification(record, verdict, { now });
      summary.checked += 1;
      summary[verdict.outcome] += 1;
      if (next.status === CHANNEL_STATUS.INACTIVE && record.status !== CHANNEL_STATUS.INACTIVE) summary.inactivated += 1;
      summary.results.push({ employerKey: record.employerKey, sourceCrawler: record.sourceCrawler, outcome: verdict.outcome, reason: verdict.reason, status: next.status });
      updated.push(next);
      dirty = true;
    }
    if (dirty && write) {
      summary.files += 1;
      writeJsonAtomic(filePath, {
        version: SPONTANEOUS_CHANNELS_SCHEMA_VERSION,
        sourceCrawler: name.replace(/\.json$/, ''),
        channels: updated,
      });
    }
  }
  return summary;
}

// ── File compatto ────────────────────────────────────────────────────────

/**
 * Un record per datore fra tutti i sidecar, solo i canali `active`. Se due
 * crawler vedono lo stesso datore vince la verifica piu' recente, poi il nome
 * del crawler. Output deterministico: nessun orario di generazione.
 */
export function buildCompactChannels(sidecars) {
  const best = new Map();
  for (const sidecar of sidecars) {
    for (const record of Array.isArray(sidecar?.channels) ? sidecar.channels : []) {
      if (record?.status !== CHANNEL_STATUS.ACTIVE || !record.employerKey) continue;
      if (!normalizeChannelUrl(record.url)) continue;
      const current = best.get(record.employerKey);
      const wins = !current
        || String(record.lastVerifiedAt || '') > String(current.lastVerifiedAt || '')
        || (String(record.lastVerifiedAt || '') === String(current.lastVerifiedAt || '')
          && String(record.sourceCrawler) < String(current.sourceCrawler));
      if (wins) best.set(record.employerKey, record);
    }
  }
  const channels = [...best.values()]
    .sort((a, b) => a.employerKey.localeCompare(b.employerKey))
    .map((r) => ({
      employerKey: r.employerKey,
      companyKey: r.companyKey,
      company: r.company,
      url: r.url,
      canton: r.canton || '',
      location: r.location || '',
      titleLang: r.titleLang || '',
      sourceCrawler: r.sourceCrawler,
      firstSeenAt: r.firstSeenAt,
      lastVerifiedAt: r.lastVerifiedAt,
      status: r.status,
    }));
  return { version: SPONTANEOUS_CHANNELS_SCHEMA_VERSION, count: channels.length, channels };
}

/** Legge tutti i sidecar di una cartella. */
export function readAllSidecars(dir) {
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort();
  } catch {
    return [];
  }
  return files.map((name) => ({ sourceCrawler: name.replace(/\.json$/, ''), channels: readSliceChannels(path.join(dir, name)) }));
}
