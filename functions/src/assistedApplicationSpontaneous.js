/**
 * Candidatura spontanea come ordine della candidatura assistita.
 *
 * Il canale (azienda, pagina ufficiale) sta nel file pubblicato `spontaneous-channels.json`
 * (scripts/publish-spontaneous-channels.mjs). Il browser indica solo l'id del canale e il ruolo desiderato:
 * azienda, indirizzo e titolo dell'ordine li decide il server dal file, mai la parola del browser. Senza file
 * leggibile, canale assente o prova scaduta non c'e' ordine (fail-closed). Con l'interruttore
 * `SPONTANEOUS_APPLICATIONS` spento, il checkout si comporta come prima.
 */

import { JOB_DATA_BASE } from './assistedApplicationAiJob.js';
import { isAssistedApplicationOrderActive } from './assistedApplicationConstants.js';
import {
  SPONTANEOUS_APPLICATIONS_RC_KEY,
  SPONTANEOUS_APPLICATION_KIND,
  SPONTANEOUS_REAPPLY_DAYS,
  isSpontaneousChannelFresh,
  isSpontaneousChannelListing,
  isSpontaneousJobId,
  normalizeDesiredArea,
  normalizeDesiredRole,
  spontaneousOrderTitle,
} from './lib/spontaneousApplication.js';

export const SPONTANEOUS_CHANNELS_FILE_NAME = 'spontaneous-channels.json';
export const SPONTANEOUS_CHANNELS_URL = `${JOB_DATA_BASE}/${SPONTANEOUS_CHANNELS_FILE_NAME}`;
const LETTER_LANGUAGES = new Set(['it', 'en', 'de', 'fr']);
const MAX_FILE_BYTES = 2_000_000;
const CACHE_MS = 5 * 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const ENDED_SUBMISSION_STATUSES = new Set(['refunded', 'withdrawn']);

/** `on` apre la candidatura spontanea; ogni dubbio (lettura che fallisce, altro valore) la lascia chiusa. */
export async function isSpontaneousApplicationsEnabled(read) {
  try {
    const reader = read || (await import('./remoteConfigSecrets.js')).getRemoteConfigValue;
    return String(await reader(SPONTANEOUS_APPLICATIONS_RC_KEY) ?? '').trim().toLowerCase() === 'on';
  } catch {
    return false;
  }
}

/** Il file pubblicato: `Map id → canale`, oppure null se non e' un file completo e valido (mai «assenza» presunta). */
export function parsePublishedChannels(data) {
  if (!data || typeof data !== 'object' || data.version !== 1 || !Array.isArray(data.channels)) return null;
  if (!Number.isSafeInteger(data.count) || data.count !== data.channels.length) return null;
  const channels = new Map();
  for (const record of data.channels) {
    if (!record || !isSpontaneousJobId(record.id) || !record.company || !/^https:\/\//i.test(String(record.url || ''))) return null;
    if (channels.has(record.id)) return null;
    // A channel always names its language (it/en/de/fr): the publisher derives it, else leaves the channel out.
    if (!LETTER_LANGUAGES.has(record.titleLang)) continue;
    channels.set(record.id, record);
  }
  return channels;
}

let cached = null;

/** Il file letto dalla CDN, con una cache breve. Errore, stato diverso da 200 o file non valido: null. */
export async function fetchSpontaneousChannels({ fetchImpl = globalThis.fetch, nowMs = Date.now() } = {}) {
  if (cached && nowMs - cached.at < CACHE_MS && cached.fetchImpl === fetchImpl) return cached.channels;
  try {
    const response = await fetchImpl(SPONTANEOUS_CHANNELS_URL, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(12_000),
      headers: { Accept: 'application/json' },
    });
    if (response.status !== 200) return null;
    const length = Number(response.headers?.get?.('content-length'));
    if (Number.isFinite(length) && length > MAX_FILE_BYTES) return null;
    const channels = parsePublishedChannels(JSON.parse(await response.text()));
    if (channels) cached = { at: nowMs, fetchImpl, channels };
    return channels;
  } catch {
    return null;
  }
}

export function resetSpontaneousChannelsCache() {
  cached = null;
}

/**
 * Il canale ufficiale di un ordine.
 * @returns {Promise<{status:'open', channel:object}|{status:'gone'}|{status:'unknown'}>}
 *   `gone`: il file e' stato letto intero e non ha piu' il canale (o la sua prova e' scaduta); `unknown`: file illeggibile.
 */
