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
 *  - `listing: true` dice che il link apre un elenco di voci per ruolo e non un
 *    modulo solo: il sito da' il link e non vende la candidatura assistita. Il
 *    segno segue il link in ogni passaggio; assente = un modulo, come sempre;
 *  - la verifica (https 200, host ammesso dopo i redirect) si fa ogni 30 giorni,
 *    una richiesta alla volta e a ritmo basso. Una pagina che conferma vale
 *    `active` con evidenza `page`; una pagina che non dice ne' si' ne' no
 *    (JavaScript, login, 401/403) e' `inconclusive`: vale `active` con evidenza
 *    `feed` solo se il crawler ha visto la voce nel feed del datore da non piu'
 *    di 21 giorni (`lastSeenAt`), altrimenti resta `pending`. Solo le prove
 *    negative vere (404/410 e altri 4xx, redirect fuori host o alla home, pagina
 *    che dice l'offerta chiusa) sono `failed`, e due = `inactive`. Rete, 429 e
 *    5xx sono transitori: non contano e si ritenta dopo 24 ore.
 *
 * Il modulo non importa nulla di pesante (solo fs/path e due piccoli moduli di
 * libreria): lo raggiungono anche il writer di slice e il codice comune dei
 * crawler, quindi niente cicli di import.
 */
import fs from 'node:fs';
import path from 'node:path';
import { employerCapKey } from '../../functions/src/lib/employerCap.js';
import { isKnownAggregatorDomain } from './known-aggregator-domains.mjs';
import { SPONTANEOUS_APPLICATION_PHRASE_RE, SPONTANEOUS_APPLICATION_RE, isSpontaneousApplicationTitle } from './spontaneous-application.mjs';

export const SPONTANEOUS_CHANNELS_SCHEMA_VERSION = 1;
export const CHANNEL_STATUS = Object.freeze({ PENDING: 'pending', ACTIVE: 'active', INACTIVE: 'inactive' });
/** Ogni quanti giorni un canale gia' verificato si ricontrolla. */
export const VERIFY_INTERVAL_DAYS = 30;
/** Dopo quanti esiti negativi veri (non transitori) un canale diventa `inactive`. */
export const MAX_FAILED_VERIFICATIONS = 2;
/** Attesa prima di ritentare dopo un esito negativo o transitorio. */
export const VERIFY_RETRY_AFTER_HOURS = 24;
/** `lastSeenAt` si riscrive solo se quello salvato ha piu' di tanti giorni: niente riscritture a ogni giro. */
export const LAST_SEEN_REFRESH_DAYS = 7;
/**
 * Una pagina che non conferma (JavaScript, login) vale `active` solo se il
 * crawler ha visto la voce nel feed del datore da non piu' di tanti giorni.
 */
export const FEED_EVIDENCE_MAX_AGE_DAYS = 21;
/** Un canale `active` per sola evidenza del feed si ricontrolla piu' spesso. */
const FEED_EVIDENCE_RECHECK_DAYS = LAST_SEEN_REFRESH_DAYS;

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
  `${SPONTANEOUS_APPLICATION_PHRASE_RE.source}`
  + '|candidatur[ae]\\s+(?:aperta|libera)|offres?\\s+spontan|(?:allgemeine|offene)\\s+bewerbung|initiativ(?:e)?\\s+application|spontan(?:e|ea|ee|ée|ées)?\\s+(?:application|candidat)',
  'i',
);

/** True se il testo di una pagina parla di candidatura spontanea. */
export function pageMentionsSpontaneousApplication(text = '') {
  return SPONTANEOUS_PAGE_RE.test(String(text || ''));
}

