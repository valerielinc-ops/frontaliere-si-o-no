/**
 * Candidatura spontanea: tipo di ordine e regole che sito, server e robot condividono.
 *
 * Una candidatura spontanea NON e' un annuncio: l'azienda non cerca una figura precisa, accetta candidature
 * (canale pubblicato da scripts/verify-spontaneous-channels.mjs). Non entra mai in `data/jobs/`, nei conteggi,
 * nelle sitemap, nei feed, negli alert ne' in un `JobPosting`.
 *
 * Senza import (ne' `node:crypto`): lo leggono anche il browser, il robot e il server. L'id del canale, che
 * richiede un hash, sta in ./spontaneousChannelId.js.
 */

/** `order.applicationKind` di una candidatura spontanea: lo scrive solo il server. */
export const SPONTANEOUS_APPLICATION_KIND = 'spontaneous';
/** Interruttore pubblico di Remote Config (`on`); lo legge anche il server. Spento per default. */
export const SPONTANEOUS_APPLICATIONS_RC_KEY = 'SPONTANEOUS_APPLICATIONS';
/** `sp-` e le prime 24 cifre esadecimali dell'hash della chiave del datore. */
export const SPONTANEOUS_JOB_ID_RE = /^sp-[a-f0-9]{24}$/;
/** «Già candidato»: stesso datore, canale spontaneo, ultimi sei mesi. */
export const SPONTANEOUS_REAPPLY_DAYS = 183;
export const DESIRED_ROLE_MIN_LENGTH = 2;
export const DESIRED_ROLE_MAX_LENGTH = 80;
export const DESIRED_AREA_MAX_LENGTH = 60;
/** Un canale con evidenza `page` si ricontrolla ogni 30 giorni: oltre 60 non lo si offre piu'. */
export const PAGE_EVIDENCE_MAX_AGE_DAYS = 60;
/** Un canale con evidenza `feed` vale 21 giorni dall'avvistamento, piu' una settimana di margine. */
export const FEED_EVIDENCE_MAX_AGE_DAYS = 28;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Titolo dell'ordine per lingua: il ruolo desiderato segue dopo i due punti. */
export const SPONTANEOUS_TITLE_LABEL = Object.freeze({
  it: 'Candidatura spontanea',
  en: 'Spontaneous application',
  de: 'Initiativbewerbung',
  fr: 'Candidature spontanée',
});

export const isSpontaneousJobId = (value) => SPONTANEOUS_JOB_ID_RE.test(String(value ?? ''));
export const isSpontaneousOrder = (order) => order?.applicationKind === SPONTANEOUS_APPLICATION_KIND;

/** Testo breve scelto dal candidato: una riga, senza caratteri di controllo. */
export function cleanDesiredText(value, max) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
}

const URL_OR_ADDRESS_RE = /https?:|www\.|[^\s@]+@[^\s@]+/i;

/** Il ruolo desiderato: obbligatorio, 2-80 caratteri, con almeno una lettera, senza indirizzi web o e-mail. */
export function normalizeDesiredRole(value) {
  const role = cleanDesiredText(value, DESIRED_ROLE_MAX_LENGTH);
  if (role.length < DESIRED_ROLE_MIN_LENGTH || !/\p{L}/u.test(role) || URL_OR_ADDRESS_RE.test(role)) return '';
  return role;
}

/** L'area facoltativa (reparto, sede, settore): '' se manca o non e' un testo semplice. */
export function normalizeDesiredArea(value) {
  const area = cleanDesiredText(value, DESIRED_AREA_MAX_LENGTH);
  if (!area || !/\p{L}/u.test(area) || URL_OR_ADDRESS_RE.test(area)) return '';
  return area;
}

/** Titolo dell'ordine: «Candidatura spontanea: Infermiere». */
export function spontaneousOrderTitle(locale, desiredRole) {
  const label = SPONTANEOUS_TITLE_LABEL[locale] || SPONTANEOUS_TITLE_LABEL.it;
  return desiredRole ? `${label}: ${desiredRole}` : label;
}

/**
 * Il link del canale apre un elenco di voci per ruolo, non il modulo di una candidatura (`listing: true` nel
 * dato; assente = un modulo solo). Al candidato si da' il link ufficiale; la candidatura assistita, che parte da
 * un modulo, non si offre e il server la rifiuta.
 */
export const isSpontaneousChannelListing = (record) => record?.listing === true;

function timeOf(value) {
  const time = Date.parse(String(value || ''));
  return Number.isFinite(time) ? time : null;
}

/**
 * Un canale si offre solo finche' la sua prova e' recente: `page` = la pagina del datore parlava di candidatura
 * spontanea alla verifica; `feed` = il crawler ha letto la voce dal feed del datore alla data `lastSeenAt`.
 * Senza data (o nel futuro oltre un giorno) non e' una prova.
 */
export function isSpontaneousChannelFresh(record, nowMs = Date.now()) {
  if (!record || typeof record !== 'object') return false;
  const feed = record.evidence === 'feed';
  const at = timeOf(feed ? record.lastSeenAt : record.lastVerifiedAt);
  if (at === null || at - nowMs > DAY_MS) return false;
  return nowMs - at <= (feed ? FEED_EVIDENCE_MAX_AGE_DAYS : PAGE_EVIDENCE_MAX_AGE_DAYS) * DAY_MS;
}