export async function readSpontaneousChannel(jobId, { fetchImpl, nowMs = Date.now() } = {}) {
  if (!isSpontaneousJobId(jobId)) return { status: 'gone' };
  const channels = await fetchSpontaneousChannels({ fetchImpl, nowMs });
  if (!channels) return { status: 'unknown' };
  const channel = channels.get(String(jobId));
  return channel && isSpontaneousChannelFresh(channel, nowMs) ? { status: 'open', channel } : { status: 'gone' };
}

/** «Annuncio chiuso» per un ordine spontaneo: il canale ufficiale non c'e' piu'. Un file illeggibile non e' una prova. */
export async function spontaneousChannelGone(jobId, fetchImpl) {
  return (await readSpontaneousChannel(jobId, { fetchImpl })).status === 'gone';
}

/**
 * I campi del checkout di una candidatura spontanea, dal canale e dalla scelta del candidato. Un canale che apre un
 * elenco non ha un modulo da cui partire: nessun ordine.
 * @returns {{ok:true, body:object, fields:object}|{ok:false, status:number, error:string}}
 */
export function spontaneousCheckoutFields(channel, body, locale) {
  if (isSpontaneousChannelListing(channel)) return { ok: false, status: 409, error: 'spontaneous_channel_unavailable' };
  const desiredRole = normalizeDesiredRole(body?.desiredRole);
  if (!desiredRole) return { ok: false, status: 400, error: 'spontaneous_role_required' };
  const desiredArea = normalizeDesiredArea(body?.desiredArea);
  const title = spontaneousOrderTitle(locale, desiredRole);
  return {
    ok: true,
    // Azienda, indirizzo e titolo vengono dal canale; niente stipendio, contratto o date: non e' un posto.
    body: {
      ...body,
      jobId: channel.id,
      jobUrl: channel.url,
      jobTitle: title,
      companyId: channel.companyKey || channel.company,
      companyName: channel.company,
      companyKey: channel.companyKey || '',
      location: channel.location || '',
      canton: channel.canton || '',
      companyLogo: undefined,
      contract: undefined,
      salaryMin: undefined,
      salaryMax: undefined,
      salarySource: undefined,
      salaryCurrency: undefined,
      baseSalary: undefined,
      postedDate: undefined,
      firstSeenAt: undefined,
      sector: undefined,
      category: undefined,
    },
    fields: {
      applicationKind: SPONTANEOUS_APPLICATION_KIND,
      desiredRole,
      ...(desiredArea ? { desiredArea } : {}),
      // The employer's language, for the letter: the page of its channel is written in it.
      employerLanguage: channel.titleLang,
    },
  };
}

function millisOf(value) {
  if (typeof value?.toMillis === 'function') return value.toMillis();
  if (value instanceof Date) return value.getTime();
  const parsed = Date.parse(String(value ?? ''));
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * «Già candidato»: stesso datore (stesso id di canale), canale spontaneo, ultimi sei mesi. Conta un ordine
 * pagato o con la carta registrata, mai uno rimborsato o ritirato, e mai quello della richiesta in corso.
 * @returns {Promise<{orderId:string}|null>}
 */
export async function spontaneousAlreadyApplied({ firestore, collectionName, userId, jobId, requestKeyHash, nowMs = Date.now() }) {
  const snapshot = await firestore.collection(collectionName).where('userId', '==', userId).get();
  for (const doc of snapshot.docs || []) {
    const order = doc.data() || {};
    if (order.applicationKind !== SPONTANEOUS_APPLICATION_KIND || String(order.jobId || '') !== String(jobId)) continue;
    if (requestKeyHash && order.checkoutRequestKeyHash === requestKeyHash) continue;
    // The one rule of «this order is a real application»: `paid`; `authorized` only «a candidatura inviata»;
    // `charge_failed` only once the sending is proven. `pending` and `failed` (a «Subito» payment that failed or
    // was abandoned) never count.
    if (!isAssistedApplicationOrderActive(order) || ENDED_SUBMISSION_STATUSES.has(order.submissionStatus)) continue;
    // «A candidatura inviata» (`on_submission`): a registered card whose order was closed without sending applied to nobody.
    if (order.paymentOption === 'on_submission' && order.submissionStatus !== 'submitted'
      && (order.candidateStaleArchivedAt || order.submissionCharge?.status === 'not_due')) continue;
    const at = millisOf(order.createdAt);
    if (at === null || nowMs - at <= SPONTANEOUS_REAPPLY_DAYS * DAY_MS) return { orderId: String(doc.id) };
  }
  return null;
}