/** Pagina che dice di per se' che l'offerta e' chiusa o non piu' disponibile (it/de/fr/en): prova negativa. */
const OFFER_CLOSED_RE = new RegExp([
  /non\s+(?:è|e'?)\s+pi(?:ù|u'?)\s+disponibile|non\s+pi(?:ù|u'?)\s+disponibile/,
  /offerta\s+(?:chiusa|scaduta|non\s+pi(?:ù|u'?)\s+attiva)|annuncio\s+(?:chiuso|scaduto)|posizione\s+(?:chiusa|già\s+coperta)/,
  /nicht\s+mehr\s+(?:verfügbar|aktuell|online)|stelle\s+(?:ist\s+)?(?:bereits\s+)?besetzt/,
  /(?:anzeige|ausschreibung|stellenanzeige)\s+(?:ist\s+)?(?:abgelaufen|beendet|geschlossen)/,
  /(?:n['’]est|n['’]êtes)\s+plus\s+disponible|offre\s+(?:expirée|close|n['’]est\s+plus)|poste\s+(?:déjà\s+)?pourvu|annonce\s+(?:expirée|close)/,
  /no\s+longer\s+(?:available|accepting\s+applications|active)/,
  /(?:position|job|vacancy|posting)\s+(?:has\s+been\s+|is\s+)?(?:filled|closed|expired)|this\s+(?:position|job|offer)\s+(?:is\s+)?(?:closed|expired)/,
].map((re) => re.source).join('|'), 'i');

/** True se il testo dice che l'offerta e' chiusa. */
export function pageSaysOfferClosed(text = '') {
  return OFFER_CLOSED_RE.test(String(text || ''));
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
 * Il segno «il link apre un elenco», presente solo quando vale: gli altri record
 * restano identici. Sito e server lo leggono con `isSpontaneousChannelListing`
 * (functions/src/lib/spontaneousApplication.js), che qui non si importa: molti
 * checkout sparse dei crawler non hanno quel file.
 */
export function listingMark(record) {
  return record?.listing === true ? { listing: true } : {};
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
    // false = voce ripresa dalla slice gia' salvata e non dal feed di questo giro
    seenInFeed: entry.seenInFeed !== false,
    ...listingMark(entry),
  };
}

/**
 * Quanto un titolo e' specifico: i caratteri che restano tolto il vocabolario
 * della candidatura spontanea («Candidatura spontanea» = 0, «Spontanbewerbung
 * als Assistenzarzt» = piu'). Fra i titoli dello stesso datore si preferisce il
 * piu' generico.
 */
export function titleSpecificity(title = '') {
  return String(title || '')
    .replace(SPONTANEOUS_APPLICATION_RE, '$1 ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim().length;
}

/** Ordine totale e stabile fra due avvistamenti dello stesso datore: vince il primo. */
function isPreferredSighting(a, b) {
  const bySpecificity = titleSpecificity(a.title) - titleSpecificity(b.title);
  if (bySpecificity !== 0) return bySpecificity < 0;
  if (a.url !== b.url) return a.url < b.url;
  return a.title <= b.title;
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
 * avvistamento (titolo piu' generico, poi URL minore). `seenInFeed: false`
 * segna una voce che arriva dalla slice gia' salvata e non dal feed del giro: non
 * aggiorna `lastSeenAt`. Restituisce true se la voce e' stata annotata.
 */
export function recordSpontaneousChannel(entry, { buffer = defaultBuffer } = {}) {
  const sighting = normalizeSighting(entry);
  if (!sighting) return false;
  const key = `${sighting.sourceCrawler}\u0000${sighting.employerKey}`;
  const previous = buffer.get(key);
  if (!previous) {
    buffer.set(key, sighting);
    return true;
  }
  // Un solo avvistamento per datore: il titolo piu' generico, poi l'URL minore, cosi'
  // l'esito non dipende dall'ordine del feed. La prova «visto nel feed» si somma.
  const winner = isPreferredSighting(sighting, previous) ? sighting : previous;
  const loser = winner === sighting ? previous : sighting;
  buffer.set(key, {
    ...winner,
    canton: winner.canton || loser.canton,
    location: winner.location || loser.location,
    titleLang: winner.titleLang || loser.titleLang,
    seenInFeed: winner.seenInFeed || loser.seenInFeed,
    ...(winner.url === loser.url ? listingMark(loser) : {}),
  });
  return true;
}

/**
 * Annota come avvistamento una voce spontanea nel formato di un annuncio. E'
 * l'unico punto che traduce un annuncio in avvistamento: lo usano sia
 * `mergeAndDeduplicate` sia `runStandardCrawlerPipeline` (via
 * `divertSpontaneousJobs`). `seenInFeed` e' vero solo per le voci del feed di
 * questo giro. Restituisce true se la voce e' stata annotata.
 */
export function recordSpontaneousJob(job, { sourceCrawler, seenInFeed = true, buffer = defaultBuffer } = {}) {
  return recordSpontaneousChannel({
    company: job?.company,
    companyKey: job?.companyKey,
    title: job?.title,
    url: job?.url,
    location: job?.location,
    sourceCrawler,
    seenInFeed,
  }, { buffer });
}

/**
 * Toglie da un elenco di annunci le voci con titolo spontaneo e le annota nel
 * canale. Non tocca gli oggetti ne' l'ordine di quelli che restano.
 * `isSeenInFeed(job)` dice se la voce viene dal feed di questo giro (default: si').
 * @returns {{kept: object[], diverted: Array<{job: object, recorded: boolean}>, channels: number}}
 *   `channels`: datori distinti annotati dal crawler in questo giro (buffer incluso).
 */
export function divertSpontaneousJobs(jobs, { sourceCrawler, isSeenInFeed = () => true, buffer = defaultBuffer } = {}) {
  const kept = [];
  const diverted = [];
  for (const job of Array.isArray(jobs) ? jobs : []) {
    if (!isSpontaneousApplicationTitle(job?.title, { company: job?.company })) {
      kept.push(job);
      continue;
    }
    diverted.push({
      job,
      recorded: recordSpontaneousJob(job, { sourceCrawler, seenInFeed: Boolean(isSeenInFeed(job)), buffer }),
    });
  }
  const channels = diverted.length > 0
    ? pendingSpontaneousSightings({ sourceCrawler, buffer }).length
    : 0;
  return { kept, diverted, channels };
}

export const SPONTANEOUS_PROOF_REASON = 'spontaneous-application-channel';

/**
 * Prova per la protezione sui cali: solo gli annunci rimossi che (a) hanno un
 * titolo spontaneo e (b) corrispondono a una voce tolta e registrata nel canale.
 * Un calo vero nello stesso giro non ha questa prova e resta sotto la
 * verifica alla fonte. Il formato e' quello di `housekeepingProof`.
 */
export function buildSpontaneousHousekeepingProof(removedJobs = [], diverted = [], keyOfJob = (job) => job?.url) {
  const keys = new Set();
  for (const { job, recorded } of diverted) {
    if (!recorded) continue;
    for (const key of [keyOfJob(job), job?.url]) if (key) keys.add(key);
  }
  if (keys.size === 0) return [];
  return (Array.isArray(removedJobs) ? removedJobs : [])
    .filter((job) => job?.slug
      && typeof job.url === 'string' && job.url.trim()
      && isSpontaneousApplicationTitle(job.title, { company: job.company })
      && (keys.has(keyOfJob(job)) || keys.has(job.url)))
    .map((job) => ({ job, reason: SPONTANEOUS_PROOF_REASON, definitive: true }));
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

/**
 * Legge un sidecar distinguendo "non esiste" (file nuovo, va bene) da "esiste ma
 * non si legge" (JSON corrotto, errore di I/O, forma inattesa): nel secondo caso
 * chi scrive NON deve sostituire il file con i soli dati del giro.
 */
function readSliceFile(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return { state: 'missing', channels: [] };
    return { state: 'unreadable', channels: [] };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { state: 'unreadable', channels: [] };
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.channels)) {
    return { state: 'unreadable', channels: [] };
  }
  return {
    state: 'ok',
    channels: parsed.channels.filter((item) => item && typeof item.employerKey === 'string' && item.employerKey),
  };
}

function isRecheckAgeReached(record, nowMs) {
  const checked = Date.parse(record.lastCheckedAt || record.lastVerifiedAt || '');
  return !Number.isFinite(checked) || nowMs - checked >= VERIFY_INTERVAL_DAYS * DAY_MS;
}

/**
 * Fonde gli avvistamenti nei record esistenti. Non toglie mai un record per
 * assenza e non cambia il link di un datore gia' noto (niente alternanza fra i
 * titoli per ruolo di un giro e dell'altro): il link cambia solo se il record era
 * `inactive` e il feed ne mostra uno diverso.
 *
 * `lastSeenAt` dice «il crawler ha letto questa voce dal feed del datore» e si
 * aggiorna solo con un avvistamento dal feed (`seenInFeed`), e solo se quello
 * salvato ha piu' di 7 giorni: i sidecar non si riscrivono a ogni giro. Una voce
 * ripresa dalla slice gia' salvata lascia `lastSeenAt` com'e' (vuoto, se nuova).
 * Un record `inactive` rivisto nel feed con lo stesso link torna `pending` solo
 * se l'ultimo controllo ha piu' di 30 giorni.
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
        ...listingMark(sighting),
        sourceCrawler: sighting.sourceCrawler,
        firstSeenAt: nowIso,
        lastSeenAt: sighting.seenInFeed ? nowIso : null,
        lastCheckedAt: null,
        lastVerifiedAt: null,
        lastOutcome: null,
        evidence: null,
        verifyFailures: 0,
        status: CHANNEL_STATUS.PENDING,
      });
      changed = true;
      continue;
    }
    if (sighting.seenInFeed) {
      const seen = Date.parse(previous.lastSeenAt || '');
      if (!Number.isFinite(seen) || nowMs - seen > LAST_SEEN_REFRESH_DAYS * DAY_MS) {
        previous.lastSeenAt = nowIso;
        changed = true;
      }
      if (previous.status === CHANNEL_STATUS.INACTIVE) {
        if (previous.url !== sighting.url) {
          delete previous.listing;
          Object.assign(previous, {
            url: sighting.url,
            lastCheckedAt: null,
            lastVerifiedAt: null,
            lastOutcome: null,
            evidence: null,
            verifyFailures: 0,
            status: CHANNEL_STATUS.PENDING,
          });
          changed = true;
        } else if (isRecheckAgeReached(previous, nowMs)) {
          Object.assign(previous, { verifyFailures: 0, status: CHANNEL_STATUS.PENDING });
          changed = true;
        }
      }
    }
    // Il segno descrive il link salvato: un avvistamento dello stesso link lo aggiunge, nessuno lo toglie.
    if (sighting.listing && previous.url === sighting.url && !previous.listing) {
      previous.listing = true;
      changed = true;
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
  const current = readSliceFile(filePath);
  // File esistente ma illeggibile: lo lasciamo com'e' (riscriverlo con i soli
  // avvistamenti del giro perderebbe i canali gia' raccolti) e lo segnaliamo.
  if (current.state === 'unreadable') return { written: false, count: 0, reason: 'unreadable' };
  const { channels, changed } = mergeSightingsIntoChannels(current.channels, sightings, { now });
  if (!changed) return { written: false, count: channels.length, reason: 'unchanged' };
  writeJsonAtomic(filePath, {
    version: SPONTANEOUS_CHANNELS_SCHEMA_VERSION,
    sourceCrawler: key,
    channels,
  });
  return { written: true, count: channels.length, reason: 'written' };
}

// ── Verifica ─────────────────────────────────────────────────────────────

/**
 * True se il canale va (ri)verificato adesso. Dopo un esito `failed` o transitorio
 * si ritenta dopo 24 ore. Un canale `pending` per esito inconcludente si
 * ricontrolla solo quando il crawler lo rivede nel feed (o dopo 30 giorni): la
 * pagina non e' cambiata, e' cambiata la prova. Un canale `active` per sola
 * evidenza del feed si ricontrolla ogni 7 giorni, uno confermato dalla pagina ogni 30.
 */
export function isVerificationDue(record, { now = new Date() } = {}) {
  if (!record || record.status === CHANNEL_STATUS.INACTIVE) return false;
  const nowMs = Date.parse(toIso(now));
  const checked = Date.parse(record.lastCheckedAt || '');
  if (!Number.isFinite(checked)) return true;
  const age = nowMs - checked;
  if ((Number(record.verifyFailures) || 0) > 0 || record.lastOutcome === 'failed' || record.lastOutcome === 'transient') {
    return age >= VERIFY_RETRY_AFTER_HOURS * HOUR_MS;
  }
  if (record.status === CHANNEL_STATUS.PENDING) {
    const seen = Date.parse(record.lastSeenAt || '');
    if (Number.isFinite(seen) && seen > checked) return true;
    return age >= VERIFY_INTERVAL_DAYS * DAY_MS;
  }
  if (record.evidence === 'feed') return age >= FEED_EVIDENCE_RECHECK_DAYS * DAY_MS;
  return age >= VERIFY_INTERVAL_DAYS * DAY_MS;
}

/**
 * Una verifica sul link del canale. Esiti:
 *  - `ok`: https 200, host ancora ammesso dopo i redirect e una pagina che parla
 *    di candidatura spontanea;
 *  - `inconclusive`: la pagina non dice ne' si' ne' no (disegnata con JavaScript,
 *    login, 401/403, altri 2xx/3xx): non e' una prova contro il canale;
 *  - `failed`: solo prove negative vere: 404/410 e altri 4xx diversi da 401, 403 e
 *    429; redirect fuori dagli host ammessi o alla home del dominio; una pagina
 *    che dice che l'offerta e' chiusa;
 *  - `transient`: rete, timeout, 429, 5xx: non conta, si ritenta.
 * `listing`: la pagina e' un elenco. Una riga che dice «posizione chiusa» parla di
 * quella voce e non del canale, quindi non e' una prova negativa: decidono le altre
 * regole, tutte invariate (senza conferma vale solo se il crawler l'ha letto da poco).
 * @returns {Promise<{outcome: 'ok'|'inconclusive'|'failed'|'transient', reason: string}>}
 */
export async function verifyChannelUrl(url, { fetchImpl = globalThis.fetch, userAgent = DEFAULT_USER_AGENT, timeoutMs = FETCH_TIMEOUT_MS, listing = false } = {}) {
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
  if (status === 401 || status === 403) return { outcome: 'inconclusive', reason: `http-${status}` };
  if (status >= 400) return { outcome: 'failed', reason: `http-${status}` };
  const finalUrl = String(response?.url || url);
  const finalAllowed = normalizeChannelUrl(finalUrl);
  if (!finalAllowed) return { outcome: 'failed', reason: 'redirect-not-allowed' };
  if (isDomainHome(finalAllowed) && !isDomainHome(normalizeChannelUrl(url))) return { outcome: 'failed', reason: 'redirect-to-home' };
  if (status !== 200) return { outcome: 'inconclusive', reason: `http-${status || 'unknown'}` };
  let body = '';
  try {
    body = String(await response.text()).slice(0, MAX_BODY_CHARS);
  } catch {
    return { outcome: 'transient', reason: 'body-unreadable' };
  }
  if (!listing && pageSaysOfferClosed(body)) return { outcome: 'failed', reason: 'offer-closed' };
  if (!pageMentionsSpontaneousApplication(body)) return { outcome: 'inconclusive', reason: 'page-without-mention' };
  return { outcome: 'ok', reason: 'verified' };
}

function isDomainHome(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.pathname.replace(/\/+$/, '') === '' && !parsed.search;
  } catch {
    return false;
  }
}

/**
 * Applica l'esito di una verifica a un record (nuovo oggetto).
 *  - `ok` -> `active`, evidenza `page`;
 *  - `inconclusive` -> `active` con evidenza `feed` se il crawler ha visto la voce nel
 *    feed da non piu' di 21 giorni, altrimenti `pending` (non si pubblica, non e'
 *    un fallimento);
 *  - `failed` -> un fallimento in piu'; due = `inactive`;
 *  - `transient` -> solo `lastCheckedAt`.
 */
export function applyVerification(record, verdict, { now = new Date() } = {}) {
  const nowIso = toIso(now);
  const nowMs = Date.parse(nowIso);
  const next = { ...record, lastCheckedAt: nowIso, lastOutcome: verdict.outcome };
  if (verdict.outcome === 'ok') {
    return { ...next, status: CHANNEL_STATUS.ACTIVE, evidence: 'page', lastVerifiedAt: nowIso, verifyFailures: 0 };
  }
  if (verdict.outcome === 'inconclusive') {
    const seen = Date.parse(record.lastSeenAt || '');
    if (Number.isFinite(seen) && nowMs - seen <= FEED_EVIDENCE_MAX_AGE_DAYS * DAY_MS) {
      return { ...next, status: CHANNEL_STATUS.ACTIVE, evidence: 'feed', lastVerifiedAt: nowIso, verifyFailures: 0 };
    }
    return { ...next, status: CHANNEL_STATUS.PENDING, evidence: null };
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
  const summary = { checked: 0, ok: 0, inconclusive: 0, failed: 0, transient: 0, inactivated: 0, files: 0, unreadable: [], results: [] };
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
    const current = readSliceFile(filePath);
    if (current.state === 'unreadable') {
      summary.unreadable.push(name);
      continue;
    }
    const channels = current.channels;
    let dirty = false;
    const updated = [];
    for (const record of channels) {
      if (summary.checked >= max || !isVerificationDue(record, { now })) {
        updated.push(record);
        continue;
      }
      if (summary.checked > 0) await sleep(delayMs);
      const verdict = await verifyChannelUrl(record.url, { fetchImpl, listing: record.listing === true });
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
      const evidence = record.evidence === 'feed' ? 'feed' : 'page';
      // Evidenza del feed senza una data di avvistamento non e' evidenza.
      if (evidence === 'feed' && !record.lastSeenAt) continue;
      const candidate = { ...record, evidence };
      const current = best.get(record.employerKey);
      const wins = !current
        // la conferma della pagina vale piu' dell'avvistamento nel feed
        || (candidate.evidence === 'page' && current.evidence === 'feed')
        || (candidate.evidence === current.evidence
          && (String(record.lastVerifiedAt || '') > String(current.lastVerifiedAt || '')
            || (String(record.lastVerifiedAt || '') === String(current.lastVerifiedAt || '')
              && String(record.sourceCrawler) < String(current.sourceCrawler))));
      if (wins) best.set(record.employerKey, candidate);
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
      ...listingMark(r),
      sourceCrawler: r.sourceCrawler,
      firstSeenAt: r.firstSeenAt,
      // `page`: la pagina del datore parla di candidatura spontanea; `feed`: la pagina non lo dice
      // (JavaScript, login) ma il crawler ha letto la voce dal feed del datore alla data `lastSeenAt`.
      evidence: r.evidence,
      lastSeenAt: r.lastSeenAt || null,
      lastVerifiedAt: r.lastVerifiedAt,
      status: r.status,
    }));
  return { version: SPONTANEOUS_CHANNELS_SCHEMA_VERSION, count: channels.length, channels };
}

/**
 * Legge tutti i sidecar di una cartella. Un file che esiste ma non si legge
 * compare con `unreadable: true` (e nessun canale): chi ricostruisce l'aggregato
 * non deve pubblicarlo se anche uno solo e' illeggibile.
 */
export function readAllSidecars(dir) {
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort();
  } catch (err) {
    if (err?.code === 'ENOENT') return [];
    return [{ sourceCrawler: '(directory)', channels: [], unreadable: true }];
  }
  return files.map((name) => {
    const { state, channels } = readSliceFile(path.join(dir, name));
    return { sourceCrawler: name.replace(/\.json$/, ''), channels, unreadable: state === 'unreadable' };
  });
}
